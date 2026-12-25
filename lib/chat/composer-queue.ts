import { MAX_CHAT_INPUT_CHARS } from "../chat-input-normalize"
import { parseQueuedLaunch, type QueuedLaunch } from "./queued-launch"
import { isComposerRevision } from "./composer-session"
import { resolveUploadFileId } from "./composer-files"
import { getAttachmentRelativePath } from "../attachments/folder-selection"

const STORAGE_PREFIX = "sira:chat-composer-queue:v1:"
const MAX_QUEUE_ITEMS = 50
const MAX_STORAGE_BYTES = 512 * 1024
const MAX_FILE_BYTES = 24 * 1024
const MAX_FILES_PER_ITEM = 50
const MAX_FIELD_STRING_CHARS = 8 * 1024
const MAX_NESTED_DEPTH = 3
const MAX_NESTED_KEYS = 32
const MAX_NESTED_ARRAY_ITEMS = 32

const PERSISTED_FILE_FIELDS = [
  "id",
  "fileId",
  "attachmentId",
  "name",
  "originalName",
  "type",
  "mimeType",
  "size",
  "status",
  "uploadStatus",
  "processingStatus",
  "processingStage",
  "sourceChannel",
  "editRegion",
  "longPasteMeta",
] as const

const MAX_PERSISTED_URL_CHARS = 2048
const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u001f\u007f\s]/
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c|00)/i
const SAFE_APP_ASSET_PATH_PATTERNS = [
  /^\/uploads\/(?:[^/]+\/)+[^/]+$/,
  /^\/api\/agent\/artifact\/[a-f0-9]{6,64}$/i,
  /^\/api\/images\/(?:[^/]+\/)*[^/]+$/,
  /^\/api\/files\/[A-Za-z0-9_-]{1,200}\/(?:content|download|versions\/[A-Za-z0-9_-]{1,200}\/content)$/,
  /^\/api\/docs\/jobs\/[A-Za-z0-9_-]{1,200}\/artifacts\/[A-Za-z0-9_-]{1,200}$/,
] as const

function trustedAppOrigins(): Set<string> {
  const origins = new Set<string>()
  const addOrigin = (raw: unknown) => {
    if (typeof raw !== "string") return
    const trimmed = raw.trim()
    if (!/^https?:\/\//i.test(trimmed)) return
    try {
      const parsed = new URL(trimmed)
      if (parsed.origin && parsed.origin !== "null") origins.add(parsed.origin)
    } catch { /* ignore malformed env origin */ }
  }
  if (typeof window !== "undefined") addOrigin(window.location?.origin)
  if (typeof process !== "undefined" && process.env) {
    addOrigin(process.env.NEXT_PUBLIC_API_URL)
    addOrigin(process.env.NEXT_PUBLIC_IMAGE_URL)
  }
  return origins
}

/**
 * Keep only canonical, path-only app asset routes needed to preview queued
 * attachments across reloads. Rejects filesystem paths, external origins,
 * query strings, fragments, traversal segments, and non-app schemes
 * (`data:`, `blob:`, `javascript:`, `file:`).
 */
export function sanitizePersistedAttachmentUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const raw = value.trim()
  if (!raw || raw.length > MAX_PERSISTED_URL_CHARS) return undefined
  if (CONTROL_OR_WHITESPACE_RE.test(raw) || raw.includes("\\") || raw.includes("?") || raw.includes("#")) {
    return undefined
  }

  let pathname: string | null = null
  if (raw.startsWith("/")) {
    if (raw.startsWith("//")) return undefined
    pathname = raw
  } else if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      if (parsed.username || parsed.password || parsed.search || parsed.hash) return undefined
      if (!trustedAppOrigins().has(parsed.origin)) return undefined
      pathname = parsed.pathname
    } catch {
      return undefined
    }
  } else {
    return undefined
  }

  if (!pathname || pathname.includes("//") || ENCODED_TRAVERSAL_RE.test(pathname)) return undefined
  const segments = pathname.split("/").slice(1)
  if (segments.length === 0) return undefined
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") return undefined
    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      return undefined
    }
    if (
      !decoded
      || decoded === "."
      || decoded === ".."
      || decoded.includes("/")
      || decoded.includes("\\")
      || /[\u0000-\u001f\u007f]/.test(decoded)
    ) {
      return undefined
    }
  }

  return SAFE_APP_ASSET_PATH_PATTERNS.some((pattern) => pattern.test(pathname!))
    ? pathname
    : undefined
}

