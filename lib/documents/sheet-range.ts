import { validateCellInput } from "./cell-input"
import { simpleNumber } from "./formula-grammar"
import { planFormula } from "./formula-range"
import { editReview, effectiveText, type Review } from "./history"
import {
  DocumentProblem, MAX_CELL_CHARS, MAX_CHARS, requireValue,
  type CellAddress, type Design, type EditableCopy, type TextBlock,
} from "./model"
import { numericStats, reference, selectAddress, type Sheet } from "./sheet"
import { conditionContains } from "./workbook-condition"
import { listContains } from "./workbook-list"
import { adjustNumber, sequenceNumber, type Adjustment } from "./sheet-decimal"
import { checkSheetText } from "./sheet-rows"
import { parseRows } from "./structured-text"

export type TextAction = "upper" | "lower" | "trim" | "prefix" | "suffix" | "replace"
export type SortCommand = {
  mode: "sort"; primary: number; direction: "asc" | "desc"; secondary: number; tieDirection: "asc" | "desc"
  header: boolean; locale: "es" | "en"
}
export type RangeCommand =
  | SortCommand
  | { mode: "fill"; value: string }
  | { mode: "paste"; input: string }
  | { mode: "series"; first: string; step: string; order: "rows" | "cols" }
  | { mode: "math"; action: Adjustment; operand: string }
  | { mode: "text"; action: TextAction; value: string; replacement: string }
  | { mode: "formula"; input: string }

type Issue = "rangeGap" | "rangeKind" | "rangeRule" | "rangeShape" | "rangeInvalid" | "rangeNumber" | "rangePrecision" |
  "rangeLarge" | "rangeNoEdit" | "rangeExistingFormula" | "rangeTextSize" |
  "rangeSortWidth" | "rangeSortProtected" | "rangeSortMixed" | "rangeSortHeader" | "rangeSortStyle" | "rangeSortKey" | "rangeSortRows"

export class RangeProblem extends Error {
  constructor(readonly key: Issue, readonly cell = "") {
    super(key)
  }
}

export function rangeBox(a: CellAddress, b: CellAddress) {
  requireValue(a.sheet === b.sheet, "missingCell")
  const first = { sheet: a.sheet, row: Math.min(a.row, b.row), col: Math.min(a.col, b.col) }
  const last = { sheet: a.sheet, row: Math.max(a.row, b.row), col: Math.max(a.col, b.col) }
  const width = last.col - first.col + 1
  const height = last.row - first.row + 1
  const from = reference(first), to = reference(last)
  return { first, last, width, height, count: width * height, from, to, label: from === to ? from : from + ":" + to }
}

export type RangeBox = ReturnType<typeof rangeBox>
export function containsCell(box: RangeBox, cell: CellAddress) {
  return cell.sheet === box.first.sheet && cell.row >= box.first.row && cell.row <= box.last.row &&
    cell.col >= box.first.col && cell.col <= box.last.col
}

/** Return navigable locations for range-level changes without enabling
 * per-cell reset of a whole rule. Each changed filter arrow belongs to a
 * header. A pane-only edit is anchored once at the first selected header. */
export function sheetReviewCells(doc: EditableCopy, { lists, conditions, viewEdits }: Pick<Design, "lists" | "conditions" | "viewEdits">) {
  const ids = new Set<number>()
  if (doc.format !== "xlsx" || !(lists?.length || conditions?.length || viewEdits?.length)) return ids
  const views = new Map(viewEdits?.map(edit => {
    const anchor = edit.range.split(":")[0]
    const filterChanged = edit.filter !== !!doc.sheetViews?.get(edit.sheet)?.filter
    return [edit.sheet, { anchor, header: filterChanged ? Number(anchor.replace(/^[A-Z]+/, "")) : 0 }] as const
  }))
  doc.blocks.forEach(({ cell }, i) => {
    if (!cell) return
    const view = views.get(cell.sheet)
    // View edits always cover all columns in their header row.
    if (view && (view.header === cell.row || view.anchor === reference(cell)) ||
      lists?.some(rule => listContains(rule, cell)) || conditions?.some(rule => conditionContains(rule, cell))) ids.add(i)
  })
  return ids
}

export function locateRange(sheet: Sheet, blocks: readonly TextBlock[], start: string, end: string) {
  const at = (key: string) => {
    const i = selectAddress(sheet, key)
    const cell = i === undefined ? null : blocks[i]?.cell
    if (!cell || cell.sheet !== sheet.name || key.trim().toUpperCase() !== reference(cell)) throw new RangeProblem("rangeInvalid")
    return cell
  }
  return rangeBox(at(start), at(end))
}


