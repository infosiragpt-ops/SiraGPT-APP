import { beforeAll, describe, expect, it } from "vitest"
import { Document, Header, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { passageCounts, passageReport, reviewedPassages } from "@/lib/documents/word-passage-review"
import { addCategory, assign, dictionary, evidence, limits, passage, prepare, restore } from "@/lib/documents/word-categories"
import { changeComment, editReview, freshReview } from "@/lib/documents/history"
import { openDocumentBytes } from "@/lib/documents/studio"

async function source() {
  const doc = new Document({ sections: [{
    headers: { default: new Header({ children: [new Paragraph("La espera.")] }) },
    children: [new Paragraph("Entrevista"), new Paragraph(""), new Paragraph({ children: [
      new TextRun("🪻 La espera. Pasó. "), new TextRun({ text: "La es", bold: true }),
      new TextRun({ text: "pera.", italics: true }), new TextRun(" No seleccionado."),
    ] }), new Paragraph("La espera. =1+1"),
    new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph("La espera.")] })] })] }),
    ],
  }] })
  return Uint8Array.from(await Packer.toBuffer(doc)).buffer
}

// Parse one immutable real DOCX fixture for the query tests. Each test
// builds fresh codes, GUIDs and assignments against that snapshot.
let docFixture: Awaited<ReturnType<typeof prepare>>
beforeAll(async () => {
  docFixture = await prepare(await source())
})

function sample() {
  const doc = docFixture
  let state = addCategory({ codes: [], links: [] }, "Atención & respeto", "Caso <demora>")
  state = addCategory(state, "=1+1", "")
  const first = state.codes[0].guid, second = state.codes[1].guid
  const range = passage(doc, 3, 20, 30)
  state = assign(doc, state, { ...range, guid: first, memo: "=2+2" })
  state = assign(doc, state, { ...range, guid: second, memo: "" })
  state = assign(doc, state, { ...passage(doc, 3, 23, 29), guid: first, memo: "Solape" })
  state = assign(doc, state, { ...passage(doc, 4, 11, 15), guid: second, memo: "" })
  return { doc, state, first, second }
}

describe("comparing Word codes", () => {
  it("counts assignments once and distinguishes intersecting spans from a shared paragraph", async () => {
    const { doc, state, first, second } = sample()
    const extra = assign(doc, state, { ...passage(doc, 3, 3, 13), guid: second, memo: "First occurrence" })
    const all = assign(doc, extra, { ...passage(doc, 3, 14, 20), guid: first, memo: "Touching only" })
    const filter = { primary: first, secondary: second, relation: "intersection" } as const
    const intersect = reviewedPassages(all, filter)
    expect(intersect).toEqual(state.links.slice(0, 3))
    expect(passageCounts(intersect)).toEqual({ assignments: 3, passages: 2, paragraphs: 1 })
    const reverse = reviewedPassages(all, { ...filter, primary: second, secondary: first })
    expect(reverse).toEqual(intersect)
    const sameParagraph = reviewedPassages(all, { ...filter, relation: "paragraph" })
    expect(sameParagraph.map(row => row.start)).toEqual([3, 14, 20, 20, 23])
    expect(passageCounts(sameParagraph)).toEqual({ paragraphs: 1, assignments: 5, passages: 4 })
    expect(reviewedPassages(all, { ...filter, secondary: "" })).toEqual([all.links[5], all.links[0], all.links[2]])
    expect(all.links[0].start).toBe(20)
  })

  it("never counts identical words across paragraphs or adjacent ranges as shared text", async () => {
    const { doc, state, first, second } = sample()
    const filter = { primary: first, secondary: second, relation: "intersection" } as const
    const one = { codes: state.codes, links: [state.links[0]] }
    let next = assign(doc, one, { ...passage(doc, 4, 0, 10), guid: second, memo: "" })
    next = assign(doc, next, { ...passage(doc, 3, 14, 20), guid: second, memo: "" })
    expect(reviewedPassages(next, filter)).toEqual([])
    await expect(passageReport(doc, next, filter, "es")).rejects.toThrow()
    expect(reviewedPassages(next, { ...filter, relation: "paragraph" })).toHaveLength(2)
    for (const value of [first, "missing"]) {
      expect(reviewedPassages(next, { ...filter, secondary: value })).toEqual([])
    }
    expect(reviewedPassages(next, { ...filter, primary: "" })).toEqual([])
  })

  it.each(["es", "en"] as const)("generates a separate literal %s report with selected passages and no private material", async language => {
    const { doc, state, first, second } = sample()
    const annotated = addCategory(state, "Etiqueta ajena", "Descripción ajena")
    const all = assign(doc, annotated, { ...passage(doc, 3, 22, 29), guid: annotated.codes[2].guid, memo: "Apunte adicional" })
    const filter = { primary: first, secondary: second, relation: "intersection" } as const
    const report = await passageReport(doc, all, filter, language)
    const bytes = await report.arrayBuffer()
    const view = await openDocumentBytes("report.docx", bytes)
    const paragraphs = view.blocks.map(b => b.text)
    expect(paragraphs).toContain(language === "es" ? "Pasajes codificados" : "Coded passages")
    expect(paragraphs.filter(text => text === "La espera.")).toHaveLength(1)
    expect(paragraphs).toContain("espera")
    expect(paragraphs.join("\n")).toContain("Atención & respeto   /   =1+1")
    expect(paragraphs.join("\n")).toMatch(/\[20, 30\)/)
    const zip = await JSZip.loadAsync(bytes)
    const full = (await Promise.all(Object.values(zip.files).filter(f => !f.dir).map(f => f.async("string")))).join("\n")
    expect(full).not.toMatch(/=2\+2|Solape|No seleccionado|Entrevista|demora|Etiqueta ajena|Apunte adicional|Descripción ajena|Pasó|TargetMode="External"/)
    expect(full).not.toContain(first)
    const damaged = { ...all, links: [{ ...all.links[0], quote: "Texto cambiado" }, ...all.links.slice(1)] }
    await expect(passageReport(doc, damaged, filter, language)).rejects.toThrow("selection")
  })
})