export type PersistedComposerFile = Record<string, unknown>

export interface PersistedDocumentEditTarget {
  fileIds: string[]
  followLatest: boolean
  attachmentIds: string[]
}

/** The picture a waiting message answers. Its file travels with the message. */
export interface PersistedReplyTarget {
  fileId: string
  intent: "edit" | "video"
  aspectRatio?: string
  videoDurationSeconds?: number
}

// Replay intent only, never permission grants. Access is re-checked at send.
// IDs are bounded, not app tokens, file contents or arbitrary tool arguments.
export interface QueuedTurnChoices {
  /** Equality check only. No persisted value can choose or elevate access. */
  accessRevision?: string
  /** What it was written with. When it leaves, the picker may be that of another chat. */
  model?: string
  effort?: string
  workspaceMode?: "chat" | "coding"
  webSearchMode?: "dedicated"
  workMode?: true
  skills?: string[]
  pinnedAppIds?: string[]
  foreground?: string
}

function cleanChoices(input: QueuedTurnChoices): QueuedTurnChoices {
  const choices: QueuedTurnChoices = {}
  if (isComposerRevision(input.accessRevision)) choices.accessRevision = input.accessRevision
  for (const name of ["model", "effort"] as const) {
    if (typeof input[name] === "string" && input[name] && input[name].length <= 200) choices[name] = input[name]
  }
  if (input.workspaceMode === "chat" || input.workspaceMode === "coding") choices.workspaceMode = input.workspaceMode
  if (input.webSearchMode === "dedicated") choices.webSearchMode = input.webSearchMode
  if (input.workMode === true) choices.workMode = true
  if (typeof input.foreground === "string" && /^[a-z,-]{1,120}$/.test(input.foreground)) choices.foreground = input.foreground
  for (const name of ["skills", "pinnedAppIds"] as const) {
    const list = input[name]
    if (!Array.isArray(list)) continue
    const safe = list.filter(id => typeof id === "string" && /^[a-z0-9_][a-z0-9_.:-]{0,127}$/i.test(id))
    if (safe.length) choices[name] = [...new Set(safe)].slice(0, name === "skills" ? 3 : 4)
  }
  return choices
}

export interface PersistedComposerQueueItem {
  id: string
  ownerId: string
  chatId: string | null
  msg: string
  files: PersistedComposerFile[]
  idempotencyKey: string
  createdAt: string
  paused?: true
  choices?: QueuedTurnChoices
  // Browser-only coordination. Never attach these fields to a model request.
  tabLease?: string
  dispatching?: true
  // null is an invalid marker. Never fall back to a plain message receipt.
  launch?: QueuedLaunch | null
  documentEditTarget?: PersistedDocumentEditTarget
  replyTarget?: PersistedReplyTarget
}

const SAFE_DOC_REF_RE = /^(?:artifact:[a-f0-9]{6,40}|[A-Za-z0-9_-]{1,200})$/i

function sanitizeDocumentEditTarget(value: unknown): PersistedDocumentEditTarget | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const cleanIds = (list: unknown): string[] => {
    if (!Array.isArray(list)) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of list.slice(0, 20)) {
      if (typeof item !== "string") continue
      const trimmed = item.trim()
      if (!SAFE_DOC_REF_RE.test(trimmed) || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
    }
    return out
  }
  const fileIds = cleanIds(raw.fileIds)
  const attachmentIds = cleanIds(raw.attachmentIds)
  const followLatest = raw.followLatest === true
  if (!fileIds.length && !attachmentIds.length && !followLatest) return undefined
  return { fileIds, followLatest, attachmentIds }
}

function sanitizeReplyTarget(value: unknown, files: readonly PersistedComposerFile[]): PersistedReplyTarget | undefined {
  const { fileId, intent, aspectRatio, videoDurationSeconds: seconds } = (value || {}) as Partial<PersistedReplyTarget>
  if (typeof fileId !== "string" || !SAFE_DOC_REF_RE.test(fileId) || (intent !== "edit" && intent !== "video") ||
      !files.some(file => resolveUploadFileId(file) === fileId)) return undefined
  return {
    fileId, intent,
    ...(typeof aspectRatio === "string" && /^\d{1,2}:\d{1,2}$/.test(aspectRatio) ? { aspectRatio } : {}),
    ...(typeof seconds === "number" && seconds >= 1 && seconds <= 300 ? { videoDurationSeconds: seconds } : {}),
  }
}

