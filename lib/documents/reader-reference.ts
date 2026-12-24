import { requireValue, type EditableCopy, type WordFootnote } from "./model"
import type { ReaderCitations } from "./reader-report"

type Choice = ReaderCitations["initial"]

// The save closure belongs to the opened package and survives projections of
// added table rows. Neither it nor the provenance below is exported to Word.
const owners = new WeakMap<EditableCopy["save"], ReaderCitations>()
const chosen = new WeakMap<WordFootnote, Choice>()

export function bindReaderCopy(doc: EditableCopy, citations: ReaderCitations) {
  owners.set(doc.save, citations)
}

/** Only a fresh, explicitly inserted, unchanged notebook quotation is a
 * reference. Never guess provenance from a URL or an imported/manual note. */
export function rememberCitation(doc: EditableCopy, citations: ReaderCitations, choice: Choice, note: WordFootnote) {
  requireValue(doc.format === "docx" && owners.get(doc.save) === citations && citations.options.includes(choice) &&
    choice.reference && note.id === undefined && note.text === choice.text, "footnoteAnchor")
  chosen.set(note, choice)
}

export function moveCitation(before: WordFootnote, after: WordFootnote) {
  const source = chosen.get(before)
  if (source && before.text === source.text && after.text === source.text) chosen.set(after, source)
}

export function citationFor(doc: EditableCopy, citations: ReaderCitations, note: WordFootnote) {
  const choice = chosen.get(note)
  return choice && choice.text === note.text && note.id === undefined && doc.format === "docx" &&
    owners.get(doc.save) === citations && citations.options.includes(choice) ? choice : undefined
}
