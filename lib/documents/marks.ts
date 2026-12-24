import { requireValue, type Emphasis, type Mark } from "./model"
import type { LiteralRanges } from "./replacements"

// DOM selection offsets are UTF-16. Never create a split in the middle of a
// surrogate pair. File offsets and selection offsets must agree.
export function boundary(text: string, position: number) {
  return Number.isSafeInteger(position) && position >= 0 && position <= text.length &&
    (position === text.length || !/[\udc00-\udfff]/.test(text[position]))
}

export function validateMarks(text: string, marks: readonly Mark[], word: boolean) {
  requireValue(marks.length > 0 && marks.length <= 96, "limit")
  for (const mark of marks) {
    requireValue(mark.start < mark.end && boundary(text, mark.start) && boundary(text, mark.end), "invalidValue")
    if (word) requireValue(/[^\n]/.test(text.slice(mark.start, mark.end)), "invalidValue")
    requireValue(["bold", "italic", "underline"].includes(mark.style) || word && mark.style === "highlight", "unsupported")
  }
}

export function segments(length: number, marks: readonly Mark[], offset = 0, boundaries: readonly number[] = []) {
  const points = new Set([offset, offset + length])
  for (const at of boundaries) if (at > offset && at < offset + length) points.add(at)
  for (const { start, end } of marks) {
    if (start > offset && start < offset + length) points.add(start)
    if (end > offset && end < offset + length) points.add(end)
  }
  const sorted = [...points].sort((a, b) => a - b)
  return sorted.slice(1).map((end, i) => {
    const start = sorted[i]
    const styles = new Set<Emphasis>()
    for (const mark of marks) if (mark.start <= start && mark.end >= end) styles.add(mark.style)
    return { start: start - offset, end: end - offset, styles }
  })
}

// Only keep spans anchored in an unchanged prefix or suffix. Guessing a new
// index by matching the text would silently style the wrong repeated phrase.
export function rebaseMarks<T extends { start: number; end: number }>(before: string, after: string, marks: readonly T[],
  ranges?: LiteralRanges): readonly T[] {
  if (before === after || !marks.length) return marks
  if (ranges) {
    const { starts, width, delta } = ranges
    // First replacement not completely before this mark. Any intersection
    // is ambiguous for a citation, even if nearby words happen to match.
    return marks.flatMap(mark => {
      let low = 0, high = starts.length
      while (low < high) {
        const middle = (low + high) >>> 1
        if (starts[middle] + width <= mark.start) low = middle + 1
        else high = middle
      }
      if (low < starts.length && starts[low] < mark.end) return []
      const start = mark.start + low * delta, end = mark.end + low * delta
      requireValue(boundary(after, start) && boundary(after, end) &&
        before.slice(mark.start, mark.end) === after.slice(start, end))
      return [{ ...mark, start, end }]
    })
  }
  let prefix = 0
  while (prefix < before.length && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  // Independent scans let us discard ambiguous duplicated matches, e.g.
  // deleting one of two adjacent identical words or prefixing the same text.
  const shorter = Math.min(before.length, after.length)
  while (suffix < shorter &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++
  const safePrefix = Math.min(prefix, shorter - suffix)
  const safeSuffix = Math.min(suffix, shorter - prefix)
  const shift = after.length - before.length
  return marks.flatMap(mark => {
    if (mark.end <= safePrefix) return [mark]
    if (mark.start >= before.length - safeSuffix) return [{ ...mark, start: mark.start + shift, end: mark.end + shift }]
    return []
  })
}