/** Display-only rows. Never append these to the conversation sent to a model. */
export interface QueuedComposerMessage {
  id: string
  chatId: string | null
  role: "USER"
  content: string
  timestamp: string
  files: PersistedComposerFile[]
  metadata: string
  queued: true
}

/** A failed entry blocks later automatic sends for the same conversation. */
export function isComposerQueueChatPaused(items: readonly PersistedComposerQueueItem[], chatId: string | null): boolean {
  return items.some(item => item.chatId === chatId && item.paused === true)
}

export function projectQueuedComposerMessages({ items, ownerId, chatId, messages }: {
  items: readonly PersistedComposerQueueItem[]
  ownerId: string
  chatId: string | null
  messages: readonly { role?: unknown; metadata?: unknown }[]
}): QueuedComposerMessage[] {
  if (!ownerId.trim()) return []
  const acceptedKeys = new Set<string>()
  for (const message of messages) {
    if (String(message?.role || "").toUpperCase() !== "USER") continue
    let metadata = message?.metadata
    if (typeof metadata === "string") {
      try { metadata = JSON.parse(metadata) } catch { continue }
    }
    if (!metadata || typeof metadata !== "object") continue
    const key = (metadata as Record<string, unknown>).idempotencyKey
    if (typeof key === "string" && key) acceptedKeys.add(key)
  }
  return items.filter(item => item.ownerId === ownerId.trim() && item.chatId === chatId
    && !acceptedKeys.has(item.idempotencyKey)).map(item => ({
    id: item.id,
    chatId: item.chatId,
    role: "USER",
    content: item.msg,
    timestamp: item.createdAt,
    files: item.files,
    metadata: JSON.stringify({ idempotencyKey: item.idempotencyKey }),
    queued: true,
  }))
}

export function composerQueueStorageKey(ownerId: string): string | null {
  const normalized = ownerId.trim()
  return normalized ? `${STORAGE_PREFIX}${encodeURIComponent(normalized)}` : null
}

function cloneJsonValue(value: unknown, depth = 0): unknown {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value
  if (!value || typeof value !== "object" || depth >= MAX_NESTED_DEPTH) return undefined
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_NESTED_ARRAY_ITEMS)
      .map((entry) => cloneJsonValue(entry, depth + 1))
      .filter((entry) => entry !== undefined)
  }
  const cloned: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, MAX_NESTED_KEYS)) {
    const safeEntry = cloneJsonValue(entry, depth + 1)
    if (safeEntry !== undefined) cloned[key] = safeEntry
  }
  return cloned
}

function truncateStrings(value: unknown): unknown {
  if (typeof value === "string") return value.slice(0, MAX_FIELD_STRING_CHARS)
  if (Array.isArray(value)) return value.map(truncateStrings)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, truncateStrings(entry)]),
  )
}

function encodedBytes(value: unknown): number {
  const json = typeof value === "string" ? value : JSON.stringify(value)
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(json).byteLength
  return json.length * 2
}

export function serializeComposerQueueFiles(files: unknown[]): PersistedComposerFile[] {
  if (!Array.isArray(files)) return []
  return files.slice(0, MAX_FILES_PER_ITEM).flatMap((file) => {
    if (!file || typeof file !== "object") return []
    const source = file as Record<string, unknown>
    const uploadFileId = resolveUploadFileId(source)
    // A local tempId/file/blob cannot be reconstructed after reload. Persist
    // only attachments that already have the durable backend upload identity
    // accepted by the normal composer send path.
    if (!uploadFileId || uploadFileId.length > MAX_FIELD_STRING_CHARS) return []
    const persisted: PersistedComposerFile = {}
    for (const field of PERSISTED_FILE_FIELDS) {
      const value = truncateStrings(cloneJsonValue(source[field]))
      if (value !== undefined) persisted[field] = value
    }
    // «Restaurar» puts a pasted text back in the message and removes its
    // file. Part of the text would lose the rest.
    const pasted = persisted.longPasteMeta as { text?: unknown } | undefined
    if (pasted?.text !== undefined && pasted.text !== (source.longPasteMeta as { text?: unknown }).text) pasted.text = ""
    const safeUrl = sanitizePersistedAttachmentUrl(source.url)
    if (safeUrl) persisted.url = safeUrl
    const relativePath = getAttachmentRelativePath(source)
    if (relativePath) persisted.relativePath = relativePath
    if (!persisted.id && !persisted.fileId && !persisted.attachmentId) persisted.id = uploadFileId
    return encodedBytes(persisted) <= MAX_FILE_BYTES ? [persisted] : []
  })
}

