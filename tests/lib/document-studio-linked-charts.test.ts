import { expect, it } from "vitest"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { nativeChartWorkbook } from "../fixtures/linked-excel-chart"

const book = "xl/workbook.xml", data = "xl/worksheets/sheet1.xml", panel = "xl/worksheets/sheet2.xml"
const bar = "xl/charts/chart1.xml", line = "xl/charts/chart2.xml"
const drawing = "xl/drawings/drawing1.xml", rels = "xl/drawings/_rels/drawing1.xml.rels"
const sheet = "D'Angelo & Sur"
const xml = (zip: JSZip, name: string) => zip.file(name)!.async("string")

async function sample(parts: Record<string, (text: string) => string> = {}) {
  const zip = await JSZip.loadAsync(await nativeChartWorkbook())
  for (const [name, change] of Object.entries(parts)) {
    const original = zip.file(name) ? await xml(zip, name) : ""
    const next = change(original)
    expect(next).not.toBe(original)
    zip.file(name, next, { createFolders: false })
  }
  return zip.generateAsync({ type: "arraybuffer" })
}

async function save(input: ArrayBuffer, entries: Record<string, string>, source = sheet) {
  const document = await editOffice("xlsx", input)
  const current = indexSheets(document.blocks).get(source)!
  const updates = new Map<number, string>(), formulaCells = new Set<number>()
  for (const [ref, value] of Object.entries(entries)) {
    const index = selectAddress(current, ref)
    expect(index).toBeDefined()
    updates.set(index!, value)
    if (value.startsWith("=")) formulaCells.add(index!)
  }
  const blob = await document.save(updates, { marks: new Map(), formulaCells })
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

it("keeps both native chart caches synchronized without rebuilding styles, axes, labels or references", async () => {
  const input = await sample({ [bar]: s => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + s })
  const original = input.slice(0), before = await JSZip.loadAsync(original)
  const bytes = await save(input, { C2: "Saldo", B4: "Bimestre 2", C4: "947" })
  const after = await JSZip.loadAsync(bytes)
  expect(input).toEqual(original)
  expect(Object.keys(after.files).sort()).toEqual(Object.keys(before.files).sort())
  for (const path of Object.keys(before.files)) {
    if ([data, book].includes(path)) continue
    const raw = await xml(before, path)
    const expected = [bar, line].includes(path) ? raw.replace(">Ingresos<", ">Saldo<")
      .replaceAll(">Febrero<", ">Bimestre 2<").replace(">310<", ">947<") : raw
    expect(await xml(after, path)).toBe(expected)
  }
  const reopened = await JSZip.loadAsync(await save(bytes, { B4: "  Ágil & <Sur> ", C4: "-2.75" }))
  for (const path of [bar, line]) {
    const raw = await xml(reopened, path)
    expect(raw.match(/<c:v>  Ágil &amp; &lt;Sur&gt; <\/c:v>/g)).toHaveLength(2)
    expect(raw).toContain("<c:v>-2.75</c:v>")
    expect(raw).not.toContain("Bimestre 2")
  }
})

it("follows actual references across rows and columns, independent of sheet spelling or series order", async () => {
  const rename = (s: string) => s.replaceAll("D''Angelo &amp; Sur", "zona nueva")
  const horizontal = (ref: string, v1: string, v2: string) => "<c:f>'zona nueva'!" + ref + "</c:f>"
    + (ref.includes("$2") ? "<c:strCache>" : "<c:numCache><c:formatCode>#,##0.00</c:formatCode>")
    + '<c:ptCount val="2"/><c:pt idx="1"><c:v>' + v2 + '</c:v></c:pt><c:pt idx="0"><c:v>' + v1 + '</c:v></c:pt>'
  const input = await sample({
    [book]: s => s.replace("D'Angelo &amp; Sur", "Zona Nueva"),
    [bar]: rename,
    [line]: s => rename(s)
      .replace(/<c:cat><c:strRef>.*?<\/c:strCache>/, () => "<c:cat><c:strRef>" + horizontal("$C$2:$D$2", "Ingresos", "Gastos") + "</c:strCache>")
      .replace(/<c:val><c:numRef>.*?<\/c:numCache>/, () => "<c:val><c:numRef>" + horizontal("$C$3:$D$3", "200", "50") + "</c:numCache>"),
  })
  const output = await JSZip.loadAsync(await save(input, { C2: "Saldo", D3: "82" }, "Zona Nueva"))
  const result = await xml(output, line)
  expect(result.match(/>Saldo</g)).toHaveLength(2)
  expect(result.match(/>82</g)).toHaveLength(2)
  expect(result).toContain(horizontal("$C$3:$D$3", "200", "82"))
  expect(await xml(output, bar)).toContain("<c:v>82</c:v>")
})

it("preserves live references but discards invalid or unrepresentable caches instead of retaining stale values", async () => {
  const input = await sample({
    [bar]: s => s.replace(">310<", ">888<"),
    [line]: s => s.replace('<c:pt idx="1"><c:v>310', '<c:pt idx="0"><c:v>310'),
  })
  for (const [bytes, changes] of [
    [input, { C4: "947" }],
    [await sample(), { C4: "=D4+2" }],
    [await sample({ [data]: s => s.replace('<row r="4">', '<row r="4" hidden="1">') }), { C3: "111" }],
    [await sample({ [data]: s => s.replace('<c r="C4"><v>310', '<c r="C4"><f>D4+240</f><v>310') }), { D4: "72" }],
  ] as const) {
    const output = await JSZip.loadAsync(await save(bytes, changes))
    for (const path of [bar, line]) {
      const raw = await xml(output, path)
      expect(raw).toContain("$C$3:$C$5</c:f></c:numRef>")
      expect(raw).toContain("$D$3:$D$5</c:f><c:numCache>")
      expect(raw).not.toMatch(/>(?:888|310)<\/c:v>/)
    }
  }
})

it("clearing a category does not leave the previous label in either series", async () => {
  const output = await JSZip.loadAsync(await save(await sample(), { B4: "" }))
  for (const path of [bar, line]) {
    const raw = await xml(output, path)
    expect(raw.match(/\$B\$3:\$B\$5<\/c:f><\/c:strRef>/g)).toHaveLength(2)
    expect(raw).not.toContain("Febrero")
    expect(raw).toContain("<c:v>310</c:v>")
  }
})

it("leaves unrelated and disconnected charts untouched even if a detached part refers to the same cells", async () => {
  const detached = "xl/charts/chart76.xml"
  const copy = await xml(await JSZip.loadAsync(await nativeChartWorkbook()), bar)
  const input = await sample({ [detached]: () => copy })
  const original = await JSZip.loadAsync(input)
  const inactive = await JSZip.loadAsync(await save(input, { B2: "Periodo" }))
  for (const path of [bar, line, detached]) expect(await xml(inactive, path)).toBe(await xml(original, path))
  const active = await JSZip.loadAsync(await save(input, { C4: "101" }))
  expect(await xml(active, detached)).toBe(copy)
})

it("never uses an external workbook or guesses the sheet after a broken rename", async () => {
  for (const replacement of ["Ventas 2026", "[Otro.xlsx]Datos", "#REF!"]) {
    const input = await sample({ [bar]: s => s.replaceAll("D''Angelo &amp; Sur", replacement) })
    await expect(save(input, { C4: "947" })).rejects.toMatchObject({ code: "chartRange" })
  }
  const remote = await sample({ [rels]: s => s.replace('Target="../charts/chart1.xml"', 'Target="https://example.invalid/chart.xml" TargetMode="External"') })
  await expect(editOffice("xlsx", remote)).rejects.toMatchObject({ code: "unsafe" })
})

it("does not rewrite hidden or protected graphs or drop nonstandard cache metadata", async () => {
  for (const patch of [
    { [bar]: (s: string) => s.replace("<c:chart>", "<c:protection/><c:chart>") },
    { [panel]: (s: string) => s.replace("<sheetData/>", "<sheetData/><sheetProtection/>") },
    { [drawing]: (s: string) => s.replace("<xdr:cNvPr ", '<xdr:cNvPr hidden="1" ') },
    { [bar]: (s: string) => s.replace(">310<", ">888<").replace("</c:numCache>", "<c:extLst/></c:numCache>") },
  ]) {
    const input = await sample(patch)
    const original = input.slice(0)
    await expect(save(input, { C4: "10" })).rejects.toMatchObject({ code: "protected" })
    expect(input).toEqual(original)
  }
})
