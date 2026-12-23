import { describe, expect, it } from "vitest"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { MAX_BLOCKS } from "@/lib/documents/model"
import { editOffice } from "@/lib/documents/office"
import { appendWorksheet } from "@/lib/documents/workbook-append"
import { createWorkbook, singleDraft } from "@/lib/documents/workbook-draft"

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const title = "D'Angelo & Sur"
const draft = singleDraft("Serie\tPrecio\tTotal\n008\t12\t=B2*2\n009\t16\t=B3*3", title, true)

async function source() {
  const book = new ExcelJS.Workbook()
  const data = book.addWorksheet("Norte")
  data.addRows([["Zona", "Importe"], ["Lima", 25], ["Tacna", 40]])
  data.getCell("B2").numFmt = "0.000"
  data.getCell("A2").note = "Conservar"
  data.autoFilter = "A1:B3"
  const summary = book.addWorksheet("Balance")
  summary.getCell("A1").value = "Suma"
  summary.getCell("B1").value = { formula: "SUM(Norte!B2:B3)", result: 65 }
  book.addWorksheet("Interna", { state: "hidden" }).getCell("A1").value = "Dato oculto"
  book.addWorksheet("Archivo", { state: "veryHidden" }).getCell("A1").value = "Archivo oculto"
  return bytes(new Blob([await book.xlsx.writeBuffer()]))
}

async function preserve(before: ArrayBuffer, after: ArrayBuffer) {
  const original = await JSZip.loadAsync(before)
  const result = await JSZip.loadAsync(after)
  const touched = []
  for (const [name, file] of Object.entries(original.files)) {
    if (!file.dir && await file.async("base64") !== await result.file(name)!.async("base64")) touched.push(name)
  }
  expect(touched.sort()).toEqual(["[Content_Types].xml", "docProps/app.xml", "xl/_rels/workbook.xml.rels", "xl/workbook.xml"])
  return result
}