export function createUnboundComposerQueueChatId(nonce?: string): string {
  const raw = String(nonce || "").trim()
  if (raw) {
    return raw.startsWith("temp-chat-") ? raw : `temp-chat-${raw}`
  }
  const suffix = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `temp-chat-${suffix}`
}

/** Edit the blocking message first. While all messages are healthy, edit
 * the most recent one. Never offer a message already being sent. */
export function editableQueueIndex(items: readonly PersistedComposerQueueItem[], ownerId: string, chatId: string | null, claimed: ReadonlySet<string>) {
  let last = -1
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.ownerId !== ownerId || item.chatId !== chatId || claimed.has(item.id)) continue
    if (item.paused) return i
    last = i
  }
  return last
}

export function isUnboundComposerQueueChatId(chatId: string | null | undefined): boolean {
  if (chatId == null) return true
  const value = String(chatId).trim()
  return !value || value.startsWith("temp-chat-")
}

export function adoptUnboundComposerQueueItems(
  items: PersistedComposerQueueItem[],
  realChatId: string,
  previousChatId: string | null = null,
  ownerId?: string,
  // The three-argument legacy form names a single draft. The owner-scoped
  // form can also transfer a same-visit home follow-up on a foreground send.
  includeHome = previousChatId === null || ownerId !== undefined,
): { items: PersistedComposerQueueItem[]; changed: boolean } {
  const nextId = String(realChatId || "").trim()
  if (!nextId || isUnboundComposerQueueChatId(nextId)) {
    return { items, changed: false }
  }
  const prevKey = typeof previousChatId === "string" ? previousChatId.trim() || null : null
  const owner = ownerId === undefined ? items[0]?.ownerId : ownerId.trim()
  if (!owner || !isUnboundComposerQueueChatId(prevKey) ||
      (ownerId === undefined && items.some(item => item.ownerId !== owner))) {
    return { items, changed: false }
  }
  let changed = false
  const adopted = items.map((item) => {
    if (item.paused || item.tabLease || item.dispatching || item.launch !== undefined || item.ownerId !== owner) return item
    if ((includeHome && item.chatId === null) || (prevKey && item.chatId === prevKey)) {
      changed = true
      return { ...item, chatId: nextId }
    }
    return item
  })
  return { items: adopted, changed }
}

// Legacy synchronous callers may hand back their own in-memory append when
// storage recovers. A stale snapshot alone cannot prove a row is unsent.
let memoryOnly = new WeakSet<PersistedComposerQueueItem>()

function legacyQueue(ownerId: string, fallback: readonly PersistedComposerQueueItem[]) {
  const owner = ownerId.trim() || "__session__"
  const stored = readComposerQueueSnapshot(ownerId)
  const rows = stored ? [...stored] : []
  const ids = new Set(rows.map(row => row.id))
  for (const row of fallback) {
    if (row.ownerId !== owner || ids.has(row.id) || (stored && !memoryOnly.has(row))) continue
    rows.push(row)
    ids.add(row.id)
  }
  function save(next: PersistedComposerQueueItem[]) {
    // A sync caller does not own a tab lease. Only a coordinated session
    // can replace a leased list or resolve an uncertain delivery.
    const saved = stored !== null && !stored.some(row => row.tabLease || row.dispatching) &&
      writePersistedComposerQueue(ownerId, next)
    for (const row of rows) {
      if (!memoryOnly.delete(row) || saved) continue
      const replacement = next.find(entry => entry.id === row.id)
      if (replacement) memoryOnly.add(replacement)
    }
    return saved
  }
  return { owner, rows, save, readable: stored !== null }
}

export function appendPersistedComposerQueueItem(
  ownerId: string,
  item: PersistedComposerQueueItem,
  fallbackItems: readonly PersistedComposerQueueItem[] = [],
): { items: PersistedComposerQueueItem[]; persisted: boolean } {
  const { owner, rows, save } = legacyQueue(ownerId, fallbackItems)
  if (item.ownerId !== owner) return { items: rows, persisted: false }
  const exists = rows.some(row => row.id === item.id)
  if (!exists) rows.push(item)
  const persisted = save(rows)
  if (!persisted && !exists) memoryOnly.add(item)
  return { items: rows, persisted }
}

