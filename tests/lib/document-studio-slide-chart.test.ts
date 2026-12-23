import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { chartPresentation } from "@/lib/documents/slide-chart-deck"
import { pastedPlot, plotChanged, previewPlot, slidePlot, slidePlotFields, plotValues } from "@/lib/documents/slide-plot-data"
import { chartBook } from "@/lib/documents/slide-chart-book"
import { editOffice } from "@/lib/documents/office"
import { all, PPT } from "@/lib/documents/xml-package"

const labels = ["Enero", "Febrero", "Marzo & abril"]
const month = "Marzo & abril"
function parts(zip: JSZip) {
  const books = zip.file(/^ppt\/embeddings\/[^/]+\.xlsx$/)
  const charts = zip.file(/^ppt\/charts\/chart\d+\.xml$/)
  expect(books).toHaveLength(1)
  expect(charts).toHaveLength(1)
  return { book: books[0].name, chart: charts[0].name }
}

async function presentation() {
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.layout = "LAYOUT_WIDE"
  const page = deck.addSlide()
  page.addText("Informe mensual", { x: .5, y: .2, w: 10, h: .7 })
  page.addChart(deck.ChartType.bar, ["Ventas", "Meta"].map((name, i) => ({
    name, labels, values: [1, -2, 3].map(n => n * (i + 1)),
  })), { x: 1, y: 1, w: 10, h: 5, showTitle: true, title: "Unidades", showLegend: true, barDir: "col" })
  page.addNotes("Revisar el tercer dato")
  deck.addSlide().addText("Conclusiones")
  return await deck.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer
}

async function importedPlot(kind: "pie" | "bar", values = [20, 30, 0]) {
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  const page = deck.addSlide()
  page.addText("Resultados del trimestre")
  // Match the server writer. PptxGenJS emits an empty <v> for a numeric 0.
  const literals = values.map(value => value === 0 ? "0" : value) as number[]
  const data = [{ name: "Ventas", labels, values: literals }]
  if (kind === "bar") data.push({ name: "Meta", labels, values: [9, -12, 22] })
  page.addChart(kind === "pie" ? deck.ChartType.pie : deck.ChartType.bar, data, {
    x: 1, y: 1, w: 8, h: 4, showTitle: true, title: "Ciudades", showLegend: true,
    chartColors: ["316AD4", "E06E18", "298775"], showValue: true,
    ...(kind === "bar" ? { barDir: "bar" as const, barGrouping: "clustered" as const } : { firstSliceAng: 45 }),
  })
  return deck.write({ outputType: "arraybuffer", compression: true }) as Promise<ArrayBuffer>
}

