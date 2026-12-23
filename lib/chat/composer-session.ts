import { safeUUID } from "../safe-uuid"

const SESSION_PREFIX = "sira.composer.session:v2:"
const CHANGE = "sira:composer-session-change"
const REVISION = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
export const COMPOSER_PERMISSIONS = [
  "default",
  "read",
  "protected",
  "workspace",
  "full",
] as const

export type ComposerPermissionId = (typeof COMPOSER_PERMISSIONS)[number]
type Owner = string | null | undefined
type Preferences = { permission: ComposerPermissionId; fast: boolean; revision: string }

const defaults: Preferences = { permission: "default", fast: false, revision: "initial" }
const fallback = new Map<string, Preferences>()
const keyFor = (owner: Owner) => owner?.trim() ? SESSION_PREFIX + encodeURIComponent(owner.trim()) : ""

export function isComposerPermissionId(value: string): value is ComposerPermissionId {
  return (COMPOSER_PERMISSIONS as readonly string[]).includes(value)
}

export function isComposerRevision(value: unknown): value is string {
  return typeof value === "string" && (value === "initial" || REVISION.test(value))
}

// Even the longest compact record fits in the shortest standard record.
// 82 characters reserves space for a 9-letter permission, false and a UUID.
function compact({ permission, fast, revision }: Preferences) {
  return JSON.stringify({ permission, fast, r: revision }).padEnd(82)
}

const CLEARED = "~"
let cleanupPending = false

function forget(key: string) {
  try {
    window.sessionStorage.removeItem(key)
    if (window.sessionStorage.getItem(key) === null) return true
  } catch { /* try invalidating the old value in place */ }
  try {
    window.sessionStorage.setItem(key, CLEARED)
    return window.sessionStorage.getItem(key) === CLEARED
  } catch { return false }
}

function clearStoredPreferences() {
  let complete = true
  try {
    const store = window.sessionStorage
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i)
      if (key?.startsWith(SESSION_PREFIX) && !forget(key)) complete = false
    }
  } catch { return false }
  return complete
}

function persist(key: string, value: Preferences) {
  if (cleanupPending) return false
  let encoded = JSON.stringify(value)
  try { window.sessionStorage.setItem(key, encoded) }
  catch {
    encoded = compact(value)
    try { window.sessionStorage.setItem(key, encoded) }
    catch {
      forget(key)
      return false
    }
  }
  // Keep the same in-memory selection and revision until they can be read.
  try {
    if (window.sessionStorage.getItem(key) === encoded) return true
    forget(key)
  } catch { /* reading is still unavailable */ }
  return false
}

function storedPreferences(key: string): Preferences | undefined {
  try {
    const raw = window.sessionStorage.getItem(key)
    if (raw === null || raw === CLEARED) return defaults
    const saved = JSON.parse(raw)
    if (isComposerPermissionId(saved?.permission) && typeof saved.fast === "boolean") {
      const { permission, fast } = saved
      const revision = saved.revision ?? saved.r
      if (typeof revision === "string" && REVISION.test(revision)) {
        const parsed = { permission, fast, revision }
        if (!("r" in saved) || compact(parsed) === raw) return parsed
      }
    }
  } catch { /* blocked storage or a malformed record */ }
}

// Legacy, unscoped localStorage settings cannot establish who selected them.
// Keep credentials out of this preference and never infer an elevated grant.
function preferences(owner: Owner): Preferences {
  const key = keyFor(owner)
  if (!key || typeof window === "undefined") return defaults
  // Retry a failed sign-out cleanup before trusting any older tab state.
  if (cleanupPending) cleanupPending = !clearStoredPreferences()
  const temporary = fallback.get(key)
  if (temporary) {
    if (persist(key, temporary)) fallback.delete(key)
    return temporary
  }
  const stored = cleanupPending ? undefined : storedPreferences(key)
  if (stored) return stored

  // Never resume a tool call under permissions we could not read. Keep this
  // revision stable while blocked and let the user make an explicit choice.
  const restricted: Preferences = { permission: "read", fast: false, revision: safeUUID() }
  fallback.set(key, restricted)
  queueMicrotask(() => window.dispatchEvent(new Event(CHANGE)))
  return restricted
}

function writePreferences(owner: Owner, change: Partial<Pick<Preferences, "permission" | "fast">>) {
  const key = keyFor(owner)
  if (!key || typeof window === "undefined") return
  const prior = preferences(owner)
  const next = { ...prior, ...change }
  if (prior.permission === next.permission && prior.fast === next.fast) return
  next.revision = safeUUID()
  if (persist(key, next)) fallback.delete(key)
  else fallback.set(key, next)
  window.dispatchEvent(new Event(CHANGE))
}

export function subscribeComposerSession(listener: () => void) {
  window.addEventListener(CHANGE, listener)
  return () => window.removeEventListener(CHANGE, listener)
}

export function clearComposerSessions() {
  fallback.clear()
  if (typeof window === "undefined") return
  cleanupPending = !clearStoredPreferences()
  window.dispatchEvent(new Event(CHANGE))
}

export function readComposerPermission(owner?: Owner): ComposerPermissionId {
  return preferences(owner).permission
}

export function writeComposerPermission(id: ComposerPermissionId, owner: Owner) {
  if (isComposerPermissionId(id)) writePreferences(owner, { permission: id })
}

export function readComposerFastMode(owner?: Owner): boolean {
  return preferences(owner).fast
}

export function writeComposerFastMode(fast: boolean, owner: Owner) {
  writePreferences(owner, { fast })
}

// A pending turn may compare this opaque version. It cannot use the version
// to select a policy. Even switching away and back requires explicit review.
export function composerRevision(owner: Owner): string {
  return preferences(owner).revision
}

export function sameComposerRevision(owner: Owner, revision?: string): boolean {
  return Boolean(owner?.trim()) && composerRevision(owner) === (revision ?? "initial")
}

export function canReplayComposerRequest(owner: Owner, envelope: { permission?: string; disableAgentic?: boolean }) {
  const { permission, fast } = preferences(owner)
  return Boolean(owner?.trim()) && (envelope.permission ?? "default") === permission &&
    (!(fast || permission === "read") || envelope.disableAgentic === true)
}

/** Background tasks have no interactive reviewer or workspace boundary. */
export function supportsBackgroundTask(id: ComposerPermissionId, owner: Owner): boolean {
  return (id === "default" || id === "full") && !readComposerFastMode(owner)
}

export function composerBlocksTools(id: ComposerPermissionId): boolean {
  return id === "read" || id === "protected"
}

// Protected mode keeps interactive reads and asks for writes. Direct sandbox
// edits without a reviewer use composerBlocksTools instead.
export function composerDisablesAgentic(id: ComposerPermissionId, owner?: Owner): boolean {
  return id === "read" || readComposerFastMode(owner)
}

export function composerGenerateFlags(owner?: Owner): {
  permission: ComposerPermissionId
  disableAgentic?: true
} {
  const { permission, fast } = preferences(owner)
  if (fast || permission === "read") return { permission, disableAgentic: true }
  return { permission }
}
