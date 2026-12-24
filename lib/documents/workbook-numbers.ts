import { simpleNumber } from "./formula-grammar"
import { designReview, type Review } from "./history"
import { requireValue, type Changes, type EditableCopy, type TextBlock } from "./model"
import { reference, type Sheet } from "./sheet"
import type { RangeBox } from "./sheet-range"
import { conditionContains, type CellCondition } from "./workbook-condition"

export const FORMAT_LIMIT = 1000
export const NUMBER_CODES = {
  general: "General", integer: "#,##0", decimal: "#,##0.00", percent: "0.00%", date: "yyyy-mm-dd",
  pen: '"S/" #,##0.00', usd: '"US$" #,##0.00',
} as const
export type NumberChoice = keyof typeof NUMBER_CODES
function isChoice(value: unknown): value is NumberChoice {
  return typeof value === "string" && Object.hasOwn(NUMBER_CODES, value)
}
export type NumberSheet = Readonly<{
  date1904: boolean
  hideZeros?: boolean
  concealed?: ReadonlySet<string>
  writable: boolean
  cells: ReadonlyMap<string, string>
}>
export type NumberEdits = ReadonlyMap<number, NumberChoice>
type Issue = "blocked" | "limit" | "cell" | "dateInvalid" | "unknown" | "same" | "conflict"
export class NumberProblem extends Error {
  constructor(readonly code: Issue, readonly cell = "") { super(code) }
}

