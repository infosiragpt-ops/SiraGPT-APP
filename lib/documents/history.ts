import { MAX_CHARS, MAX_DECK_NOTES, MAX_TABLE_TEXT, changeRuns, checkChanges, checkText, checkSpeakerText, requireValue, validateWordTabs, type TextBlock, type Changes, type Emphasis, type Design, type WordAction, type WordNote } from "./model"
import type { EditableCopy, Notebook, NotebookDraft } from "./model"
import { selectedOptionIndices } from "./field-choice"
import { replacementRanges } from "./replacements"
import type { SlideItem } from "./slide-item"
import { differentNotebook, validateNotebook } from "./notebook-draft"
import { reviewedText, validateWordAction } from "./review-text"
import { validateComments } from "./comments"
import { validateOrder } from "./slide-order"
import { rebaseMarks, validateMarks } from "./marks"
import { checkFootnoteLimits, rebaseFootnotes, sameFootnotes, validateFootnotes } from "./footnote-draft"

type Snapshot = { value: Changes; design: Design }
export type Review = Snapshot & { undo: Snapshot[]; redo: Snapshot[]; lastIndex?: number; commentKey?: string; time: number }
export function freshReview(): Review {
  return { value: new Map(), design: { marks: new Map() }, undo: [], redo: [], time: 0 }
}

export function hasReviewChanges({ value, design }: Review) {
  return Boolean(value.size || design.numberFormats?.size || design.viewEdits?.length || design.lists?.length || design.conditions?.length || design.sheetRows?.length || design.notebook || design.marks.size || design.footnotes?.size || design.comments?.size || design.wordReview?.size || design.wordLayout?.size || design.wordContents !== undefined || design.wordTables?.size ||
    design.wordImages?.size || design.slideBoxes?.size || design.slideOrder || design.slideDeck || design.pdfLayout || design.pdfHighlights?.length || design.chart || design.speakerNotes?.size)
}

function bounded(stack: Snapshot[], item: Snapshot) {
  const copies = [{ value: item.value, design: item.design }, ...stack.slice(0, 49)]
  const retained = new Set<NotebookDraft["cells"][number]>()
  const decks = new Set<EditableCopy>()
  const photos = new Set<Blob>()
  let archiveBytes = 0
  let weight = 0
  for (const [index, copy] of copies.entries()) {
    const deck = copy.design.slideDeck
    if (deck && !decks.has(deck)) {
      decks.add(deck)
      archiveBytes += deck.slideBytes ?? 0
      if (archiveBytes > 32 * 1024 * 1024) return copies.slice(0, Math.max(index, 1))
    }
    if (copy.design.wordContents) weight += 48 + copy.design.wordContents.title.length * 2
    for (const image of copy.design.wordImages?.values() ?? []) {
      weight += 96 + image.alt.length * 2
      if (photos.has(image.source.file)) continue
      photos.add(image.source.file)
      archiveBytes += image.source.file.size
      if (archiveBytes > 32 * 1024 * 1024) return copies.slice(0, Math.max(index, 1))
    }
    weight += (copy.design.wordReview?.size ?? 0) * 32 + (copy.design.wordLayout?.size ?? 0) * 144
    for (const action of copy.design.wordReview?.values() ?? []) {
      if (typeof action === "object") weight += action.choices.length * 8 + 48
    }
    for (const row of copy.design.sheetRows ?? []) {
      weight += 64
      for (const cell of row.values) weight += cell.length + 24
    }
    for (const table of copy.design.wordTables?.values() ?? []) {
      weight += 144
      for (const row of table.rows) for (const cell of row) weight += cell.length + 24
    }
    for (const cell of copy.design.notebook?.cells ?? []) {
      weight += 8
      if (!retained.has(cell)) {
        retained.add(cell)
        weight += cell.source.length + 96
      }
    }
    if (copy.design.chart) weight += 256
    weight += (copy.design.conditions?.length ?? 0) * 192
    weight += (copy.design.lists?.length ?? 0) * 1024
    weight += (copy.design.viewEdits?.length ?? 0) * 192
    weight += (copy.design.numberFormats?.size ?? 0) * 64
    for (const text of copy.design.speakerNotes?.values() ?? []) weight += text.length + 48
    for (const mark of copy.design.pdfHighlights ?? []) weight += mark.text.length + 96
    weight += (copy.design.pdfLayout?.length ?? 0) * 32
    weight += (copy.design.insertedShapes?.size ?? 0) * 16
    weight += (copy.design.slideBoxes?.size ?? 0) * 96
    weight += (copy.design.slideOrder?.length ?? 0) * 8 + (copy.design.formulaCells?.size ?? 0) * 24
    for (const text of copy.value.values()) weight += text.length + 40
    for (const parts of copy.design.runValues?.values() ?? []) {
      for (const text of parts) weight += text.length + 16
    }
    for (const list of copy.design.footnotes?.values() ?? []) for (const note of list) weight += note.text.length + 64
    for (const list of copy.design.comments?.values() ?? []) for (const note of list) weight += note.text.length + 64
    for (const marks of copy.design.marks.values()) weight += marks.length * 64
    if (weight > 2_000_000) return copies.slice(0, Math.max(index, 1))
  }
  return copies
}