describe("a native worksheet appended to an existing workbook", () => {
  it("reserves hidden names, preserves their states and retains old formulas, styles, comments and filters", async () => {
    const input = await source()
    const untouched = input.slice(0)
    const doc = await editOffice("xlsx", input)
    expect(doc.worksheetCount).toBe(4)
    expect(doc.blocks.map(block => block.cell!.sheet)).not.toContain("Interna")
    new Uint8Array(doc.workbookBytes!()).fill(0)
    expect(doc.workbookBytes!()).toEqual(untouched)
    for (const name of ["iNTeRNa", "Ａrchivo", "NORTE"]) {
      await expect(appendWorksheet(doc.workbookBytes!(), { ...draft, name })).rejects.toThrow("sheetDuplicate")
    }

    const blob = await appendWorksheet(doc.workbookBytes!(), draft)
    expect(blob.type).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    const output = await bytes(blob)
    const zip = await preserve(untouched, output)
    const props = await zip.file("docProps/app.xml")!.async("string")
    expect(props).toContain('size="5"')
    expect(props).toContain("D'Angelo &amp; Sur")
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(output)
    expect(book.worksheets.map(tab => tab.name)).toEqual(["Norte", "Balance", "Interna", "Archivo", title])
    expect(book.getWorksheet("Interna")!.state).toBe("hidden")
    expect(book.getWorksheet("Archivo")!.state).toBe("veryHidden")
    expect(book.getWorksheet("Norte")!.getCell("B2").numFmt).toBe("0.000")
    expect(book.getWorksheet("Balance")!.getCell("B1").formula).toBe("SUM(Norte!B2:B3)")
    const tab = book.getWorksheet(title)!
    expect(tab.getCell("A2").value).toBe("008")
    expect(tab.getCell("B2").value).toBe(12)
    expect(tab.getCell("C2").formula).toBe("B2*2")
    expect(tab.autoFilter).toBe("A1:C3")
    const reopened = await editOffice("xlsx", output)
    expect(reopened.worksheetCount).toBe(5)
    expect(reopened.skipped).toBe(doc.skipped)
    expect(reopened.blocks.slice(0, doc.blocks.length)).toEqual(doc.blocks)
    expect(reopened.blocks.at(-1)).toMatchObject({ location: title + " · C3", kind: "formula", text: "=B3*3" })
    expect(input).toEqual(untouched)
  })

  it("retains pending edits, chart parts and appended rows when joining a materialized copy", async () => {
    const original = await bytes(await createWorkbook([singleDraft("Mes,Importe\nMayo,6\nJunio,8", "Ventas")]))
    const doc = await editOffice("xlsx", original)
    const edit = await bytes(await doc.save(new Map([[3, "15"]]), {
      marks: new Map(), sheetRows: [{ sheet: "Ventas", values: ["Julio", "12"], literal: false }],
      chart: { sheet: "Ventas", kind: "column", range: "A1:B4", title: "Ventas por mes" },
    }))
    const literal = await bytes(await appendWorksheet(edit, { ...draft, math: false }))
    const zip = await preserve(edit, literal)
    expect(zip.file("xl/charts/chart1.xml")).not.toBeNull()
    const result = await editOffice("xlsx", literal)
    expect(result.worksheetCount).toBe(3)
    expect(result.blocks[3].text).toBe("15")
    expect(result.blocks[7].text).toBe("12")
    expect(result.blocks.at(-1)).toMatchObject({ kind: "cell", text: "=B3*3" })
    const amended = await bytes(await result.save(new Map([[result.blocks.length - 1, "Nueva celda"]])))
    expect((await editOffice("xlsx", amended)).blocks.at(-1)!.text).toBe("Nueva celda")
    expect((await editOffice("xlsx", original)).blocks[3].text).toBe("6")
  })

  it("treats pasted content as literal by default and snapshots a mutable request before awaiting ZIP reads", async () => {
    const input = await source()
    const pasted = {
      name: "Pegado", text: 'Nombre;Dato\r\n" Lima ";=A9\r\n"Dos\r\nlíneas";<texto&>\r\n@no;\r\n', math: false,
    }
    const pending = appendWorksheet(input, pasted)
    pasted.math = true
    pasted.name = "Balance"
    pasted.text = "=A1"
    new Uint8Array(input).fill(0)
    const doc = await editOffice("xlsx", await bytes(await pending))
    expect(doc.blocks.slice(-8).map(b => [b.cell?.sheet, b.kind, b.text])).toEqual(
      ["Nombre", "Dato", " Lima ", "=A9", "Dos\nlíneas", "<texto&>", "@no", ""].map(text => ["Pegado", "cell", text]),
    )
  })

  it("rejects invalid names, ambiguous inputs, invalid formulas, cycles and combined limits", async () => {
    const input = await source()
    for (const [text, reason] of [
      ["", "emptySheet"], ["A,B\n1", "invalidTable"], ["_x0009_", "encoding"], ["=A1", "formulaCycle"],
      ["=A2", "missingCell"], ["=Norte!B2", "formula"], ["=SUM(A1:XFD1048576)", "limit"],
      ["=WEBSERVICE(A2)", "formula"], ["x\n".repeat(MAX_BLOCKS), "limit"],
    ]) {
      await expect(appendWorksheet(input, { ...draft, text }), text.slice(0, 32)).rejects.toThrow(reason)
    }
    await expect(appendWorksheet(input, { ...draft, name: "Hoja/1" })).rejects.toThrow("sheetTitle")
    await expect(appendWorksheet(input, { ...draft, math: "false" as unknown as boolean })).rejects.toThrow("invalidValue")
    expect((await editOffice("xlsx", input)).worksheetCount).toBe(4)
  })

  it("fails closed for signed, locked and structurally unsupported packages, even through the raw API", async () => {
    const input = await source()
    const main = "xl/workbook.xml"
    for (const [path, content, reason] of [
      ["_xmlsignatures/sig1.xml", "<signature/>", "unsafe"],
      ["xl/calcChain.xml", "<calcChain/>", "protected"],
      [main, '<workbookProtection lockStructure="1"/>', "protected"],
      [main, "<pivotCaches/>", "protected"],
    ]) {
      const zip = await JSZip.loadAsync(input)
      if (path === main) zip.file(main, (await zip.file(main)!.async("string")).replace("</workbook>", content + "</workbook>"))
      else zip.file(path, content)
      const bytes = await zip.generateAsync({ type: "arraybuffer" })
      if (path === "xl/calcChain.xml" || content === "<pivotCaches/>") {
        expect((await editOffice("xlsx", bytes)).workbookBytes).toBeUndefined()
      }
      await expect(appendWorksheet(bytes, draft)).rejects.toThrow(reason)
    }
    const full = await bytes(await createWorkbook(Array.from({ length: 32 }, (_, i) => singleDraft("A", "Tab" + i))))
    expect((await editOffice("xlsx", full)).workbookBytes).toBeUndefined()
    await expect(appendWorksheet(full, draft)).rejects.toThrow("limit")
  })

  it("refuses a mismatched sheet type and never changes manual calculation settings to enable formulas", async () => {
    const input = await source()
    const types = "[Content_Types].xml"
    const malformed = await JSZip.loadAsync(input)
    malformed.file(types, (await malformed.file(types)!.async("string")).replace("spreadsheetml.worksheet+xml", "spreadsheetml.chartsheet+xml"))
    const wrong = await malformed.generateAsync({ type: "arraybuffer" })
    expect((await editOffice("xlsx", wrong)).workbookBytes).toBeUndefined()
    await expect(appendWorksheet(wrong, draft)).rejects.toThrow("unsupported")

    const book = "xl/workbook.xml"
    const manual = await JSZip.loadAsync(input)
    manual.file(book, (await manual.file(book)!.async("string")).replace("<calcPr ", '<calcPr calcMode="manual" '))
    const sourceBytes = await manual.generateAsync({ type: "arraybuffer" })
    await expect(appendWorksheet(sourceBytes, draft)).rejects.toThrow("protected")
    const saved = await JSZip.loadAsync(await bytes(await appendWorksheet(sourceBytes, { ...draft, math: false })))
    expect(await saved.file(book)!.async("string")).toContain('calcMode="manual"')
  })
})
