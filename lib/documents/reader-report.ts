import { citationTable, passageKey, QUOTE_LIMIT, type CitationTable, type Notebook, type Quotation } from "@/lib/chat/reader-notebook"
import type { SourceLink } from "@/lib/chat/browser-reader"
import { bindReaderCopy } from "./reader-reference"
import { wordHeadingStyles } from "./word-defaults"
import { openDocument, resultFile } from "./studio"
import { checkFootnote, NOTES_PER_PARAGRAPH } from "./footnote-draft"
import { requireValue, type EditableCopy } from "./model"

export type ReportFormat = "docx" | "pptx" | "xlsx" | "ris"
type ReaderOption = Readonly<{
  number: number; source: number; passage: number; offset: number; end: number
  text: string; partial: boolean; requested?: string
  reference?: Readonly<{ title: string; url: string; accessed: string }>
}>
export type ReaderCitations = Readonly<{
  initial: ReaderOption; options: readonly ReaderOption[]; skipped: number
}>
export type ReadingDraft = {
  name: string; document: EditableCopy; citation?: string; citations?: ReaderCitations
  sheet?: Readonly<{ name: string; document: EditableCopy; file: File; index: number }>
}

function labels(es: boolean) {
  return es ? {
    name: "Informe de lectura", summary: "Síntesis", quotes: "Citas", note: "Nota personal",
    sources: "Fuentes", passage: "Pasaje", read: "Texto recuperado", missing: "Sin lectura", partial: "Lectura parcial",
    source: "Fuente", quote: "Cita", title: "Título", requested: "Enlace seleccionado", final: "Destino",
    state: "Estado", accessed: "Consulta en UTC", same: "Mismo destino que", unique: "Páginas distintas leídas",
    guide: "Los pasajes corresponden al texto del lector. La hora indica cuándo se consultó la página.",
    label: "Apartado", value: "Contenido", start: "Inicio", end: "Fin",
    offset: "Posiciones", offsets: "Desde cero en el texto del lector, con fin excluido y en unidades UTF-16.",
  } : {
    name: "Reading report", summary: "Summary", quotes: "Quotations", note: "Personal note",
    sources: "Sources", passage: "Passage", read: "Text retrieved", missing: "Not read", partial: "Partial reading",
    source: "Source", quote: "Quotation", title: "Title", requested: "Selected link", final: "Destination",
    state: "Status", accessed: "Accessed in UTC", same: "Same destination as", unique: "Distinct pages read",
    guide: "Passages refer to the reader text. Each timestamp records when the page was accessed.",
    label: "Section", value: "Content", start: "Start", end: "End",
    offset: "Positions", offsets: "Zero-based, end-exclusive UTF-16 offsets in the reader text.",
  }
}

export type ReadingLabels = ReturnType<typeof labels>

function citationReference({ source, passage, offset, end }: CitationTable["entries"][number], l: ReadingLabels) {
  return [l.source + " [" + source.number + "]", source.title, l.passage + " " + passage,
    l.offset + " [" + offset + ", " + end + ")   " + l.offsets,
    l[source.state], l.accessed + " " + source.time.slice(0, 16).replace("T", " "), source.url].join(" · ")
}

function footnoteText(entry: CitationTable["entries"][number], es: boolean) {
  const literal = es ? "«" + entry.text + "»" : "“" + entry.text + "”"
  const note = literal + " · " + citationReference(entry, labels(es))
  checkFootnote(note)
  return note
}

type Entry = CitationTable["entries"][number]

// Validate each quote independently, preserving its original number even
// when another row has expired. Callers retain only the fields they need.
function verifiedEntries<T>(book: Notebook, selected: readonly SourceLink[], render: (entry: Entry) => T, index?: number) {
  requireValue(book.quotes.length <= QUOTE_LIMIT)
  const options: T[] = []
  const keys = book.quotes.map(item => item?.reading && passageKey(item))
  for (const [i, item] of book.quotes.entries()) {
    try {
      // A redirected URL or identical excerpt cannot identify a selection.
      // Reject both occurrences of a duplicate source/passage/range key.
      requireValue(keys[i] && keys.indexOf(keys[i]) === keys.lastIndexOf(keys[i]))
      const entry = citationTable({ ...book, quotes: [item] }, selected).entries[0]
      requireValue(Number.isSafeInteger(entry.offset) && entry.offset >= 0 && Number.isSafeInteger(entry.end))
      options.push(render({ ...entry, number: i + 1 }))
    } catch (error) {
      // Never fall back to a different quotation when the requested one fails.
      if (i === index) throw error
    }
  }
  return Object.freeze(options)
}