export function revision(state: Review, direction: "undo" | "redo"): Review {
  const [snapshot, ...tail] = state[direction]
  if (!snapshot) return state
  return direction === "undo"
    ? { ...snapshot, undo: tail, redo: bounded(state.redo, state), time: 0 }
    : { ...snapshot, undo: bounded(state.undo, state), redo: tail, time: 0 }
}

export function designReview(state: Review, design: Design): Review {
  return { value: state.value, design, undo: bounded(state.undo, state), redo: [], time: 0 }
}

export function notebookReview(state: Review, book: Notebook, draft: NotebookDraft, typing?: { id: string; at: number }): Review {
  validateNotebook(book, draft)
  const notebook = differentNotebook(book, draft) ? draft : undefined
  const key = typing && "notebook:" + typing.id
  const group = typing && key === state.commentKey && typing.at >= state.time && typing.at - state.time < 700
  return { value: state.value, design: { ...state.design, notebook }, undo: group ? state.undo : bounded(state.undo, state),
    redo: [], time: typing?.at ?? 0, commentKey: key }
}

function shifted<T>(map: ReadonlyMap<number, T> | undefined, selected: number) {
  return new Map(Array.from(map ?? [], ([i, value]) => [i < selected ? i : i + 1, value] as const))
}

export async function insertShapeReview(state: Review, doc: EditableCopy, slide: number, item: SlideItem) {
  const starts = doc.slides
  requireValue(doc.format === "pptx" && starts && starts[slide] !== undefined && doc.insertShape &&
    (!state.design.slideDeck || state.design.slideDeck === doc), "unsupported")
  if (state.design.slideOrder) validateOrder(starts.length, state.design.slideOrder)
  const added = state.design.insertedShapes ?? new Set<number>()
  requireValue(added.size < 500, "limit")
  const { deck, selected } = await doc.insertShape(slide, item)
  const next = deck.slides
  requireValue(next && deck.blocks[selected]?.slide === slide, "verify")
  const insertedShapes = new Set(Array.from(added, i => i < selected ? i : i + 1))
  insertedShapes.add(selected)
  const value = shifted(state.value, selected)
  const marks = shifted(state.design.marks, selected)
  const runValues = shifted(state.design.runValues, selected)
  const slideBoxes = shifted(state.design.slideBoxes, selected)
  const speakerNotes = new Map<number, string>()
  for (const [anchor, text] of state.design.speakerNotes ?? []) {
    const source = starts.indexOf(anchor)
    requireValue(source >= 0 && deck.speakerNotes?.has(next[source]), "verify")
    speakerNotes.set(next[source], text)
  }
  if (value.size) checkChanges(deck.blocks, value)
  const design = { ...state.design, marks, runValues, slideDeck: deck, slideBoxes, speakerNotes, insertedShapes }
  const review: Review = { value, design, undo: bounded(state.undo, state), redo: [], time: 0 }
  return { review, selected }
}

