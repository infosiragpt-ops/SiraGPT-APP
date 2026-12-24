import { beforeAll, expect, it } from "vitest"
import JSZip from "jszip"
import { wordRowsFixture } from "../fixtures/word-rows"
import { editOffice } from "@/lib/documents/office"
import { designReview, editReview, freshReview, hasReviewChanges, resetBlock, revision } from "@/lib/documents/history"
import { parseSheetRows, rowsDocument } from "@/lib/documents/sheet-rows"
import { all, attribute, first, WORD } from "@/lib/documents/xml-package"
import { blankTable, changeTable } from "@/lib/documents/word-table"

const main = "word/document.xml"
let source: ArrayBuffer
beforeAll(async () => { source = await wordRowsFixture() })

async function xml(archive: JSZip, part = main) {
  return new DOMParser().parseFromString(await archive.file(part)!.async("string"), "application/xml")
}

const rows = (sheet = "T2") => parseSheetRows(sheet, "Norte\t002\t=1+2\r\n Este \t003\tSol <luz> & mar", 3, "word")
const design = (sheet = "T2") => ({ marks: new Map(), sheetRows: rows(sheet) })

it("adds only literal rows to the second original table and preserves all other parts and native cell formatting", async () => {
  const pristine = source.slice(0)
  const doc = await editOffice("docx", source)
  expect(doc.sheetAreas?.get("T2")).toMatchObject({ width: 3, height: 2 })
  const before = freshReview()
  const state = designReview(before, design())
  const projected = rowsDocument(doc, state.design.sheetRows)
  const start = doc.blocks.length
  expect(projected.blocks[start].cell).toEqual({ sheet: "T2", row: 3, col: 1 })
  expect(projected.blocks[start + 1].text).toBe("002")
  expect(projected.blocks[start + 2].formulaTarget).toBeFalsy()
  expect(hasReviewChanges(revision(state, "undo"))).toBe(false)
  const redo = revision(revision(state, "undo"), "redo")
  const edited = editReview(redo, projected.blocks, new Map([[start + 1, "009"]]))
  expect(resetBlock(edited, start + 1).value.has(start + 1)).toBe(false)
  const result = await (await doc.save(edited.value, edited.design)).arrayBuffer()
  const again = await editOffice("docx", result)
  expect(again.sheetAreas?.get("T2")?.height).toBe(4)
  expect(again.blocks.filter(b => b.cell?.sheet === "T2").map(b => b.text)).toEqual([
    "Área", "Código", "Observación", "Sur", "001", "Original", "Norte", "009", "=1+2", " Este ", "003", "Sol <luz> & mar",
  ])
  const input = await JSZip.loadAsync(source)
  const archive = await JSZip.loadAsync(result, { checkCRC32: true })
  for (const path of Object.keys(input.files).filter(key => !input.files[key].dir && key !== main)) {
    expect((await archive.file(path)!.async("nodebuffer")).equals(await input.file(path)!.async("nodebuffer"))).toBe(true)
  }
  const copy = await xml(archive)
  const table = all(copy, WORD, "tbl")[1]
  const lines = all(table, WORD, "tr")
  expect(lines).toHaveLength(4)
  expect(all(table, WORD, "tblHeader")).toHaveLength(1)
  for (const row of lines.slice(2)) {
    const code = all(row, WORD, "tc")[1]
    expect(first(code, WORD, "i")).not.toBeNull()
    expect(attribute(first(code, WORD, "shd")!, WORD, "fill")).toBe("F2FAFF")
    expect(attribute(first(code, WORD, "jc")!, WORD, "val")).toBe("right")
    row.remove()
  }
  expect(copy.documentElement.isEqualNode((await xml(input)).documentElement)).toBe(true)
  expect(new Uint8Array(source)).toEqual(new Uint8Array(pristine))
})

