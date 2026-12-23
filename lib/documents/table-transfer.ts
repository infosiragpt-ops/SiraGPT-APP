import {
  checkText, MAX_BLOCKS, MAX_CELL_CHARS, MAX_CHARS, requireValue, type TextBlock,
} from "./model"
import { effectiveText, type Review } from "./history"
import { type Sheet, selectAddress } from "./sheet"
import { columnName, parseRows } from "./structured-text"
import { checkDelimitedValue, cellValue, simpleNumber } from "./formula"
import { validateCellInput } from "./cell-input"
import type { CellCondition } from "./workbook-condition"
import type { NumberSheet } from "./workbook-numbers"

export type TransferSource =
  | { mode: "draft"; text: string; tsv: boolean; formulas: boolean }
  | { mode: "sheet"; sheet: Sheet; blocks: readonly TextBlock[]; review: Review
      workbook?: { numbers?: NumberSheet; conditions?: readonly CellCondition[] } }

type VisitNumber = (index: number, row: number, column: number, value: string) => void

export function visibleRange(sheet: Sheet) {
  return columnName(sheet.columns[0]) + sheet.rows[0] + ":" + columnName(sheet.columns.at(-1)!) + sheet.rows.at(-1)
}

function sheetRows({ sheet, blocks, review }: Extract<TransferSource, { mode: "sheet" }>, range: string, visit?: VisitNumber) {
  const match = /^([A-Z]{1,3}\d{1,7}):([A-Z]{1,3}\d{1,7})$/i.exec(range.trim())
  requireValue(match, "transferRange")
  function corner(label: string) {
    const index = selectAddress(sheet, label)
    const cell = index === undefined ? undefined : blocks[index]?.cell
    requireValue(cell && cell.sheet === sheet.name, "transferRange")
    return cell
  }
  const first = corner(match[1]), last = corner(match[2])
  const height = last.row - first.row + 1, width = last.col - first.col + 1
  requireValue(height > 0 && width > 0 && width * height <= MAX_BLOCKS, "transferRange")
  const rows: string[][] = []
  for (let row = first.row; row <= last.row; row++) {
    const fields: string[] = []
    for (let col = first.col; col <= last.col; col++) {
      const index = sheet.byRow.get(row)?.get(col)
      // A protected, hidden, merged or absent cell must not move the next
      // value left or silently acquire a fabricated blank or a numeric zero.
      requireValue(index !== undefined, "transferRange")
      const block = blocks[index]
      requireValue(block?.cell?.sheet === sheet.name && block.cell.row === row && block.cell.col === col, "transferRange")
      requireValue(block.kind !== "formula" && !review.design.formulaCells?.has(index), "transferFormula")
      const action = review.design.wordReview?.get(index)
      requireValue(!block.revision && action !== "suggest" || action === "accept" || action === "reject", "transferPending")
      const value = effectiveText(block, index, review)
      if (block.inputRule) validateCellInput(value, block.inputRule)
      if (block.kind === "number" && value !== "") {
        if (review.value.has(index)) requireValue(simpleNumber(value), "invalidValue")
        visit?.(index, rows.length, fields.length, value)
      }
      fields.push(value)
    }
    rows.push(fields)
  }
  return rows
}

export function tableRows(source: TransferSource, range = "", visit?: VisitNumber) {
  const rows = source.mode === "sheet" ? sheetRows(source, range, visit)
    : parseRows(source.text.replace(/^\uFEFF/, ""), source.tsv ? "\t" : undefined)
  return checkTransferRows(rows, source.mode === "draft" && source.formulas)
}

export function checkTransferRows(rows: string[][], formulas = false) {
  const width = rows[0]?.length
  requireValue(width && rows.every(row => row.length === width), "invalidTable")
  requireValue(width <= 512 && width * rows.length <= MAX_BLOCKS, "limit")
  let characters = 0
  for (const row of rows) for (const value of row) {
    checkText(value, MAX_CELL_CHARS)
    requireValue((characters += value.length) <= MAX_CHARS, "limit")
    requireValue(!formulas || !value.startsWith("="), "transferFormula")
  }
  requireValue(rows.some(row => row.some(cell => cell.trim())), "noContent")
  return rows
}

// Use explicit quotes for every field, including blanks, alternate delimiters
// and embedded newlines. Quoting alone is not a spreadsheet formula guard.
export function delimitedTable(rows: string[][], delimiter: "," | "\t") {
  const text = rows.map(row => row.map(value => {
    checkDelimitedValue(value)
    return '"' + value.replace(/"/g, '""') + '"'
  }).join(delimiter)).join("\r\n") + "\r\n"
  checkText(text)
  return text
}

export async function workbookTable(rows: string[][], { category = false } = {}) {
  // Values always use the literal path. Preserve leading zeros, long
  // identifiers and formula-like text as strings even in the first row.
  const { createXlsxBlob } = await import("@/lib/xlsx-client")
  const data = rows.map((row, i) => row.map((value, j) =>
    i && !(category && j === 0) ? cellValue(value) : value))
  return createXlsxBlob(data, "Data", { filterHeader: true })
}

const jiraFields: Record<string, string> = {
  summary: "Summary", resumen: "Summary", titulo: "Summary",
  issuetype: "Issue Type", tipo: "Issue Type", tipodeincidencia: "Issue Type",
  description: "Description", descripcion: "Description",
  priority: "Priority", prioridad: "Priority",
  labels: "Labels", etiquetas: "Labels",
}

export function jiraTable([headings, ...data]: string[][]) {
  const header = headings.map(heading => {
    const key = heading.trim().toLowerCase().normalize("NFD").replace(/\p{M}|\s/gu, "")
    requireValue(Object.hasOwn(jiraFields, key), "transferJira")
    return jiraFields[key]
  })
  const summary = header.indexOf("Summary")
  requireValue(data.length && summary !== -1 && header.length === new Set(header).size &&
    data.every(row => row[summary].trim() && row[summary].length <= 255 && !/[\r\n]/.test(row[summary])), "transferJira")
  return [header, ...data]
}

export function escapeMarkup(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;")
}

export function tablePage([headings, ...data]: string[][], title: string, spanish: boolean) {
  const name = escapeMarkup(title)
  const field = (value: string) => escapeMarkup(value).replace(/\r\n?|\n/g, "<br>")
  const text = [
    '<!doctype html>', '<html lang="' + (spanish ? 'es' : 'en') + '">',
    '<head><meta charset="utf-8"><title>' + name + '</title></head>',
    '<body><h1>' + name + '</h1><table>',
    '<thead><tr>' + headings.map(value => '<th scope="col">' + field(value) + '</th>').join("") + '</tr></thead>',
    '<tbody>',
    ...data.map(row => '<tr>' + row.map(value => '<td>' + field(value) + '</td>').join("") + '</tr>'),
    '</tbody></table></body></html>', '',
  ].join("\n")
  checkText(text)
  return text
}