it.each(["bar", "pie"] as const)("keeps the native %s plot, styles, cache and workbook together", async kind => {
  const bytes = await importedPlot(kind)
  const before = bytes.slice(0)
  const original = await JSZip.loadAsync(bytes)
  const { chart, book } = parts(original)
  const doc = await editOffice("pptx", bytes)
  const [group] = slidePlotFields(doc.blocks)
  expect(group.kind).toBe(kind)
  const changes = new Map([[group.rows[1][1]!, kind === "bar" ? "-7.5" : "7.5"],
    [group.rows[2][0]!, "Norte & Sur"], [group.rows[0][1]!, "Recaudación"], [group.title!, "Ventas al cierre"]])
  const preview = previewPlot(group, doc.blocks, changes, "")
  expect(preview.kind).toBe(kind)
  expect(preview.orientation).toEqual(kind === "bar"
    ? { reverseCategories: false, reverseValues: false } : { firstSliceAngle: 45 })
  expect(preview.series[0].values).toEqual([kind === "bar" ? -7.5 : 7.5, 30, 0])
  expect(preview.categories).toEqual(["Enero", "Norte & Sur", month])
  const output = await read(await doc.save(changes))
  const copy = await editOffice("pptx", output)
  const [again] = slidePlotFields(copy.blocks)
  expect(previewPlot(again, copy.blocks, new Map(), "")).toEqual(preview)
  const zip = await JSZip.loadAsync(output, { checkCRC32: true })
  const workbook = await chartBook(await zip.file(book)!.async("arraybuffer"), { remaining: 4_000_000 })
  expect(workbook.cells.get("A3")?.block.text).toBe("Norte & Sur")
  expect(workbook.cells.get("B2")?.block.text).toBe(kind === "bar" ? "-7.5" : "7.5")
  const style = async (z: JSZip) => {
    const xml = new DOMParser().parseFromString(await z.file(chart)!.async("string"), "application/xml")
    const plot = all(xml, "*", kind === "bar" ? "barChart" : "pieChart")[0]
    expect(plot).toBeTruthy()
    if (kind === "bar") expect(all(plot, "*", "barDir")[0].getAttribute("val")).toBe("bar")
    return ["srgbClr", "grouping", "showVal", "showPercent", "firstSliceAng", "axId", "legendPos"].map(name =>
      all(xml, "*", name).map(node => node.getAttribute("val")))
  }
  expect(await style(zip)).toEqual(await style(original))
  for (const file of Object.values(original.files)) {
    if (!file.dir && file.name !== chart && file.name !== book) {
      expect(await zip.file(file.name)!.async("base64"), file.name).toEqual(await file.async("base64"))
    }
  }
  expect(bytes).toEqual(before)
})

it.each([[-2, 1, 3], [0, 0, 0]])("preserves an unrepresentable pie while changing slide text and allows repair (%s %s %s)", async (a, b, c) => {
  const original = await importedPlot("pie", [a, b, c])
  const pkg = await JSZip.loadAsync(original)
  const doc = await editOffice("pptx", original)
  const [group] = slidePlotFields(doc.blocks)
  expect(() => previewPlot(group, doc.blocks, new Map(), "")).toThrow("chartPie")
  const text = doc.blocks.findIndex(block => !block.plot && block.text === "Resultados del trimestre")
  expect(text).toBeGreaterThanOrEqual(0)
  expect(plotChanged(group, new Map([[text, "Otro informe"]]))).toBe(false)
  expect(plotChanged(group, new Map([[group.title!, "Otro título"]]))).toBe(true)
  expect(plotChanged(group, new Map([[group.rows[1][1]!, "n/a"]]))).toBe(true)
  const kept = await JSZip.loadAsync(await read(await doc.save(new Map([[text, "Otro informe"]]))))
  for (const file of Object.values(parts(pkg))) {
    expect(await kept.file(file)!.async("base64")).toEqual(await pkg.file(file)!.async("base64"))
  }
  await expect(doc.save(new Map([[group.title!, "Otro título"]]))).rejects.toThrow("chartPie")
  const repair = new Map([[group.rows[1][1]!, "5"]])
  const output = await editOffice("pptx", await read(await doc.save(repair)))
  const [fixed] = slidePlotFields(output.blocks)
  expect(previewPlot(fixed, output.blocks, new Map(), "").series[0].values).toEqual([5, b, c])
})

it("rejects a negative, nonnumeric or empty pie at preview and export without leaving partial writes", async () => {
  const doc = await editOffice("pptx", await importedPlot("pie"))
  const [group] = slidePlotFields(doc.blocks)
  for (const [first, second, error] of [["-5", "3", "chartPie"], ["0", "0", "chartPie"],
    ["n/a", "3", "chartValues"], ["=2+1", "5", "chartValues"]]) {
    const edits = pastedPlot(group, 1, 1, first + "\n" + second)
    expect(() => previewPlot(group, doc.blocks, edits, "")).toThrow(error)
    await expect(doc.save(edits)).rejects.toThrow(error)
  }
  const good = await editOffice("pptx", await read(await doc.save(new Map([[group.rows[2][1]!, "4"]]))))
  expect(previewPlot(slidePlotFields(good.blocks)[0], good.blocks, new Map(), "").series[0].values).toEqual([20, 4, 0])
})

