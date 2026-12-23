import { checkText, MAX_BLOCKS, MAX_CHARS, MAX_TABLE_TEXT, requireValue, type TableAlign, type TextBlock, type WordTable } from "./model"
import { designReview, type Review } from "./history"
import { parseRows } from "./structured-text"
import { markdownBlocks } from "./markdown-table"

export const TABLE_THEMES = ["navy", "forest", "paper"] as const
export const CELL_ALIGN = ["left", "center", "right"] as const
export const MAX_TABLE_ROWS = 200
export const MAX_TABLE_COLUMNS = 12
export const MAX_TABLE_CELLS = 1200
export { MAX_TABLE_TEXT }
const MAX_TEXT = 150_000

function size(rows: number, cols: number) {
  requireValue(rows && cols, "invalidTable")
  requireValue(rows <= MAX_TABLE_ROWS && cols <= MAX_TABLE_COLUMNS && rows * cols <= MAX_TABLE_CELLS, "limit")
}

function validate(table: WordTable) {
  requireValue(table && Array.isArray(table.rows) && Array.isArray(table.align) && TABLE_THEMES.includes(table.theme) &&
    typeof table.header === "boolean", "invalidTable")
  const width = table.align.length
  size(table.rows.length, width)
  for (const side of table.align) requireValue(CELL_ALIGN.includes(side), "invalidTable")
  let length = 0
  for (const row of table.rows) {
    requireValue(Array.isArray(row) && row.length === width, "invalidTable")
    for (const text of row) {
      requireValue(typeof text === "string" && !/[\t\r\n]/.test(text), "invalidTable")
      checkText(text, MAX_TABLE_TEXT)
      requireValue((length += text.length) <= MAX_TEXT, "limit")
    }
  }
  return length
}

// Snapshot before the first await. Mutating a draft while Word is being
// assembled must not change the downloaded document or its expected text.
export function snapshotTables(blocks: readonly TextBlock[], source?: ReadonlyMap<number, WordTable>) {
  const tables = new Map<number, WordTable>()
  if (!source?.size) return tables
  requireValue(source.size <= 24, "limit")
  let cells = 0, total = 0
  for (const [index, table] of source) {
    requireValue(Number.isInteger(index) && blocks[index]?.tableAnchor && !blocks[index].tracking &&
      !blocks[index].protectedText && !blocks[index].revision, "protected")
    total += validate(table)
    cells += table.rows.length * table.align.length
    requireValue(total <= MAX_CHARS && cells <= 3000 && cells + blocks.length <= MAX_BLOCKS, "limit")
    tables.set(index, { ...(table.bibliography && { bibliography: true }), theme: table.theme,
      header: table.header, align: [...table.align], rows: table.rows.map(row => [...row]) })
  }
  return tables
}

export function changeTable(state: Review, blocks: readonly TextBlock[], index: number, table: WordTable | null) {
  const next = new Map(state.design.wordTables)
  requireValue(!state.design.wordReview?.has(index), "protected")
  if (table) next.set(index, next.get(index)?.bibliography ? { ...table, bibliography: true } : table)
  else if (!next.delete(index)) return state
  const wordTables = snapshotTables(blocks, next)
  return designReview(state, { ...state.design, wordTables })
}

export function blankTable(): WordTable {
  return { rows: Array.from({ length: 3 }, () => ["", "", ""]), align: ["left", "left", "left"], header: true, theme: "navy" }
}

export function changeTableShape(table: WordTable, axis: "row" | "col", at: number,
  action: "insert" | "remove" | "before" | "after"): WordTable {
  const height = table.rows.length, width = table.align.length
  const count = axis === "row" ? height : width
  requireValue(Number.isInteger(at) && at >= 0 && at < count, "invalidTable")
  const delta = action === "insert" ? 1 : action === "remove" ? -1 : 0
  size(height + (axis === "row" ? delta : 0), width + (axis === "col" ? delta : 0))
  function adjust<T>(items: readonly T[], blank: T) {
    const copy = [...items]
    if (action === "insert") copy.splice(at + 1, 0, blank)
    else if (action === "remove") copy.splice(at, 1)
    else {
      const target = at + (action === "before" ? -1 : 1)
      requireValue(target >= 0 && target < count, "invalidTable")
      copy.splice(target, 0, ...copy.splice(at, 1))
    }
    return copy
  }
  if (axis === "row") return { ...table, rows: adjust(table.rows, Array(width).fill("")) }
  return { ...table, rows: table.rows.map(row => adjust(row, "")), align: adjust<TableAlign>(table.align, "left") }
}

export function setTableCell(table: WordTable, row: number, col: number, value: string): WordTable {
  requireValue(Number.isInteger(row) && Number.isInteger(col) && table.rows[row]?.[col] !== undefined, "invalidTable")
  checkText(value, MAX_TABLE_TEXT)
  requireValue(!/[\t\r\n]/.test(value), "invalidTable")
  const rows = [...table.rows], line = [...rows[row]]
  line[col] = value
  rows[row] = line
  return { ...table, rows }
}

// An explicit import replaces a draft, never part of the source document.
// Clipboard input uses the complete rectangle at the active cell and grows
// the table to fit it. Formula-looking text remains literal Word text.
export function pasteTable(table: WordTable, text: string, origin?: { row: number; col: number }): WordTable {
  checkText(text, MAX_TEXT + MAX_TABLE_CELLS * 4)
  const markdown = !origin && !text.includes("\t") && text.includes("|") ? [...markdownBlocks(text.trim())] : []
  let rows: string[][]
  if (markdown.some(block => block.kind === "table")) {
    requireValue(markdown.length === 1 && markdown[0].kind === "table", "invalidTable")
    rows = markdown[0].rows
  } else rows = parseRows(text, origin || text.includes("\t") ? "\t" : undefined)
  const width = rows[0]?.length ?? 0
  size(rows.length, width)
  requireValue(rows.every(line => line.length === width), "invalidTable")
  const y = origin?.row ?? 0, x = origin?.col ?? 0
  requireValue(Number.isInteger(y) && Number.isInteger(x) && y >= 0 && x >= 0 && y < table.rows.length &&
    x < table.align.length, "invalidTable")
  const h = Math.max(y + rows.length, origin ? table.rows.length : 0)
  const w = Math.max(x + width, origin ? table.align.length : 0)
  size(h, w)
  const next = { ...table, align: Array.from({ length: w }, (_, i) => table.align[i] ?? "left"),
    rows: Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) =>
      rows[r - y]?.[c - x] ?? (origin && table.rows[r]?.[c]) ?? "")) }
  validate(next)
  return next
}
