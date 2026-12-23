import type { EditorDraft } from "./editor-files"
import { EDITOR_MAX_BYTES } from "./editor-merge"
import { isEditorPath } from "./file-tree"

export const MAX_PINS = 8
export type Pin = Readonly<{ path: string; held?: EditorDraft }>
export type Pins = Readonly<{ scope: string; rows: readonly Pin[] }>

// Only the active editor owns a live buffer. A pin stores no copy of a
// clean file. On every switch read the target again from the project
// before restoring any pending draft with its original CAS revision.
export function pinScope(userId?: string, chatId?: string, projectId?: string | null) {
  return userId && chatId && projectId ? JSON.stringify([userId, chatId, projectId]) : null
}

const none: readonly Pin[] = Object.freeze([])
export function visiblePins(pins: Pins | null, scope: string | null) {
  return scope && pins?.scope === scope ? pins.rows : none
}

export function pinFile(pins: Pins | null, scope: string, path: string): Pins {
  const rows = visiblePins(pins, scope)
  if (!scope || !isEditorPath(path)) throw new Error("invalid_path")
  if (rows.some(r => r.path === path)) return pins!
  if (rows.length >= MAX_PINS) throw new Error("pin_limit")
  return { scope, rows: [...rows, { path }] }
}

export function unpinFile(pins: Pins | null, scope: string, path: string): Pins | null {
  if (!pins || pins.scope !== scope) return pins
  const rows = pins.rows.filter(r => r.path !== path)
  return rows.length ? { scope, rows } : null
}

type Move = {
  from: string
  to: string
  revision: string | null
  original: string
  draft: string
  reviewRequired?: boolean
}

export function switchPinned(pins: Pins | null, scope: string | null, move: Move) {
  const { from, to, original, draft, revision } = move
  const rows = visiblePins(pins, scope)
  if (!scope || !rows.length) return { pins: null, restored: undefined }
  if (!isEditorPath(to) || from === to) throw new Error("invalid_path")
  const restored = rows.find(r => r.path === to)?.held
  const outgoing = rows.find(r => r.path === from)
  let held: EditorDraft | undefined
  if (outgoing && (draft !== original || move.reviewRequired)) {
    const bytes = new TextEncoder()
    if (!revision || !/^[a-f0-9]{64}$/.test(revision) || bytes.encode(draft).byteLength > EDITOR_MAX_BYTES ||
      bytes.encode(original).byteLength > EDITOR_MAX_BYTES) throw new Error("pin_unavailable")
    held = { original, draft, revision, savedAt: Date.now() }
    if (move.reviewRequired) held.reviewRequired = true
  }
  return {
    pins: {
      scope, rows: rows.map(r => r.path === to ? { path: to } : r.path === from ? { path: from, held } : r),
    },
    restored,
  }
}

// Show only as much parent context as needed to resolve repeated names.
// No lowercasing/normalizing: these names can identify different files.
export function pinLabels(rows: readonly Pin[]) {
  const paths = rows.map(r => r.path)
  return paths.map((path, index) => {
    const parts = path.split("/")
    for (let start = parts.length - 1; start > 0; start--) {
      const label = parts.slice(start).join("/")
      if (!paths.some((p, i) => i !== index && (p === label || p.endsWith("/" + label)))) return label
    }
    return path
  })
}
