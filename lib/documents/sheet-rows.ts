import {
  checkText, MAX_BLOCKS, MAX_CELL_CHARS, MAX_CHARS, MAX_TABLE_TEXT, requireValue, type EditableCopy,
  type SheetArea, type SheetRow, type TextBlock,
} from "./model"
import { simpleNumber } from "./formula"
import { columnName, parseRows } from "./structured-text"

export const MAX_ROWS_ADDED = 500
export const MAX_WORD_ROWS = 100
export const MAX_ROW_WIDTH = 64
export type RowPlan = Map<string, TextBlock[][]>

export function checkSheetText(value: string) {
  checkText(value, MAX_CELL_CHARS)
  // SpreadsheetML readers can decode these as control codes. Don't promise
  // literal round-trips that would depend on the choice of Office suite.
  requireValue(!/_x[0-9a-f]{4}_/i.test(value) && !value.includes("\r"), "encoding")
}

export function parseSheetRows(sheet: string, source: string, width: number, mode: boolean | "word") {
  requireValue(source.trim(), "noContent")
  const literal = mode === "word" || mode
  const parsed = parseRows(source, mode === "word" || source.includes("\t") || width === 1 ? "\t" : undefined)
  requireValue(parsed.length <= MAX_ROWS_ADDED, "limit")
  return parsed.map(row => {
    requireValue(row.length === width, "invalidTable")
    return { sheet, literal, values: row.map(value => value.replace(/\r\n?/g, "\n")) }
  })
}

// Preserve the original block indices. A new row is appended to the review
// even if it belongs to a physically earlier sheet. Reconcile by address after
// writing the package, never by global ordinal, cell contents or tab label alone.
export function planSheetRows(
  existing: readonly TextBlock[],
  areas: EditableCopy["sheetAreas"],
  rows?: readonly SheetRow[],
) {
  const plan: RowPlan = new Map()
  if (!rows?.length) return { blocks: existing, plan }
  requireValue(areas && Array.isArray(rows), "unsupported")
  requireValue(rows.length <= MAX_ROWS_ADDED, "limit")
  const blocks: TextBlock[] = [...existing]
  let total = existing.reduce((sum, block) => sum + block.text.length, 0)
  for (const { sheet, literal, values } of rows) {
    const area = areas.get(sheet)
    requireValue(area && area.width > 0 && area.width <= MAX_ROW_WIDTH, "protected")
    requireValue(typeof literal === "boolean" && Array.isArray(values) && values.length === area.width, "invalidTable")
    if (area.word) {
      requireValue(literal, "invalidTable")
      requireValue(rows.length <= MAX_WORD_ROWS, "limit")
    }
    const additions: TextBlock[][] = plan.get(sheet) ?? []
    const row: number = area.height + additions.length + 1
    requireValue(row <= 1_048_576 && blocks.length + values.length <= MAX_BLOCKS, "limit")
    const items: TextBlock[] = []
    for (const [i, text] of values.entries()) {
      requireValue(typeof text === "string", "invalidValue")
      if (area.word) {
        checkText(text, MAX_TABLE_TEXT)
        requireValue(!/[\r\n\t]/.test(text), "invalidTable")
      } else checkSheetText(text)
      requireValue((total += text.length) <= MAX_CHARS, "limit")
      const col = i + 1
      const numeric = !literal && simpleNumber(text)
      const block: TextBlock = area.word ? {
        kind: "paragraph", text, cell: { sheet, row, col }, location: sheet + " · " + columnName(col) + row,
        splitParagraphs: false, addedCell: true,
      } : {
        kind: numeric ? "number" : "cell", text, cell: { sheet, row, col },
        location: sheet + " · " + columnName(col) + row, formulaTarget: numeric, addedCell: true,
      }
      blocks.push(block)
      items.push(block)
    }
    additions.push(items)
    plan.set(sheet, additions)
  }
  return { blocks, plan }
}

// New Word cells have no physical paragraph in the original. Consume
// their text changes separately, leaving every old block index in place.
export function wordRowValues(blocks: readonly TextBlock[], start: number, changes: Map<number, string>) {
  const values = new Map<string, string[][]>()
  let total = 0
  for (let i = start; i < blocks.length; i++) {
    const block = blocks[i]
    requireValue(block.addedCell && block.cell && block.kind === "paragraph", "verify")
    const text = changes.has(i) ? changes.get(i)! : block.text
    requireValue(typeof text === "string" && !/[\r\n\t]/.test(text), "invalidTable")
    checkText(text, MAX_TABLE_TEXT)
    requireValue((total += text.length) <= MAX_CHARS, "limit")
    changes.delete(i)
    const { sheet, col } = block.cell
    const group = values.get(sheet) ?? []
    if (col === 1) group.push([])
    group.at(-1)!.push(text)
    values.set(sheet, group)
  }
  return values
}

export function rowsDocument(doc: EditableCopy, rows?: readonly SheetRow[]) {
  if (!rows?.length) return doc
  requireValue(doc.format === "xlsx" || doc.format === "docx", "unsupported")
  return { ...doc, blocks: planSheetRows(doc.blocks, doc.sheetAreas, rows).blocks }
}

export function verifyAreas(plan: RowPlan, before: ReadonlyMap<string, SheetArea>, after: ReadonlyMap<string, SheetArea>) {
  for (const [sheet, rows] of plan) {
    const old = before.get(sheet)
    const area = after.get(sheet)
    requireValue(old && area && area.width === old.width && area.height === old.height + rows.length &&
      old.filter === area.filter && old.database === area.database, "verify")
  }
}