/** An immutable new archive plus the edits visible at duplication time.
 * Previous snapshots keep their own archive, shared by reference until the
 * next structural change. No copy reads its source's future overlays. */
export async function duplicateSlideReview(state: Review, doc: EditableCopy, source: number) {
  requireValue(doc.format === "pptx" && doc.copySlide && doc.slides &&
    (!state.design.slideDeck || state.design.slideDeck === doc), "unsupported")
  const order = [...(state.design.slideOrder ?? doc.slides.map((_, id) => id))]
  if (state.design.slideOrder) validateOrder(doc.slides.length, order)
  const position = order.indexOf(source)
  requireValue(position >= 0, "invalidSlides")
  const start = doc.slides[source]
  const end = doc.slides[source + 1] ?? doc.blocks.length
  const added = doc.blocks.length
  const slideDeck = await doc.copySlide(source)
  const insertedShapes = new Set(state.design.insertedShapes)
  const count = doc.slides.length
  order.splice(position + 1, 0, count)
  validateOrder(count + 1, order)
  const slideOrder = order.every((id, i) => id === i) ? undefined : order
  const value = new Map(state.value), marks = new Map(state.design.marks)
  const runValues = new Map(state.design.runValues)
  const slideBoxes = new Map(state.design.slideBoxes), speakerNotes = new Map(state.design.speakerNotes)
  for (let i = start; i < end; i++) {
    const to = added + i - start
    if (insertedShapes.has(i)) insertedShapes.add(to)
    if (value.has(i)) value.set(to, value.get(i)!)
    if (runValues.has(i)) runValues.set(to, runValues.get(i)!)
    if (marks.has(i)) marks.set(to, marks.get(i)!.map(mark => ({ ...mark })))
    if (slideBoxes.has(i)) slideBoxes.set(to, { ...slideBoxes.get(i)! })
    if (speakerNotes.has(i)) speakerNotes.set(to, speakerNotes.get(i)!)
  }
  let notes = 0
  for (const [id, text] of slideDeck.speakerNotes ?? []) notes += (speakerNotes.get(id) ?? text).length
  requireValue(insertedShapes.size <= 500 && notes <= MAX_DECK_NOTES && [...value.values()].reduce((n, s) => n + s.length, 0) <= MAX_CHARS &&
    [...marks.values()].reduce((n, list) => n + list.length, 0) <= 1000, "limit")
  const originalSlideCount = state.design.originalSlideCount ?? count
  const design = { ...state.design, marks, runValues, speakerNotes, slideBoxes, insertedShapes, slideDeck, slideOrder, originalSlideCount }
  const review: Review = { value, design, undo: bounded(state.undo, state), redo: [], time: 0 }
  return { review, selected: added }
}

/** Unlike ordering, removal must produce a new archive without the page's
 * private parts. Compact every block-indexed edit against the same interval. */
