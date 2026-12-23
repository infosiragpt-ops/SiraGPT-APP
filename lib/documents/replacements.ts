import { MAX_CHARS, MAX_CELL_CHARS, checkText, requireValue, type Changes, type RunReplacement, type TextBlock } from "./model"

export const MAX_REVIEW_MATCHES = 1_000

type Candidate = Readonly<{ index: number; block: TextBlock; text: string }>
export type Occurrence = Candidate & Readonly<{ ordinal: number; start: number; end: number }>
export type ReplacementPlan = Readonly<{
  query: string
  replacement: string
  matches: readonly Occurrence[]
}>

// A map's exact locations are valid only for that particular operation.
// Do not attach the document, a search term, or past selections to undo
// entries. A copied map (including ordinary typing) has no such authority.
type Origin = Readonly<{
  block: TextBlock
  before: string
  after: string
  query: string
  replacement: string
  offsets?: readonly number[]
}>
const origins = new WeakMap<Changes, Map<number, Origin>>()

export type LiteralRanges = RunReplacement & Readonly<{
  width: number
  delta: number
}>

/** Recover the reviewed offsets only for an unchanged, matching batch.
 * Bulk offsets are computed lazily for paragraphs with anchors. */
export function replacementRanges(edits: Changes, index: number, block: TextBlock,
  before: string, after: string): LiteralRanges | undefined {
  const origin = origins.get(edits)?.get(index)
  if (!origin) return
  requireValue(origin.block === block && before === origin.before && after === origin.after)
  const { query, replacement, offsets } = origin
  if (offsets) return { starts: offsets, query, replacement, width: query.length, delta: replacement.length - query.length }
  const starts: number[] = []
  for (let i = before.indexOf(query); i >= 0; i = before.indexOf(query, i + query.length)) starts.push(i)
  return { starts, query, replacement, width: query.length, delta: replacement.length - query.length }
}

function record(edits: Map<number, string>, item: Candidate, after: string, query: string, replacement: string,
  offsets?: readonly number[]) {
  edits.set(item.index, after)
  const batch = origins.get(edits) ?? new Map<number, Origin>()
  batch.set(item.index, { block: item.block, before: item.text, after, query, replacement, offsets })
  origins.set(edits, batch)
}

function editable(block: TextBlock) {
  return !block.protectedText && !block.choice && !["number", "formula", "boolean"].includes(block.kind)
}

function* candidates(blocks: readonly TextBlock[], changed: Changes, scope: Iterable<number>, query: string, replacement: string) {
  if (!query || query === replacement) return
  checkText(query)
  checkText(replacement)
  for (const index of new Set(scope)) {
    const block = blocks[index]
    requireValue(Number.isInteger(index) && block)
    if (!editable(block)) continue
    const text = changed.get(index) ?? block.text
    if (text.includes(query)) yield { index, block, text }
  }
}

function nextSize(item: Candidate, count: number, delta: number, prior: number) {
  const size = item.text.length + count * delta
  requireValue(size >= 0 && prior + size <= MAX_CHARS && (!item.block.cell || size <= MAX_CELL_CHARS), "limit")
  return prior + size
}

export function replaceOccurrence(block: TextBlock, index: number, text: string, start: number,
  query: string, replacement: string) {
  requireValue(editable(block), "protected")
  requireValue(query && replacement !== query && Number.isSafeInteger(start) && start >= 0 && text.startsWith(query, start))
  checkText(query)
  checkText(replacement)
  const item = { block, index, text }
  nextSize(item, 1, replacement.length - query.length, 0)
  const edits = new Map<number, string>()
  const after = text.slice(0, start) + replacement + text.slice(start + query.length)
  record(edits, item, after, query, replacement, [start])
  return edits
}

// The bulk action shares the eligibility and output limits of manual review,
// without allocating a match object for each character of a large text.
export function replaceMatches(blocks: readonly TextBlock[], changed: Changes, query: string, replacement: string,
  scope: Iterable<number> = blocks.keys()) {
  const next = new Map<number, string>()
  let total = 0
  for (const item of candidates(blocks, changed, scope, query, replacement)) {
    let count = 0, offset = 0
    while ((offset = item.text.indexOf(query, offset)) >= 0) {
      count++
      offset += query.length
    }
    total = nextSize(item, count, replacement.length - query.length, total)
    record(next, item, item.text.replaceAll(query, () => replacement), query, replacement)
  }
  return next
}

export function planReplacements(blocks: readonly TextBlock[], changed: Changes, scope: Iterable<number>,
  query: string, replacement: string): ReplacementPlan {
  const matches: Occurrence[] = []
  for (const item of candidates(blocks, changed, scope, query, replacement)) {
    let ordinal = 0
    for (let start = item.text.indexOf(query); start >= 0; start = item.text.indexOf(query, start + query.length)) {
      requireValue(matches.length < MAX_REVIEW_MATCHES, "limit")
      matches.push({ ...item, start, end: start + query.length, ordinal: ++ordinal })
    }
  }
  return { query, replacement, matches }
}

/** Resolve offsets in the reviewed source, never in a previous replacement.
 * Reject the entire batch if any chosen item has changed since review. */
export function chosenReplacements(plan: ReplacementPlan, choices: ReadonlySet<number>, blocks: readonly TextBlock[],
  changed: Changes) {
  const next = new Map<number, string>()
  const groups = new Map<number, Occurrence[]>()
  const { matches, query, replacement } = plan
  for (const choice of [...choices].sort((a, b) => a - b)) {
    const item = matches[choice]
    requireValue(Number.isInteger(choice) && item)
    const { block, index, text, start, end } = item
    requireValue(block === blocks[index] && editable(block) && text === (changed.get(index) ?? block.text))
    requireValue(start >= 0 && end > start && end <= text.length && text.slice(start, end) === query)
    const group = groups.get(index)
    if (group) group.push(item)
    else groups.set(index, [item])
  }
  let total = 0
  for (const [index, group] of groups) {
    const item = group[0]
    total = nextSize(item, group.length, replacement.length - query.length, total)
    const parts: string[] = []
    let from = 0
    for (const { start, end } of group) {
      requireValue(start >= from)
      parts.push(item.text.slice(from, start), replacement)
      from = end
    }
    parts.push(item.text.slice(from))
    record(next, item, parts.join(""), query, replacement, group.map(m => m.start))
  }
  return next
}