type Entry = {
  index: number
  row: number
  col: number
  address: string
  before: string
  block: TextBlock
  formula: boolean
}

function transform(source: string, command: Extract<RangeCommand, { mode: "text" }>, address: string) {
  const { action, value, replacement } = command
  if (action === "upper") return source.toUpperCase()
  if (action === "lower") return source.toLowerCase()
  if (action === "trim") return source.trim()
  if (!value) throw new RangeProblem("rangeNoEdit")
  if (action === "prefix") return value + source
  if (action === "suffix") return source + value
  requireValue(action === "replace", "invalidValue")
  const tokens = source.split(value)
  if (source.length + (tokens.length - 1) * (replacement.length - value.length) > MAX_CELL_CHARS) {
    throw new RangeProblem("rangeTextSize", address)
  }
  return tokens.join(replacement)
}

function update(entry: Entry, box: RangeBox, command: Exclude<RangeCommand, { mode: "formula" | "sort" }>, rows?: string[][]) {
  const { block, address, before, row, col } = entry
  if (entry.formula) throw new RangeProblem("rangeExistingFormula", address)
  if (command.mode === "text") {
    if (block.kind !== "cell") throw new RangeProblem("rangeKind", address)
    return transform(before, command, address)
  }
  if (command.mode === "fill") return command.value
  if (command.mode === "paste") return rows![row][col]
  if (block.kind !== "number") throw new RangeProblem("rangeKind", address)
  try {
    if (command.mode === "math") return adjustNumber(before, command.action, command.operand)
    requireValue(command.mode === "series" && (command.order === "rows" || command.order === "cols"), "invalidValue")
    const offset = command.order === "rows" ? row * box.width + col : col * box.height + row
    return sequenceNumber(command.first, command.step, offset)
  } catch (error) {
    if (error instanceof DocumentProblem && error.code === "analysisPrecision") throw new RangeProblem("rangePrecision", address)
    throw new RangeProblem("rangeNumber", address)
  }
}

function validate(entry: Entry, value: string) {
  const { block, address } = entry
  const text = value.replace(/\r\n?/g, "\n")
  try {
    checkSheetText(text)
  } catch {
    throw new RangeProblem("rangeTextSize", address)
  }
  if (block.inputRule) {
    try { validateCellInput(text, block.inputRule) }
    catch { throw new RangeProblem("rangeRule", address) }
  } else if (block.kind === "boolean") {
    if (!/^(true|false)$/i.test(text)) throw new RangeProblem("rangeKind", address)
    return text.toUpperCase()
  } else if (block.kind === "number" && !simpleNumber(text)) throw new RangeProblem("rangeNumber", address)
  return text
}

// Suppress totals when even one cell is missing. Numeric-looking product
// labels and formulas are not literal numbers in an XLSX selection.
export function selectionStats(blocks: readonly TextBlock[], sheet: Sheet, box: RangeBox, state: Review) {
  if (box.count > 1000) return null
  try {
    const cells = entries(blocks, sheet, box, state)
    return numericStats(cells.filter(item => !item.formula).map(item => item.index), blocks, state.value, true)
  } catch { return null }
}

function entries(blocks: readonly TextBlock[], sheet: Sheet, box: RangeBox, state: Review) {
  const items: Entry[] = []
  for (let row = 0; row < box.height; row++) {
    const r = box.first.row + row
    for (let col = 0; col < box.width; col++) {
      const c = box.first.col + col
      const address = reference({ sheet: sheet.name, row: r, col: c })
      const index: number | undefined = sheet.byRow.get(r)?.get(c)
      if (index === undefined) throw new RangeProblem("rangeGap", address)
      const block = blocks[index]
      if (block?.cell?.sheet !== sheet.name || block.cell.row !== r || block.cell.col !== c || block.protectedText ||
        !["formula", "cell", "number", "boolean"].includes(block.kind)) throw new RangeProblem("rangeGap", address)
      const formula = block.kind === "formula" || !!state.design.formulaCells?.has(index)
      items.push({ index, block, row, col, address, formula, before: effectiveText(block, index, state) })
    }
  }
  return items
}

