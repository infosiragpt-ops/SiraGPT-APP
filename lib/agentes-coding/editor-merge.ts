import { EDITOR_MAX_LINES, uniqueIndexes } from "./editor-lines"

/**
 * Make a local three-way suggestion, never an instruction to write a file.
 * Lines include their terminator. Repeated lines aren't stable boundaries
 * (blank lines and closing braces are common), so we keep those inside the
 * surrounding edit. Reordered anchors and overlapping edits need review.
 * Each pass is linear and bounded, including for minified/generated code.
 */
type Change = { start: number; end: number; replacement: string }

export const EDITOR_MAX_BYTES = 500 * 1024
const byteLength = (text: string) => new TextEncoder().encode(text).byteLength

function linesOf(text: string): string[] | null {
  const result: string[] = []
  for (const line of text.matchAll(/[^\r\n]+(?:\r\n?|\n)?|\r\n?|\n/g)) {
    if (result.length === EDITOR_MAX_LINES) return null
    result.push(line[0])
  }
  return result
}

function changedRanges(base: string[], positions: Map<string, number>, next: string[]): Change[] | null {
  const matches = uniqueIndexes(next)
  const edits: Change[] = []
  let from = 0
  let to = 0
  for (let i = 0; i <= base.length; i++) {
    const end = i === base.length
    if (!end && positions.get(base[i]) !== i) continue
    const matched = end ? next.length : matches.get(base[i])
    if (matched === undefined || matched < 0) continue
    if (matched < to) return null
    if (i > from || matched > to) {
      const replacement = next.slice(to, matched).join("")
      if (replacement !== base.slice(from, i).join("")) edits.push({ start: from, end: i, replacement })
    }
    from = i + 1
    to = matched + 1
  }
  return edits
}

/** Half-open line offsets within the common base. An empty span is an insertion. */
export type EditorConflict = {
  start: number
  end: number
  base: string
  draft: string
  project: string
}

export type EditorMergePlan = {
  // One more segment than conflicts. These are all the agreed changes
  // and unmodified lines in order, ready to interleave with the answers.
  segments: string[]
  conflicts: EditorConflict[]
  lineEnding: string
}

function applyRange(base: string[], start: number, end: number, changes: Change[]) {
  const text: string[] = []
  let cursor = start
  for (const change of changes) {
    text.push(base.slice(cursor, change.start).join(""), change.replacement)
    cursor = change.end
  }
  text.push(base.slice(cursor, end).join(""))
  return text.join("")
}

/** Return null for ambiguous reordering or a file beyond the editor bounds. */
export function planEditorMerge(baseText: string, localText: string, projectText: string): EditorMergePlan | null {
  if ([baseText, localText, projectText].some(value => byteLength(value) > EDITOR_MAX_BYTES)) return null
  const lineEnding = [baseText, projectText, localText].map(value => value.match(/\r\n?|\n/)?.[0]).find(Boolean) ?? "\n"
  const single = (text: string) => ({ segments: [text], conflicts: [], lineEnding })
  if (projectText === localText || projectText === baseText) return single(localText)
  if (baseText === localText) return single(projectText)
  const base = linesOf(baseText)
  const local = linesOf(localText)
  const project = linesOf(projectText)
  if (!base || !local || !project) return null
  const positions = uniqueIndexes(base)
  const left = changedRanges(base, positions, local)
  const right = changedRanges(base, positions, project)
  if (!left || !right) return null

  // Merge the ordered edit streams in one pass. A change on one side can
  // cover several edits on the other. Resolve that entire span together,
  // retaining the untouched lines between edits on each side.
  let l = 0
  let r = 0
  let cursor = 0
  const conflicts: EditorConflict[] = []
  const segments: string[] = []
  let agreed: string[] = []
  while (l < left.length || r < right.length) {
    const start = Math.min(left[l]?.start ?? Infinity, right[r]?.start ?? Infinity)
    let end = start
    let insertionAtEnd = false
    const localEdits: Change[] = []
    const projectEdits: Change[] = []
    while (l < left.length || r < right.length) {
      const useDraft = r >= right.length || (l < left.length && left[l].start <= right[r].start)
      const next = useDraft ? left[l] : right[r]
      // An insertion at a changed boundary is ambiguous. Adjacent
      // replacements of different lines have a stable order.
      if (next.start > end || (next.start === end && end > start && !insertionAtEnd && next.end > next.start)) break
      if (useDraft) localEdits.push(left[l++])
      else projectEdits.push(right[r++])
      if (next.end > end) insertionAtEnd = false
      else if (next.start === end && next.end === end) insertionAtEnd = true
      end = Math.max(end, next.end)
    }
    agreed.push(base.slice(cursor, start).join(""))
    const draft = applyRange(base, start, end, localEdits)
    const remote = applyRange(base, start, end, projectEdits)
    if (!localEdits.length || !projectEdits.length || draft === remote) {
      agreed.push(localEdits.length ? draft : remote)
    } else {
      if (conflicts.length >= 256) return null
      segments.push(agreed.join(""))
      agreed = []
      conflicts.push({ start, end, base: base.slice(start, end).join(""), draft, project: remote })
    }
    cursor = end
  }
  agreed.push(base.slice(cursor).join(""))
  segments.push(agreed.join(""))
  return { conflicts, segments, lineEnding }
}

/** An explicit empty choice deletes a block. An unanswered block stops the merge. */
export function resolveEditorMerge(plan: EditorMergePlan, answers: readonly (string | undefined)[]): string | null {
  if (answers.length !== plan.conflicts.length || plan.segments.length !== answers.length + 1) return null
  const output = [plan.segments[0]]
  let bytes = byteLength(output[0])
  for (let i = 0; i < answers.length; i++) {
    const answer = answers[i]
    if (typeof answer !== "string") return null
    const next = plan.segments[i + 1]
    bytes += byteLength(answer) + byteLength(next)
    if (bytes > EDITOR_MAX_BYTES) return null
    output.push(answer, next)
  }
  return bytes <= EDITOR_MAX_BYTES ? output.join("") : null
}

/** Preserve the existing contract for callers requesting only automatic merges. */
export function proposeEditorMerge(baseText: string, localText: string, projectText: string): string | null {
  const plan = planEditorMerge(baseText, localText, projectText)
  return plan ? resolveEditorMerge(plan, []) : null
}