it("binds both originals before inserting a table and splitting a paragraph, keeping edits and empty cells", async () => {
  const doc = await editOffice("docx", source)
  const changes = [
    ...parseSheetRows("T2", "Texto\t004\t", 3, "word"),
    ...parseSheetRows("T1", '"Málaga, ES"\t12,50\t"Una ""cita"""', 3, "word"),
    ...parseSheetRows("T2", "Sur\t005\tFin", 3, "word"),
  ]
  const model = rowsDocument(doc, changes)
  const extra = { ...blankTable(), rows: [["Uno", "Dos", "Tres"], ["A", "B", "C"]] }
  const state = changeTable(designReview(freshReview(), { marks: new Map(), sheetRows: changes }), doc.blocks, 0, extra)
  const edited = editReview(state, model.blocks, new Map([
    [0, "Primer grupo\nLocal"],
    [doc.blocks.findIndex(block => block.cell?.sheet === "T1" && block.text === "Original"), "Comprobado"],
    [doc.blocks.length + 7, "006"],
  ]))
  const overlay = new Map(edited.value)
  const promise = doc.save(overlay, edited.design)
  changes[0].values[0] = "No copiar"
  overlay.set(doc.blocks.length + 7, "No copiar")
  const after = await editOffice("docx", await (await promise).arrayBuffer())
  const values = (sheet: string) => after.blocks.filter(b => b.cell?.sheet === sheet).map(b => b.text)
  expect(values("T1")).toEqual(extra.rows.flat())
  expect(values("T2").slice(3)).toEqual(["Sur", "001", "Comprobado", "Málaga, ES", "12,50", 'Una "cita"'])
  expect(values("T3").slice(3)).toEqual(["Sur", "001", "Original", "Texto", "004", "", "Sur", "006", "Fin"])
  expect(after.blocks.filter(b => !b.cell).map(b => b.text)).toEqual([
    "Primer grupo", "Local", "Segundo grupo", "Anexo", "Ventas de prueba",
  ])
  expect(after.sheetAreas?.get("T1")?.height).toBe(2)
  const twice = await editOffice("docx", await (await after.save(new Map(), design("T3"))).arrayBuffer())
  expect(twice.sheetAreas?.get("T3")?.height).toBe(6)
  expect(twice.blocks.filter(b => b.cell?.sheet === "T2").map(b => b.text)).toEqual(values("T2"))
})

it("accepts only bounded, literal, single-line fields in previews, review edits and direct saves", async () => {
  const doc = await editOffice("docx", source)
  expect(() => parseSheetRows("T2", "a,b,c", 3, "word")).toThrow("invalidTable")
  const one = rows()[0]
  const allowed = { ...one, values: ["A".repeat(4000), "007", "=1+2"] }
  const model = rowsDocument(doc, [allowed])
  const state = designReview(freshReview(), { marks: new Map(), sheetRows: [allowed] })
  expect(rowsDocument(doc, Array(100).fill(one)).blocks).toHaveLength(doc.blocks.length + 300)
  for (const [input, code] of [
    [[{ ...one, sheet: "T9" }], "protected"],
    [[{ ...one, literal: false }], "invalidTable"],
    [[{ ...one, values: ["incompleta"] }], "invalidTable"],
    [parseSheetRows("T2", 'a\t"b\nc"\td', 3, "word"), "invalidTable"],
    [[{ ...one, values: ["A", "B\tC", "D"] }], "invalidTable"],
    [[{ ...one, values: ["\x08", "B", "D"] }], "encoding"],
    [[{ ...one, values: ["A", "B", "C".repeat(4001)] }], "limit"],
    [Array(101).fill(one), "limit"],
  ] as const) {
    const sheetRows = [...input]
    expect(() => rowsDocument(doc, sheetRows)).toThrow(code)
    await expect(doc.save(new Map(), { marks: new Map(), sheetRows })).rejects.toThrow(code)
  }
  for (const text of ["a\nb", "a\tb", "x".repeat(4001), "\x02"]) {
    const changes = new Map([[doc.blocks.length, text]])
    expect(() => editReview(state, model.blocks, changes)).toThrow()
    await expect(doc.save(changes, state.design)).rejects.toThrow()
  }
  expect(state.value.size).toBe(0)
  await expect(doc.save(new Map(), { ...state.design, formulaCells: new Set([doc.blocks.length]) })).rejects.toThrow("unsupported")
})

async function altered(part: string, change: (doc: XMLDocument) => void) {
  const archive = await JSZip.loadAsync(source)
  const doc = await xml(archive, part)
  change(doc)
  archive.file(part, new XMLSerializer().serializeToString(doc))
  return archive.generateAsync({ type: "arraybuffer" })
}

function tag(parent: Element, key: string, attrs: Record<string, string> = {}) {
  const el = parent.ownerDocument.createElementNS(WORD, "w:" + key)
  for (const [name, value] of Object.entries(attrs)) el.setAttributeNS(WORD, "w:" + name, value)
  parent.appendChild(el)
  return el
}

