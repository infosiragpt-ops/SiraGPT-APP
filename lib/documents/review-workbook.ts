import { assertXlsxPreviewBounds, createXlsxSheets } from "@/lib/xlsx-client"
import { editReview, hasReviewChanges, type Review } from "./history"
import { compareDocuments, type Comparison } from "./comparison"
import { checkChanges, checkText, MAX_CELL_CHARS, MAX_SOURCE_BYTES, type EditableCopy, type TextBlock } from "./model"
import { loadWorkbook } from "./workbook"
import { all, openPackage, orderedParts, XL, type PackageData } from "./xml-package"
import { reference } from "./sheet"
import { conditionContains } from "./workbook-condition"
import { exactDisplayNumber, numericKind } from "./workbook-numbers"
import { simpleNumber } from "./formula-grammar"
import { columnName } from "./structured-text"

// The only data taken from a reviewer are literal proposals. Reconstruct
// every destination from the original copy, independently of row order.
export const limits = { bytes: 4_000_000, rows: 500, characters: 200_000, expanded: 8_000_000 }
const layout = {
  es: { sheet: "Revisión", metadata: "Archivo", columns: ["ID", "Ubicación", "Original", "Propuesta"],
    fields: ["SiraGPT · 1", "SHA-256", "Lote"] },
  en: { sheet: "Review", metadata: "File", columns: ["ID", "Location", "Original", "Proposal"],
    fields: ["SiraGPT · 1", "SHA-256", "Batch"] },
}
type Locale = keyof typeof layout
export type Issue = "versionInvalid" | "versionSize" | "none" | "invalid" | "large" | "mismatch" | "stale" | "empty" | "value" | "unavailable"
class IssueError extends Error {
  constructor(readonly reason: Issue) { super(reason) }
}
function check(value: unknown, reason: Issue = "invalid"): asserts value {
  if (!value) throw new IssueError(reason)
}
export function issue(error: unknown): Issue {
  return error instanceof IssueError ? error.reason : "unavailable"
}
type Entry = Readonly<{ index: number; id: string; location: string; before: string; numeric: boolean }>
export type Proposal = Entry & Readonly<{ after: string; beforeLabel?: string; afterLabel?: string }>
export type Source = Readonly<{
  document: EditableCopy
  digest: string
  batches: readonly (readonly Entry[])[]
  total: number
}>

function eligible(block: TextBlock) {
  if (block.protectedText || block.plot || block.choice || block.lockedList || block.revision?.length ||
      block.originalFootnotes?.length || block.originalComments?.length || block.lockedFootnotes ||
      !block.text.trim() || block.text.length > MAX_CELL_CHARS || /\r|_x[0-9a-f]{4}_/i.test(block.text)) return false
  if (block.kind === "number") return simpleNumber(block.text)
  return ["paragraph", "header", "footer", "slide", "cell"].includes(block.kind)
}

export async function prepare(document: EditableCopy): Promise<Source> {
  check(document.sourceDigest, "unavailable")
  let entries: Entry[] = [], chars = 0, total = 0
  const batches: Entry[][] = []
  for (const [index, block] of document.blocks.entries()) {
    if (!eligible(block)) continue
    if (entries.length && (entries.length === limits.rows || chars + block.text.length > limits.characters)) {
      batches.push(entries)
      entries = []
      chars = 0
    }
    const { cell } = block
    const location = cell ? cell.sheet + " · " + columnName(cell.col) + cell.row : block.location
    entries.push({
      index, id: "S" + String(index + 1).padStart(5, "0"), location,
      before: block.text, numeric: block.kind === "number",
    })
    chars += block.text.length
    total++
  }
  check(total, "none")
  batches.push(entries)
  return { document, digest: await document.sourceDigest(), batches, total }
}

export async function template(source: Source, batch: number, language: Locale) {
  const labels = layout[language]
  const entries = source.batches[batch]
  check(entries)
  const file = await createXlsxSheets([
    { name: labels.sheet, rows: [labels.columns, ...entries.map(({ id, location, before }) => [id, location, before, before])] },
    { name: labels.metadata, rows: [labels.fields, [source.document.format, source.digest, batch + 1]] },
  ], { filterHeader: true, wrapText: true, textEntryColumn: 4 })
  check(file.size <= limits.bytes, "large")
  return file
}

