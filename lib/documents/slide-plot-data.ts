import { maxCategories, seriesColors } from "./chart"
import { parseRows } from "./structured-text"
import { simpleNumber } from "./formula"
import { checkText, requireValue, type Changes, type SheetChart, type SlidePlotKind, type SlidePlotOrientation, type TextBlock } from "./model"

export function chartLabel(value: string) {
  checkText(value, 100)
  requireValue(value.trim() && !/[\t\r\n]/.test(value) && !/^\s*[=+@]/.test(value), "chartHeader")
}

export function chartNameKey(value: string) {
  return value.trim().normalize("NFC").toLowerCase()
}

export type SlidePlot = ReturnType<typeof slidePlot>
export function slidePlot(rows: readonly string[][], kind: SheetChart["kind"], title: string, missingCorner = false) {
  requireValue(kind === "line" || kind === "column", "unsupported")
  return preparePlot(rows, kind, title, missingCorner)
}

export function validPie(values: readonly number[]) {
  return values.some(value => value > 0) && values.every(value => Number.isFinite(value) && value >= 0)
}

function preparePlot<K extends SlidePlotKind>(rows: readonly string[][], kind: K, title: string, missingCorner: boolean) {
  requireValue(title.trim() && title.length <= 100 && !/[\t\r\n]/.test(title), "chartTitle")
  chartLabel(title)
  const [headers, ...body] = rows
  requireValue(headers && headers.length >= 2 && headers.length <= seriesColors.length + 1
    && body.length >= 2 && body.length <= maxCategories && body.every(row => row.length === headers.length), "chartRange")
  const names = missingCorner ? headers.slice(1) : headers
  names.forEach(chartLabel)
  requireValue(new Set(names.map(chartNameKey)).size === names.length, "chartHeader")
  const categories = body.map(row => row[0])
  categories.forEach(chartLabel)
  const series = headers.slice(1).map((label, j) => {
    const values = body.map(row => {
      const text = row[j + 1]
      requireValue(simpleNumber(text), "chartValues")
      return Number(text)
    })
    return { label, values, color: seriesColors[j] }
  })
  if (kind === "pie") requireValue(series.length === 1 && validPie(series[0].values), "chartPie")
  return { title, kind, categories, series }
}

// Project only the literal cells of one chart. The title and each backing
// cell have stable block IDs even after slides are reordered or filtered.
export type SlidePlotFields = {
  id: string
  slide: string
  ordinal: number
  kind: SlidePlotKind
  orientation?: SlidePlotOrientation
  title?: number
  rows: Array<Array<number | undefined>>
}

export function slidePlotFields(blocks: readonly TextBlock[]) {
  const groups = new Map<string, SlidePlotFields>()
  for (const [index, block] of blocks.entries()) {
    if (!block.plot) continue
    const { id, type: kind, ordinal, row, col, ref, orientation } = block.plot
    const slide = block.location.split(" · ")[0]
    const group: SlidePlotFields = groups.get(id) ?? { id, kind, ordinal, slide, orientation, rows: [] }
    if (ref === "title") group.title = index
    else if (row && col) {
      const cells = group.rows[row - 1] ??= []
      cells[col - 1] = index
    }
    groups.set(id, group)
  }
  return Array.from(groups.values())
}

export function plotValues(group: SlidePlotFields, blocks: readonly TextBlock[], edits: Changes) {
  const get = (id?: number) => id === undefined ? "" : edits.get(id) ?? blocks[id].text
  return {
    rows: group.rows.map(row => Array.from(row, get)),
    title: group.title === undefined ? undefined : get(group.title),
  }
}

export function plotChanged(group: SlidePlotFields, edits: Changes) {
  return (group.title !== undefined && edits.has(group.title)) ||
    group.rows.some(row => row.some(index => index !== undefined && edits.has(index)))
}

export type PlotPreview = ReturnType<typeof preparePlot> & { orientation?: SlidePlotOrientation }
export function previewPlot(group: SlidePlotFields, blocks: readonly TextBlock[], edits: Changes, fallback: string): PlotPreview {
  const { rows, title } = plotValues(group, blocks, edits)
  const corner = group.rows[0][0]
  // PptxGenJS leaves A1 blank by default. Preserve this when reading such
  // a file, but never let an edit erase an existing table column name.
  const empty = !rows[0][0] && (corner === undefined || !blocks[corner].text)
  return { ...preparePlot(rows, group.kind, title ?? fallback, empty), orientation: group.orientation }
}

/** Resolve the whole clipboard rectangle before applying any overlay. */
export function pastedPlot(group: SlidePlotFields, top: number, left: number, text: string) {
  requireValue(text.length <= 96_000, "limit")
  const rows = parseRows(text, "\t")
  const edits = new Map<number, string>()
  for (const [i, row] of rows.entries()) {
    requireValue(row.length && row.length === rows[0].length, "invalidTable")
    for (const [j, value] of row.entries()) {
      const id = group.rows[top + i]?.[left + j]
      requireValue(id !== undefined && !edits.has(id), "chartRange")
      edits.set(id, value)
    }
  }
  requireValue(edits.size, "invalidTable")
  return edits
}
