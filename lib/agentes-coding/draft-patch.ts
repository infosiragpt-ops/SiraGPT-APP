import { containsSensitiveText } from "../chat/excerpt-safety"
import { EDITOR_MAX_BYTES } from "./editor-merge"
import { EDITOR_MAX_LINES, uniqueIndexes } from "./editor-lines"
import { MAX_PINS } from "./editor-pins"
import { reviewablePath } from "./file-tree"
import type { ReplaceWorkspace } from "./replace-buffers"

type Source = NonNullable<ReplaceWorkspace["active"]>
export type PatchIssue = "protected" | "limit" | "unverified" | "unsupported"
export type FilePatch = Readonly<{ path: string; revision: string; text: string; added: number; removed: number }>
export type DraftReview = FilePatch | Readonly<{ path: string; issue: PatchIssue }>

export function draftSources(scope: string, workspace?: ReplaceWorkspace): Source[] {
  // Never include a recovered draft, another project, or a tab not in view.
  if (!scope || workspace?.scope !== scope || workspace.tabs.length > MAX_PINS) return []
  const { active, tabs } = workspace
  const files: Source[] = []
  // An unconfirmed write may still have changed the remote file. Keep its
  // review row even when the editor was changed back to its previous text.
  if (active && (active.original !== active.text || active.reviewRequired)) files.push(active)
  const seen = new Set<string>()
  for (const { path, held } of tabs) {
    if (seen.has(path)) return []
    seen.add(path)
    if (!held || path === active?.path || (held.original === held.draft && !held.reviewRequired)) continue
    files.push({ path, revision: held.revision, original: held.original, text: held.draft })
  }
  return files
}

// Git lines are split at LF only. Keep CR, the BOM and a missing final LF
// as content. No conversion of CRLF to LF for the preview or the download.
export function draftLines(text: string) {
  const lines: string[] = []
  for (let start = 0; start < text.length;) {
    if (lines.length === EDITOR_MAX_LINES) return null
    const lf = text.indexOf("\n", start)
    const end = lf < 0 ? text.length : lf + 1
    lines.push(text.slice(start, end))
    start = end
  }
  return lines
}

type Gap = { from: number; to: number; nextFrom: number; nextTo: number }

// Keep in-order unique lines as stable anchors. Compare the ends of each
// gap too. Ambiguous repeated lines and moves stay together as a larger
// change, avoiding a quadratic comparison of generated files.
function gaps(before: string[], after: string[]) {
  const oldIndex = uniqueIndexes(before), newIndex = uniqueIndexes(after)
  const changed: Gap[] = []
  let from = 0, nextFrom = 0
  for (let i = 0; i <= before.length; i++) {
    const last = i === before.length
    if (!last && oldIndex.get(before[i]) !== i) continue
    const j = last ? after.length : newIndex.get(before[i])
    if (j === undefined || j < nextFrom) continue
    let to = i, nextTo = j
    while (from < to && nextFrom < nextTo && before[from] === after[nextFrom]) { from++; nextFrom++ }
    while (from < to && nextFrom < nextTo && before[to - 1] === after[nextTo - 1]) { to--; nextTo-- }
    if (from !== to || nextFrom !== nextTo) changed.push({ from, to, nextFrom, nextTo })
    from = i + 1
    nextFrom = j + 1
  }
  return changed
}

function range(start: number, length: number) {
  return (length ? start + 1 : start) + "," + length
}

function render(path: string, revision: string, before: string[], after: string[]): FilePatch {
  const left = JSON.stringify("a/" + path)
  const right = JSON.stringify("b/" + path)
  const output = ["diff --git " + left + " " + right + "\n--- " + left + "\n+++ " + right + "\n"]
  const changes = gaps(before, after)
  let added = 0, removed = 0
  function append(prefix: string, lines: string[], from: number, end: number) {
    for (let i = from; i < end; i++) {
      output.push(prefix + lines[i])
      if (!lines[i].endsWith("\n")) output.push("\n\\ No newline at end of file\n")
    }
  }
  const context = 3
  for (let n = 0; n < changes.length;) {
    const first = changes[n]
    let last = n
    while (last + 1 < changes.length && changes[last + 1].from - changes[last].to <= context * 2) last++
    const end = changes[last]
    const leading = Math.min(first.from, context), trailing = Math.min(before.length - end.to, context)
    let cursor = first.from - leading
    const next = first.nextFrom - leading
    output.push("@@ -" + range(cursor, end.to + trailing - cursor) + " +" +
      range(next, end.nextTo + trailing - next) + " @@\n")
    for (; n <= last; n++) {
      const gap = changes[n]
      append(" ", before, cursor, gap.from)
      append("-", before, gap.from, gap.to)
      append("+", after, gap.nextFrom, gap.nextTo)
      removed += gap.to - gap.from
      added += gap.nextTo - gap.nextFrom
      cursor = gap.to
    }
    append(" ", before, cursor, cursor + trailing)
  }
  return { path, revision, text: output.join(""), added, removed }
}

const invalid = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u

export function validDraftPath(path: string) {
  return reviewablePath(path) && !invalid.test(path) && !containsSensitiveText(path)
}

export function supportedDraftText(text: string) {
  return !invalid.test(text)
}

// Git treats the manifest as a mail-style preamble. Keep the complete
// original SHA-256 for a later import without embedding user or project IDs.
export const DRAFT_FORMAT = "SiraGPT-Drafts: 1"
export function downloadDrafts(files: readonly FilePatch[]) {
  const manifest = files.map(file => file.revision + " " + JSON.stringify(file.path))
  return [DRAFT_FORMAT, ...manifest, "", ""].join("\n") + files.map(file => file.text).join("")
}

export async function reviewDraft({ path, original, text, revision }: Source): Promise<DraftReview> {
  const block = (issue: PatchIssue) => ({ path, issue })
  if (!validDraftPath(path)) return block("protected")
  if (!revision || !/^[a-f0-9]{64}$/.test(revision) || original === text) return block("unverified")
  if (original.length > EDITOR_MAX_BYTES || text.length > EDITOR_MAX_BYTES) return block("limit")
  const encoder = new TextEncoder()
  const source = encoder.encode(original)
  if (source.length > EDITOR_MAX_BYTES || encoder.encode(text).length > EDITOR_MAX_BYTES) return block("limit")
  if (!supportedDraftText(original) || !supportedDraftText(text)) return block("unsupported")
  if (containsSensitiveText(original) || containsSensitiveText(text)) return block("protected")
  const before = draftLines(original), after = draftLines(text)
  if (!before || !after) return block("limit")
  try {
    const digest = await crypto.subtle.digest("SHA-256", source)
    const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("")
    if (hash !== revision) return block("unverified")
    return render(path, hash, before, after)
  } catch {
    return block("unverified")
  }
}
