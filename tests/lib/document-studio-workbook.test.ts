import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { checkSheetNames, createWorkbook, nextSheetName, singleDraft, workbookData } from "@/lib/documents/workbook-draft"
import { answerTables } from "@/lib/documents/answer"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { createDocument } from "@/lib/documents/studio"
import { editOffice } from "@/lib/documents/office"

async function bytes(blob: Blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

describe("Excel draft integrity", () => {
  it.each([
    ["A,B\n1,=B2", "formulaCycle"],
    ["A,B\n=B2,=A2", "formulaCycle"],
    ["A,B\n1,=SUM(B2:B4)\n2,4\n3,5", "formulaCycle"],
    ["A,B\n1,=A9", "missingCell"],
    ["A,B\n1,=SUM(A1:XFD1048576)", "limit"],
  ])("rejects bad references before producing a workbook for %s", async (text, code) => {
    await expect(createDocument("xlsx", text, true)).rejects.toThrow(code)
    const doc = await editOffice("xlsx", await bytes(await createDocument("xlsx", text)))
    expect(doc.blocks.filter(block => block.kind === "formula")).toEqual([])
    expect(doc.blocks.some(block => block.text.startsWith("="))).toBe(true)
  })
})

describe("named workbook sheets", () => {
  it("gives each table a native worksheet, separate consent and independent filters", async () => {
    const same = "Zona|Serie|Importe|Total\n---|---|---|---\nSur|008|12|=C2*2\nLima|009|16|=C3*2"
    const tables = answerTables([same, "", same].join("\n"))
    expect(tables).toHaveLength(2)
    const drafts = [singleDraft(tables[0], "Costes 2026", true), singleDraft(tables[1], "Revisión Ñ")]
    const original = await bytes(await createWorkbook(drafts))
    const zip = await JSZip.loadAsync(original)
    const xml = await zip.file("xl/workbook.xml")!.async("string")
    expect(xml).toContain('name="Costes 2026"')
    expect(xml).toContain('name="Revisión Ñ"')
    for (const i of [1, 2]) {
      const source = await zip.file("xl/worksheets/sheet" + i + ".xml")!.async("string")
      expect(source).toContain('<autoFilter ref="A1:D3"')
      expect(source).toContain('state="frozen"')
      expect(source.match(/<f>/g)?.length ?? 0).toBe(i === 1 ? 2 : 0)
    }
    const copy = await editOffice("xlsx", original)
    expect(copy.worksheetCount).toBe(2)
    const sheets = indexSheets(copy.blocks)
    const at = (sheet: string, address: string) => selectAddress(sheets.get(sheet)!, address)!
    expect(copy.blocks[at("Costes 2026", "D2")]).toMatchObject({ kind: "formula", text: "=C2*2" })
    expect(copy.blocks[at("Revisión Ñ", "D2")]).toMatchObject({ kind: "cell", text: "=C2*2" })
    const edited = await copy.save(new Map([[at("Revisión Ñ", "C2"), "55"]]))
    const check = await editOffice("xlsx", await bytes(edited))
    expect(check.blocks[at("Costes 2026", "C2")].text).toBe("12")
    expect(check.blocks[at("Revisión Ñ", "C2")].text).toBe("55")
    expect(check.blocks[at("Revisión Ñ", "B2")].text).toBe("008")
    expect(check.blocks[at("Revisión Ñ", "D2")].kind).toBe("cell")
  })

  it("counts hidden tabs for the sharing confirmation without exposing them as editable cells", async () => {
    const zip = await JSZip.loadAsync(await bytes(await createWorkbook([
      singleDraft("visible", "First"), singleDraft("private", "Second"),
    ])))
    const xml = await zip.file("xl/workbook.xml")!.async("string")
    zip.file("xl/workbook.xml", xml.replace('name="Second" state="visible"', 'name="Second" state="veryHidden"'))
    const copy = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
    expect(copy.worksheetCount).toBe(2)
    expect(copy.blocks.map(block => block.text)).toEqual(["visible"])
  })

  it("requires valid distinct sheet names and enforces aggregate, not per-sheet, bounds", () => {
    const draft = (name: string) => singleDraft("Lugar,Valor\nSur,8", name)
    expect(nextSheetName([draft("hoja 2")], "Hoja")).toBe("Hoja 3")
    for (const name of ["", " ", " 'B", "Hoja'", "Ho]ja", "A:B", "A?", "Hoja/1", "history", "A\u0006", "A".repeat(32)]) {
      expect(() => checkSheetNames([draft(name)]), name).toThrow("sheetTitle")
    }
    for (const name of ["norte", "Norte", "Ｎorte"])
      expect(() => checkSheetNames([draft("Norte"), draft(name)])).toThrow("sheetDuplicate")
    expect(() => workbookData([draft("Uno"), singleDraft("", "Dos")])).toThrow("emptySheet")
    expect(() => workbookData(Array.from({ length: 33 }, (_, i) => draft("Hoja " + i)))).toThrow("limit")
    expect(() => workbookData(["A", "B"].map(name => singleDraft("A,2\n".repeat(3001), name)))).toThrow("limit")
    expect(() => workbookData(["A", "B"].map(name => singleDraft(("a".repeat(20000) + "\n").repeat(26), name)))).toThrow("limit")
  })

  it("refuses external or other-sheet formulas and resolves references on their own sheet", () => {
    for (const formula of ["=Second!B2", "=SUM(A1,Sheet1!B2)", "=WEBSERVICE(A1)", "='[External]A'!D3"]) {
      expect(() => workbookData([singleDraft("A\tB\n1\t" + formula, "First", true)])).toThrow("formula")
    }
    const first = singleDraft("A,B\n1,5\n2,6", "First")
    expect(() => workbookData([first, singleDraft("A,B\n1,=B3", "Second", true)])).toThrow("missingCell")
    expect(workbookData([first, singleDraft("A,B\n1,=B3", "Second")])[1].rows[1][1]).toBe("=B3")
  })
})
