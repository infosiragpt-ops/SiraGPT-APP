import { chartData, type ChartData } from "./chart"
import { indexSheets } from "./sheet"
import { linkedChartParts, refreshLinkedChart } from "./workbook-linked-charts"
import { BOOK, registerWorksheet } from "./workbook-tabs"
import { DocumentProblem, requireValue, type Changes, type SheetChart } from "./model"
import { all, attribute, DRAW, first, orderedParts, REL, RID, XL, type PackageData } from "./xml-package"

const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart"
const XDR = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

// Every interpolated name/value is either generated here or written as
// escaped character data. References can only originate from chartData().
function points(type: "num" | "str", reference: string, values: readonly (number | string)[], cache: boolean) {
  const opening = '<c:' + type + 'Ref><c:f>' + escape(reference) + '</c:f>'
  if (!cache) return opening + '</c:' + type + 'Ref>'
  const items = values.map((value, i) =>
    '<c:pt idx="' + i + '"><c:v>' + escape(String(value)) + '</c:v></c:pt>').join("")
  return opening + '<c:' + type + 'Cache>' +
    (type === "num" ? '<c:formatCode>General</c:formatCode>' : '') +
    '<c:ptCount val="' + values.length + '"/>' + items + '</c:' + type + 'Cache></c:' + type + 'Ref>'
}

const chartStart = header + '<c:chartSpace xmlns:c="' + CHART + '" xmlns:a="' + DRAW + '">'
function chartXml(data: ChartData, cache = true) {
  const bar = data.kind === "column"
  const item = bar ? "barChart" : "lineChart"
  const categories = points("str", data.categoryRef, data.categories, cache)
  const series = data.series.map((s, i) => {
    const fill = '<a:solidFill><a:srgbClr val="' + s.color.slice(1) + '"/></a:solidFill>'
    // Calc can reflect a negative column above the zero axis if this is omitted.
    const style = bar ? '<c:spPr>' + fill + '<a:ln><a:noFill/></a:ln></c:spPr><c:invertIfNegative val="0"/>' :
      '<c:spPr><a:ln w="28575">' + fill + '</a:ln></c:spPr>' +
      '<c:marker><c:symbol val="' + (data.categories.length > 30 ? 'none' : 'circle') +
      '"/><c:size val="5"/><c:spPr>' + fill + '<a:ln>' + fill + '</a:ln></c:spPr></c:marker>'
    return '<c:ser><c:idx val="' + i + '"/><c:order val="' + i + '"/><c:tx>' +
      points("str", s.labelRef, [s.label], cache) + '</c:tx>' + style +
      '<c:cat>' + categories + '</c:cat><c:val>' + points("num", s.valuesRef, s.values, cache) +
      '</c:val>' + (bar ? '' : '<c:smooth val="0"/>') + '</c:ser>'
  }).join("")
  const scale = '<c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/>'
  const ticks = '<c:majorTickMark val="none"/><c:minorTickMark val="none"/>'
  const group = bar ? '<c:barDir val="col"/><c:grouping val="clustered"/>' : '<c:grouping val="standard"/>'
  return chartStart +
    '<c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1600" b="1"/>' +
    '<a:t>' + escape(data.title) + '</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>' +
    '<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:' + item + '>' + group +
    '<c:varyColors val="0"/>' + series + (bar ? '<c:gapWidth val="75"/>' : '<c:smooth val="0"/>') +
    '<c:axId val="1"/><c:axId val="2"/></c:' + item + '>' +
    '<c:catAx><c:axId val="1"/>' + scale + '<c:axPos val="b"/>' + ticks + '<c:tickLblPos val="low"/>' +
    '<c:crossAx val="2"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/></c:catAx>' +
    '<c:valAx><c:axId val="2"/>' + scale + '<c:axPos val="l"/><c:majorGridlines><c:spPr>' +
    '<a:ln w="9525"><a:solidFill><a:srgbClr val="DFE5EF"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>' +
    '<c:numFmt formatCode="General" sourceLinked="0"/>' + ticks + '<c:tickLblPos val="nextTo"/>' +
    '<c:crossAx val="1"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>' +
    '</c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' +
    '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>'
}

function relationship(kind: "drawing" | "chart", target: string) {
  return header + '<Relationships xmlns="' + REL + '"><Relationship Id="rId1" Type="' + RID + '/' + kind +
    '" Target="' + target + '"/></Relationships>'
}

function drawingXml() {
  const point = (name: string, x: number, y: number) => '<xdr:' + name + '><xdr:col>' + x +
    '</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>' + y + '</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:' + name + '>'
  return header + '<xdr:wsDr xmlns:xdr="' + XDR + '" xmlns:a="' + DRAW + '" xmlns:c="' + CHART + '" xmlns:r="' + RID + '">' +
    '<xdr:twoCellAnchor>' + point("from", 1, 1) + point("to", 14, 25) +
    '<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Gráfico 1"/><xdr:cNvGraphicFramePr/>' +
    '</xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>' +
    '<a:graphic><a:graphicData uri="' + CHART + '"><c:chart r:id="rId1"/></a:graphicData></a:graphic>' +
    '</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>'
}