function collectCitations(book: Notebook, selected: readonly SourceLink[], quote: Quotation, es: boolean): ReaderCitations {
  const index = book.quotes.indexOf(quote)
  requireValue(index >= 0)
  const options = verifiedEntries(book, selected, entry => {
    const { number, source, passage, offset, end } = entry
    return Object.freeze({
      number, source: source.number, passage, offset, end, text: footnoteText(entry, es),
      reference: Object.freeze({ title: source.title, url: source.url, accessed: source.time.slice(0, 10) }),
      partial: source.state === "partial", requested: source.url === source.requested ? undefined : source.requested,
    })
  }, index)
  const initial = options.find(option => option.number === index + 1)
  requireValue(initial)
  return Object.freeze({ initial, options, skipped: book.quotes.length - options.length })
}

export function readingFootnote(book: Notebook, selected: readonly SourceLink[], quote: Quotation, es: boolean) {
  return collectCitations(book, selected, quote, es).initial.text
}

export async function openReadingCitation(file: File, book: Notebook, selected: readonly SourceLink[],
  quote: Quotation, es: boolean): Promise<ReadingDraft> {
  requireValue(/\.(docx|pptx)$/i.test(file.name), "unsupported")
  const citations = collectCitations(book, selected, quote, es)
  const document = await openDocument(file)
  if (/\.pptx$/i.test(file.name)) {
    // Only the native slide map can identify the destination after reordering.
    requireValue(document.format === "pptx" && document.slides?.some((first, slide) =>
      document.blocks[first]?.slide === slide && document.blocks[first].speaker === first &&
      document.speakerNotes?.has(first)), "protected")
  } else requireValue(document.format === "docx" && document.blocks.some(block => block.footnoteTarget &&
    !block.protectedText && !block.tracking && !block.text.includes("\n") && block.text.trim() &&
    (block.originalFootnotes?.length ?? 0) < NOTES_PER_PARAGRAPH), "footnoteAnchor")
  if (document.format === "docx") bindReaderCopy(document, citations)
  // Opening is read-only. The user chooses the target paragraph or slide
  // and explicitly inserts the citation in the review of this copy.
  return { name: file.name, document, citation: citations.initial.text, citations }
}

// The browser exports from the approved, frozen readings only. It never
// resolves links, fetches metadata or infers authors and publication dates.
export function readingReferences(table: CitationTable) {
  const records = table.sources.filter(s => s.time && !s.sameAs).map(s => [
    "TY  - ELEC", "TI  - " + s.title.replace(/[\r\n\u2028\u2029]+/g, " "), "UR  - " + s.url,
    "Y2  - " + s.time.slice(0, 10).replaceAll("-", "/"), "ER  - ",
  ].join("\r\n"))
  return records.join("\r\n\r\n") + "\r\n"
}

// Only the full standalone report includes personal notes. For an existing
// workbook, use the public source title instead and omit the other sheets.
function quoteColumns(l: ReadingLabels, mode: "full" | "public") {
  return {
    headers: ["#", l.quote, mode === "full" ? l.note : l.title, l.source, l.passage, l.state, l.final, l.accessed, l.start, l.end],
    row: (e: Entry) => [e.number, e.text, mode === "full" ? e.note : e.source.title, e.source.number, e.passage,
      l[e.source.state], e.source.url, e.source.time, e.offset, e.end],
  }
}

export function readingSheetRows(book: Notebook, selected: readonly SourceLink[], es: boolean, check: (text: string) => void) {
  const l = labels(es)
  const { headers, row } = quoteColumns(l, "public")
  const rows = verifiedEntries(book, selected, entry => {
    const fields = row(entry).map(String)
    fields.forEach(check)
    return Object.freeze({ number: entry.number, fields: Object.freeze(fields), partial: entry.source.state === "partial",
      requested: entry.source.url === entry.source.requested ? undefined : entry.source.requested })
  })
  requireValue(rows.length, "noContent")
  return Object.freeze({ label: l.quotes, headers: Object.freeze(headers), rows, skipped: book.quotes.length - rows.length })
}

export function readingSheets(table: CitationTable, es: boolean) {
  const l = labels(es)
  const { headers, row } = quoteColumns(l, "full")
  // ExcelJS stores primitive strings as text, also for =, +, @ and numbers
  // with leading zeros. No formulas are constructed from source data.
  return [
    { name: l.quotes, rows: [headers, ...table.entries.map(row)] },
    { name: l.sources, rows: [
      ["#", l.title, l.state, l.final, l.requested, l.accessed, l.same],
      ...table.sources.map(s => [s.number, s.title, l[s.state], s.time ? s.url : "", s.requested, s.time, s.sameAs ?? ""]),
    ] },
    { name: l.summary, rows: [
      [l.label, l.value], [l.title, table.topic || l.name], [l.summary, table.summary], [l.unique, table.unique],
      [l.passage, l.guide], [l.offset, l.offsets],
    ] },
  ]
}