it.each(["bar", "pie"] as const)("keeps cache and formula validation mandatory for %s imports", async kind => {
  const zip = await JSZip.loadAsync(await importedPlot(kind))
  const { chart } = parts(zip)
  await patch(zip, chart, "<c:v>20</c:v>", "<c:v>19</c:v>")
  await expect(editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("verify")
  await patch(zip, chart, "<c:v>19</c:v>", "<c:v>20</c:v>")
  await patch(zip, chart, "Sheet1!$B$2:$B$4", "Sheet1!$A$2:$A$4")
  await expect(editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("chartRange")
})

it("preserves a reversed horizontal axis and rejects ambiguous chart geometry", async () => {
  const zip = await JSZip.loadAsync(await importedPlot("bar"))
  const { chart } = parts(zip)
  const xml = await zip.file(chart)!.async("string")
  zip.file(chart, xml.replaceAll('orientation val="minMax"', 'orientation val="maxMin"'))
  const doc = await editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
  const [group] = slidePlotFields(doc.blocks)
  expect(group.orientation).toEqual({ reverseCategories: true, reverseValues: true })
  const fixed = await editOffice("pptx", await read(await doc.save(new Map([[group.rows[1][1]!, "-10"]]))))
  expect(slidePlotFields(fixed.blocks)[0].orientation).toEqual(group.orientation)
  const multipleSeriesPie = xml.replaceAll("c:barChart", "c:pieChart").replace(/<c:(?:barDir|grouping) [^>]*\/>/g, "")
  expect(multipleSeriesPie).toContain("<c:pieChart>")
  for (const changed of [multipleSeriesPie, xml.replace('val="clustered"', 'val="stacked"'),
    xml.replace('<c:barDir val="bar"', '<c:barDir val="other"'), xml.replace("</c:barChart>", "</c:barChart><c:pieChart/>")]) {
    expect(changed).not.toBe(xml)
    zip.file(chart, changed)
    await expect(editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("unsupported")
  }
})

describe("native spreadsheet-backed presentation charts", () => {
  it("reads a complete clustered chart from its backing cells without treating the chart as an image", async () => {
    const source = await presentation()
    const zip = await JSZip.loadAsync(source)
    parts(zip)
    const doc = await editOffice("pptx", source)
    expect(doc.blocks.map(item => item.text)).toContain(month)
    expect(doc.blocks.map(item => item.text)).toContain("Meta")
    expect(doc.blocks.map(item => item.text)).toContain("-4")
  })
})

it("validates the embedded Excel payload and reopens independent edits", async () => {
  const source = await JSZip.loadAsync(await presentation())
  const bytes = await source.file(parts(source).book)!.async("arraybuffer")
  const budget = { remaining: 6_000_000 }
  const sheet = await chartBook(bytes, budget)
  expect(sheet.name).toBe("Sheet1")
  expect(sheet.cells.get("A4")!.block.text).toBe(month)
  sheet.change("B3", "2.15")
  sheet.change("C1", "Meta por día")
  const check = await chartBook(await sheet.build(), budget)
  expect(check.cells.get("A4")!.block.text).toBe(month)
  expect(check.cells.get("C1")!.block.text).toBe("Meta por día")
  expect(check.cells.get("B3")!.block.text).toBe("2.15")
  await expect(chartBook(bytes, { remaining: 1 })).rejects.toThrow("limit")
})

async function read(blob: Blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

it("edits a category, title, series and value, preserving notes, slide identity and every other part", async () => {
  const data = await presentation()
  const pristine = data.slice(0)
  const source = await JSZip.loadAsync(data)
  const { book, chart } = parts(source)
  const doc = await editOffice("pptx", data)
  const at = (ref: string) => doc.blocks.findIndex(item => item.plot?.ref === ref)
  const changes = new Map([
    [at("title"), "Informe & meta"], [at("C1"), "Meta neta"], [at("C3"), "-71.25"], [at("A4"), "Perú < Chile"],
  ] as const)
  expect(doc.slides).toHaveLength(2)
  const edited = await read(await doc.save(changes, { marks: new Map(), slideOrder: [1, 0] }))
  expect(data).toEqual(pristine)
  const checked = await editOffice("pptx", edited)
  expect(checked.blocks[0].text).toBe("Conclusiones")
  expect(checked.speakerNotes?.get(checked.slides![1])).toBe("Revisar el tercer dato")
  for (const [i, block] of doc.blocks.entries()) {
    if (!block.plot) continue
    const changed = checked.blocks.find(item => item.plot?.ref === block.plot!.ref)!
    expect(changed.text).toBe(changes.get(i) ?? block.text)
    expect(changed.slide).toBe(1)
  }
  const zip = await JSZip.loadAsync(edited, { checkCRC32: true })
  const xml = await zip.file(chart)!.async("string")
  expect(xml.match(/Perú &lt; Chile/g)).toHaveLength(2)
  expect(xml.match(/<c:v>-71\.25<\/c:v>/g)).toHaveLength(1)
  const nestedBytes = await zip.file(book)!.async("arraybuffer")
  const nested = await chartBook(nestedBytes, { remaining: 2_000_000 })
  const raw = await JSZip.loadAsync(nestedBytes)
  expect(await raw.file("xl/sharedStrings.xml")!.async("string")).not.toContain("Marzo")
  expect(await raw.file("xl/tables/table1.xml")!.async("string")).toContain('ref="A1:C4"')
  expect(nested.cells.get("A4")?.block.text).toBe("Perú < Chile")
  expect(nested.cells.get("C3")?.block.text).toBe("-71.25")
  const changed = [chart, book, "ppt/presentation.xml"]
  for (const [index, position] of [2, 1].entries()) {
    const path = "ppt/notesSlides/notesSlide" + (index + 1) + ".xml"
    const xml = async (from: JSZip) => new DOMParser().parseFromString(await from.file(path)!.async("string"), "application/xml")
    const expected = await xml(source)
    const field = expected.querySelector('[type="slidenum"] t')!
    expect(field.textContent).toBe(String(index + 1))
    field.textContent = String(position)
    expect((await xml(zip)).documentElement.isEqualNode(expected.documentElement)).toBe(true)
    changed.push(path)
  }
  for (const file of Object.keys(source.files).filter(k => !source.files[k].dir && !changed.includes(k))) {
    expect(await zip.file(file)!.async("uint8array"), file).toEqual(await source.file(file)!.async("uint8array"))
  }
  const second = await read(await doc.save(new Map([[at("title"), "Otra copia"]])))
  const fresh = await JSZip.loadAsync(second)
  expect(await fresh.file(book)!.async("uint8array")).toEqual(await source.file(book)!.async("uint8array"))
  expect((await editOffice("pptx", second)).blocks[at("C3")].text).toBe("-4")
})

async function fixtureWith(changes: (zip: JSZip, names: ReturnType<typeof parts>, sheet: JSZip) => void | Promise<void>) {
  const zip = await JSZip.loadAsync(await presentation())
  const names = parts(zip)
  const sheet = await JSZip.loadAsync(await zip.file(names.book)!.async("arraybuffer"))
  await changes(zip, names, sheet)
  zip.file(names.book, await sheet.generateAsync({ type: "arraybuffer" }))
  return zip.generateAsync({ type: "arraybuffer" })
}

async function patch(zip: JSZip, path: string, find: string, replace: string) {
  const text = await zip.file(path)!.async("string")
  expect(text).toContain(find)
  zip.file(path, text.replace(find, replace))
}

it("keeps a hidden chart and its backing cells out of the editor without skipping consistency checks", async () => {
  const zip = await JSZip.loadAsync(await presentation())
  const { chart, book } = parts(zip)
  const path = "ppt/slides/slide1.xml"
  const page = new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml")
  all(all(page, PPT, "nvGraphicFramePr")[0], PPT, "cNvPr")[0].setAttribute("hidden", "1")
  zip.file(path, new XMLSerializer().serializeToString(page))
  const doc = await editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
  expect(doc.blocks.map(b => b.text)).toEqual(["Informe mensual", "Conclusiones"])
  expect(doc.skipped).toBe(1)
  const changed = await JSZip.loadAsync(await read(await doc.save(new Map([[0, "Informe nuevo"]]))))
  for (const file of [chart, book]) {
    expect(await changed.file(file)!.async("uint8array")).toEqual(await zip.file(file)!.async("uint8array"))
  }
  await patch(zip, chart, "<c:v>-2</c:v>", "<c:v>-9</c:v>")
  await expect(editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("verify")
})

it.each([
  ["stale display", "<c:v>-2</c:v>", "<c:v>-9</c:v>", "verify"],
  ["one stale category", "<c:v>Enero</c:v>", "<c:v>Mayo</c:v>", "verify"],
  ["unexpected range", "Sheet1!$C$2:$C$4", "Sheet1!$B$2:$B$4", "chartRange"],
  ["duplicate point", '<c:pt idx="1">', '<c:pt idx="0">', "verify"],
  ["unsupported chart", 'val="clustered"', 'val="stacked"', "unsupported"],
  ["protected chart", "<c:chart>", "<c:protection/><c:chart>", "protected"],
  ["external refresh", '<c:autoUpdate val="0"', '<c:autoUpdate val="1"', "unsafe"],
])("refuses %s before editing", async (_name, from, to, error) => {
  const input = await fixtureWith((zip, { chart }) => patch(zip, chart, from, to))
  await expect(editOffice("pptx", input)).rejects.toThrow(error)
})

it.each([
  ["macro", "xl/vbaProject.bin"], ["nested object", "xl/embeddings/payload.xlsx"],
  ["external links", "xl/externalLinks/externalLink1.xml"], ["undeclared worksheet", "xl/worksheets/sheet2.xml"],
])("does not allow a %s in an embedded worksheet", async (_name, part) => {
  const input = await fixtureWith((_zip, _names, sheet) => { sheet.file(part, "fixture") })
  await expect(editOffice("pptx", input)).rejects.toThrow("unsafe")
})

it("refuses detached workbooks, a linked page, a hidden row and a backing formula", async () => {
  const detached = await fixtureWith(zip => { zip.file("ppt/embeddings/Other.xlsx", "fixture") })
  await expect(editOffice("pptx", detached)).rejects.toThrow("unsafe")
  const linked = await fixtureWith((_zip, _names, sheet) =>
    patch(sheet, "xl/_rels/workbook.xml.rels", 'Target="worksheets/sheet1.xml"', 'TargetMode="External" Target="https://example.invalid/table"'))
  await expect(editOffice("pptx", linked)).rejects.toThrow("unsafe")
  const sheetPath = "xl/worksheets/sheet1.xml"
  const hidden = await fixtureWith((_zip, _names, sheet) => patch(sheet, sheetPath, '<row r="3"', '<row hidden="1" r="3"'))
  await expect(editOffice("pptx", hidden)).rejects.toThrow("protected")
  const calculated = await fixtureWith((_zip, _names, sheet) => patch(sheet, sheetPath, '<v>-4</v>', '<f>1-5</f><v>-4</v>'))
  await expect(editOffice("pptx", calculated)).rejects.toThrow("unsafe")
})

it("rejects incompatible input and duplicate series without leaving a partial edit", async () => {
  const doc = await editOffice("pptx", await presentation())
  const at = (ref: string) => doc.blocks.findIndex(item => item.plot?.ref === ref)
  for (const value of ["", "=C4*2", "5,5", "1e400", "12%", "NaN", "0".repeat(18)]) {
    await expect(doc.save(new Map([[at("title"), "Otro"], [at("B3"), value]]))).rejects.toThrow("chartValues")
  }
  for (const value of ["", " meta ", "METa", "=B1", "Nombre\nnuevo"]) {
    await expect(doc.save(new Map([[at("B1"), value]]))).rejects.toThrow("chartHeader")
  }
  const copy = await editOffice("pptx", await read(await doc.save(new Map([[at("C1"), "Ventas"], [at("B1"), "Meta"]]))))
  expect(copy.blocks[at("title")].text).toBe("Unidades")
  expect(copy.blocks[at("B1")].text).toBe("Meta")
  expect(copy.blocks[at("C1")].text).toBe("Ventas")
})

it.each(["column", "line"] as const)("creates a native %s chart from a table and reopens all backing values", async kind => {
  const rows = [["Etapa", "Ventas & cobros", "Meta <2027>"], ["Lima", "20.10", "100"], ["Mayo", "-19.0", "98.5"], ["Mayo", "0", "0.0000001"]]
  const title = "Ingresos < 100 & metas"
  const file = await chartPresentation(rows, kind, title)
  const bytes = await read(file)
  const zip = await JSZip.loadAsync(bytes)
  const { book, chart } = parts(zip)
  const doc = await editOffice("pptx", bytes)
  const fields = slidePlotFields(doc.blocks)
  expect(fields).toHaveLength(1)
  expect(fields[0].kind).toBe(kind)
  expect(plotValues(fields[0], doc.blocks, new Map())).toEqual({ title, rows })
  const native = await zip.file(chart)!.async("string")
  expect(native).toContain(kind === "line" ? "<c:lineChart>" : "<c:barChart>")
  expect(native).not.toContain("Group 1")
  const grid = await chartBook(await zip.file(book)!.async("arraybuffer"), { remaining: 2_000_000 })
  expect(grid.cells.get("A1")?.block.text).toBe("Etapa")
  expect(grid.cells.get("B2")?.block.text).toBe("20.10")
  expect(grid.cells.get("C4")?.block.text).toBe("0.0000001")
  expect(grid.cells.get("A4")?.block.text).toBe("Mayo")
})

it("pastes an exact rectangle and rejects ragged, oversized and out-of-bounds input", async () => {
  const doc = await editOffice("pptx", await presentation())
  const [group] = slidePlotFields(doc.blocks)
  const changes = pastedPlot(group, 2, 1, "1\t2\r\n3\t4\r\n")
  expect([...changes.values()]).toEqual(["1", "2", "3", "4"])
  const data = previewPlot(group, doc.blocks, changes, "Gráfico")
  expect(data.series.map(item => item.values)).toEqual([[1, 1, 3], [2, 2, 4]])
  expect(data.categories).toEqual(labels)
  expect(() => pastedPlot(group, 3, 2, "10\t11")).toThrow("chartRange")
  expect(() => pastedPlot(group, 1, 0, "uno\tdos\ntres")).toThrow("invalidTable")
  expect(() => pastedPlot(group, 0, 0, "x".repeat(96001))).toThrow("limit")
  const bad = pastedPlot(group, 1, 1, "5\t=2*3")
  expect(() => previewPlot(group, doc.blocks, bad, "Gráfico")).toThrow("chartValues")
  expect(previewPlot(group, doc.blocks, new Map(), "Gráfico").series.map(s => s.values)).toEqual([[1, -2, 3], [2, -4, 6]])
})

it("does not silently fill holes, round a long code or accept a duplicate series during creation", async () => {
  const rows = [["Mes", "Actual", "Meta"], ["Enero", "1", "2"], ["Febrero", "2", "4"]]
  for (const value of ["", "0005", "3,141", "1 000", "=5*7", "1234567890123456"]) {
    expect(() => slidePlot([rows[0], rows[1], ["Marzo", value, "5"]], "column", "Ventas")).toThrow("chartValues")
  }
  await expect(chartPresentation([["Mes", "Éxito", "E\u0301XITO"], rows[1], rows[2]], "column", "Ventas")).rejects.toThrow("chartHeader")
  await expect(chartPresentation(rows.slice(0, 2), "line", "V")).rejects.toThrow("chartRange")
  await expect(chartPresentation(rows, "line", "")).rejects.toThrow("chartTitle")
})

it("does not erase A1 or leave duplicate table metadata in a chart copy", async () => {
  const rows = [["Lugar", "Serie"], ["Sur", "4"], ["Norte", "2"]]
  const source = await read(await chartPresentation(rows, "line", "Mapa"))
  const doc = await editOffice("pptx", source)
  const [group] = slidePlotFields(doc.blocks)
  const erased = new Map([[group.rows[0][0]!, ""]])
  expect(() => previewPlot(group, doc.blocks, erased, "Mapa")).toThrow("chartHeader")
  await expect(doc.save(erased)).rejects.toThrow("chartHeader")
  const collision = await fixtureWith((_zip, _names, sheet) =>
    patch(sheet, "xl/tables/table1.xml", 'name="Column1"', 'name="mETa"'))
  await expect(editOffice("pptx", collision)).rejects.toThrow("chartHeader")
})

it("rejects a duplicate value element in the same embedded data cell", async () => {
  const changed = await fixtureWith((_zip, _names, sheet) =>
    patch(sheet, "xl/worksheets/sheet1.xml", "<v>-4</v>", "<v>-4</v><v>17</v>"))
  await expect(editOffice("pptx", changed)).rejects.toThrow("chartValues")
})

it("edits a chart from the server writer, including zero and repeated labels, without touching its sibling", async () => {
  const { addNativeChart } = await import("@/backend/src/services/document-pipeline/pptx-native-chart")
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.layout = "LAYOUT_WIDE"
  for (const type of ["column", "line"]) {
    const slide = deck.addSlide()
    slide.addText("Indicadores")
    addNativeChart(slide, deck, {
      type, title: "Cierre semanal", labels: ["A", "B", "A"],
      series: [{ name: "Unidades", values: [0, 5, 1] }, { name: "Proyección", values: [0, -8.5, 2] }],
      xAxisTitle: "Semana", yAxisTitle: "Cantidad", showValue: true,
    })
  }
  const before = await deck.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer
  const doc = await editOffice("pptx", before)
  const groups = slidePlotFields(doc.blocks)
  expect(groups.map(g => g.kind)).toEqual(["column", "line"])
  const change = pastedPlot(groups[1], 3, 0, "Norte\t0.01\t0")
  const after = await read(await doc.save(change))
  const copy = await editOffice("pptx", after)
  const [left, right] = slidePlotFields(copy.blocks)
  expect(plotValues(left, copy.blocks, new Map()).rows).toEqual(plotValues(groups[0], doc.blocks, new Map()).rows)
  const values = plotValues(right, copy.blocks, new Map()).rows
  expect(values.slice(1)).toEqual([["A", "0", "0"], ["B", "5", "-8.5"], ["Norte", "0.01", "0"]])
  const original = await JSZip.loadAsync(before)
  const changed = await JSZip.loadAsync(after)
  const diff = []
  for (const file of Object.values(original.files)) {
    if (file.dir) continue
    if (await file.async("base64") !== await changed.file(file.name)!.async("base64")) diff.push(file.name)
  }
  expect(diff).toHaveLength(2)
  expect(diff).toContain(right.id)
  expect(diff.some(name => name.endsWith(".xlsx"))).toBe(true)
})
