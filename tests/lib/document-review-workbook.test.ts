import { describe, expect, it } from "vitest"
import { Document, Packer, Paragraph, TextRun } from "docx"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { applyProposals, inspectProposals, inspectVersion, limits, prepare, template, type Source } from "@/lib/documents/review-workbook"
import { createDocument, openDocumentBytes } from "@/lib/documents/studio"
import { createXlsxSheets } from "@/lib/xlsx-client"
import { editReview, freshReview, hasReviewChanges, revision } from "@/lib/documents/history"

async function example(format = "docx") {
  if (format === "docx") {
    const doc = new Document({ sections: [{ children: [
      new Paragraph("Lima"), new Paragraph({ children: [new TextRun({ text: "Lima", bold: true })] }),
      new Paragraph("Cusco"), new Paragraph("=1+1"),
    ] }] })
    return Uint8Array.from(await Packer.toBuffer(doc)).buffer
  }
  if (format === "xlsx") return (await createXlsxSheets([
    { name: "Inicio", rows: [["Lima", 4], ["=1+1", { formula: "B1+1", result: 5 }]] },
    { name: "Oeste", rows: [["Lima", 12]] },
  ])).arrayBuffer()
  if (format === "ods") return (await createDocument("ods", "Lima\tCusco\nLima\tArequipa")).arrayBuffer()
  const body = format === "pptx" || format === "odp" ? "# Lima\nSur\n---\n# Lima\nNorte" : "Lima\n\nLima\n"
  return (await createDocument(format as Parameters<typeof createDocument>[0], body)).arrayBuffer()
}

async function workbook(source: Source, lang: "es" | "en" = "es", part = 0) {
  const sheet = new ExcelJS.Workbook()
  const blob = await template(source, part, lang)
  await sheet.xlsx.load(await blob.arrayBuffer())
  return sheet
}

async function bytes(sheet: ExcelJS.Workbook) {
  return Uint8Array.from(await sheet.xlsx.writeBuffer()).buffer
}