export function adoptPersistedComposerQueueItems(
  ownerId: string,
  realChatId: string,
  previousChatId: string | null,
  fallbackItems: readonly PersistedComposerQueueItem[] = [],
): { items: PersistedComposerQueueItem[]; changed: boolean; persisted: boolean } {
  const prevKey = typeof previousChatId === "string" ? previousChatId.trim() || null : null
  const { owner, rows, save, readable } = legacyQueue(ownerId, fallbackItems)
  const adopted = adoptUnboundComposerQueueItems(rows, realChatId, prevKey, owner, prevKey === null)
  if (!adopted.changed) return { ...adopted, persisted: readable && !rows.some(row => memoryOnly.has(row)) }
  return { ...adopted, persisted: save(adopted.items) }
}

export function removePersistedComposerQueueItem(
  ownerId: string,
  itemId: string,
  fallbackItems: readonly PersistedComposerQueueItem[] = [],
): { items: PersistedComposerQueueItem[]; persisted: boolean } {
  const { rows, save } = legacyQueue(ownerId, fallbackItems)
  const matches = rows.filter(row => row.id === itemId)
  if (matches.length !== 1 || matches[0].tabLease || matches[0].dispatching) return { items: rows, persisted: false }
  const next = rows.filter(row => row.id !== itemId)
  return { items: next, persisted: save(next) }
}

export function pausePersistedComposerQueueItem(
  ownerId: string,
  itemId: string,
  fallbackItems: readonly PersistedComposerQueueItem[] = [],
): { items: PersistedComposerQueueItem[]; persisted: boolean } {
  const { rows, save } = legacyQueue(ownerId, fallbackItems)
  const next = rows.map(row => row.id === itemId ? { ...row, paused: true as const } : row)
  return { items: next, persisted: save(next) }
}

export function createPersistedComposerQueueItem(input: {
  id: string
  ownerId: string
  chatId: string | null
  msg: string
  files: unknown[]
  idempotencyKey: string
  createdAt?: string
  paused?: true
  documentEditTarget?: PersistedDocumentEditTarget
  replyTarget?: PersistedReplyTarget
  choices?: QueuedTurnChoices
}): PersistedComposerQueueItem {
  const files = serializeComposerQueueFiles(input.files)
  const documentEditTarget = sanitizeDocumentEditTarget(input.documentEditTarget)
  // Keep the safe subset for review. Never start an edit with fewer selected
  // references or silently turn a broken target into "edit the latest".
  const partialTarget = input.documentEditTarget !== undefined && (
    !documentEditTarget || input.documentEditTarget?.followLatest !== documentEditTarget.followLatest ||
    !Array.isArray(input.documentEditTarget.fileIds) || input.documentEditTarget.fileIds.length !== documentEditTarget.fileIds.length ||
    !Array.isArray(input.documentEditTarget.attachmentIds) || input.documentEditTarget.attachmentIds.length !== documentEditTarget.attachmentIds.length
  )
  const replyTarget = sanitizeReplyTarget(input.replyTarget, files)
  const incomplete = partialTarget || (input.replyTarget !== undefined && !replyTarget) ||
    input.msg.length > MAX_CHAT_INPUT_CHARS || files.length !== input.files.length
  return {
    id: input.id,
    ownerId: input.ownerId.trim(),
    chatId: typeof input.chatId === "string" && input.chatId.trim() ? input.chatId : null,
    msg: input.msg.slice(0, MAX_CHAT_INPUT_CHARS),
    files,
    idempotencyKey: input.idempotencyKey,
    createdAt: input.createdAt || new Date().toISOString(),
    ...(documentEditTarget ? { documentEditTarget } : {}),
    ...(replyTarget ? { replyTarget } : {}),
    ...(input.choices ? { choices: cleanChoices(input.choices) } : {}),
    ...(input.paused === true || incomplete || (input.choices?.accessRevision !== undefined && !isComposerRevision(input.choices.accessRevision))
      ? { paused: true as const } : {}),
  }
}

