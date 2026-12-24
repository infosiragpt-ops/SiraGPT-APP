import { alignedEdits, requireValue, type WordAction, type WordDecision, type WordSelections, type TextBlock, type WordSegment } from "./model"

/** One representation drives the on-screen proof and native Word changes.
 * Offsets always refer to this paragraph, never to a global text search. */
export function reviewSegments(before: string, after: string): readonly WordSegment[] {
  let offset = 0
  const parts: WordSegment[] = []
  for (const { start, end, insert } of alignedEdits(before, after)) {
    if (start > offset) parts.push({ kind: "keep", text: before.slice(offset, start) })
    if (end > start) parts.push({ kind: "delete", text: before.slice(start, end) })
    if (insert) parts.push({ kind: "insert", text: insert })
    offset = end
  }
  if (offset < before.length) parts.push({ kind: "keep", text: before.slice(offset) })
  return parts
}

export function revisionText(parts: readonly WordSegment[], choice: "accept" | "reject") {
  return parts.filter(p => p.kind !== (choice === "accept" ? "delete" : "insert")).map(p => p.text).join("")
}

export function verifyRevision(actual: readonly WordSegment[] = [], expected: readonly WordSegment[] = []) {
  requireValue(actual.length === expected.length &&
    actual.every((part, i) => part.text === expected[i].text && part.kind === expected[i].kind), "verify")
}

export function validateWordAction(block: TextBlock, action: WordAction, changed: boolean) {
  requireValue(!!block && block.kind === "paragraph", "unsupported")
  if (typeof action === "object") {
    requireValue(!changed && validGroups(block, action), "unsupported")
  } else if (action === "suggest") {
    requireValue(block.canSuggest && !block.protectedText && changed, "unsupported")
  } else {
    requireValue((action === "accept" || action === "reject") && block.revision?.length && !changed, "unsupported")
  }
}

function validGroups(block: TextBlock, action: WordSelections) {
  const ids = block.revisionIds, parts = block.revision
  return !block.cell && ids && parts && action?.kind === "groups" && action.location === block.location &&
    Array.isArray(action.ids) && ids.length === action.ids.length && Array.isArray(action.choices) &&
    ids.length === action.choices.length && ids.length > 1 && ids.length <= MAX_REVISION_GROUPS &&
    ids.every((id, i) => id === action.ids[i] && [null, "accept", "reject"].includes(action.choices[i])) &&
    action.choices.some(c => c !== null) && Array.isArray(action.parts) && action.parts.length === parts.length &&
    parts.every((p, i) => p.kind === action.parts[i]?.kind && p.text === action.parts[i].text)
}

export function snapshotWordReview(blocks: readonly TextBlock[], actions?: ReadonlyMap<number, WordAction>) {
  const copy = new Map(actions)
  for (const [index, action] of copy) {
    if (typeof action !== "object") continue
    requireValue(blocks[index] && validGroups(blocks[index], action), "unsupported")
    copy.set(index, {
      kind: "groups", location: action.location, ids: [...action.ids], choices: [...action.choices],
      parts: action.parts.map(p => ({ kind: p.kind, text: p.text })),
    })
  }
  return copy
}

export const MAX_REVISION_GROUPS = 50

export function groupDecision(action: WordAction | undefined, group: number) {
  return typeof action === "object" ? action.choices[group] : action === "accept" || action === "reject" ? action : null
}

export function unresolvedGroups(block: TextBlock, action?: WordAction) {
  if (!block.revision || action === "accept" || action === "reject") return []
  return (block.revisionIds ?? [""]).flatMap((_, group) => groupDecision(action, group) ? [] : [group])
}

export function chooseWordGroup(block: TextBlock, action: WordAction | undefined, group: number, decision: WordDecision | null): WordAction | null {
  const ids = block.revisionIds, parts = block.revision
  requireValue(parts && ids && Number.isInteger(group) && group >= 0 && group < ids.length, "unsupported")
  if (typeof action === "object") requireValue(validGroups(block, action), "unsupported")
  const choices = ids.map((_, i) => i === group ? decision : groupDecision(action, i))
  return choices.some(c => c !== null) ? { kind: "groups", ids, parts, location: block.location, choices } : null
}

// The immutable segment stream has one "keep" between any two approved
// groups. Decisions convert runs to ordinary text, leaving undecided markup.
export function remainingSegments(parts: readonly WordSegment[], action: WordSelections) {
  const result: WordSegment[] = []
  let group = -1, gap = true
  for (const { kind, text } of parts) {
    if (kind !== "keep" && gap) group++
    gap = kind === "keep"
    const decision = gap ? null : action.choices[group]
    if (decision && (decision === "accept" ? kind === "delete" : kind === "insert")) continue
    const next = decision ? "keep" : kind
    const previous = result.at(-1)
    if (previous?.kind === next) previous.text += text
    else result.push({ kind: next, text })
  }
  requireValue(group + 1 === action.choices.length, "verify")
  return result
}

export function reviewedText(block: TextBlock, action?: WordAction) {
  if (!block.revision) return block.text
  if (action === "reject") return revisionText(block.revision, "reject")
  return typeof action === "object" ? revisionText(remainingSegments(block.revision, action), "accept") : block.text
}

export function groupContext(parts: readonly WordSegment[], group: number) {
  let at = -1, start = -1, end = parts.length
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].kind === "keep") {
      if (start >= 0) { end = i; break }
    } else if ((i === 0 || parts[i - 1].kind === "keep") && ++at === group) start = i
  }
  requireValue(start >= 0, "unsupported")
  // Slice only the surrounding context. The change itself remains complete.
  const left = Array.from(parts[start - 1]?.text ?? ""), right = Array.from(parts[end]?.text ?? "")
  return {
    before: left.slice(-48).join(""), after: right.slice(0, 48).join(""),
    removed: parts.slice(start, end).find(p => p.kind === "delete")?.text,
    added: parts.slice(start, end).find(p => p.kind === "insert")?.text,
  }
}
