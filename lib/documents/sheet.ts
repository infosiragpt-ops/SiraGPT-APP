import { checkText, MAX_CELL_CHARS, MAX_CHARS, requireValue, type CellAddress, type Changes, type TextBlock } from "./model"
import { parseRows, columnName } from "./structured-text"
import { checkDelimitedValue, cellValue, simpleNumber } from "./formula"
import { decimalTotal } from "./sheet-decimal"
import { validateCellInput } from "./cell-input"
import { editReview, type Review } from "./history"

export type Sheet = {
  name: string
  rows: number[]
  columns: number[]
  byRow: Map<number, Map<number, number>>
  byColumn: Map<number, Map<number, number>>
}

export const reference = ({ row, col }: CellAddress) => columnName(col) + row

function put(axis: Sheet["byRow"], key: number, other: number, index: number) {
  const vector = axis.get(key) || new Map<number, number>()
  requireValue(!vector.has(other))
  vector.set(other, index)
  axis.set(key, vector)
}

// Never allocate a rectangle up to the maximum row / column in a sparse
// workbook. Only original, editable cells have an index into the overlay.
export function indexSheets(blocks: readonly TextBlock[]): Map<string, Sheet> {
  const sheets = new Map<string, Sheet>()
  for (const [index, { cell }] of blocks.entries()) {
    if (!cell) continue
    const { row, col, sheet: name } = cell
    requireValue(Number.isSafeInteger(row) && row >= 1 && row <= 1048576 &&
      Number.isSafeInteger(col) && col >= 1 && col <= 16384)
    let sheet = sheets.get(name)
    if (!sheet) {
      sheet = { name, rows: [], columns: [], byRow: new Map(), byColumn: new Map() }
      sheets.set(name, sheet)
    }
    put(sheet.byRow, row, col, index)
    put(sheet.byColumn, col, row, index)
  }
  for (const sheet of sheets.values()) {
    sheet.rows = [...sheet.byRow.keys()].sort((a, b) => a - b)
    sheet.columns = [...sheet.byColumn.keys()].sort((a, b) => a - b)
  }
  return sheets
}

export function selectAddress(sheet: Sheet, input: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(input.trim().toUpperCase())
  if (!match) return undefined
  const col = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
  return sheet.byRow.get(Number(match[2]))?.get(col)
}

export function neighboringIndex(sheet: Sheet, focus: CellAddress, key: string, jump = false) {
  const vertical = key === "ArrowDown" || key === "ArrowUp" || jump && (key === "Home" || key === "End")
  const vector = vertical ? sheet.byColumn.get(focus.col) : sheet.byRow.get(focus.row)
  if (!vector) return
  const keys = [...vector.keys()].sort((a, b) => a - b)
  const offset = keys.indexOf(vertical ? focus.row : focus.col)
  if (offset === -1) return
  if (key === "Home") return vector.get(keys[0])
  if (key === "End") return vector.get(keys[keys.length - 1])
  const delta = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1
  const index = jump ? (delta < 0 ? 0 : keys.length - 1) : offset + delta
  return vector.get(keys[index])
}

export function columnStats(sheet: Sheet, col: number, blocks: readonly TextBlock[], changed: Changes) {
  return numericStats(sheet.byColumn.get(col)?.values() ?? [], blocks, changed)
}

export function numericStats(indices: Iterable<number>, blocks: readonly TextBlock[], changed: Changes, strict = false) {
  const numbers: string[] = []
  for (const index of indices) {
    const block = blocks[index]
    const raw = changed.get(index) ?? block.text
    // Ignore formulas, boolean cells, headers and numeric-looking labels with
    // leading zeros. Totals describe literal values in editable cells only.
    if ((block.kind !== "number" && (strict || block.kind !== "cell")) || !simpleNumber(raw)) continue
    numbers.push(raw)
  }
  const count = numbers.length
  if (!count) return null
  const sum = decimalTotal(numbers)
  return { count, sum, average: sum / count }
}

/** Validate the complete paste before marking any row as edited. A hole in
 * a sparse/hidden range always rejects the block. Never compact around it. */
export function pasteSheet(
  doc: { blocks: readonly TextBlock[]; format: string },
  sheet: Sheet,
  start: number,
  state: Review,
  clipboard: string,
) {
  const address = doc.blocks[start]?.cell
  requireValue(address && address.sheet === sheet.name, "missingCell")
  requireValue(clipboard.length > 0, "noContent")
  const rows = parseRows(clipboard, "\t")
  const width = rows[0].length
  requireValue(rows.every(row => row.length === width), "invalidTable")
  const edits = new Map<number, string>()
  for (const [dy, values] of rows.entries()) {
    for (const [dx, raw] of values.entries()) {
      const index: number | undefined = sheet.byRow.get(address.row + dy)?.get(address.col + dx)
      requireValue(index !== undefined, "missingCell")
      const block: TextBlock = doc.blocks[index]
      requireValue(block.cell?.sheet === address.sheet && block.cell.row === address.row + dy &&
        block.cell.col === address.col + dx, "missingCell")
      const text = raw.replace(/\r\n?/g, "\n")
      checkText(text, MAX_CELL_CHARS)
      if (text === (state.value.get(index) ?? block.text)) continue
      if (doc.format === "csv" || doc.format === "tsv") checkDelimitedValue(text)
      if (block.kind === "formula" || state.design.formulaCells?.has(index)) {
        requireValue(typeof cellValue(text, true) === "object", "formula")
      } else if (block.inputRule) validateCellInput(text, block.inputRule)
      else if (block.kind === "number") requireValue(simpleNumber(text), "invalidValue")
      if (block.kind === "boolean") requireValue(/^(true|false)$/i.test(text), "invalidValue")
      edits.set(index, block.kind === "boolean" ? text.toUpperCase() : text)
    }
  }
  if (!edits.size) return null
  const next = editReview(state, doc.blocks, edits)
  let changed = 0
  for (const value of next.value.values()) requireValue((changed += value.length) <= MAX_CHARS, "limit")
  const end = { ...address, row: address.row + rows.length - 1, col: address.col + width - 1 }
  return { review: next, range: reference(address) + ":" + reference(end), count: edits.size }
}
