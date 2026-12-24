import type { EditorDraft } from "./editor-files"
import { MAX_PINS, type Pin, type Pins } from "./editor-pins"

type BufferState = Readonly<{ path: string; original: string; text: string; revision: string | null; reviewRequired?: boolean }>
export type ReplaceWorkspace = Readonly<{
  scope: string
  tabs: readonly Pin[]
  active?: BufferState
  recover?: (path: string) => EditorDraft | null
}>
export type ReplacementFile = Readonly<{
  path: string; revision: string; original: string; before: string; after: string; count: number
}>
export type ReplacementBatch = Readonly<{ scope: string; matches: number; files: readonly ReplacementFile[] }>

export function checkPinLimit({ tabs, active }: ReplaceWorkspace, targets: Iterable<string>) {
  const paths = new Set(tabs.map(row => row.path))
  if (active && (active.text !== active.original || active.reviewRequired)) {
    if (!active.revision) throw Error("stale")
    paths.add(active.path)
  }
  for (const path of targets) paths.add(path)
  if (paths.size > MAX_PINS) throw Error("capacity")
  return paths
}

function live({ tabs, active }: ReplaceWorkspace, path: string): BufferState | undefined {
  if (active?.path === path) return active
  const held = tabs.find(p => p.path === path)?.held
  if (held) return { path, original: held.original, text: held.draft, revision: held.revision, reviewRequired: held.reviewRequired }
}

// A tab may have a recovery record without a visible draft. Require the
// user to open it first. Never silently overwrite it with a search result.
function verify(workspace: ReplaceWorkspace, file: ReplacementFile, undo: boolean) {
  const { path, original, revision } = file
  const value = undo ? file.after : file.before
  const current = live(workspace, path)
  if (current?.reviewRequired) throw Error("recover")
  if (current ? current.revision !== revision || current.original !== original || current.text !== value
    : value !== original) throw Error("stale")
  const hidden = workspace.recover?.(path)
  if (hidden && (hidden.reviewRequired || hidden.revision !== revision || hidden.original !== original || hidden.draft !== value)) throw Error("recover")
}

export function batchReady(workspace: ReplaceWorkspace, batch: ReplacementBatch) {
  if (workspace.scope !== batch.scope || !batch.files.length) return false
  for (const { path, original, after, revision } of batch.files) {
    if (!workspace.tabs.some(tab => tab.path === path)) return false
    const current = live(workspace, path)
    if (current?.reviewRequired) return false
    if (current ? current.original !== original || current.revision !== revision || current.text !== after
      : after !== original) return false
  }
  return true
}

// Prepare the entire transition first. This pure step never writes storage,
// requests a server mutation or mutates a pinned draft.
export function applyBatch(workspace: ReplaceWorkspace, batch: ReplacementBatch, undo = false, time = Date.now()) {
  const { scope, tabs, active } = workspace
  if (!scope || scope !== batch.scope || (undo && !batchReady(workspace, batch))) throw Error("stale")
  const targets = new Map(batch.files.map(file => [file.path, file]))
  if (!targets.size || targets.size !== batch.files.length) throw Error("invalid")
  const paths = checkPinLimit(workspace, targets.keys())
  const persist = new Map<string, EditorDraft | null>()
  let activeText: string | undefined
  const pins: Pins = {
    scope, rows: [...paths].map(path => {
      const file = targets.get(path)
      if (!file) return tabs.find(row => row.path === path) ?? { path }
      verify(workspace, file, undo)
      const draft = undo ? file.before : file.after
      const held = draft === file.original ? null : { original: file.original, revision: file.revision, draft, savedAt: time }
      persist.set(path, held)
      if (path === active?.path) activeText = draft
      return path === active?.path || !held ? { path } : { path, held }
    }),
  }
  return { pins, activeText, persist }
}
