import { simpleNumber } from "./formula"
import { checkText, requireValue, type Changes, type SheetChart, type TextBlock } from "./model"
import { indexSheets, selectAddress, type Sheet } from "./sheet"
import { columnName } from "./structured-text"

export const seriesColors = ["#185bd8", "#008878", "#b85706", "#8048ba", "#c0235a", "#536477"]
export const maxCategories = 120
export type ChartData = ReturnType<typeof chartData>

export function suggestedRange(sheet: Sheet) {
  const first = sheet.columns[0], start = sheet.rows[0]
  const last = Math.min(sheet.columns.at(-1)!, first + seriesColors.length)
  const end = Math.min(sheet.rows.at(-1)!, start + maxCategories)
  return columnName(first) + start + ":" + columnName(last) + end
}

/** Never read from an omitted/hidden cell, infer a blank as zero, or evaluate
 * workbook formulas. Rebuild the cache from the final overlay at export. */
export function chartData(blocks: readonly TextBlock[], changes: Changes, conversions: ReadonlySet<number> | undefined,
  spec: SheetChart, sheets: ReadonlyMap<string, Sheet> = indexSheets(blocks)) {
  requireValue(spec && (spec.kind === "column" || spec.kind === "line"), "unsupported")
  requireValue(typeof spec.title === "string" && spec.title.trim() && spec.title.length <= 100 &&
    !/[\t\n\r]/.test(spec.title), "chartTitle")
  checkText(spec.title)
  const sheet = sheets.get(spec.sheet)
  // Sheet names are the only text embedded in a reference. Validate the
  // workbook's own name, then quote it and double any internal apostrophe.
  requireValue(sheet && sheet.name.length <= 31 && !/^'|'$|[\u0000-\u001f\\/?*:[\]]/.test(sheet.name), "chartRange")
  requireValue(typeof spec.range === "string" && spec.range.length <= 24, "chartRange")
  const range = spec.range.trim().toUpperCase()
  const pair = /^([A-Z]{1,3}[1-9]\d{0,6}):([A-Z]{1,3}[1-9]\d{0,6})$/.exec(range)
  requireValue(pair, "chartRange")
  const a = selectAddress(sheet, pair[1]), b = selectAddress(sheet, pair[2])
  requireValue(a !== undefined && b !== undefined, "chartRange")
  const start = blocks[a].cell!, end = blocks[b].cell!
  const rows = end.row - start.row, columns = end.col - start.col
  requireValue(rows >= 2 && rows <= maxCategories && columns >= 1 && columns <= seriesColors.length, "chartRange")

  function read(row: number, col: number, numeric: boolean) {
    const index = sheet!.byRow.get(row)?.get(col)
    requireValue(index !== undefined, "chartRange")
    const value = changes.get(index) ?? blocks[index].text
    const kind = blocks[index].kind
    requireValue(!conversions?.has(index) && !blocks[index].protectedText, "chartValues")
    if (numeric) requireValue(kind === "number" && simpleNumber(value), "chartValues")
    else {
      requireValue((kind === "cell" || kind === "number") && value.length <= 100 &&
        value.trim() && !/[\t\n\r]/.test(value), "chartHeader")
      checkText(value)
    }
    return value
  }
  const prefix = "'" + sheet.name.replaceAll("'", "''") + "'!"
  function ref(col: number, header = false) {
    const name = "$" + columnName(col) + "$"
    return prefix + name + (header ? start.row : String(start.row + 1) + ":" + name + end.row)
  }
  const categories = Array.from({ length: rows }, (_, i) => read(i + start.row + 1, start.col, false))
  const series = Array.from({ length: columns }, (_, i) => {
    const col = start.col + i + 1
    const values = categories.map((_, n) => Number(read(n + start.row + 1, col, true)))
    return { label: read(start.row, col, false), labelRef: ref(col, true), valuesRef: ref(col), values, color: seriesColors[i] }
  })
  requireValue(new Set(series.map(item => item.label.trim().toLocaleLowerCase())).size === series.length, "chartHeader")
  return { kind: spec.kind, title: spec.title.trim(), range, categories, categoryRef: ref(start.col), series }
}
