import { resolveUploadFileId } from "./composer-files"
import { getAttachmentRelativePath } from "../attachments/folder-selection"

const STORAGE_PREFIX = "sira:chat-composer-queue:v1:"
const MAX_QUEUE_ITEMS = 50
const MAX_MESSAGE_CHARS = 64 * 1024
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

export interface PersistedComposerQueueItem {
  id: string
  ownerId: string
  chatId: string | null
  msg: string
  files: PersistedComposerFile[]
  idempotencyKey: string
  createdAt: string
  paused?: true
  documentEditTarget?: PersistedDocumentEditTarget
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

function storageKey(ownerId: string): string | null {
  return composerQueueStorageKey(ownerId)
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
    if (!uploadFileId) return []
    const persisted: PersistedComposerFile = {}
    for (const field of PERSISTED_FILE_FIELDS) {
      const value = truncateStrings(cloneJsonValue(source[field]))
      if (value !== undefined) persisted[field] = value
    }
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

export function isUnboundComposerQueueChatId(chatId: string | null | undefined): boolean {
  if (chatId == null) return true
  const value = String(chatId).trim()
  return !value || value.startsWith("temp-chat-")
}

export function adoptUnboundComposerQueueItems(
  items: PersistedComposerQueueItem[],
  realChatId: string,
  previousChatId: string | null = null,
): { items: PersistedComposerQueueItem[]; changed: boolean } {
  const nextId = String(realChatId || "").trim()
  if (!nextId || isUnboundComposerQueueChatId(nextId)) {
    return { items, changed: false }
  }
  const prevKey = typeof previousChatId === "string" ? previousChatId.trim() || null : null
  // Only an unbound new-chat identity (null or a specific temp-chat-* draft)
  // may be adopted onto a newly assigned real chat ID, and ONLY items bound to
  // that exact previousChatId are reassigned. Independent new chats, other
  // unresolved rows, and already-bound conversations stay strictly isolated.
  if (!isUnboundComposerQueueChatId(prevKey)) {
    return { items, changed: false }
  }
  let changed = false
  const adopted = items.map((item) => {
    const itemKey = typeof item.chatId === "string" ? item.chatId.trim() || null : null
    if (itemKey === prevKey) {
      changed = true
      return { ...item, chatId: nextId }
    }
    return item
  })
  return { items: adopted, changed }
}

function readStoredQueueAvailability(ownerId: string): { available: boolean; items: PersistedComposerQueueItem[] } {
  if (typeof window === "undefined") return { available: false, items: [] }
  const key = storageKey(ownerId)
  if (!key) return { available: false, items: [] }
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return { available: true, items: [] }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return { available: true, items: [] }
    return {
      available: true,
      items: parsed
        .map((item) => sanitizePersistedQueueItem(item, ownerId.trim()))
        .filter((item): item is PersistedComposerQueueItem => Boolean(item))
        .slice(-MAX_QUEUE_ITEMS),
    }
  } catch {
    return { available: false, items: [] }
  }
}

export function appendPersistedComposerQueueItem(
  ownerId: string,
  item: PersistedComposerQueueItem,
  fallbackItems: readonly PersistedComposerQueueItem[] = [],
): { items: PersistedComposerQueueItem[]; persisted: boolean } {
  const normalizedOwner = ownerId.trim()
  if (!normalizedOwner) {
    const exists = fallbackItems.some((entry) => entry.id === item.id)
    return { items: exists ? [...fallbackItems] : [...fallbackItems, item], persisted: false }
  }
  const { available, items: stored } = readStoredQueueAvailability(normalizedOwner)
  const base = available ? stored : [...fallbackItems]
  const next = base.some((entry) => entry.id === item.id) ? base : [...base, item]
  const persisted = writePersistedComposerQueue(normalizedOwner, next)
  if (persisted) {
    return { items: next, persisted: true }
  }
  const fallbackNext = fallbackItems.some((entry) => entry.id === item.id)
    ? [...fallbackItems]
    : [...fallbackItems, item]
  return { items: fallbackNext, persisted: false }
}

export function adoptPersistedComposerQueueItems(
  ownerId: string,
  realChatId: string,
  previousChatId: string | null,
  fallbackItems: readonly PersistedComposerQueueItem[] = [],
): { items: PersistedComposerQueueItem[]; changed: boolean; persisted: boolean } {
  const normalizedOwner = ownerId.trim()
  const prevKey = typeof previousChatId === "string" ? previousChatId.trim() || null : null
  if (!normalizedOwner) {
    const adopted = adoptUnboundComposerQueueItems([...fallbackItems], realChatId, prevKey)
    return { ...adopted, persisted: false }
  }
  const { available, items: stored } = readStoredQueueAvailability(normalizedOwner)
  const combined = available ? [...stored] : [...fallbackItems]
  if (available) {
    const seenIds = new Set(stored.map((entry) => entry.id))
    // Include any in-memory items for this exact unbound chat that could not be
    // persisted earlier, without resurrecting items removed by another tab.
    for (const entry of fallbackItems) {
      const entryKey = typeof entry.chatId === "string" ? entry.chatId.trim() || null : null
      if (entryKey === prevKey && !seenIds.has(entry.id)) {
        combined.push(entry)
        seenIds.add(entry.id)
      }
    }
  }
  const adopted = adoptUnboundComposerQueueItems(combined, realChatId, prevKey)
  if (!adopted.changed) {
    return { items: combined, changed: false, persisted: available }
  }
  const persisted = writePersistedComposerQueue(normalizedOwner, adopted.items)
  return { items: adopted.items, changed: true, persisted }
}

export function removePersistedComposerQueueItem(
  ownerId: string,
  itemId: string,
  fallbackItems: readonly PersistedComposerQueueItem[] = [],
): { items: PersistedComposerQueueItem[]; persisted: boolean } {
  const normalizedOwner = ownerId.trim()
  if (!normalizedOwner) {
    return { items: fallbackItems.filter((entry) => entry.id !== itemId), persisted: false }
  }
  const { available, items: stored } = readStoredQueueAvailability(normalizedOwner)
  const base = available ? stored : fallbackItems
  const next = base.filter((entry) => entry.id !== itemId)
  const persisted = writePersistedComposerQueue(normalizedOwner, next)
  return {
    items: persisted ? next : fallbackItems.filter((entry) => entry.id !== itemId),
    persisted,
  }
}

export function pausePersistedComposerQueueItem(
  ownerId: string,
  itemId: string,
  fallbackItems: readonly PersistedComposerQueueItem[] = [],
): { items: PersistedComposerQueueItem[]; persisted: boolean } {
  const normalizedOwner = ownerId.trim()
  const markPaused = (list: readonly PersistedComposerQueueItem[]) =>
    list.map((entry) => (entry.id === itemId ? { ...entry, paused: true as const } : entry))
  if (!normalizedOwner) {
    return { items: markPaused(fallbackItems), persisted: false }
  }
  const { available, items: stored } = readStoredQueueAvailability(normalizedOwner)
  const hasInStored = available && stored.some((entry) => entry.id === itemId)
  const next = markPaused(hasInStored ? stored : fallbackItems)
  const persisted = writePersistedComposerQueue(normalizedOwner, next)
  return { items: persisted ? next : markPaused(fallbackItems), persisted }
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
}): PersistedComposerQueueItem {
  const documentEditTarget = sanitizeDocumentEditTarget(input.documentEditTarget)
  return {
    id: input.id,
    ownerId: input.ownerId.trim(),
    chatId: typeof input.chatId === "string" && input.chatId.trim() ? input.chatId : null,
    msg: input.msg.slice(0, MAX_MESSAGE_CHARS),
    files: serializeComposerQueueFiles(input.files),
    idempotencyKey: input.idempotencyKey,
    createdAt: input.createdAt || new Date().toISOString(),
    ...(input.paused === true ? { paused: true as const } : {}),
    ...(documentEditTarget ? { documentEditTarget } : {}),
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
  const id = value.id.trim().slice(0, 160)
  const idempotencyKey = value.idempotencyKey.trim().slice(0, 200)
  if (!id || !idempotencyKey) return null
  return createPersistedComposerQueueItem({
    id,
    ownerId,
    chatId: value.chatId,
    msg: value.msg,
    files: value.files,
    idempotencyKey,
    createdAt: value.createdAt.slice(0, 64),
    ...(value.paused === true ? { paused: true as const } : {}),
    ...(value.documentEditTarget ? { documentEditTarget: value.documentEditTarget } : {}),
  })
}

export function readPersistedComposerQueue(ownerId: string): PersistedComposerQueueItem[] {
  if (typeof window === "undefined") return []
  const key = storageKey(ownerId)
  if (!key) return []
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) || "[]")
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => sanitizePersistedQueueItem(item, ownerId.trim()))
      .filter((item): item is PersistedComposerQueueItem => Boolean(item))
      .slice(-MAX_QUEUE_ITEMS)
  } catch {
    return []
  }
}

export function writePersistedComposerQueue(
  ownerId: string,
  items: PersistedComposerQueueItem[],
): boolean {
  if (typeof window === "undefined") return false
  const normalizedOwner = ownerId.trim()
  const key = storageKey(normalizedOwner)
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
