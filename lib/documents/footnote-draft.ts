import { checkText, requireValue, type Changes, type TextBlock, type WordFootnote } from "./model"
import { moveCitation } from "./reader-reference"
import { boundary, rebaseMarks } from "./marks"
import type { LiteralRanges } from "./replacements"

export const NOTE_CHARS = 4000
export const MAX_REFERENCES = 500
export const REFERENCE_CHARS = 160_000
export const NOTES_PER_PARAGRAPH = 16
export type Footnotes = ReadonlyMap<number, readonly WordFootnote[]>

export function checkFootnote(value: string) {
  requireValue(typeof value === "string" && value.trim() && !/[\r\n\t]/.test(value), "footnoteText")
  checkText(value, NOTE_CHARS)
}

// Word persists the marker, not the extent of the selection. When opening
// a file, protect its preceding token without matching it elsewhere.
export function lastToken(text: string, end: number) {
  const part = text.slice(Math.max(0, end - 128), end)
  const match = /\S+\s*$/u.exec(part)
  if (!match) return end
  const start = end - match[0].length
  return boundary(text, start) ? start : start + 1
}

type Revision = { value: string; list: readonly WordFootnote[]; ranges?: LiteralRanges }
type Anchors = { block: TextBlock; value: string; positions: readonly WordFootnote[] }

// A prefix edit followed by a suffix edit can leave an unchanged citation in
// the middle. Keep the independently derived original positions for each live
// undo snapshot. Never reconstruct an imported marker by searching its word.
const history = new WeakMap<Revision["list"], Anchors>()

function positionsFor(block: TextBlock, { value, list }: Revision) {
  const saved = history.get(list)
  if (saved?.block === block && saved.value === value) return saved.positions
  return rebaseFootnotes(block.text, value, block.originalFootnotes ?? [])
}

export function validateFootnotes(block: TextBlock, value: string, list: Revision["list"], priorEdit?: Revision) {
  requireValue(block.footnoteTarget && !block.protectedText && !block.tracking && !value.includes("\n"), "footnoteAnchor")
  requireValue(Array.isArray(list) && list.length <= NOTES_PER_PARAGRAPH, "limit")
  const originals = !priorEdit || value === block.text ? positionsFor(block, { value, list }) :
    rebaseFootnotes(priorEdit.value, value, positionsFor(block, priorEdit), priorEdit.ranges)
  let prior = 0, i = 0
  for (const note of list) {
    requireValue(note && boundary(value, note.start) && boundary(value, note.end) && note.start >= prior &&
      note.end > note.start && lastToken(value, note.end) >= prior && lastToken(value, note.end) < note.end && value.slice(note.start, note.end).trim(), "footnoteAnchor")
    checkFootnote(note.text)
    if (note.id !== undefined) {
      const original = originals[i++]
      requireValue(original && original.id === note.id && original.start === note.start &&
        original.end === note.end, "footnoteAnchor")
    }
    prior = note.end
  }
  requireValue(i === originals.length, "footnoteAnchor")
  if (priorEdit && originals.length && value !== block.text) history.set(list, { block, value, positions: originals })
}

export function rebaseFootnotes(before: string, after: string, notes: readonly WordFootnote[], ranges?: LiteralRanges) {
  const shifted = rebaseMarks(before, after, notes, ranges)
  requireValue(shifted.length === notes.length && !after.includes("\n"), "footnoteAnchor")
  // rebaseMarks preserves order and the selection itself. A replacement
  // of the footnote body takes a different path and loses its provenance.
  shifted.forEach((note, i) => { if (notes[i] !== note) moveCitation(notes[i], note) })
  return shifted
}

export function sameFootnotes(a: readonly WordFootnote[] = [], b: readonly WordFootnote[] = []) {
  return a.length === b.length && a.every((n, i) => n.start === b[i].start && n.end === b[i].end &&
    n.id === b[i].id && n.text === b[i].text)
}

export function checkFootnoteLimits(notes: Footnotes) {
  let count = 0, length = 0
  for (const group of notes.values()) for (const note of group) {
    requireValue(++count <= MAX_REFERENCES && (length += note.text.length) <= REFERENCE_CHARS, "limit")
  }
}

export function snapshotFootnotes(blocks: readonly TextBlock[], changes: Changes, edits?: Footnotes) {
  const result = new Map<number, WordFootnote[]>()
  const ids = new Set(edits?.keys())
  for (const index of changes.keys()) if (blocks[index]?.originalFootnotes?.length) ids.add(index)
  for (const i of ids) {
    const block = blocks[i]
    requireValue(Number.isInteger(i) && block, "invalid")
    const value = changes.get(i) ?? block.text
    const list = edits?.get(i) ?? rebaseFootnotes(block.text, value, block.originalFootnotes ?? [])
    requireValue(list.length, "footnoteAnchor")
    validateFootnotes(block, value, list)
    result.set(i, list.map(note => ({ ...note })))
  }
  checkFootnoteLimits(result)
  return result
}
