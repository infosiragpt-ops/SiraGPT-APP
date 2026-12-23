import { checkText, requireValue, type Changes, type Design, type TextBlock, type WordLayout, type WordContents, type WordContentsState } from "./model"
import { designReview, effectiveText, type Review } from "./history"

export const LINE_HEIGHTS = [240, 276, 360, 480] as const
export const AFTER_POINTS = [0, 6, 8, 12, 18, 24] as const
export const ALIGNMENTS = ["left", "center", "right", "both"] as const
export const LEVELS = [0, 1, 2, 3, 4, 5, 6] as const
export const MAX_LAYOUTS = 1000

const allowed: { [K in keyof Required<WordLayout>]: readonly unknown[] } = {
  line: LINE_HEIGHTS, after: AFTER_POINTS, align: ALIGNMENTS, level: LEVELS,
  pageBreak: [true, false], keepNext: [true, false],
}

/** Only closed sets of values may reach the XML writer. Never write a
 * style identifier from a UI event or a patch supplied by a caller. */
export function validateLayout(block: TextBlock | undefined, layout: WordLayout) {
  requireValue(block?.kind === "paragraph" && block.wordParagraph?.editable && !block.cell &&
    !block.protectedText && !block.tracking && !block.revision, "protected")
  const entries = Object.entries(layout)
  requireValue(entries.length > 0, "invalidValue")
  for (const [key, value] of entries) {
    requireValue(Object.hasOwn(allowed, key) && allowed[key as keyof WordLayout].includes(value), "invalidValue")
  }
}

export function changeWordLayout(state: Review, blocks: readonly TextBlock[], index: number, patch: WordLayout | null) {
  requireValue(Number.isInteger(index) && !state.design.wordReview?.has(index), "protected")
  const wordLayout = new Map(state.design.wordLayout)
  const current = wordLayout.get(index)
  const next = patch && Object.fromEntries(Object.entries({ ...current, ...patch }).filter(([, v]) => v !== undefined))
  if (next && Object.keys(next).length) {
    validateLayout(blocks[index], next)
    if (current && Object.entries(next).every(([key, value]) => current[key as keyof WordLayout] === value)
      && Object.keys(current).length === Object.keys(next).length) return state
    wordLayout.set(index, next)
    requireValue(wordLayout.size <= MAX_LAYOUTS, "limit")
  } else if (!wordLayout.delete(index)) return state
  return designReview(state, { ...state.design, wordLayout })
}

export type Section = Readonly<{ index: number; level: number; text: string; skipped: boolean }>

/** Heading jumps keep source indices even with duplicate titles, hidden
 * fields and newlines. A section starts at the first line of the block. */
export function wordOutline(blocks: readonly TextBlock[], review: Review) {
  const sections: Section[] = []
  let previous = 0
  for (const [index, block] of blocks.entries()) {
    const level = review.design.wordLayout?.get(index)?.level ?? block.wordParagraph?.level
    if (!level) continue
    const text = effectiveText(block, index, review).split("\n", 1)[0].trim()
    sections.push({ index, level, text, skipped: level > previous + 1 })
    previous = level
  }
  return sections
}

export type IndexLine = { index: number; text: string; level: number }

export function validateContents(spec: WordContents, lines: readonly Omit<IndexLine, "index">[]) {
  requireValue(spec && typeof spec.title === "string" && !!spec.title.trim() &&
    spec.title === spec.title.trim() && !/[\r\n\t]/.test(spec.title) &&
    Number.isInteger(spec.depth) && spec.depth >= 1 && spec.depth <= 6, "invalidValue")
  checkText(spec.title, 80)
  requireValue(lines.length, "noContent")
  requireValue(lines.length <= 500, "limit")
  for (const row of lines) {
    requireValue(row.text.trim() && row.level >= 1 && row.level <= spec.depth, "invalidValue")
    checkText(row.text, 500)
  }
}

export function contentsLines(spec: WordContents, blocks: readonly TextBlock[], changes: Changes,
  layouts: Design["wordLayout"], decisions: Design["wordReview"]) {
  const lines: IndexLine[] = []
  for (const [index, block] of blocks.entries()) {
    const level = layouts?.get(index)?.level ?? block.wordParagraph?.level
    if (!level || level > spec.depth) continue
    requireValue(!block.tracking && !decisions?.has(index) &&
      ((block.wordParagraph?.editable && !block.protectedText) || block.wordParagraph?.annotatedLabel), "protected")
    const text = (changes.get(index) ?? block.text).split("\n", 1)[0].trim()
    if (text) lines.push({ index, text, level })
  }
  validateContents(spec, lines)
  return lines
}

export function changeWordContents(review: Review, blocks: readonly TextBlock[], source: WordContentsState, spec: WordContents | null) {
  requireValue(source, "protected")
  if (spec) contentsLines(spec, blocks, review.value, review.design.wordLayout, review.design.wordReview)
  const same = (a: WordContents | null, b: WordContents | null) => a?.depth === b?.depth && a?.title === b?.title
  const before = review.design.wordContents === undefined ? source.current : review.design.wordContents
  if (same(before, spec)) return review
  const design = { ...review.design }
  if (same(source.current, spec)) delete design.wordContents
  else design.wordContents = spec ? { ...spec } : null
  return designReview(review, design)
}