export async function deleteSlideReview(state: Review, doc: EditableCopy, source: number) {
  const starts = doc.slides
  requireValue(doc.format === "pptx" && starts && (!state.design.slideDeck || state.design.slideDeck === doc), "unsupported")
  requireValue(starts.length > 1 && Number.isInteger(source) && starts[source] !== undefined, "invalidSlides")
  requireValue(doc.deleteSlide, "unsupported")
  const order = state.design.slideOrder ?? starts.map((_, id) => id)
  validateOrder(starts.length, order)
  const position = order.indexOf(source)
  const next = order.filter(id => id !== source).map(id => id < source ? id : id - 1)
  const slideOrder = next.every((id, i) => id === i) ? undefined : next
  const slideDeck = await doc.deleteSlide(source)
  requireValue(slideDeck.slides && slideDeck.slides.length === next.length, "verify")
  const selected = slideDeck.slides[next[Math.min(position, next.length - 1)]]
  const start = starts[source], end = starts[source + 1] ?? doc.blocks.length
  const keep = (i: number) => i < start || i >= end
  const shift = (i: number) => i < start ? i : i - (end - start)
  function compact<T>(map?: ReadonlyMap<number, T>) {
    const result = new Map<number, T>()
    for (const [i, value] of map ?? []) if (keep(i)) result.set(shift(i), value)
    return result
  }
  const value = compact(state.value)
  if (value.size) checkChanges(slideDeck.blocks, value)
  const originals = state.design.originalSlideCount ?? starts.length
  const design = {
    ...state.design, slideDeck, slideOrder, originalSlideCount: originals - Number(source < originals),
    marks: compact(state.design.marks), runValues: compact(state.design.runValues),
    slideBoxes: compact(state.design.slideBoxes), speakerNotes: compact(state.design.speakerNotes),
    insertedShapes: new Set(Array.from(state.design.insertedShapes ?? []).filter(keep).map(shift)),
  }
  const review: Review = { value, design, undo: bounded(state.undo, state), redo: [], time: 0 }
  return { review, selected }
}

export function orderReview(state: Review, slides: readonly number[], next: readonly number[]): Review {
  validateOrder(slides.length, next)
  if (next.every((id, position) => id === (state.design.slideOrder?.[position] ?? position))) return state
  const slideOrder = next.every((id, position) => id === position) ? undefined : [...next]
  return designReview(state, { ...state.design, slideOrder })
}

export function resetBlock(state: Review, index: number, anchor = index): Review {
  const value = new Map(state.value), marks = new Map(state.design.marks)
  const runValues = new Map(state.design.runValues)
  value.delete(index)
  runValues.delete(index)
  marks.delete(index)
  const numberFormats = state.design.numberFormats && new Map(state.design.numberFormats)
  numberFormats?.delete(index)
  const formulaCells = new Set(state.design.formulaCells)
  formulaCells.delete(index)
  const comments = new Map(state.design.comments)
  comments.delete(index)
  const footnotes = new Map(state.design.footnotes)
  footnotes.delete(index)
  const wordReview = new Map(state.design.wordReview)
  wordReview.delete(index)
  const wordLayout = new Map(state.design.wordLayout)
  wordLayout.delete(index)
  const wordTables = new Map(state.design.wordTables)
  wordTables.delete(index)
  const wordImages = new Map(state.design.wordImages)
  wordImages.delete(index)
  const slideBoxes = new Map(state.design.slideBoxes)
  slideBoxes.delete(anchor)
  return { ...designReview(state, { ...state.design, marks, runValues, numberFormats, formulaCells, comments, footnotes, wordReview, wordLayout, wordTables, wordImages, slideBoxes }), value }
}

export function changeSpeaker(state: Review, original: Changes, index: number, text: string, typedAt?: number): Review {
  requireValue(original.has(index), "protected")
  checkSpeakerText(text)
  const speakerNotes = new Map(state.design.speakerNotes)
  if ((speakerNotes.get(index) ?? original.get(index)) === text) return state
  if (original.get(index) === text) speakerNotes.delete(index)
  else speakerNotes.set(index, text)
  let total = 0
  for (const [id, value] of original) total += (speakerNotes.get(id) ?? value).length
  requireValue(total <= MAX_DECK_NOTES, "limit")
  const key = "speaker-" + index
  const group = typedAt !== undefined && state.time > 0 && typedAt - state.time < 700 && state.commentKey === key
  return { value: state.value, design: { ...state.design, speakerNotes }, undo: group ? state.undo : bounded(state.undo, state),
    redo: [], time: typedAt ?? 0, commentKey: key }
}