function sortedValues(
  doc: Pick<EditableCopy, "blocks" | "sheetAreas">, box: RangeBox, items: Entry[], state: Review, command: SortCommand,
) {
  const area = doc.sheetAreas?.get(box.first.sheet)
  const { primary, direction, secondary, tieDirection, header, locale } = command
  if (!area?.sortStyles || state.design.formulaCells?.size) throw new RangeProblem("rangeSortProtected")
  if (box.first.col !== 1 || box.width !== area.width) throw new RangeProblem("rangeSortWidth")
  if (!Number.isInteger(primary) || primary < 1 || primary > area.width || !Number.isInteger(secondary) ||
    secondary < 0 || secondary > area.width || secondary === primary || typeof header !== "boolean" ||
    !["es", "en"].includes(locale) || ![direction, tieDirection].every(v => v === "asc" || v === "desc")) {
    throw new RangeProblem("rangeSortKey")
  }
  if (area.filter && box.first.row === 1 && !header) throw new RangeProblem("rangeSortHeader")
  const skip = header ? 1 : 0
  if (box.height - skip < 2) throw new RangeProblem("rangeSortRows")
  const styleAt = (row: number) => row > area.height ? "" : area.sortStyles![row - 1]
  const format = styleAt(box.first.row + skip)
  const rows: Entry[][] = []
  for (let j = skip; j < box.height; j++) {
    if (format == null || styleAt(box.first.row + j) !== format) throw new RangeProblem("rangeSortStyle")
    const row = items.slice(j * box.width, (j + 1) * box.width)
    for (const cell of row) {
      if (cell.formula || cell.block.inputRule) throw new RangeProblem("rangeSortProtected")
      if (rows.length && rows[0][cell.col].block.kind !== cell.block.kind) throw new RangeProblem("rangeSortMixed", cell.address)
      if (cell.block.kind === "number" && !simpleNumber(cell.before)) throw new RangeProblem("rangeNumber", cell.address)
    }
    rows.push(row)
  }
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "accent" })
  function compare(a: Entry, b: Entry, order: "asc" | "desc") {
    if (!a.before.trim() || !b.before.trim()) return Number(!a.before.trim()) - Number(!b.before.trim())
    // Both sides are the same validated native type. Numbers are bounded
    // by Excel's 15 decimal digits. Preserve their exact source spelling.
    const n = a.block.kind === "number" ? Number(a.before) - Number(b.before)
      : a.block.kind === "boolean" ? Number(a.before === "TRUE") - Number(b.before === "TRUE")
      : collator.compare(a.before, b.before)
    return order === "asc" ? n : -n
  }
  rows.sort((a, b) => compare(a[primary - 1], b[primary - 1], direction) ||
    (secondary ? compare(a[secondary - 1], b[secondary - 1], tieDirection) : 0) || a[0].row - b[0].row)
  const result = [...items.slice(0, skip * box.width), ...rows.flat()]
  return result
}

/** Never mutate the source or the current review. Every target is preflighted
 * against its original address and native type, including interior cells the
 * on-screen grid omits. Only explicit formula mode can promote a number. */
export function planRange(
  doc: Pick<EditableCopy, "blocks" | "format" | "sheetAreas">, sheets: ReadonlyMap<string, Sheet>, state: Review,
  sheetName: string, start: string, end: string, command: RangeCommand,
) {
  const sheet = sheets.get(sheetName)
  requireValue(doc.format === "xlsx" && sheet && sheet.name === sheetName, "missingCell")
  const box = locateRange(sheet, doc.blocks, start, end)
  if (box.count > 1000) throw new RangeProblem("rangeLarge")
  const items = entries(doc.blocks, sheet, box, state)
  let review: Review
  let sorted: Entry[] | undefined
  if (command.mode === "formula") {
    const invalid = items.find(i => !(i.block.kind === "formula" || i.block.formulaTarget))
    if (invalid) throw new RangeProblem("rangeKind", invalid.address)
    review = planFormula(doc.blocks, sheets, state, items[0].index, command.input, box.to).review
  } else {
    const rows = command.mode === "paste" ? parseRows(command.input, "\t") : undefined
    if (rows && (rows.length !== box.height || rows.some(row => row.length !== box.width))) throw new RangeProblem("rangeShape")
    sorted = command.mode === "sort" ? sortedValues(doc, box, items, state, command) : undefined
    const edits = new Map<number, string>()
    let size = 0
    for (const [i, item] of items.entries()) {
      const next = validate(item, command.mode === "sort" ? sorted![i].before : update(item, box, command, rows))
      if (next === item.before) continue
      requireValue((size += next.length) <= MAX_CHARS, "limit")
      edits.set(item.index, next)
    }
    if (!edits.size) throw new RangeProblem("rangeNoEdit")
    review = editReview(state, doc.blocks, edits)
    size = 0
    for (const text of review.value.values()) requireValue((size += text.length) <= MAX_CHARS, "limit")
  }
  const changes = items.flatMap(({ index, address, block, before }, i) => {
    const after = effectiveText(block, index, review)
    return after === before ? [] : [{ index, address, before, after, ...(sorted && { source: sorted[i].address }), kind: command.mode === "formula" ? "formula" : block.kind }]
  })
  if (!changes.length) throw new RangeProblem("rangeNoEdit")
  return { box, changes, review }
}
