import type { CodexEditorFile } from "@/lib/codex/api/types"
import { containsSensitiveText } from "../chat/excerpt-safety"
import { EDITOR_MAX_BYTES } from "./editor-merge"
import { isEditorPath } from "./file-tree"

const DRAFT_PREFIX = "siragpt:editor-draft:v2:"
export const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000
const REVISION_RE = /^[a-f0-9]{64}$/
export type EditorDraft = {
  original: string
  draft: string
  revision: string
  savedAt: number
  // The remote may have changed even when local edits returned to the old baseline.
  reviewRequired?: true
}

function draftPrefix(userId: string | undefined, projectId: string | null, chatId: string) {
  if (!userId || !projectId || !chatId) return null
  // The earlier local format had no chat owner. Never infer it from
  // a matching path, or delete an unowned entry during cleanup.
  try { return DRAFT_PREFIX + [userId, chatId, projectId].map(encodeURIComponent).join(":") + ":" }
  catch { return null }
}

export function draftKey(userId: string | undefined, projectId: string | null, path: string, chatId: string): string | null {
  const prefix = draftPrefix(userId, projectId, chatId)
  if (!prefix || !isEditorPath(path)) return null
  try { return prefix + encodeURIComponent(path) }
  catch { return null }
}

// Absence of a snapshot and a failed read are different states. In particular
// a failed getItem must never allow a bulk edit to replace an unseen draft.
export class DraftReadUnavailable extends Error {
  constructor() { super("recover") }
}

export function draftPaths(userId: string, projectId: string, chatId: string,
  options: { matches?: (path: string) => boolean; first?: boolean } = {}): string[] {
  const prefix = draftPrefix(userId, projectId, chatId)
  if (!prefix) return []
  const paths: string[] = []
  try {
    const store = window.sessionStorage
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i)
      if (!key?.startsWith(prefix)) continue
      let path: string
      try { path = decodeURIComponent(key.slice(prefix.length)) } catch { continue }
      if (draftKey(userId, projectId, path, chatId) !== key || (options.matches && !options.matches(path))) continue
      paths.push(path)
      if (options.first) break
    }
  } catch { throw new DraftReadUnavailable() }
  return paths
}

export function safeDraftText(text: string): boolean {
  return new TextEncoder().encode(text).byteLength <= EDITOR_MAX_BYTES &&
    !containsSensitiveText(text)
}

export function removeDraft(key: string | null) {
  if (!key) return
  try { window.sessionStorage.removeItem(key) } catch { /* storage can be unavailable */ }
}

export function storeDraft(key: string | null, snapshot: EditorDraft): boolean {
  if (!key) return false
  if (!REVISION_RE.test(snapshot.revision) || !safeDraftText(snapshot.original) || !safeDraftText(snapshot.draft)) {
    removeDraft(key)
    return false
  }
  // Never resurrect an older version after storage stops accepting writes.
  try {
    const json = JSON.stringify(snapshot)
    if (json.length <= EDITOR_MAX_BYTES * 4) {
      window.sessionStorage.setItem(key, json)
      return true
    }
  } catch { /* the active view may retain a volatile draft */ }
  removeDraft(key)
  return false
}

export function readDraft(key: string | null): EditorDraft | null {
  if (!key) return null
  let raw: string | null
  try { raw = window.sessionStorage.getItem(key) }
  catch { throw new DraftReadUnavailable() }
  if (raw === null) return null
  try {
    if (raw.length > EDITOR_MAX_BYTES * 4) { removeDraft(key); return null }
    const snapshot = JSON.parse(raw) as EditorDraft
    if (typeof snapshot.original !== "string" || typeof snapshot.draft !== "string" ||
      typeof snapshot.revision !== "string" || !REVISION_RE.test(snapshot.revision) ||
      !Number.isSafeInteger(snapshot.savedAt) || Date.now() - snapshot.savedAt > DRAFT_MAX_AGE_MS ||
      snapshot.savedAt > Date.now() + 60_000 ||
      (snapshot.reviewRequired !== undefined && snapshot.reviewRequired !== true) ||
      (snapshot.original === snapshot.draft && !snapshot.reviewRequired) ||
      !safeDraftText(snapshot.original) || !safeDraftText(snapshot.draft)) {
      removeDraft(key)
      return null
    }
    return snapshot
  } catch { removeDraft(key); return null }
}

export function recoveryMessage(snapshot: EditorDraft, remoteRevision: CodexEditorFile["revision"]) {
  return snapshot.revision !== remoteRevision
    ? "Recuperé tu borrador. El archivo cambió en el proyecto. Revisa los cambios antes de guardar."
    : "Recuperé el borrador que tenías sin guardar en esta pestaña."
}

export function editorReadOnly(body: CodexEditorFile, path: string): boolean {
  return body?.path !== path || typeof body.content !== "string" ||
    body.sizeBytes !== new TextEncoder().encode(body.content).byteLength ||
    body.ok !== true || body.truncated !== false || body.readOnly !== false ||
    typeof body.revision !== "string" || !REVISION_RE.test(body.revision) ||
    !Number.isSafeInteger(body.sizeBytes) || body.sizeBytes < 0 || body.sizeBytes > EDITOR_MAX_BYTES
}
