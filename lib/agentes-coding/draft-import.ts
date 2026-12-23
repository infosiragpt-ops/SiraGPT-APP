import type { CodexEditorFile } from "@/lib/codex/api/types"
import { DRAFT_FORMAT, draftLines, reviewDraft, validDraftPath, type FilePatch } from "./draft-patch"
import { editorReadOnly } from "./editor-files"
import { EDITOR_MAX_LINES } from "./editor-lines"
import { EDITOR_MAX_BYTES } from "./editor-merge"
import { MAX_PINS } from "./editor-pins"
import { applyBatch, checkPinLimit, type ReplacementBatch, type ReplacementFile, type ReplaceWorkspace } from "./replace-buffers"

export type DraftInput = Readonly<{ path: string; revision: string; text: string }>
export type ImportedDrafts = Readonly<{ batch: ReplacementBatch; patches: readonly FilePatch[] }>
type Reader = (path: string, signal: AbortSignal) => Promise<CodexEditorFile>

const MAX_BYTES = 12 * 1024 * 1024
const missingLF = "\\ No newline at end of file"
const header = /^@@ -(\d{1,5}),(\d{1,5}) \+(\d{1,5}),(\d{1,5}) @@$/

function check(condition: unknown, reason = "invalid"): asserts condition {
  if (!condition) throw new Error(reason)
}

// A manifest can include a separate active editor and all pinned drafts.
// Reading this list never looks up files, touches local drafts or runs Git.
export async function parseDraftDownload(file: Pick<File, "arrayBuffer" | "size" | "name">): Promise<DraftInput[]> {
  check(file.name.toLowerCase().endsWith(".patch") && file.size > 0)
  check(file.size <= MAX_BYTES, "limit")
  let text: string
  try {
    const bytes = await file.arrayBuffer()
    check(bytes.byteLength === file.size)
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch { throw new Error("invalid") }
  const end = text.indexOf("\n\n")
  check(end > 0 && end <= 16 * 1024 && text.endsWith("\n"))
  const [version, ...manifest] = text.slice(0, end).split("\n")
  check(version === DRAFT_FORMAT && manifest.length > 0 && manifest.length <= MAX_PINS + 1)
  let cursor = end + 2
  const paths = new Set<string>()
  return manifest.map((row, index) => {
    const revision = row.slice(0, 64)
    const token = row.slice(65)
    check(/^[a-f0-9]{64}$/.test(revision) && row[64] === " " && token.startsWith('"'))
    let path: unknown
    try { path = JSON.parse(token) } catch { throw new Error("invalid") }
    check(typeof path === "string" && JSON.stringify(path) === token)
    check(validDraftPath(path), "protected")
    check(!paths.has(path))
    paths.add(path)
    const left = JSON.stringify("a/" + path), right = JSON.stringify("b/" + path)
    check(text.startsWith("diff --git " + left + " " + right + "\n--- " + left + "\n+++ " + right + "\n@@ -", cursor))
    const next = text.indexOf("\ndiff --git ", cursor)
    check((next === -1) === (index === manifest.length - 1))
    const start = cursor
    cursor = next < 0 ? text.length : next + 1
    check(cursor - start <= 3 * EDITOR_MAX_BYTES, "limit")
    return { path, revision, text: text.slice(start, cursor) }
  })
}

// Exact offsets only. An identical-looking block elsewhere is not a
// substitute. Canonical reproduction below also checks every output offset,
// hunk size, path, blank line and missing-newline marker.
function applyHunks(input: DraftInput, original: string) {
  const before = draftLines(original)
  check(before, "limit")
  // Bound allocation even when a small patch consists almost entirely of line breaks.
  const lines = input.text.split("\n", 3 * EDITOR_MAX_LINES + 9)
  check(lines.length <= 3 * EDITOR_MAX_LINES + 8, "limit")
  const result: string[] = []
  let cursor = 0
  let i = 3
  while (i < lines.length - 1) {
    const match = header.exec(lines[i++])
    check(match)
    const removed = Number(match[2]), added = Number(match[4])
    const start = Number(match[1]) - (removed ? 1 : 0)
    check(start >= cursor && start + removed <= before.length)
    while (cursor < start) result.push(before[cursor++])
    check(result.length === Number(match[3]) - (added ? 1 : 0))
    const originalLength = result.length
    while (i < lines.length - 1 && !lines[i].startsWith("@@ ")) {
      const line = lines[i++]
      const op = line[0]
      check(op === "-" || op === "+" || op === " ")
      const terminated = lines[i] !== missingLF
      if (!terminated) i++
      const value = line.slice(1) + (terminated ? "\n" : "")
      if (op !== "+") check(before[cursor++] === value)
      if (op !== "-") result.push(value)
    }
    check(cursor === start + removed && result.length === originalLength + added)
  }
  while (cursor < before.length) result.push(before[cursor++])
  check(result.length <= EDITOR_MAX_LINES, "limit")
  return result.join("")
}

export async function prepareDraftImport(
  input: readonly DraftInput[], listed: ReadonlySet<string>, workspace: ReplaceWorkspace,
  read: Reader, signal: AbortSignal,
): Promise<ImportedDrafts> {
  check(input.length && workspace.scope)
  const paths = new Set(input.map(file => file.path))
  check(input.length === paths.size)
  checkPinLimit(workspace, paths)
  // Validate all paths before even reading the first. Never let a patch ask
  // the backend for a file outside the current project's visible tree.
  for (const path of paths) {
    check(validDraftPath(path), "protected")
    check(listed.has(path), "missing")
  }
  const files: ReplacementFile[] = []
  const patches: FilePatch[] = []
  let matches = 0
  for (const entry of input) {
    signal.throwIfAborted()
    const { path, revision } = entry
    const file = await read(path, signal)
    signal.throwIfAborted()
    check(!editorReadOnly(file, path) && file.revision === revision, "stale")
    const original = file.content
    const after = applyHunks(entry, original)
    const checked = await reviewDraft({ path, original, text: after, revision })
    signal.throwIfAborted()
    if ("issue" in checked) throw Error(checked.issue === "unverified" ? "stale" : checked.issue)
    check(checked.text === entry.text)
    const count = checked.added + checked.removed
    files.push({ path, revision, original, before: original, after, count })
    matches += count
    patches.push(checked)
  }
  const batch = { scope: workspace.scope, matches, files }
  // The same pure transition checks live and hidden editors again at confirm.
  applyBatch(workspace, batch)
  return { batch, patches }
}