describe("Reviewing Word, Excel and slides in a separate local workbook", () => {
  it.each(["docx", "xlsx", "pptx", "odt", "odp", "ods"])("reopens %s with only the selected item changed", async format => {
    const input = await example(format)
    const original = input.slice(0)
    const doc = await openDocumentBytes("example." + format, input)
    const source = await prepare(doc)
    const targets = source.batches[0].filter(e => e.before === "Lima")
    expect(targets).toHaveLength(2)
    const x = await workbook(source)
    const sheet = x.worksheets[0]
    expect(sheet.name).toBe("Revisión")
    for (const [i, entry] of targets.entries()) {
      const row = sheet.getRow(source.batches[0].indexOf(entry) + 2)
      expect(row.getCell(1).value).toBe(entry.id)
      expect(row.getCell(4).numFmt).toBe("@")
      row.getCell(4).value = i ? "Piura" : "Tacna"
    }
    const { part, proposals } = await inspectProposals(source, await bytes(x))
    expect(proposals.map(p => p.after)).toEqual(["Tacna", "Piura"])
    const current = freshReview()
    const next = await applyProposals(source, doc, current, part, proposals.slice(1))
    const output = await doc.save(next.value, next.design)
    const copy = await openDocumentBytes("copy." + format, await output.arrayBuffer())
    expect(copy.blocks.map(b => b.text)).toEqual(doc.blocks.map((b, i) => i === targets[1].index ? "Piura" : b.text))
    expect(input).toEqual(original)
    expect(hasReviewChanges(current)).toBe(false)
    expect(hasReviewChanges(revision(next, "undo"))).toBe(false)
    expect(revision(revision(next, "undo"), "redo").value).toEqual(next.value)
  }, 20_000)
})
describe("Comparing a returned Office or OpenDocument copy on this device", () => {
  it.each(["docx", "xlsx", "pptx", "odt", "ods", "odp"])(
    "accepts only the requested occurrence in a %s and never writes through the other file",
    async format => {
      const original = await example(format)
      const doc = await openDocumentBytes("local." + format, original)
      const source = await prepare(doc)
      const [a, b] = source.batches.flat().filter(row => row.before === "Lima")
      const data = await (await doc.save(new Map([[a.index, "Norte"], [b.index, "Sur"]]))).arrayBuffer()
      const untouched = data.slice(0)
      const other = await inspectVersion(source, "returned." + format.toUpperCase(), data)
      expect(other.comparison.differences).toHaveLength(2)
      expect(other.proposals.map(row => [row.index, row.after])).toEqual([[a.index, "Norte"], [b.index, "Sur"]])
      expect(other.digest).not.toBe(source.digest)
      const state = freshReview()
      const next = await applyProposals(source, doc, state, other, [other.proposals[1]])
      const saved = await doc.save(next.value, next.design)
      const opened = await openDocumentBytes("result." + format, await saved.arrayBuffer())
      expect(opened.blocks.map(row => row.text)).toEqual(doc.blocks.map((row, i) => i === b.index ? "Sur" : row.text))
      expect(hasReviewChanges(revision(next, "undo"))).toBe(false)
      expect(revision(revision(next, "undo"), "redo").value).toEqual(next.value)
      expect(data).toEqual(untouched)
      expect((await inspectVersion(source, "same." + format, original)).comparison.sameBytes).toBe(true)
    }, 20_000)

  it("shows revisions without transferring an insertion, deletion, changed formula or moved row", async () => {
    const doc = await openDocumentBytes("a.docx", await example())
    const source = await prepare(doc)
    for (const body of ["Lima", "Lima\n\nLima\n\nCentro\n\nCusco\n\n=1+1", "Cusco\n\nLima\n\nLima\n\n=1+1"]) {
      const version = await inspectVersion(source, "returned.docx", await (await createDocument("docx", body)).arrayBuffer())
      expect(version.comparison.differences.length).toBeGreaterThan(0)
      expect(version.proposals).toEqual([])
    }
    const sheet = await openDocumentBytes("a.xlsx", await example("xlsx"))
    const changed = await createXlsxSheets([
      { name: "Inicio", rows: [["Lima", 5], ["=1+1", { formula: "B1+2", result: 7 }]] },
      { name: "Oeste", rows: [["Tacna", 12]] },
    ])
    const version = await inspectVersion(await prepare(sheet), "b.xlsx", await changed.arrayBuffer())
    expect(version.comparison.differences.find(r => r.after?.kind === "formula")).toBeDefined()
    expect(version.proposals).toEqual([])
  }, 20_000)

  it("blocks a change of Excel epoch, unit or hidden precision for the whole version", async () => {
    async function load(name: string, date1904: boolean, numFmt: string, value: number, title = "Antes") {
      const x = new ExcelJS.Workbook()
      x.properties.date1904 = date1904
      const sheet = x.addWorksheet("Ventas")
      sheet.addRow([title, value])
      sheet.getCell("B1").numFmt = numFmt
      return openDocumentBytes(name, await bytes(x))
    }
    async function inspect(before: string, after: string, from: number, to: number, date1904 = false) {
      const source = await prepare(await load("a.xlsx", false, before, from))
      const other = await load("b.xlsx", date1904, after, to, "Después")
      return inspectVersion(source, "b.xlsx", other.workbookBytes!())
    }
    for (const example of [
      await inspect("yyyy-mm-dd", "yyyy-mm-dd", 46143, 44712, true),
      await inspect("yyyy-mm-dd", "yyyy-mm-dd", 46143, 46143, true),
      await inspect("yyyy-mm-dd", "General", 46143, 46144),
      await inspect("0.0%", "0.000", .25, .75),
      await inspect("0.0%", "0.000%", .25, .75231),
      await inspect('"US$" #,##0.00', '"S/" #,##0.00', 4, 5),
      await inspect("General", ";;;", 4, 5),
    ]) {
      expect(example.proposals).toEqual([])
      expect(example.numericConflict).toBe(true)
    }
    for (const ok of [
      await inspect("yyyy-mm-dd", "dd/mm/yyyy", 46143, 46144),
      await inspect("0.0%", "0.000%", .25, .75),
      await inspect("General", "0.00", 1, 2),
    ]) {
      expect(ok.numericConflict).toBe(false)
      expect(ok.proposals).toHaveLength(2)
    }
  }, 30_000)

  it("rejects hidden zeros, conditional formats and total rows in either numeric source", async () => {
    async function build(n: number, kind: "zero" | "condition" | "table" | "hidden" | "white" | "visible" | "plain") {
      const x = new ExcelJS.Workbook()
      const sheet = x.addWorksheet("Datos")
      sheet.addRows([["Región", "Importe"], ["Norte", 1], ["Total", n]])
      if (kind === "zero") {
        // ExcelJS omits showZeros. Patch the actual XML rather than setting
        // an ignored JavaScript property on the in-memory worksheet.
        sheet.views = [{ state: "normal" }]
        const zip = await JSZip.loadAsync(await bytes(x))
        const part = "xl/worksheets/sheet1.xml"
        const xml = (await zip.file(part)!.async("string")).replace("<sheetView ", '<sheetView showZeros="0" ')
        expect(xml).toContain('showZeros="0"')
        zip.file(part, xml)
        return zip.generateAsync({ type: "arraybuffer" })
      }
      if (kind === "hidden" || kind === "white" || kind === "visible") {
        const cell = sheet.getCell("B3")
        cell.font = { color: { argb: kind === "hidden" ? "00112233" : "FFFFFFFF" } }
        if (kind !== "white") cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF112233" } }
      }
      if (kind === "table") {
        sheet.addTable({
          name: "Resumen", ref: "A1", totalsRow: true, rows: [["Norte", 1]],
          columns: [{ name: "Región", totalsRowLabel: "Total" }, { name: "Importe", totalsRowFunction: "none" }],
        })
        sheet.getCell("B3").value = n
      }
      if (kind === "condition") sheet.addConditionalFormatting({ ref: "B3", rules: [{
        type: "cellIs", priority: 1, operator: "greaterThan", formulae: [0], style: { font: { bold: true } },
      }] })
      return bytes(x)
    }
    for (const kind of ["zero", "condition", "table", "hidden", "white", "visible", "plain"] as const) {
      const left = await build(7, "plain")
      const right = await build(0, kind)
      for (const [a, b] of [[left, right], [right, left]]) {
        const source = await prepare(await openDocumentBytes("a.xlsx", a))
        const version = await inspectVersion(source, "b.xlsx", b)
        expect(version.comparison.differences.length).toBeGreaterThan(0)
        const allowed = kind === "plain" || kind === "visible"
        expect(version.proposals, kind).toHaveLength(allowed ? 1 : 0)
        expect(version.numericConflict, kind).toBe(!allowed)
      }
    }
  }, 30_000)

  it("cancels a stale, tampered or unrelated selection and rejects incompatible or unreadable input", async () => {
    const doc = await openDocumentBytes("a.docx", await example())
    const source = await prepare(doc)
    const raw = await (await doc.save(new Map([[0, "Centro"], [1, "Sur"]]))).arrayBuffer()
    const other = await inspectVersion(source, "b.docx", raw)
    const edited = editReview(freshReview(), doc.blocks, new Map([[1, "Conservar"]]))
    const apply = (set: typeof other.proposals, from = source) => applyProposals(from, doc, edited, other, set)
    await expect(apply(other.proposals)).rejects.toMatchObject({ reason: "stale" })
    await expect(apply([{ ...other.proposals[0], after: "Otro" }])).rejects.toBeDefined()
    await expect(apply([other.proposals[0]], await prepare(doc))).rejects.toBeDefined()
    const merged = await apply([other.proposals[0]])
    expect([...merged.value.entries()].sort()).toEqual([[0, "Centro"], [1, "Conservar"]])
    expect([...edited.value]).toEqual([[1, "Conservar"]])
    await expect(inspectVersion(source, "b.docx.xlsx", raw)).rejects.toMatchObject({ reason: "versionInvalid" })
    await expect(inspectVersion(source, "b.docx", new ArrayBuffer(2))).rejects.toMatchObject({ reason: "versionInvalid" })
  }, 20_000)
})

