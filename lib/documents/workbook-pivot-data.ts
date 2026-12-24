import { checkText, requireValue, type Changes, type TextBlock } from "./model"
import { simpleNumber } from "./formula"
import { analyzeTable, emptyTablePlan } from "./table-analysis"
import { indexSheets, reference, selectAddress } from "./sheet"
import { all, first, orderedParts, XL, type PackageData } from "./xml-package"
import { BOOK } from "./workbook-tabs"

export const PIVOT_LIMITS = Object.freeze({ rows: 2000, columns: 12, cells: 6000, groups: 200 })
export const PIVOT_OPERATIONS = ["sum", "count", "min", "max", "average"] as const
export type PivotOperation = (typeof PIVOT_OPERATIONS)[number]
export type PivotSpec = Readonly<{
  sheet: string
  range: string
  name: string
  group: number
  value: number
  operation: PivotOperation
  caption: string
  totalLabel: string
}>
type Column = Readonly<{ name: string; kind: "text" | "number"; distinct: number }>
type Measures = Pick<PivotSpec, "group" | "value" | "operation" | "caption" | "totalLabel">
export type PivotSource = Readonly<{
  columns: readonly Column[]
  rows: number
  preview: (options: Measures) => readonly (readonly [string, string | number])[]
}>
export type SourceRange = Pick<PivotSpec, "sheet" | "range">
export type PivotData = {
  source: PivotSource
  values: string[][]
  indices: number[][]
  range: string
  sheet: string
}

const fold = (name: string) => name.normalize("NFC").toUpperCase()
const enabled = (node: Element, name: string) => /^(?:1|true)$/i.test(node.getAttribute(name) || "")

function label(value: string) {
  requireValue(typeof value === "string" && value.length > 0 && value.length <= 255 && value.trim() === value &&
    !/[\r\n\t]|_x[0-9a-f]{4}_/i.test(value), "chartHeader")
  checkText(value)
}

function color(node: Element | undefined | null, fallback: string) {
  if (!node) return fallback
  const rgb = node.getAttribute("rgb")
  if (rgb && /^(?:[0-9a-f]{2})?[0-9a-f]{6}$/i.test(rgb)) return rgb.slice(-6).toLowerCase()
  const theme = node.getAttribute("theme"), indexed = node.getAttribute("indexed")
  if (theme === "0" || indexed === "1" || indexed === "9") return "ffffff"
  if (theme === "1" || indexed === "0" || indexed === "8") return "000000"
  if (enabled(node, "auto") || indexed === "64") return fallback
  return undefined
}

// Numbers and labels must represent the actual displayed cells. In particular,
// a custom number format such as ;;; may suppress a value without hiding the row.
async function checkSourceStyles(pkg: PackageData, sheet: XMLDocument, refs: Set<string>) {
  const styles = pkg.zip.file("xl/styles.xml") ? await pkg.xml("xl/styles.xml") : undefined
  const cellStyles = styles && first(styles, XL, "cellXfs")
  const fonts = styles && first(styles, XL, "fonts")
  const fills = styles && first(styles, XL, "fills")
  const custom = new Set(styles && all(styles, XL, "numFmt").map(n => Number(n.getAttribute("numFmtId"))))
  const shared = pkg.zip.file("xl/sharedStrings.xml") ? all(await pkg.xml("xl/sharedStrings.xml"), XL, "si") : []
  const used = new Set<number>()
  for (const row of all(sheet, XL, "row")) {
    const cells = Array.from(row.children).filter(c => refs.has(c.getAttribute("r") || ""))
    if (!cells.length) continue
    requireValue(!enabled(row, "collapsed"), "protected")
    for (const cell of cells) {
      const style = Number(cell.getAttribute("s") ?? row.getAttribute("s") ?? 0)
      requireValue(Number.isSafeInteger(style) && style >= 0 && !first(cell, XL, "f"), "protected")
      const string = cell.getAttribute("t") === "s" ? shared[Number(first(cell, XL, "v")?.textContent)] : cell
      requireValue(string && !first(string, XL, "rPr"), "protected")
      used.add(style)
    }
  }
  for (const index of used) {
    if (!cellStyles && index === 0) continue
    const style = cellStyles?.children[index]
    const number = Number(style?.getAttribute("numFmtId") ?? 0)
    const lock = style && first(style, XL, "protection")
    requireValue(style && style.localName === "xf" && Number.isInteger(number) && number >= 0 && number <= 8 && !custom.has(number) &&
      (!lock || !enabled(lock, "hidden")), "protected")
    const font = fonts?.children[Number(style.getAttribute("fontId"))]
    const ink = font && first(font, XL, "color")
    const fill = fills?.children[Number(style.getAttribute("fillId"))]
    const paper = fill && first(fill, XL, "fgColor")
    const foreground = color(ink, "000000"), background = color(paper, "ffffff")
    requireValue(foreground && background && foreground !== background, "protected")
  }
}