async function wordReport(table: CitationTable, l: ReadingLabels) {
  const {
    Document, ExternalHyperlink, Footer, FootnoteReferenceRun, HeadingLevel, PageNumber, Packer, Paragraph, TextRun, AlignmentType, BorderStyle,
  } = await import("docx")
  const blue = "1851C9", muted = "536478", ink = "172332"
  const heading = (text: string) => new Paragraph({
    heading: HeadingLevel.HEADING_1, keepNext: true, spacing: { before: 300, after: 155 },
    children: [new TextRun({ text, font: "Georgia", size: 34, color: ink, bold: true })],
  })
  const label = (text: string) => new Paragraph({
    keepNext: true, spacing: { before: 185, after: 70 },
    children: [new TextRun({ text, color: blue, bold: true, size: 20 })],
  })
  const paragraph = (text: string, keepNext?: boolean) => new Paragraph({
    spacing: { line: 305, after: 115 }, widowControl: true, keepNext,
    children: [new TextRun({ text, color: ink, size: 23 })],
  })
  // Each line is literal document text. Never treat page data as Markdown
  // instructions, OOXML, fields, source headings or hyperlink destinations.
  const prose = (text: string) => text.replace(/\r\n?/g, "\n").split("\n").map(line => paragraph(line))
  const link = (url: string, keepNext?: boolean) => new Paragraph({
    spacing: { after: 100 }, keepLines: true, keepNext,
    children: [new ExternalHyperlink({ link: url, children: [
      new TextRun({ text: url, color: blue, size: 19, underline: {} }),
    ] })],
  })
  const topic = table.topic || l.name
  // Only cite the selected passage and its verified reading. The full URL
  // is literal in the note. The clickable destination stays in Sources.
  const footnotes = Object.fromEntries(table.entries.map(entry => {
    const body = citationReference(entry, l)
    return [entry.number, { children: [new Paragraph({
      spacing: { after: 55 }, children: [new TextRun({ text: body, font: "Calibri", size: 18, color: muted })],
    })] }]
  }))
  const rows: InstanceType<typeof Paragraph>[] = [
    label("SiraGPT    /    " + l.name),
    new Paragraph({ heading: HeadingLevel.TITLE, keepNext: true, spacing: { after: 150 },
      children: [new TextRun({ text: topic, size: 48, font: "Georgia", color: ink, bold: true })] }),
    paragraph([l.unique + " · " + table.unique, l.quotes + " · " + table.entries.length].join("      ")),
    new Paragraph({ children: [new TextRun({ text: l.guide, size: 20, color: muted })] }),
  ]
  if (table.summary) rows.push(heading(l.summary), ...prose(table.summary))
  rows.push(heading(l.quotes))
  for (const entry of table.entries) {
    const { number, source, passage, text, note } = entry
    rows.push(
      label(number + "    /    " + l.source + " [" + source.number + "]    ·    " + l.passage + " " + passage +
        (source.state === "partial" ? "    ·    " + l.partial : "")),
      new Paragraph({ spacing: { before: 65, after: 120, line: 335 }, indent: { left: 200, right: 120 },
        border: { left: { style: BorderStyle.SINGLE, color: "A7BFEF", size: 16, space: 10 } },
        widowControl: true, children: [new TextRun({ text, font: "Georgia", color: ink, size: 24 }), new FootnoteReferenceRun(number)] }),
    )
    if (note) rows.push(label(l.note), ...prose(note))
  }
  rows.push(heading(l.sources))
  for (const s of table.sources) {
    // Keep one source together without joining it to the following entry.
    // Repeat its number if long addresses force the redirect onto a new page.
    const redirected = s.url !== s.requested
    rows.push(label("[" + s.number + "]    " + s.title), paragraph(
      [l[s.state], ...(s.time ? [l.accessed + " · " + s.time.slice(0, 16).replace("T", " ")] : []),
        ...(s.sameAs ? [l.same + " [" + s.sameAs + "]"] : [])].join("    /    "), true),
    link(s.url, redirected || undefined))
    if (redirected) rows.push(label(l.requested + " [" + s.number + "]"), link(s.requested))
  }
  const footer = new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [
    new TextRun({ children: ["SiraGPT    /    ", PageNumber.CURRENT], size: 18, color: muted }),
  ] })] })
  const document = new Document({
    title: topic, creator: "SiraGPT", footnotes,
    styles: { default: { ...wordHeadingStyles(), document: { run: { font: "Calibri", size: 22, color: ink } } } },
    sections: [{ properties: { page: { margin: { top: 1120, bottom: 1120, left: 1260, right: 1260 } } },
      children: rows, footers: { default: footer } }],
  })
  return Packer.toBlob(document)
}

export async function makeReadingReport(book: Notebook, selected: readonly SourceLink[], format: ReportFormat, es: boolean) {
  const l = labels(es)
  const table = citationTable(book, selected)
  const blob = format === "ris" ? new Blob([readingReferences(table)], { type: "application/x-research-info-systems;charset=utf-8" })
    : format === "xlsx" ? await (await import("@/lib/xlsx-client")).createXlsxSheets(readingSheets(table, es), { filterHeader: true, wrapText: true })
    : format === "pptx" ? await (await import("./reader-slides")).readingSlides(table, l)
    : await wordReport(table, l)
  return resultFile(blob, table.topic || l.name, format, false)
}
