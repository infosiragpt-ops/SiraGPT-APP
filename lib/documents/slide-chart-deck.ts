import { requireValue, type SheetChart } from "./model"
import { editOffice } from "./office"
import { slidePlot } from "./slide-plot-data"

/** Create one native chart with a private workbook. Use the regular
 * presentation editor to write the actual values and read back all caches.
 * The layout is generated with safe labels so XML characters, significant
 * trailing zeros and user text always follow the same validated path. */
export async function chartPresentation(input: readonly string[][], kind: SheetChart["kind"], title: string) {
  const rows = input.map(row => [...row])
  const data = slidePlot(rows, kind, title)
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.layout = "LAYOUT_WIDE"
  deck.author = "SiraGPT"
  deck.company = "SiraGPT"
  deck.title = "SiraGPT"
  const slide = deck.addSlide()
  slide.background = { color: "FFFFFF" }
  slide.addShape(deck.ShapeType.rect, {
    x: .7, y: .52, w: .92, h: .07, line: { transparency: 100 }, fill: { color: "185BD8" },
  })
  const widest = Math.max(...data.categories.map(label => Array.from(label).length))
  const angled = data.categories.length > 10 || widest > 12
  const step = Math.max(1, Math.ceil(data.categories.length / (angled ? 20 : 10)))
  const chartType = kind === "column" ? deck.ChartType.bar : deck.ChartType.line
  slide.addChart(chartType, data.series.map((item, i) => ({
    name: "Series " + (i + 1),
    labels: data.categories.map((_, n) => "Group " + (n + 1)),
    values: item.values.map((_, n) => n + 1),
  })), {
    objectName: "Chart", x: .6, y: .73, w: 12.08, h: 6.17,
    showTitle: true, title: "Chart", titleColor: "102953", titleBold: true,
    titleFontFace: "Aptos Display", titleFontSize: title.length > 62 ? 20 : 26,
    showLegend: true, legendPos: "b", legendColor: "244169", legendFontFace: "Aptos", legendFontSize: 13,
    chartColors: data.series.map(item => item.color.slice(1)),
    catAxisLabelColor: "385172", catAxisLabelFontFace: "Aptos", catAxisLabelFontSize: angled ? 10 : 12,
    catAxisLabelFrequency: String(step), catAxisLabelRotate: angled ? -40 : 0,
    valAxisLabelColor: "385172", valAxisLabelFontFace: "Aptos", valAxisLabelFontSize: 12,
    valGridLine: { color: "E1E8F3", size: .8 }, catAxisLineColor: "ADC1DB",
    ...(kind === "column" ? { barDir: "col", barGrouping: "clustered", gapSizePct: 68 }
      : { lineSize: 2.5, lineDataSymbol: "circle", lineDataSymbolSize: data.categories.length < 35 ? 6 : 2 }),
  })
  const template = await deck.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer
  const doc = await editOffice("pptx", template)
  const changes = new Map<number, string>()
  requireValue(doc.blocks.length === rows.length * rows[0].length + 1, "verify")
  for (const [index, { plot }] of doc.blocks.entries()) {
    requireValue(plot, "verify")
    if (plot.ref === "title") changes.set(index, data.title)
    else {
      requireValue(plot.row && plot.col, "verify")
      const value = rows[plot.row - 1]?.[plot.col - 1]
      requireValue(typeof value === "string", "verify")
      changes.set(index, value)
    }
  }
  return doc.save(changes)
}