// Decimal and date previews are stable across browser locales and time zones.
// Only these whole format strings are recognized. No user-provided expression
// is interpreted, including colors, locale switches or secondary sections.
const decimal = /^(#,##)?0(?:\.(0{1,4}))?$/
const percentage = /^0(?:\.(0{1,4}))?%$/
const money = /^(?:"(S\/|US\$|USD|PEN|\$|€|£) ?"|(\$|€|£)) ?(#,##)?0(?:\.(0{1,4}))?$/
const calendar = /^(?:yyyy(-|\/)mm\1dd|dd(-|\/)mm\2yyyy|mm(-|\/)dd\3yyyy)$/i

export function numericKind(code: string) {
  if (code === "General") return "general"
  if (!code || code.length > 32) return "unknown"
  if (code === "m/d/yy" || code === "yyyy\\-mm\\-dd" || calendar.test(code)) return "date"
  if (percentage.test(code)) return "percent"
  if (decimal.test(code)) return "decimal"
  if (money.test(code)) return "currency"
  return "unknown"
}

function isoDay(raw: string, date1904: boolean) {
  const day = Number(raw)
  // Excel emulates 1900-02-29, which never existed. Serial 0 in the
  // 1904 system really is 1904-01-01. Never discard a fractional day.
  if (!Number.isInteger(day) || day < (date1904 ? 0 : 1) || day > (date1904 ? 2957003 : 2958465) ||
    !date1904 && day === 60) return
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)
  return new Date(epoch + (day - Number(!date1904 && day > 60)) * 86400000).toISOString().slice(0, 10)
}

// Round the original decimal digits, including percentages scaled by 100,
// without floating-point multiplication or altering the stored string.
function render(raw: string, digits: number, group: boolean, shift: number, symbol = "") {
  const [whole, fraction = ""] = raw.replace(/^-/, "").split(".")
  const scale = digits + shift
  const significant = whole + fraction.padEnd(scale, "0").slice(0, scale)
  const rounded = BigInt(significant) + (Number(fraction[scale]) >= 5 ? BigInt(1) : BigInt(0))
  const n = String(rounded).padStart(digits + 1, "0")
  const integer = digits ? n.slice(0, -digits) : n
  return (raw.startsWith("-") && rounded ? "-" : "") + (symbol ? symbol + " " : "") +
    (group ? integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : integer) +
    (digits ? "." + n.slice(-digits) : "") + (shift ? "%" : "")
}

export function displayNumber(raw: string, code: string, date1904: boolean) {
  if (!simpleNumber(raw)) return
  const kind = numericKind(code)
  if (kind === "date") return isoDay(raw, date1904)
  if (kind === "general") return raw
  if (kind === "decimal") {
    const match = decimal.exec(code)!
    return render(raw, match[2]?.length ?? 0, !!match[1], 0)
  }
  if (kind === "percent") return render(raw, percentage.exec(code)![1]?.length ?? 0, false, 2)
  if (kind === "currency") {
    const match = money.exec(code)!
    return render(raw, match[4]?.length ?? 0, !!match[3], 0, match[1] ?? match[2])
  }
}

/** Only display a stored value as text if the selected precision keeps all
 * significant decimal places. Use the source digits even for percentages. */
export function exactDisplayNumber(raw: string, code: string, date1904: boolean) {
  const shown = displayNumber(raw, code, date1904)
  const kind = numericKind(code)
  if (shown === undefined || kind === "general" || kind === "date") return shown
  const places = (code.split(".")[1]?.match(/^0+/)?.[0].length ?? 0) + Number(kind === "percent") * 2
  return (raw.split(".")[1] ?? "").replace(/0+$/, "").length <= places ? shown : undefined
}

export function numberInfo(sheet: NumberSheet | undefined, address: string, raw: string, pending?: NumberChoice) {
  const code = pending ? NUMBER_CODES[pending] : sheet?.cells.get(address)
  if (code === undefined || !sheet || code === "General" && !pending) return
  const text = displayNumber(raw, code, sheet.date1904)
  const kind = numericKind(code)
  return { text, kind, date1904: sheet.date1904 }
}

export function checkNumber(sheet: NumberSheet | undefined, block: TextBlock | undefined, raw: string, formula: boolean,
  choice: NumberChoice, conditions: readonly CellCondition[]) {
  if (!sheet?.writable || !block?.cell || !Object.hasOwn(NUMBER_CODES, choice)) throw new NumberProblem("blocked")
  const address = reference(block.cell)
  if (block.kind !== "number" || block.protectedText || block.addedCell || formula || !simpleNumber(raw)) {
    throw new NumberProblem("cell", address)
  }
  if (conditions.some(rule => conditionContains(rule, block.cell!))) throw new NumberProblem("conflict", address)
  const code = sheet.cells.get(address) ?? ""
  if (numericKind(code) === "unknown") throw new NumberProblem("unknown", address)
  const before = displayNumber(raw, code, sheet.date1904)
  const after = displayNumber(raw, NUMBER_CODES[choice], sheet.date1904)
  if (before === undefined || after === undefined) throw new NumberProblem("dateInvalid", address)
  return { address, code, before, after }
}

export function planNumbers(doc: EditableCopy, sheet: Sheet, state: Review, box: RangeBox, choice: NumberChoice) {
  const info = doc.numberSheets?.get(sheet.name)
  if (doc.format !== "xlsx" || !info?.writable || box.first.sheet !== sheet.name || box.last.sheet !== sheet.name ||
    !isChoice(choice)) throw new NumberProblem("blocked")
  if (box.count > FORMAT_LIMIT || (box.last.row - box.first.row + 1) * (box.last.col - box.first.col + 1) > FORMAT_LIMIT) {
    throw new NumberProblem("limit")
  }
  const edits = new Map(state.design.numberFormats)
  const conditions = [...(doc.conditions?.get(sheet.name)?.existing ?? []), ...(state.design.conditions ?? [])]
  const changes = []
  for (let row = box.first.row; row <= box.last.row; row++) for (let col = box.first.col; col <= box.last.col; col++) {
    const index = sheet.byRow.get(row)?.get(col)
    if (index === undefined) throw new NumberProblem("cell", reference({ sheet: sheet.name, row, col }))
    const block = doc.blocks[index]
    const raw = state.value.get(index) ?? block.text
    const result = checkNumber(info, block, raw, !!state.design.formulaCells?.has(index), choice, conditions)
    const applied = edits.get(index)
    if (applied === choice || !applied && result.code === NUMBER_CODES[choice]) continue
    const before = applied ? displayNumber(raw, NUMBER_CODES[applied], info.date1904) : result.before
    if (result.code === NUMBER_CODES[choice]) edits.delete(index)
    else edits.set(index, choice)
    changes.push({ index, address: result.address, raw, before, after: result.after })
  }
  if (!changes.length) throw new NumberProblem("same")
  if (edits.size > FORMAT_LIMIT) throw new NumberProblem("limit")
  const review = designReview(state, { ...state.design, numberFormats: edits })
  return { box, changes, review, choice, date1904: info.date1904 }
}

// Reject a new day that would be ambiguous at the existing display
// precision. Other cells, including imported dates with hidden fractions,
// remain untouched. Formula text is handled by the ordinary formula checks.
export function validateDateEdits(sheets: ReadonlyMap<string, NumberSheet>, blocks: readonly TextBlock[],
  changes: Changes, formulas: ReadonlySet<number>) {
  for (const [index, value] of changes) {
    const block = blocks[index]
    if (!block?.cell || block.kind !== "number" || formulas.has(index) || value === block.text) continue
    const info = sheets.get(block.cell.sheet)
    const code = info?.cells.get(reference(block.cell))
    if (info && code && numericKind(code) === "date") requireValue(isoDay(value, info.date1904) && simpleNumber(value), "invalidValue")
  }
}

export function snapshotNumbers(format: string, edits?: NumberEdits) {
  const copy = new Map<number, NumberChoice>()
  if (edits === undefined) return copy
  requireValue(format === "xlsx" && edits instanceof Map && edits.size <= FORMAT_LIMIT, "protected")
  for (const [i, choice] of edits) {
    requireValue(Number.isInteger(i) && i >= 0 && isChoice(choice), "protected")
    copy.set(i, choice)
  }
  return copy
}