export function wordDecision(state: Review, blocks: readonly TextBlock[], index: number, action: WordAction | null) {
  const wordReview = new Map(state.design.wordReview)
  if ((wordReview.get(index) ?? null) === action) return state
  requireValue(!blocks[index]?.tracking, "protected")
  if (action === null) wordReview.delete(index)
  else {
    validateWordAction(blocks[index], action, state.value.has(index))
    if (action === "suggest") requireValue(!state.value.get(index)?.includes("\n"), "paragraphBreak")
    requireValue(!state.design.wordImages?.has(index), "unsupported")
    requireValue(!state.design.marks.has(index) && !state.design.comments?.has(index) && !state.design.footnotes?.has(index) && !state.design.wordLayout?.has(index) && !state.design.wordTables?.has(index), "unsupported")
    wordReview.set(index, action)
    requireValue(wordReview.size <= 500, "limit")
  }
  return designReview(state, { ...state.design, wordReview })
}

export function effectiveText(block: TextBlock, index: number, state: Review) {
  return block.revision ? reviewedText(block, state.design.wordReview?.get(index)) : state.value.get(index) ?? block.text
}

/** An empty new draft is visible in history but cannot be exported.
 * Ranges are unique and non-overlapping, scoped to one original paragraph. */
export function changeComment(state: Review, blocks: readonly TextBlock[], index: number,
  range: Pick<WordNote, "start" | "end">, text: string | null, typedAt?: number): Review {
  requireValue(!state.design.wordReview?.has(index), "unsupported")
  requireValue(!state.design.footnotes?.has(index), "footnoteAnchor")
  const comments = new Map(state.design.comments)
  const current = comments.get(index) || []
  const next = current.filter(note => note.start !== range.start || note.end !== range.end)
  if (text !== null) next.push({ start: range.start, end: range.end, text })
  if (next.length) comments.set(index, next.sort((a, b) => a.start - b.start))
  else comments.delete(index)
  validateComments(blocks, state.value, comments, true)
  const key = [index, range.start, range.end].join(":")
  const group = typedAt !== undefined && state.time > 0 && typedAt - state.time < 700 && state.commentKey === key
  return { ...state, design: { ...state.design, comments }, undo: group ? state.undo : bounded(state.undo, state),
    redo: [], time: typedAt ?? 0, lastIndex: undefined, commentKey: key }
}

export function toggleEmphasis(state: Review, blocks: readonly TextBlock[], index: number, start: number, end: number, style: Emphasis) {
  const block = blocks[index]
  requireValue(block?.styleable && !state.design.wordReview?.has(index), "unsupported")
  const current = state.design.marks.get(index) || []
  const reduced = current.filter(m => m.start !== start || m.end !== end || m.style !== style)
  const next = reduced.length === current.length ? [...reduced, { start, end, style }] : reduced
  const marks = new Map(state.design.marks)
  if (next.length) {
    validateMarks(state.value.get(index) ?? block.text, next, block.kind !== "slide")
    marks.set(index, next)
  } else marks.delete(index)
  return designReview(state, { ...state.design, marks })
}

/** Group consecutive keystrokes. Never coalesce edits across blocks, a bulk
 * action, styling, or a restore. All history belongs to this open copy. */