describe("Reimport controls", () => {
  async function setup() {
    const doc = await openDocumentBytes("test.docx", await example())
    const source = await prepare(doc)
    const x = await workbook(source, "en")
    const sheet = x.worksheets[0]
    sheet.getCell("D2").value = "Nuevo"
    return { doc, x, sheet, source }
  }

  it("binds to the exact bytes, even with equal text", async () => {
    const { source, x } = await setup()
    const other = await prepare(await openDocumentBytes("other.docx", await example()))
    expect(other.batches).toEqual(source.batches)
    // Same document generators may emit byte-identical ZIPs. Force a
    // different but otherwise identical package with a ZIP comment.
    const input = new Uint8Array(await example())
    expect(input.slice(-2)).toEqual(new Uint8Array([0, 0]))
    input[input.length - 2] = 1
    const copy = await openDocumentBytes("other.docx", Uint8Array.from([...input, 65]).buffer)
    const newer = await prepare(copy)
    expect(newer.batches).toEqual(source.batches)
    expect(newer.digest).not.toBe(source.digest)
    await expect(inspectProposals(newer, await bytes(x))).rejects.toMatchObject({ reason: "mismatch" })
  }, 15_000)

  it.each(["identity", "duplicate", "text", "location", "missing", "column", "formula", "type", "hidden", "extra", "batch"])(
    "rejects the entire import for a changed %s", async reason => {
      const { source, sheet, x } = await setup()
      switch (reason) {
        case "identity": sheet.getCell("A3").value = "S99999"; break
        case "duplicate": sheet.getCell("A3").value = sheet.getCell("A2").value; break
        case "text": sheet.getCell("C3").value = "Otro"; break
        case "location": sheet.getCell("B3").value = "4"; break
        case "missing": sheet.spliceRows(4, 1); break
        case "column": sheet.getCell("E2").value = "Nota"; break
        case "formula": sheet.getCell("D3").value = { formula: "1+1", result: 2 }; break
        case "type": sheet.getCell("D3").value = 2; break
        case "hidden": sheet.getRow(3).hidden = true; break
        case "extra": x.addWorksheet("Extra"); break
        case "batch": x.worksheets[1].getCell("C2").value = 2; break
      }
      await expect(inspectProposals(source, await bytes(x))).rejects.toMatchObject({ reason: expect.stringMatching(/^(invalid|value)$/) })
    })

  it("accepts reordered intact rows but never a blank as a deletion", async () => {
    const { x, sheet, source } = await setup()
    const old = sheet.getRow(2).values
    sheet.getRow(2).values = sheet.getRow(3).values
    sheet.getRow(3).values = old
    sheet.getCell("D2").value = null
    const { proposals } = await inspectProposals(source, await bytes(x))
    expect(proposals).toMatchObject([{ index: 0, after: "Nuevo" }])
  })
})