function isPersistedQueueItem(value: unknown, ownerId: string): value is PersistedComposerQueueItem {
  if (!value || typeof value !== "object") return false
  const item = value as Partial<PersistedComposerQueueItem>
  return item.ownerId === ownerId
    && typeof item.id === "string"
    && typeof item.msg === "string"
    && typeof item.idempotencyKey === "string"
    && typeof item.createdAt === "string"
    && (item.chatId === null || typeof item.chatId === "string")
    && Array.isArray(item.files)
}

function sanitizePersistedQueueItem(
  value: unknown,
  ownerId: string,
): PersistedComposerQueueItem | null {
  if (!isPersistedQueueItem(value, ownerId)) return null
  const id = value.id.trim()
  const idempotencyKey = value.idempotencyKey.trim()
  if (!id || !idempotencyKey || id.length > 160 || idempotencyKey.length > 200 ||
      /[\p{Cc}\p{Cs}]/u.test(idempotencyKey)) return null
  const item = createPersistedComposerQueueItem({
    id,
    ownerId,
    chatId: value.chatId,
    msg: value.msg,
    files: value.files,
    idempotencyKey,
    createdAt: value.createdAt.slice(0, 64),
    choices: value.choices,
    ...(value.paused === true ? { paused: true as const } : {}),
    documentEditTarget: value.documentEditTarget,
    replyTarget: value.replyTarget,
  })
  if (value.tabLease != null) {
    if (typeof value.tabLease === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value.tabLease)) item.tabLease = value.tabLease
    else item.paused = true
  }
  if (value.dispatching === true) item.dispatching = true
  if (value.launch !== undefined) {
    item.launch = parseQueuedLaunch(value.launch, item.chatId) ?? null
    item.dispatching = true
    if (!item.launch || !value.dispatching) item.paused = true
  }
  return item
}

export function readPersistedComposerQueue(ownerId: string): PersistedComposerQueueItem[] {
  return readComposerQueueSnapshot(ownerId) ?? []
}

// A read failure is not proof of an empty queue. Writers must preserve
// what is already on disk until the previous snapshot can be checked.
export function readComposerQueueSnapshot(ownerId: string): PersistedComposerQueueItem[] | null {
  if (typeof window === "undefined") return null
  const key = composerQueueStorageKey(ownerId)
  if (!key) return null
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]")
    if (!Array.isArray(parsed)) return null
    const rows = parsed
      .map((item) => sanitizePersistedQueueItem(item, ownerId.trim()))
      .filter((item): item is PersistedComposerQueueItem => Boolean(item))
      .slice(-MAX_QUEUE_ITEMS)
    const unique = new Map<string, PersistedComposerQueueItem>()
    // A corrupted or partially migrated list cannot authorize two sends
    // of one turn. Keep the text for review instead of deduplicating by it.
    for (const item of rows) {
      for (const identity of ["id:" + item.id, JSON.stringify([item.chatId, item.idempotencyKey])]) {
        const other = unique.get(identity)
        if (other) item.paused = other.paused = true
        else unique.set(identity, item)
      }
    }
    return rows
  } catch {
    return null
  }
}

export function writePersistedComposerQueue(
  ownerId: string,
  items: PersistedComposerQueueItem[],
): boolean {
  if (typeof window === "undefined") return false
  const normalizedOwner = ownerId.trim()
  const key = composerQueueStorageKey(normalizedOwner)
  if (!key) return false
  const safeItems = items
    .map((item) => sanitizePersistedQueueItem(item, normalizedOwner))
    .filter((item): item is PersistedComposerQueueItem => Boolean(item))
  // Refuse the new state instead of silently evicting accepted prompts. The
  // caller can keep the unsent draft visible and explain the capacity limit.
  if (safeItems.length > MAX_QUEUE_ITEMS) return false
  try {
    if (safeItems.length === 0) window.localStorage.removeItem(key)
    else {
      const serialized = JSON.stringify(safeItems)
      if (encodedBytes(serialized) > MAX_STORAGE_BYTES) return false
      window.localStorage.setItem(key, serialized)
    }
    return true
  } catch {
    return false
  }
}

export function clearPersistedComposerQueues(): void {
  memoryOnly = new WeakSet()
  if (typeof window === "undefined") return
  try {
    const keys: string[] = []
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)
      if (key?.startsWith(STORAGE_PREFIX)) keys.push(key)
    }
    keys.forEach((key) => window.localStorage.removeItem(key))
  } catch {
    // Storage can be unavailable in private browsing. The in-memory queue
    // remains functional for the current tab.
  }
}