function analyze(columns: readonly Column[], rows: string[][], options: Measures) {
  const { group, value, operation, caption, totalLabel } = options
  requireValue(Number.isInteger(group) && columns[group]?.kind === "text" &&
    Number.isInteger(value) && columns[value]?.kind === "number" && PIVOT_OPERATIONS.includes(operation), "analysisColumn")
  requireValue(columns[group].distinct <= PIVOT_LIMITS.groups, "analysisSize")
  label(caption)
  label(totalLabel)
  requireValue(!columns.some(c => fold(c.name) === fold(caption)) &&
    !rows.slice(1).some(row => fold(row[group]) === fold(totalLabel)), "chartHeader")
  const result = analyzeTable(rows, {
    ...emptyTablePlan(), summary: { group, across: null, operation, value, order: "source", totals: true },
  }, "en", { measure: caption, total: totalLabel, empty: "" }).rows
  requireValue(result[0][1] === caption && result[result.length - 1][0] === totalLabel, "chartHeader")
  return result
}

export function pivotRows(data: PivotData, options: Measures) {
  return analyze(data.source.columns, data.values, options)
}

/** A rectangular source is a physical view, not an extraction of every
 * non-empty cell. Each address has to resolve to a visible literal target. */
export async function pivotData(pkg: PackageData, selection: SourceRange, edits?: Changes, formulas?: ReadonlySet<number>) {
  const { sheet, range } = selection
  const targets = pkg.targets.map(t => t.block)
  const tab = indexSheets(targets).get(sheet)
  const pair = typeof range === "string" && /^([A-Z]{1,3}[1-9]\d{0,6}):([A-Z]{1,3}[1-9]\d{0,6})$/.exec(range.trim().toUpperCase())
  requireValue(tab && pair, "chartRange")
  const a = selectAddress(tab, pair[1]), b = selectAddress(tab, pair[2])
  requireValue(a !== undefined && b !== undefined, "chartRange")
  const from = targets[a].cell!, to = targets[b].cell!
  const height = to.row - from.row, width = to.col - from.col + 1
  requireValue(width >= 2 && height >= 1, "chartRange")
  requireValue(height <= PIVOT_LIMITS.rows && width <= PIVOT_LIMITS.columns &&
    (height + 1) * width <= PIVOT_LIMITS.cells, "analysisSize")
  const part = (await orderedParts(pkg, BOOK)).find(p => p.element.getAttribute("name") === sheet)
  requireValue(part && (part.element.getAttribute("state") ?? "visible") === "visible", "protected")
  const xml = await pkg.xml(part.path)
  requireValue(!["mergeCells", "filterColumn", "conditionalFormatting", "tableParts", "sheetProtection"].some(k => first(xml, XL, k)) &&
    !all(xml, XL, "sheetPr").some(el => enabled(el, "filterMode")) &&
    !all(xml, XL, "sheetFormatPr").some(el =>
      Number(el.getAttribute("defaultRowHeight") ?? 1) === 0 || Number(el.getAttribute("defaultColWidth") ?? 1) === 0) &&
    !all(xml, XL, "sheetView").some(el => /^(?:false|0)$/i.test(el.getAttribute("showZeros") || "")) &&
    !all(xml, XL, "col").some(col => Number(col.getAttribute("min")) <= to.col && Number(col.getAttribute("max")) >= from.col &&
      (enabled(col, "collapsed") || Number(col.getAttribute("style") || 0) !== 0)), "protected")

  const indices: number[][] = [], values: string[][] = []
  const refs = new Set<string>()
  for (let y = from.row; y <= to.row; y++) {
    const indicesRow: number[] = [], dataRow: string[] = []
    for (let x = from.col; x <= to.col; x++) {
      const index: number | undefined = tab.byRow.get(y)?.get(x)
      requireValue(index !== undefined && !formulas?.has(index), "chartRange")
      const cell: TextBlock = targets[index]
      requireValue((cell.kind === "cell" || cell.kind === "number") && !cell.nativeRuns, "chartValues")
      const text: string = edits?.get(index) ?? cell.text
      if (cell.kind === "number") requireValue(y !== from.row && simpleNumber(text), "analysisNumber")
      else label(text)
      refs.add(reference(cell.cell!))
      indicesRow.push(index)
      dataRow.push(text)
    }
    indices.push(indicesRow)
    values.push(dataRow)
  }
  await checkSourceStyles(pkg, xml, refs)
  requireValue(new Set(values[0].map(fold)).size === width, "chartHeader")
  const columns: Column[] = values[0].map((name, x) => {
    const kind = targets[indices[1][x]].kind
    const items = new Map<string, string>()
    for (let y = 1; y <= height; y++) {
      requireValue(targets[indices[y][x]].kind === kind, "chartValues")
      const value = values[y][x]
      if (kind === "number") items.set(String(Number(value)), value)
      else {
        const key = fold(value)
        requireValue(!items.has(key) || items.get(key) === value, "chartValues")
        items.set(key, value)
      }
    }
    return Object.freeze({ name, kind: kind === "number" ? "number" : "text", distinct: items.size })
  })
  requireValue(columns.some(c => c.kind === "number") && columns.some(c => c.kind === "text"), "analysisColumn")
  const source: PivotSource = Object.freeze({
    columns: Object.freeze(columns), rows: height,
    preview: (options: Measures) => analyze(columns, values, options).map(([key, value], i) =>
      [key, i ? Number(value) : value] as const),
  })
  return { indices, values, source, sheet, range: reference(from) + ":" + reference(to) }
}