describe("local Word coding", () => {
  it("anchors the second repeated phrase by physical paragraph and UTF-16, including an emoji and split runs", async () => {
    const { doc, state } = sample()
    expect([...doc.paragraphs.keys()]).toEqual([1, 3, 4])
    expect(state.links.map(link => link.quote)).toEqual(["La espera.", "La espera.", "espera", "=1+1"])
    expect(passage(doc, 3, 3, 13).quote).toEqual(state.links[0].quote)
    expect(state.links[0].start).toBe(20)
    for (const [n, start, end] of [[2, 0, 1], [5, 0, 1], [3, 1, 4], [3, 2, 3], [3, 8, 8], [3, 2, 200]]) {
      expect(() => passage(doc, n, start, end)).toThrow("selection")
    }
    expect(() => assign(doc, state, state.links[0])).toThrow("duplicate")
    expect(() => assign(doc, state, { ...state.links[0], paragraph: 4 })).toThrow("selection")
    expect(() => assign(doc, state, { ...state.links[0], guid: crypto.randomUUID() })).toThrow("selection")
    expect(() => addCategory(state, "ATENCIO\u0301N & RESPETO", "")).toThrow("name")
    expect(() => addCategory(state, "a".repeat(limits.name + 1), "")).toThrow("limit")
  })

  it("uses the materialized version and leaves existing Word comments and the original file alone", async () => {
    const original = await source()
    const before = original.slice(0)
    const word = await openDocumentBytes("source.docx", original)
    const i = word.blocks.findIndex(block => block.kind === "paragraph" && block.location === "3")
    const reviewed = changeComment(freshReview(), word.blocks, i, { start: 20, end: 30 }, "Nota privada")
    const modified = editReview(reviewed, word.blocks, new Map([[0, "Sesión revisada"]]))
    const input = await (await word.save(modified.value, modified.design)).arrayBuffer()
    const doc = await prepare(input)
    expect(doc.paragraphs.get(1)).toBe("Sesión revisada")
    expect(doc.paragraphs.has(3)).toBe(false)
    const copy = await openDocumentBytes("review.docx", await doc.snapshot.arrayBuffer())
    expect(copy.blocks[i].originalComments).toEqual([{ start: 20, end: 30, text: "Nota privada" }])
    expect(Buffer.from(await doc.snapshot.arrayBuffer())).toEqual(Buffer.from(input))
    expect(Buffer.from(original)).toEqual(Buffer.from(before))
    expect((await prepare(original)).digest).not.toBe(doc.digest)
  })

  it("exports stable GUIDs in the dictionary and both localized workbooks and restores literal text", async () => {
    const { doc, state, first, second } = sample()
    const xml = await (await dictionary(state)).text()
    expect(xml).toEqual(await (await dictionary(state)).text())
    expect(xml).toContain("Atención &amp; respeto")
    expect(xml).toContain("Caso &lt;demora&gt;")
    expect(xml).not.toContain("La espera.")
    expect(xml).not.toContain("=2+2")
    const codes = new DOMParser().parseFromString(xml, "application/xml")
      .getElementsByTagNameNS("urn:QDA-XML:codebook:1.0", "Code")
    expect(Array.from(codes, node => node.getAttribute("guid"))).toEqual([first, second])
    for (const language of ["es", "en"] as const) {
      const bytes = await (await evidence(doc, state, language)).arrayBuffer()
      const book = new ExcelJS.Workbook()
      await book.xlsx.load(bytes)
      expect(book.worksheets[0].getCell("D5").value).toBe("=1+1")
      expect(book.worksheets[0].getCell("G2").value).toBe("=2+2")
      expect(book.worksheets[1].getCell("D2").value).toBe(2)
      expect(book.worksheets[2].getCell("A2").value).toBe(doc.digest)
      expect(await restore(doc, bytes)).toEqual(state)
    }
    const onlyCodes = { ...state, links: [] }
    expect(await restore(doc, await (await evidence(doc, onlyCodes, "es")).arrayBuffer())).toEqual(onlyCodes)
  }, 20_000)

  it("rejects a different document, changed repeated anchor, invalid relationships, active formulas and surplus cells", async () => {
    const { doc, state } = sample()
    const bytes = await (await evidence(doc, state, "es")).arrayBuffer()
    await expect(restore({ ...doc, digest: "0".repeat(64) }, bytes)).rejects.toThrow("different")
    await expect(restore(doc, bytes.slice(0, -2))).rejects.toThrow("workbook")
    const mutations: ((sheet: ExcelJS.Worksheet) => void)[] = [
      sheet => { sheet.getCell("B2").value = 3; sheet.getCell("C2").value = 13 },
      sheet => { sheet.getCell("E2").value = state.codes[1].guid },
      sheet => { sheet.getCell("E2").value = crypto.randomUUID() },
      sheet => { sheet.getCell("G2").value = { formula: "2+2", result: 4 } },
      sheet => { sheet.getCell("G2").value = "Nota modificada" },
      sheet => { sheet.getCell("H2").value = "Extra" },
    ]
    for (const mutate of mutations) {
      const book = new ExcelJS.Workbook()
      await book.xlsx.load(bytes)
      mutate(book.worksheets[0])
      await expect(restore(doc, new Uint8Array(await book.xlsx.writeBuffer()).buffer)).rejects.toThrow("workbook")
    }
    expect(await restore(doc, bytes)).toEqual(state)
  }, 20_000)
})
