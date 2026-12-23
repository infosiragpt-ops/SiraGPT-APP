import { changeFootnote, type Review } from "./history"
import { requireValue, type EditableCopy, type WordNote, type WordTable } from "./model"
import { citationFor, rememberCitation } from "./reader-reference"
import type { ReaderCitations } from "./reader-report"
import { changeTable } from "./word-table"

type Choice = ReaderCitations["initial"]
export type BibliographyOrder = "appearance" | "title"
const headings = { es: "Fuentes citadas", en: "Cited sources" }

/** This path is only used by the explicit “Use citation” action. Typing a
 * matching note, or editing an existing one, remains a normal text edit. */
export function insertReaderNote(review: Review, doc: EditableCopy, index: number, range: WordNote,
  citations: ReaderCitations, choice: Choice) {
  const current = review.design.footnotes?.get(index) ?? doc.blocks[index]?.originalFootnotes
  requireValue(!range.text && citations.options.includes(choice) &&
    !current?.some(note => note.start === range.start && note.end === range.end), "footnoteAnchor")
  const next = changeFootnote(review, doc.blocks, index, range, choice.text)
  const added = next.design.footnotes?.get(index)?.find(note => note.start === range.start && note.end === range.end)
  requireValue(added && next !== review, "footnoteAnchor")
  rememberCitation(doc, citations, choice, added)
  return next
}

// A reopened table is ordinary Word content. Treat a matching one-column
// heading as a possible prior list, never as authority to replace it.
function priorList(doc: EditableCopy, state: Review) {
  const candidate = (text: string) => text.trim() === headings.es || text.trim() === headings.en
  for (const [index, table] of state.design.wordTables ?? []) {
    if (table.bibliography || table.align.length === 1 && candidate(table.rows[0][0])) return doc.blocks[index].location
  }
  const wide = new Set(doc.blocks.flatMap(block => block.cell && block.cell.col > 1 ? [block.cell.sheet] : []))
  for (const [i, block] of doc.blocks.entries()) {
    const { cell } = block
    if (cell?.row === 1 && cell.col === 1 && candidate(state.value.get(i) ?? block.text) &&
        !wide.has(cell.sheet)) return block.location
  }
}

/** Source numbers refer to the same frozen notebook throughout a session.
 * A final URL alone would collapse distinct redirected requests. */
export function bibliographyFor(doc: EditableCopy, state: Review, citations: ReaderCitations,
  index: number, order: BibliographyOrder, es: boolean) {
  if (doc.format !== "docx") return
  const seen = new Set<number>()
  const sources: { number: number; title: string; line: string }[] = []
  const language = es ? "es" : "en"
  const heading = headings[language]
  const existing = priorList(doc, state)
  for (const [i, notes] of Array.from(state.design.footnotes ?? []).sort(([a], [b]) => a - b)) {
    if (!doc.blocks[i]?.footnoteTarget) continue
    // changeFootnote maintains anchor order within each paragraph.
    for (const note of notes) {
      const choice = citationFor(doc, citations, note)
      if (!choice?.reference || seen.has(choice.source)) continue
      const { title, url, accessed } = choice.reference
      const date = (es ? "Consulta en UTC" : "Accessed in UTC") + " " + accessed
      const partial = choice.partial ? [es ? "Lectura parcial" : "Partial reading"] : []
      const line = ["[" + choice.source + "] " + title, ...partial, date, url].join(" · ")
      sources.push({ number: choice.source, title, line })
      seen.add(choice.source)
    }
  }
  if (!sources.length && !existing) return
  if (order === "title") {
    const collator = new Intl.Collator(language, { sensitivity: "base", numeric: true })
    sources.sort((a, b) => collator.compare(a.title, b.title) || a.number - b.number)
  }
  const rows = Object.freeze(sources.map(s => s.line))
  const block = doc.blocks[index]
  const target = block?.tableAnchor && !block.protectedText && !block.tracking && !block.revision &&
    !state.design.wordReview?.has(index) && !state.design.wordTables?.has(index) && !state.design.wordImages?.has(index)
  const table: WordTable = { bibliography: true, align: ["left"], header: true, theme: "paper",
    rows: [[heading], ...rows.map(line => [line])] }

  async function insert(current: Review) {
    requireValue(current === state && rows.length && !existing && target, "protected")
    const next = changeTable(state, doc.blocks, index, table)
    // The native save path reopens the package and checks each new cell is
    // editable at the expected location. Do not download or retain that file.
    await doc.save(next.value, next.design)
    return next
  }

  return { heading, rows, existing, target, insert }
}
