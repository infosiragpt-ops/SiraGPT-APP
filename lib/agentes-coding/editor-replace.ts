import type { CodexEditorFile, CodexEditorQuery } from "@/lib/codex/api/types"
import { editorReadOnly, safeDraftText } from "./editor-files"
import { EDITOR_MAX_BYTES } from "./editor-merge"
import { reviewablePath } from "./file-tree"
import { mergeResults, validSearch, type SearchHit } from "./editor-search"
import { applyBatch, checkPinLimit, type ReplacementBatch, type ReplacementFile, type ReplaceWorkspace } from "./replace-buffers"

type Selection = { hits: readonly SearchHit[]; value: string }
type ReadOnly = (path: string, signal: AbortSignal) => Promise<CodexEditorFile>

export function validReplacement(value: string) {
  return typeof value === "string" && validSearch({ query: "a", filter: value, matchCase: false, wholeWord: false }) &&
    safeDraftText(value)
}

export function canReplace({ path, before, after }: SearchHit) {
  return before !== undefined && after !== undefined && reviewablePath(path)
}

export function groupForReplace(hits: readonly SearchHit[], value: string) {
  if (!validReplacement(value) || hits.length > 150) throw Error("invalid")
  const groups = new Map<string, SearchHit[]>()
  for (const hit of hits) {
    if (!canReplace(hit)) throw Error("protected")
    if (hit.match === value) continue
    if (!groups.has(hit.path)) groups.set(hit.path, [])
    groups.get(hit.path)!.push(hit)
  }
  if (!groups.size) throw Error("empty")
  return groups
}

const locationKey = (hit: SearchHit) => hit.row + "/" + hit.column

/** Re-run the literal query on the exact source, including its whole-word
 * boundaries. Translate Monaco UTF-16 positions to the ORIGINAL string,
 * conserving its BOM and each individual newline. Never use regex substitution. */
function replaceText(query: CodexEditorQuery, hits: SearchHit[], text: string, value: string) {
  const { path, revision } = hits[0]
  const results = mergeResults(query, [{ path, draft: text, revision }]).hits
  const verified = new Map(results.map(hit => [locationKey(hit), hit]))
  const rows = [text.startsWith("\uFEFF") ? 1 : 0]
  for (const newline of text.matchAll(/\r\n?|\n/g)) rows.push(newline.index + newline[0].length)
  let last = 0
  const pieces: string[] = []
  for (const hit of hits.sort((a, b) => a.row - b.row || a.column - b.column)) {
    const fresh = verified.get(locationKey(hit))
    if (!fresh || fresh.before === undefined || fresh.match !== hit.match || fresh.before !== hit.before ||
      fresh.after !== hit.after || fresh.row !== hit.row || fresh.column !== hit.column) throw Error("stale")
    const line = rows[hit.row - 1]
    const start = line + hit.column - 1
    if (start < last || text.slice(start, start + hit.match.length) !== hit.match) throw Error("stale")
    pieces.push(text.slice(last, start), value)
    last = start + hit.match.length
  }
  pieces.push(text.slice(last))
  const after = pieces.join("")
  if (new TextEncoder().encode(after).byteLength > EDITOR_MAX_BYTES) throw Error("limit")
  if (!safeDraftText(after)) throw Error("protected")
  return after
}

// Reads only. Cancellation, version drift or an inaccessible file aborts
// the whole group. There is no partial staging and no fallback to an older API.
export async function planReplacement(query: CodexEditorQuery, { hits, value }: Selection,
  workspace: ReplaceWorkspace, read: ReadOnly, signal: AbortSignal): Promise<ReplacementBatch> {
  if (!validSearch(query) || !workspace.scope) throw Error("invalid")
  const groups = groupForReplace(hits, value)
  checkPinLimit(workspace, groups.keys())
  const files: ReplacementFile[] = []
  let matches = 0
  for (const [path, selected] of groups) {
    signal.throwIfAborted()
    let version: CodexEditorFile
    try { version = await read(path, signal) } catch { throw Error("unavailable") }
    signal.throwIfAborted()
    if (editorReadOnly(version, path) || !version.revision) throw Error("stale")
    const { revision, content: original } = version
    const snapshot = selected[0].snapshot
    if (selected.some(hit => hit.revision !== revision || hit.snapshot !== snapshot)) throw Error("stale")
    const before = snapshot ?? original
    if (!safeDraftText(original) || !safeDraftText(before)) throw Error("protected")
    const after = replaceText(query, selected, before, value)
    files.push({ path, revision, original, before, after, count: selected.length })
    matches += selected.length
  }
  const batch = { scope: workspace.scope, files, matches }
  applyBatch(workspace, batch)
  return batch
}