// A review book is untrusted. Parse it using the same bounded Office reader
// as a normal edit. Hidden rows, unsupported formulas and unreviewed cells
// cannot silently participate in the import.
type Row = (string | number)[]

// A spreadsheet date can arrive as the bare number 46033. An explicit
// text cell style is the only numeric entry convention in our template.
// Calc may round-trip the built-in "@" as an equivalent custom format.
async function checkNumericProposals(pkg: PackageData, sheet: string, rows: Set<number>) {
  if (!rows.size) return
  const styles = await pkg.xml("xl/styles.xml")
  const codes = new Map<string, string>([["49", "@"]])
  const formats = all(styles, XL, "numFmts")
  check(formats.length <= 1)
  for (const format of formats[0] ? all(formats[0], XL, "numFmt") : []) {
    const id = format.getAttribute("numFmtId") || ""
    check(/^\d+$/.test(id) && Number(id) >= 164 && !codes.has(id), "value")
    codes.set(id, format.getAttribute("formatCode") || "")
  }
  const groups = all(styles, XL, "cellXfs")
  check(groups.length === 1)
  const xfs = all(groups[0], XL, "xf")
  const page = (await orderedParts(pkg, "xl/workbook.xml")).find(entry => entry.element.getAttribute("name") === sheet)
  check(page)
  const xml = await pkg.xml(page.path)
  for (const cell of all(xml, XL, "c")) {
    const ref = /^D([1-9]\d*)$/.exec(cell.getAttribute("r") || "")
    if (!ref || !rows.has(Number(ref[1]))) continue
    const xf = xfs[Number(cell.getAttribute("s") ?? -1)]
    check(xf && codes.get(xf.getAttribute("numFmtId") || "") === "@" &&
      !/^(?:0|false)$/i.test(xf.getAttribute("applyNumberFormat") || ""), "value")
    rows.delete(Number(ref[1]))
  }
  check(!rows.size)
}
async function read(bytes: ArrayBuffer) {
  check(bytes.byteLength > 0 && bytes.byteLength <= limits.bytes, "large")
  const parts = assertXlsxPreviewBounds(bytes)
  check(parts.size <= 64 && Array.from(parts.values()).reduce((a, b) => a + b, 0) <= limits.expanded, "large")
  const book = await openPackage(bytes)
  const types = await book.xml("[Content_Types].xml")
  check(all(types, "*", "Override").some(part => part.getAttribute("PartName") === "/xl/workbook.xml" &&
    part.getAttribute("ContentType") === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"))
  const count = await loadWorkbook(book)
  check(count === 2 && book.skipped === book.blankCells && book.targets.length)
  const labels = book.targets[0].block.cell?.sheet === layout.es.sheet ? layout.es : layout.en
  const table: Row[] = [], info: Row[] = []
  const numericRows = new Set<number>()
  for (const { block: { cell, kind, protectedText, text } } of book.targets) {
    check(cell && !protectedText && (kind === "cell" || kind === "number"))
    const rows = cell.sheet === labels.sheet ? table : cell.sheet === labels.metadata ? info : null
    check(rows && cell.row <= (rows === table ? limits.rows + 1 : 2))
    if (cell.row === rows.length + 1) rows.push([])
    const row = rows[cell.row - 1]
    check(row && cell.col === row.length + 1 && cell.col <= (rows === table ? 4 : 3))
    if (kind === "number" && rows === table && cell.col === 4) {
      check(simpleNumber(text), "value")
      numericRows.add(cell.row)
    }
    row.push(kind === "number" ? Number(text) : text)
  }
  await checkNumericProposals(book, labels.sheet, numericRows)
  check(JSON.stringify(table.shift()) === JSON.stringify(labels.columns))
  check(JSON.stringify(info[0]) === JSON.stringify(labels.fields) && info[1]?.length === 3)
  return { table, metadata: info[1] }
}

export async function inspectProposals(source: Source, bytes: ArrayBuffer) {
  const { table, metadata: [format, digest, part] } = await read(bytes).catch(error => {
    throw error instanceof IssueError ? error : new IssueError("invalid")
  })
  check(format === source.document.format && digest === source.digest, "mismatch")
  check(typeof part === "number" && Number.isInteger(part) && part > 0 && part <= source.batches.length)
  const expected = source.batches[part - 1]
  check(table.length === expected.length)
  const remaining = new Map(expected.map(entry => [entry.id, entry]))
  const proposals: Proposal[] = []
  let count = 0
  for (const [id, location, before, input] of table) {
    check(typeof id === "string")
    const entry = remaining.get(id)
    check(entry && entry.location === location && entry.before === before)
    remaining.delete(id)
    if (input === undefined || input === "" || input === before) continue
    check(typeof input === "string" || entry.numeric, "value")
    const after = String(input)
    check(after.trim() && !after.includes("\r") && !/_x[0-9a-f]{4}_/i.test(after), "value")
    check(!entry.numeric || simpleNumber(after), "value")
    check((count += after.length) <= limits.characters && after.length <= MAX_CELL_CHARS, "large")
    try { checkText(after) } catch { throw new IssueError("value") }
    if (before !== after) proposals.push({ ...entry, after })
  }
  check(!remaining.size)
  check(proposals.length, "empty")
  return { part, proposals: proposals.sort((a, b) => a.index - b.index) }
}

export type Version = Readonly<{
  source: Source
  digest: string
  name: string
  comparison: Comparison
  numericConflict: boolean
  proposals: readonly Proposal[]
}>

// A second file need not share any provenance with the original. Only offer
// literal substitutions at identical addresses. Never transfer XML, styles,
// approvals, links, formulas, slide objects, cached values or review metadata.
function samePosition(a: TextBlock, b: TextBlock) {
  return a.kind === b.kind && a.location === b.location && a.cell?.sheet === b.cell?.sheet &&
    a.cell?.row === b.cell?.row && a.cell?.col === b.cell?.col && a.speaker === b.speaker &&
    a.frame?.part === b.frame?.part && a.frame?.id === b.frame?.id && a.fixedTabs === b.fixedTabs &&
    a.wordParagraph?.level === b.wordParagraph?.level
}

function sameStructure(a: EditableCopy, b: EditableCopy) {
  return a.blocks.length === b.blocks.length && a.worksheetCount === b.worksheetCount &&
    a.slides?.length === b.slides?.length && a.skipped === b.skipped &&
    a.blocks.every((block, i) => samePosition(block, b.blocks[i]) &&
      a.speakerNotes?.get(i) === b.speakerNotes?.get(i))
}

function numberStyle(doc: EditableCopy, cell: NonNullable<TextBlock["cell"]>) {
  const sheet = doc.numberSheets?.get(cell.sheet)
  const address = reference(cell)
  const code = sheet?.cells.get(address) ?? ""
  const kind = numericKind(code)
  const unit = kind === "date" ? (sheet?.date1904 ? "1904" : "1900")
    : kind === "currency" ? code : kind === "general" ? "decimal" : kind
  function label(raw: string) {
    if (!sheet?.writable || sheet.concealed?.has(address) || (sheet.hideZeros && Number(raw) === 0) ||
        doc.conditions?.get(cell.sheet)?.existing.some(rule => conditionContains(rule, cell))) return
    const shown = exactDisplayNumber(raw, code, sheet.date1904)
    return shown !== undefined && kind === "date" ? shown + " · " + unit : shown
  }
  return { code, unit, label, hideZeros: !!sheet?.hideZeros }
}

// Serial values are not portable between the two Excel epochs. Account
// for a changed meaning even when the underlying number is identical.
// Fail the whole transfer on unknown units, rounding or hidden fractions.
function incompatibleNumbers(a: EditableCopy, b: EditableCopy) {
  if (a.format !== "xlsx") return false
  return a.blocks.some((before, i) => {
    const after = b.blocks[i]
    if (!before.cell || before.kind !== "number" || !after || !samePosition(before, after)) return false
    const from = numberStyle(a, before.cell)
    const to = numberStyle(b, before.cell)
    if (before.text === after.text && from.code === to.code && from.unit === to.unit &&
        (from.hideZeros === to.hideZeros || Number(before.text) !== 0)) return false
    return from.unit !== to.unit || !from.label(before.text) || !to.label(after.text) || !from.label(after.text)
  })
}

function positionalEdits(source: Source, other: EditableCopy, diff: Comparison): Proposal[] {
  const { document: original } = source
  if (!diff.differences.length || diff.differences.length > limits.rows || diff.approximate || diff.omitted ||
      !sameStructure(original, other) || diff.differences.some(change =>
        change.kind !== "updated" || change.before?.location !== change.after?.location ||
        change.before?.kind !== change.after?.kind)) return []

  const byIndex = new Map(source.batches.flat().map(row => [row.index, row]))
  const proposals: Proposal[] = []
  let characters = 0
  for (const [index, block] of other.blocks.entries()) {
    if (block.text === original.blocks[index].text) continue
    const row = byIndex.get(index)
    if (!row || !eligible(block) || block.tracking || original.blocks[index].tracking ||
        (characters += block.text.length) > limits.characters) return []
    const style = row.numeric && original.format === "xlsx" && block.cell ? numberStyle(original, block.cell) : null
    proposals.push({ ...row, after: block.text,
      ...(style && { beforeLabel: style.label(row.before), afterLabel: style.label(block.text) }) })
  }
  // A realignment of repeated text must not silently become a positional edit.
  return proposals.length === diff.differences.length ? proposals : []
}

export async function inspectVersion(source: Source, name: string, input: ArrayBuffer): Promise<Version> {
  const { document: original } = source
  check(name.toLowerCase().endsWith("." + original.format) && input.byteLength, "versionInvalid")
  check(input.byteLength <= MAX_SOURCE_BYTES, "versionSize")
  const { openDocumentBytes } = await import("./studio")
  const other = await openDocumentBytes(name, input).catch(() => { throw new IssueError("versionInvalid") })
  check(other.format === original.format && other.sourceDigest, "versionInvalid")
  const digest = await other.sourceDigest()
  const comparison = compareDocuments(original, other)
  comparison.sameBytes = digest === source.digest
  const numericConflict = !comparison.sameBytes && incompatibleNumbers(original, other)
  return { source, name, digest, comparison, numericConflict,
    proposals: numericConflict ? [] : positionalEdits(source, other, comparison) }
}

export function compatible(state: Review) {
  const { wordReview, formulaCells, ...design } = state.design
  if (formulaCells?.size || (wordReview && Array.from(wordReview.values()).some(action => action !== "suggest"))) return false
  return !hasReviewChanges({ ...state, value: new Map(), design })
}

/** Validate the complete chosen set, including the actual native write,
 * before exposing a single undo step. There is no download or server write. */
export async function applyProposals(
  source: Source, doc: EditableCopy, state: Review, part: number | Version, selected: readonly Proposal[],
) {
  check(source.document === doc && compatible(state), "stale")
  if (typeof part !== "number") {
    check(part.source === source && selected.length <= limits.rows && selected.every(row => part.proposals.includes(row)), "stale")
  }
  const entries = typeof part === "number" ? source.batches[part - 1] : source.batches.flat()
  check(entries && selected.length && selected.length <= entries.length)
  const baseline = new Map(entries.map(entry => [entry.index, entry]))
  const edits = new Map<number, string>()
  for (const { index, id, before, location, after } of selected) {
    const entry = baseline.get(index)
    check(entry && entry.id === id && entry.before === before && entry.location === location && !edits.has(index))
    check(doc.blocks[index]?.text === before && !state.value.has(index) && !state.design.wordReview?.has(index), "stale")
    check(after !== before && after.trim() && (!entry.numeric || simpleNumber(after)) && after.length <= MAX_CELL_CHARS, "value")
    edits.set(index, after)
  }
  try {
    checkChanges(doc.blocks, edits)
    const next = editReview(state, doc.blocks, edits)
    const saved = await doc.save(next.value, next.design)
    if (typeof part !== "number") {
      const { openDocumentBytes } = await import("./studio")
      const reopened = await openDocumentBytes("checked." + doc.format, await saved.arrayBuffer())
      check(sameStructure(doc, reopened) && reopened.blocks.every(({ text }, i) =>
        text === (next.value.get(i) ?? doc.blocks[i].text)), "value")
    }
    return next
  } catch {
    throw new IssueError("value")
  }
}
