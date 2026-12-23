import { alignedEdits } from "./model"

type TextPart = { text: string; kind?: string }
export type TextDifference<T extends TextPart> = {
  kind: "updated" | "added" | "removed"
  before?: T
  after?: T
}

/** Order matters. Equal passages can occur twice, so keep the actual
 * positions on both sides instead of matching the first text occurrence. */
export function alignText<T extends TextPart>(
  { before: a, after: b }: { before: readonly T[]; after: readonly T[] },
  result: { differences: TextDifference<T>[]; approximate: boolean },
  budget: { left: number },
) {
  const equal = (i: number, j: number) => a[i].kind === b[j].kind && a[i].text === b[j].text
  let i = 0, j = 0, endA = a.length, endB = b.length
  while (i < endA && j < endB && equal(i, j)) { i++; j++ }
  while (i < endA && j < endB && equal(endA - 1, endB - 1)) { endA--; endB-- }
  const changes = (stopA: number, stopB: number) => {
    while (i < stopA && j < stopB) {
      if (!equal(i, j)) result.differences.push({ kind: "updated", before: a[i], after: b[j] })
      i++; j++
    }
    while (i < stopA) result.differences.push({ kind: "removed", before: a[i++] })
    while (j < stopB) result.differences.push({ kind: "added", after: b[j++] })
  }
  if (i === endA || j === endB || (endA - i === 1 && endB - j === 1)) return changes(endA, endB)
  const left = i, top = j
  const stride = endB - top + 1
  const size = (endA - left + 1) * stride
  if (size > budget.left) {
    // Large rewrites must not allocate an unbounded quadratic table. Respect
    // monotone, unique anchors, mark the resulting pairing as approximate.
    result.approximate = true
    const index = (rows: readonly T[], start: number, end: number) => {
      const seen = new Map<string, number>()
      for (let n = start; n < end; n++) seen.set(rows[n].text, seen.has(rows[n].text) ? -1 : n)
      return seen
    }
    const old = index(a, i, endA), next = index(b, j, endB)
    for (const [key, x] of old) {
      const y = next.get(key)
      if (x >= i && y !== undefined && y >= j && equal(x, y)) {
        changes(x, y)
        i++; j++
      }
    }
    return changes(endA, endB)
  }
  budget.left -= size
  const lengths = new Uint16Array(size)
  const at = (x: number, y: number) => (x - left) * stride + (y - top)
  for (let x = endA - 1; x >= left; x--) {
    for (let y = endB - 1; y >= top; y--) {
      const pos = at(x, y)
      lengths[pos] = equal(x, y) ? 1 + lengths[pos + stride + 1]
        : Math.max(lengths[pos + stride], lengths[pos + 1])
    }
  }
  let x = i, y = j
  while (x < endA && y < endB) {
    if (equal(x, y)) {
      changes(x, y)
      i = ++x
      j = ++y
    } else if (lengths[at(x + 1, y)] >= lengths[at(x, y + 1)]) x++
    else y++
  }
  changes(endA, endB)
}

export type Fragment = { changed: boolean; text: string }

/** Highlight whole code points, using the same bounded word alignment as the editor. */
export function markDifference(change: TextDifference<TextPart>) {
  const old = change.before?.text ?? "", next = change.after?.text ?? ""
  const before: Fragment[] = [], after: Fragment[] = []
  const add = (rows: Fragment[], text: string, changed: boolean) => {
    if (text) rows.push({ text, changed })
  }
  let cursor = 0
  for (const edit of alignedEdits(old, next)) {
    const common = old.slice(cursor, edit.start)
    add(before, common, false)
    add(after, common, false)
    add(before, old.slice(edit.start, edit.end), true)
    add(after, edit.insert, true)
    cursor = edit.end
  }
  add(before, old.slice(cursor), false)
  add(after, old.slice(cursor), false)
  return { before, after }
}