function sheetXml() {
  return header + '<worksheet xmlns="' + XL + '" xmlns:r="' + RID + '">' +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/><sheetData/><printOptions horizontalCentered="1"/>' +
    '<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>' +
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="1"/><drawing r:id="rId1"/></worksheet>'
}

export async function appendChart(pkg: PackageData, data: ChartData) {
  const { name, ws, reserve, count } = await registerWorksheet(pkg)
  const drawing = reserve("drawings", "drawing", "drawing")
  const chart = reserve("charts", "chart", "drawingml.chart")
  const toDrawing = "../drawings/" + drawing.file, toChart = "../charts/" + chart.file
  for (const [file, contents] of [
    [ws.path, sheetXml()], [ws.rels, relationship("drawing", toDrawing)],
    [drawing.path, drawingXml()], [drawing.rels, relationship("chart", toChart)], [chart.path, chartXml(data)],
  ]) pkg.zip.file(file, contents, { createFolders: false, compression: "DEFLATE" })

  return { name, ws, drawing, chart, toDrawing, toChart, count, data }
}

export async function verifyChart(pkg: PackageData, evidence: Awaited<ReturnType<typeof appendChart>>) {
  const { name, ws, drawing, chart, toDrawing, toChart, count, data } = evidence
  const tabs = await orderedParts(pkg, BOOK)
  requireValue(tabs.length === count && tabs.at(-1)?.element.getAttribute("name") === name &&
    tabs.at(-1)?.path === ws.path, "verify")
  for (const [part, tag, ns, target] of [[ws, "drawing", XL, toDrawing], [drawing, "chart", CHART, toChart]] as const) {
    const link = first(await pkg.xml(part.path), ns, tag)
    const rel = first(await pkg.xml(part.rels), REL, "Relationship")
    requireValue(link && rel && attribute(link, RID, "id") === rel.getAttribute("Id") &&
      rel.getAttribute("Type") === RID + "/" + tag && rel.getAttribute("Target") === target, "verify")
  }
  const output = await pkg.xml(chart.path)
  const series = all(output, CHART, "ser")
  requireValue(series.length === data.series.length && first(output, CHART, "title")?.textContent === data.title &&
    first(output, CHART, data.kind === "column" ? "barChart" : "lineChart"), "verify")
  for (const [i, s] of data.series.entries()) {
    const expectedRefs = [s.labelRef, data.categoryRef, s.valuesRef]
    const expectedValues = [s.label, ...data.categories, ...s.values.map(String)]
    for (const [tag, values] of [["f", expectedRefs], ["v", expectedValues]] as const) {
      const actual = all(series[i], CHART, tag)
      requireValue(actual.length === values.length && actual.every((e, j) => e.textContent === values[j]), "verify")
    }
  }
}

function linkedSpec(doc: XMLDocument): SheetChart | undefined {
  const refs = all(doc, CHART, "f")
  const categories = refs[1]?.textContent || ""
  const end = refs.at(-1)?.textContent || ""
  const from = /^'((?:[^']|''){1,31})'!\$([A-Z]{1,3})\$(\d{1,7}):/.exec(categories)
  const to = /:\$([A-Z]{1,3})\$(\d{1,7})$/.exec(end)
  if (!from || !to) return
  return {
    kind: first(doc, CHART, "barChart") ? "column" : "line",
    title: first(doc, CHART, "title")?.textContent || "",
    sheet: from[1].replaceAll("''", "'"),
    range: from[2] + (Number(from[3]) - 1) + ":" + to[1] + to[2],
  }
}

/** Only rebuild the entire XML for an exact copy of our own template.
 * For an external or customized chart, preserve its structure and styling
 * and synchronize only the points backed by the actual worksheet ranges. */
export async function refreshCharts(pkg: PackageData, changes: Changes, conversions: ReadonlySet<number>) {
  const updates = new Map<string, string>()
  if (!pkg.names.some(path => path.startsWith("xl/charts/"))) return updates
  const { charts, sourceSheets } = await linkedChartParts(pkg)
  const blocks = pkg.targets.map(target => target.block)
  const sheets = indexSheets(blocks)
  const context = { blocks, changes, conversions, sheets, sourceSheets }
  for (const [path, locked] of charts) {
    const doc = await pkg.xml(path)
    const raw = await pkg.readString(path)
    const spec = raw.startsWith(chartStart + "<c:chart><c:title><c:tx><c:rich>") ? linkedSpec(doc) : undefined
    let next: string | undefined
    if (spec) {
      let source: ChartData | undefined
      try {
        source = chartData(blocks, new Map(), undefined, spec, sheets)
        if (chartXml(source) === raw) next = chartXml(chartData(blocks, changes, conversions, spec, sheets))
      } catch (error) {
        if (!(error instanceof DocumentProblem)) throw error
        // A changed header, formula or cleared value can prevent a full
        // rebuild. Preserve the live references without stale points.
        if (source) next = chartXml(source, false)
      }
    }
    next ??= refreshLinkedChart(doc, raw, context)
    if (!next || next === raw) continue
    requireValue(!locked, "protected")
    pkg.zip.file(path, next, { createFolders: false, compression: "DEFLATE" })
    updates.set(path, next)
  }
  return updates
}