it("does not copy revision sessions, native paragraph IDs or old text from the model row", async () => {
  const ns = "http://schemas.microsoft.com/office/word/2010/wordml"
  const data = await altered(main, doc => {
    const row = first(doc, WORD, "tbl")!.lastElementChild!
    row.setAttributeNS(WORD, "w:rsidR", "526F7799")
    const line = first(row, WORD, "p")!
    line.setAttributeNS(ns, "w14:paraId", "006599AC")
  })
  const doc = await editOffice("docx", data)
  const result = await (await doc.save(new Map(), design("T1"))).arrayBuffer()
  const table = first(await xml(await JSZip.loadAsync(result)), WORD, "tbl")!
  const lines = all(table, WORD, "tr")
  expect(lines.map(line => attribute(line, WORD, "rsidR"))).toEqual(["", "526F7799", "", ""])
  expect(all(table, WORD, "p").filter(p => p.hasAttributeNS(ns, "paraId"))).toHaveLength(1)
  expect(lines[2].textContent).toBe("Norte002=1+2")
})

const blocked: Array<[string, (table: Element, cell: Element) => void]> = [
  ["merged cells", (_, c) => { tag(first(c, WORD, "tcPr")!, "gridSpan", { val: "2" }) }],
  ["a hidden end mark", (_, c) => { tag(first(c, WORD, "tcPr")!, "hideMark") }],
  ["a hidden run", (_, c) => { tag(first(c, WORD, "rPr")!, "vanish") }],
  ["an unshown web run", (_, c) => { tag(first(c, WORD, "rPr")!, "webHidden") }],
  ["a second run", (_, c) => { tag(tag(first(c, WORD, "p")!, "r"), "t").textContent = "extra" }],
  ["a second paragraph", (_, c) => { tag(c, "p") }],
  ["a field", (_, c) => { tag(first(c, WORD, "p")!, "fldSimple", { instr: "SUM(ABOVE)" }) }],
  ["a hyperlink", (_, c) => { tag(first(c, WORD, "p")!, "hyperlink", { anchor: "A" }) }],
  ["a repeating detail row", (t) => { const row = t.lastElementChild!; const pr = tag(row, "trPr"); tag(pr, "tblHeader"); row.prepend(pr) }],
  ["a styled summary row", (t) => { tag(first(t, WORD, "tblPr")!, "tblLook", { val: "0040" }) }],
  ["a hidden row", (t) => { const row = t.lastElementChild!; const pr = tag(row, "trPr"); tag(pr, "hidden"); row.prepend(pr) }],
  ["a protected range", (t) => {
    const start = tag(t.parentElement!, "permStart", { id: "42" })
    const end = tag(t.parentElement!, "permEnd", { id: "42" })
    t.before(start)
    t.after(end)
  }],
]

it.each(blocked)("refuses %s without disabling an unrelated table", async (_, change) => {
  const data = await altered(main, doc => {
    const table = first(doc, WORD, "tbl")!
    change(table, first(table.lastElementChild!, WORD, "tc")!)
  })
  const untouched = data.slice(0)
  const doc = await editOffice("docx", data)
  expect(doc.sheetAreas?.has("T1")).toBe(false)
  expect(doc.sheetAreas?.has("T2")).toBe(true)
  expect(() => rowsDocument(doc, rows("T1"))).toThrow("protected")
  await expect(doc.save(new Map(), design("T1"))).rejects.toThrow("protected")
  expect(Buffer.from(data).equals(Buffer.from(untouched))).toBe(true)
})

it("blocks inherited hidden styles, nonstandard styles, tracking and protected or signed documents", async () => {
  const cases = [
    await altered("word/styles.xml", doc => {
      const style = tag(doc.documentElement, "style", { styleId: "Invisible", type: "table" })
      tag(tag(style, "rPr"), "vanish")
    }),
    await altered("word/_rels/document.xml.rels", doc => {
      Array.from(doc.documentElement.children).find(r => r.getAttribute("Target") === "styles.xml")!
        .setAttribute("Target", "custom-style.xml")
    }),
    await altered("word/settings.xml", doc => { tag(doc.documentElement, "writeProtection") }),
    await altered("word/settings.xml", doc => { tag(doc.documentElement, "trackRevisions") }),
  ]
  for (const data of cases) {
    const doc = await editOffice("docx", data)
    expect(doc.sheetAreas).toBeUndefined()
    await expect(doc.save(new Map(), design())).rejects.toThrow()
  }
  const template = await altered("[Content_Types].xml", doc => {
    all(doc, "*", "Override").find(e => e.getAttribute("PartName") === "/" + main)!
      .setAttribute("ContentType", "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml")
  })
  await expect(editOffice("docx", template)).rejects.toThrow("unsupported")
  const locked = await altered("word/settings.xml", doc => {
    tag(doc.documentElement, "documentProtection", { enforcement: "1", edit: "readOnly" })
  })
  await expect(editOffice("docx", locked)).rejects.toThrow("protected")
  const archive = await JSZip.loadAsync(source)
  archive.file("_xmlsignatures/sig1.xml", "<Signature/>")
  await expect(editOffice("docx", await archive.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("unsafe")
})