export function editReview(state: Review, blocks: readonly TextBlock[], edits: Changes, typedAt?: number): Review {
  const value = new Map(state.value)
  const runValues = new Map(state.design.runValues)
  const wordReview = new Map(state.design.wordReview)
  const marks = new Map(state.design.marks)
  const formulaCells = new Set(state.design.formulaCells)
  const comments = new Map(state.design.comments)
  const footnotes = new Map(state.design.footnotes)
  for (const [index, text] of edits) {
    if (!text.startsWith("=")) formulaCells.delete(index)
    requireValue(Number.isInteger(index) && blocks[index])
    requireValue(!blocks[index].protectedText, "protected")
    const choice = blocks[index].choice
    if (choice && text !== blocks[index].text) selectedOptionIndices(choice, text)
    if (blocks[index].splitParagraphs !== undefined && text !== blocks[index].text) {
      if (blocks[index].addedCell) checkText(text, MAX_TABLE_TEXT)
      const count = blocks[index].fixedTabs
      if (count !== undefined) validateWordTabs(count, text)
      else requireValue(!/[\t\r]/.test(text), "invalidValue")
      if (text.includes("\n")) requireValue(blocks[index].splitParagraphs && !wordReview.has(index), "paragraphBreak")
    }
    const refs = footnotes.get(index) ?? blocks[index].originalFootnotes
    const before = value.get(index) ?? blocks[index].text
    const runs = blocks[index].nativeRuns
    const ranges = runs || refs?.length || comments.has(index) || marks.has(index)
      ? replacementRanges(edits, index, blocks[index], before, text) : undefined
    if (refs) {
      const next = rebaseFootnotes(before, text, refs, ranges)
      validateFootnotes(blocks[index], text, next, { value: before, list: refs, ranges })
      if (text === blocks[index].text && sameFootnotes(next, blocks[index].originalFootnotes)) footnotes.delete(index)
      else footnotes.set(index, next)
    }
    const notes = comments.get(index)
    if (notes) {
      const kept = rebaseMarks(before, text, notes, ranges)
      requireValue(kept.length === notes.length && kept.every(n => !text.slice(n.start, n.end).includes("\n")), "commentAnchor")
      comments.set(index, kept)
    }
    const previous = marks.get(index)
    if (previous) {
      const kept = rebaseMarks(before, text, previous, ranges)
      if (kept.length) marks.set(index, kept)
      else marks.delete(index)
    }
    if (text === blocks[index].text || text.includes("\n")) runValues.delete(index)
    else if (runs && (ranges || runValues.has(index))) {
      const parts = runValues.get(index) ?? changeRuns(runs, before)
      requireValue(parts.join("") === before, "verify")
      runValues.set(index, changeRuns(parts, text, ranges))
    }
    if (blocks[index].text === text) {
      value.delete(index)
      wordReview.delete(index)
    } else {
      value.set(index, text)
      if (blocks[index].tracking) wordReview.set(index, "suggest")
    }
  }
  requireValue(wordReview.size <= 500, "limit")
  const lastIndex = edits.size === 1 ? edits.keys().next().value : undefined
  const group = typedAt !== undefined && state.time > 0 && typedAt - state.time < 700
    && lastIndex !== undefined && state.lastIndex === lastIndex
  return { value, design: { ...state.design, marks, runValues, formulaCells, comments, footnotes, wordReview }, undo: group ? state.undo : bounded(state.undo, state), redo: [], lastIndex, time: typedAt ?? 0 }
}

export { replaceMatches } from "./replacements"

export function changeFootnote(state: Review, blocks: readonly TextBlock[], index: number,
  range: Pick<WordNote, "start" | "end">, text: string | null): Review {
  const block = blocks[index]
  requireValue(block?.footnoteTarget && !state.design.wordReview?.has(index) && !state.design.comments?.has(index), "footnoteAnchor")
  const footnotes = new Map(state.design.footnotes)
  const current = footnotes.get(index) ?? block.originalFootnotes ?? []
  const existing = current.find(item => item.start === range.start && item.end === range.end)
  requireValue(text !== null || (existing && existing.id === undefined), "footnoteAnchor")
  const next = current.filter(note => note !== existing)
  if (text !== null) next.push({ ...existing, start: range.start, end: range.end, text })
  next.sort((a, b) => a.end - b.end)
  const value = state.value.get(index) ?? block.text
  validateFootnotes(block, value, next, { value, list: current })
  if (sameFootnotes(current, next)) return state
  if (!next.length || (value === block.text && sameFootnotes(next, block.originalFootnotes))) footnotes.delete(index)
  else footnotes.set(index, next)
  checkFootnoteLimits(footnotes)
  return designReview(state, { ...state.design, footnotes })
}
