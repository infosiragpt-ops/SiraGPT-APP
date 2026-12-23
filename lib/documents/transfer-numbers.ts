import { simpleNumber } from "./formula-grammar"
import { requireValue } from "./model"
import { reference } from "./sheet"
import { checkTransferRows, tableRows, type TransferSource } from "./table-transfer"
import { conditionContains } from "./workbook-condition"
import { exactDisplayNumber, NUMBER_CODES, numericKind } from "./workbook-numbers"

export type TransferValues = "stored" | "shown" | "iso" | "native"
type Sample = { address: string; raw: string; text: string }
type TransferFormats = {
  calendar: 1900 | 1904
  dates: number
  unknown: boolean
  rounded: boolean
  canShow: boolean
  canIso: boolean
  dateColumns: ReadonlySet<number>
  samples: Sample[]
  convert: (mode: "iso" | "shown") => string[][]
}

/** Keep previews, filters and calculations on the original values. For a
 * direct text export only, collect exact labels at their original positions.
 * SPSS can store complete date columns as labeled categories or calendar days. */
export function transferInput(source: TransferSource, range = ""): { rows: string[][]; formats?: TransferFormats } {
  if (source.mode !== "sheet" || !source.workbook) return { rows: tableRows(source, range) }
  const { numbers, conditions } = source.workbook
  const changes: { row: number; column: number; text: string; date: boolean }[] = []
  const dateColumns = new Map<number, number>()
  const samples = new Map<string, Sample>()
  let dates = 0, unknown = false, rounded = false
  const rows = tableRows(source, range, (index, row, column, raw) => {
    if (!numbers) {
      unknown = true
      return
    }
    const cell = source.blocks[index].cell!
    const address = reference(cell)
    const edit = source.review.design.numberFormats?.get(index)
    const code = edit ? NUMBER_CODES[edit] : numbers.cells.get(address) ?? ""
    const kind = numericKind(code)
    const date = kind === "date"
    if (date) dates++
    const hidden = numbers.concealed?.has(address) || (numbers.hideZeros && Number(raw) === 0)
    if (kind === "general" && !hidden) return
    if (!numbers.writable || kind === "unknown" || hidden ||
      conditions?.some(rule => conditionContains(rule, cell)) || !simpleNumber(raw) || Object.is(Number(raw), -0)) {
      unknown = true
      return
    }
    const text = exactDisplayNumber(raw, code, numbers.date1904)
    if (text === undefined) {
      if (date) unknown = true
      else rounded = true
      return
    }
    if (text === raw) return
    if (date && row > 0) dateColumns.set(column, (dateColumns.get(column) ?? 0) + 1)
    if (!samples.has(kind)) samples.set(kind, { address, raw, text })
    changes.push({ row, column, text, date })
  })
  if (!unknown && !rounded && !changes.length) return { rows }
  // Do not recode a mixed numeric/text column or turn a date heading into
  // a case. Blank dates stay system missing. Other measures stay numeric.
  const canIso = dates > 0 && changes.filter(c => c.date && c.row > 0).length === dates &&
    [...dateColumns].every(([column, count]) =>
      rows.reduce((n, row, i) => n + Number(i > 0 && row[column] !== ""), 0) === count)
  const canShow = !unknown && !rounded && changes.length > 0
  return { rows, formats: {
    calendar: numbers?.date1904 ? 1904 : 1900, dates, unknown, rounded, canShow, canIso,
    dateColumns: new Set(canIso ? dateColumns.keys() : []),
    samples: [...samples.values()],
    convert(mode) {
      requireValue(mode === "iso" ? canIso : mode === "shown" && canShow, "transferRange")
      const copy = rows.map(row => row.slice())
      for (const { row, column, text, date } of changes) {
        if (mode === "shown" || date) copy[row][column] = text
      }
      return checkTransferRows(copy)
    },
  } }
}