describe("Literal values and transaction boundaries", () => {
  it.each(["yyyy-mm-dd", "0.00%", "#,##0.00", "General"])("declines numeric suggestions in %s format", async code => {
    const doc = await openDocumentBytes("test.xlsx", await example("xlsx"))
    const source = await prepare(doc)
    const book = await workbook(source)
    const sheet = book.worksheets[0]
    const target = source.batches[0].findIndex(e => e.numeric)
    expect(target).toBeGreaterThan(0)
    const cell = sheet.getCell("D" + (target + 2))
    cell.value = code.includes("yyyy") ? new Date("2026-01-11T00:00:00Z") : 123
    cell.numFmt = code
    await expect(inspectProposals(source, await bytes(book))).rejects.toMatchObject({ reason: "value" })
  })
  it("keeps proposals literal and rolls back a stale selection as one operation", async () => {
    const doc = await openDocumentBytes("x.xlsx", await example("xlsx"))
    const source = await prepare(doc)
    expect(source.batches[0].map(item => item.before)).toEqual(["Lima", "4", "=1+1", "Lima", "12"])
    const x = await workbook(source)
    const sheet = x.worksheets[0]
    sheet.getCell("D2").value = "00085"
    sheet.getCell("D3").value = -0.75
    sheet.getCell("D4").value = "=2+3"
    const { part, proposals } = await inspectProposals(source, await bytes(x))
    const state = editReview(freshReview(), doc.blocks, new Map([[2, "Otro"]]))
    await expect(applyProposals(source, doc, state, part, proposals)).rejects.toMatchObject({ reason: "stale" })
    expect(state.value).toEqual(new Map([[2, "Otro"]]))
    const next = await applyProposals(source, doc, freshReview(), part, proposals)
    const saved = await doc.save(next.value, next.design)
    const copy = new ExcelJS.Workbook()
    await copy.xlsx.load(await saved.arrayBuffer())
    const output = copy.worksheets[0]
    expect(output.getCell("A1").value).toBe("00085")
    expect(output.getCell("B1").value).toBe(-0.75)
    expect(output.getCell("A2").value).toBe("=2+3")
    expect(output.getCell("B2").formula).toBe("B1+1")
    expect(revision(next, "undo").value.size).toBe(0)
  })

  it("keeps batch identity beyond a full page and checks the document and source limits", async () => {
    const input = await createXlsxSheets([
      { name: "Lista", rows: Array.from({ length: limits.rows + 2 }, (_, i) => ["Elemento " + i]) },
    ])
    const doc = await openDocumentBytes("Filas.xlsx", await input.arrayBuffer())
    const source = await prepare(doc)
    expect(source.batches.map(rows => rows.length)).toEqual([limits.rows, 2])
    const x = await workbook(source, "es", 1)
    x.worksheets[0].getCell("D3").value = "Última fila"
    const { part, proposals } = await inspectProposals(source, await bytes(x))
    expect(proposals[0].index).toBe(limits.rows + 1)
    expect(part).toBe(2)
    await expect(applyProposals(source, doc, freshReview(), 1, proposals)).rejects.toMatchObject({ reason: "invalid" })
    const sameFile = await openDocumentBytes("Filas.xlsx", await input.arrayBuffer())
    await expect(applyProposals(source, sameFile, freshReview(), part, proposals)).rejects.toMatchObject({ reason: "stale" })
    await expect(inspectProposals(source, new ArrayBuffer(limits.bytes + 1))).rejects.toMatchObject({ reason: "large" })
    const current = editReview(freshReview(), doc.blocks, new Map([[0, "Inicio"]]))
    const next = await applyProposals(source, doc, current, part, proposals)
    expect([...next.value]).toEqual([[0, "Inicio"], [limits.rows + 1, "Última fila"]])
    expect(revision(next, "undo").value).toEqual(current.value)
  }, 20_000)
})
