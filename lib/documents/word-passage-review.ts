import { validateAnalysis, type Analysis, type Assignment, type Source } from "./word-categories"
import { wordHeadingStyles } from "./word-defaults"

export type PassageFilter = {
  primary: string
  secondary: string
  relation: "intersection" | "paragraph"
}

function order(a: Assignment, b: Assignment) {
  return a.paragraph - b.paragraph || a.start - b.start || a.end - b.end
}

/** A code assigned to one passage can overlap multiple other passages.
 * Count that assignment once, even when there are several matches. Never
 * use quoted text as identity: identical strings can occur side by side. */
export function reviewedPassages(state: Analysis, filter: PassageFilter) {
  const { primary, secondary, relation } = filter
  if (!primary || primary === secondary || !state.codes.some(c => c.guid === primary) ||
    (secondary && !state.codes.some(c => c.guid === secondary)) ||
    (relation !== "intersection" && relation !== "paragraph")) return []
  const candidates = state.links.filter(link => link.guid === primary || link.guid === secondary)
  if (!secondary) return candidates.sort(order)
  // The validated analysis has at most 300 assignments. Keep the predicate
  // symmetric so neither side can contribute a disjoint or unrelated row.
  return candidates.filter(a => candidates.some(b => a.guid !== b.guid && a.paragraph === b.paragraph &&
    (relation === "paragraph" || (a.start < b.end && b.start < a.end)))).sort(order)
}

export function passageCounts(rows: readonly Assignment[]) {
  return {
    paragraphs: new Set(rows.map(row => row.paragraph)).size,
    passages: new Set(rows.map(row => [row.paragraph, row.start, row.end].join("/"))).size,
    assignments: rows.length,
  }
}

const labels = {
  es: {
    title: "Pasajes codificados", paragraph: "Párrafo", paragraphs: "Párrafos", spans: "Pasajes", links: "Asignaciones",
    single: "Pasajes del código seleccionado.",
    intersection: "Cada asignación comparte texto con una del otro código en el mismo párrafo.",
    paragraphScope: "Ambos códigos aparecen en el mismo párrafo, aunque pueden corresponder a fragmentos distintos.",
    note: "Cada intervalo cuenta una vez como pasaje. Las posiciones se miden en unidades UTF-16 desde cero, sin incluir el extremo final.",
  },
  en: {
    title: "Coded passages", paragraph: "Paragraph", paragraphs: "Paragraphs", spans: "Passages", links: "Assignments",
    single: "Passages for the selected code.",
    intersection: "Each assignment shares text with one for the other code in the same paragraph.",
    paragraphScope: "Both codes appear in the same paragraph and may refer to different spans.",
    note: "Each distinct range counts as one passage. Positions are zero-based UTF-16 offsets with an exclusive end.",
  },
}

/** Only the on-screen passages and the names applied to them belong in
 * this file. Memos, descriptions, other text and Word metadata stay out. */
export async function passageReport(source: Source, state: Analysis, filter: PassageFilter, language: keyof typeof labels) {
  validateAnalysis(source, state)
  const rows = reviewedPassages(state, filter)
  if (!rows.length) throw new Error("No passages selected")
  const l = labels[language]
  const { paragraphs, passages, assignments } = passageCounts(rows)
  const names = new Map(state.codes.map(c => [c.guid, c.name]))
  const selected = [filter.primary, filter.secondary].filter(Boolean).map(key => names.get(key)!)
  const rule = !filter.secondary ? l.single : filter.relation === "intersection" ? l.intersection : l.paragraphScope
  const { Document, Paragraph, TextRun, Packer, Footer, HeadingLevel, AlignmentType, PageNumber } = await import("docx")
  const muted = "445775", ink = "18253B", blue = "204DB2"
  const title = (text: string, first = false) => new Paragraph({
    heading: first ? HeadingLevel.TITLE : HeadingLevel.HEADING_1,
    spacing: { before: first ? 0 : 300, after: 130 }, keepNext: true,
    children: [new TextRun({ text, font: "Georgia", color: ink, size: first ? 48 : 32 })],
  })
  const textLine = (text: string, color: string, size: number, emphatic = false) => new Paragraph({
    spacing: { line: 306, after: 110 }, keepNext: emphatic, widowControl: true,
    children: [new TextRun({ text, color, size, bold: emphatic })],
  })
  const body = [
    title(l.title, true), textLine(selected.join("   /   "), blue, 24, true),
    textLine([l.paragraphs + "  " + paragraphs, l.spans + "  " + passages, l.links + "  " + assignments].join("      "), ink, 22, true),
    textLine(rule, ink, 22), textLine(l.note, muted, 19),
  ]
  let previous: Assignment | undefined
  for (let i = 0; i < rows.length; ) {
    const row = rows[i++]
    if (row.paragraph !== previous?.paragraph) body.push(title(l.paragraph + " " + row.paragraph))
    // Collapse only equal ranges within this paragraph, keeping every label.
    const codes = [names.get(row.guid)!]
    while (i < rows.length && order(rows[i], row) === 0) codes.push(names.get(rows[i++].guid)!)
    body.push(textLine(codes.join("   /   ") + "     [" + row.start + ", " + row.end + ")", blue, 20, true))
    body.push(textLine(row.quote, ink, 23))
    previous = row
  }
  const footer = new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [
    new TextRun({ children: ["SiraGPT    /    ", PageNumber.CURRENT], size: 18, color: muted }),
  ] })] })
  return Packer.toBlob(new Document({
    creator: "SiraGPT", title: l.title,
    styles: { default: { ...wordHeadingStyles(), document: { run: { font: "Calibri", size: 22, color: ink } } } },
    sections: [{ properties: { page: { margin: { top: 1080, bottom: 1120, left: 1260, right: 1260 } } },
      children: body, footers: { default: footer } }],
  }))
}
