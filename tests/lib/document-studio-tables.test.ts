import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { editOffice } from "@/lib/documents/office"
import { all, attribute, first, WORD, openPackage } from "@/lib/documents/xml-package"
import { changeComment, editReview, freshReview, hasReviewChanges, resetBlock, revision, wordDecision } from "@/lib/documents/history"
import { changeWordLayout } from "@/lib/documents/word-outline"
import { blankTable, changeTable, changeTableShape, pasteTable, setTableCell } from "@/lib/documents/word-table"
import { draftTable, editTable } from "@/lib/documents/word-table-draft"
import { tableBoundaries, verifyWordTables } from "@/lib/documents/word-table-xml"
import type { WordTable } from "@/lib/documents/model"

const main = "word/document.xml"
const source = "# Observatorio\nZona sur\nZona sur\n| Nube | Día |\n| --- | --- |\n| Alta | Martes |\nFin"
function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
const base = () => markdownToDocxBlob(source).then(bytes)
const xml = async (zip: JSZip) => new DOMParser().parseFromString(await zip.file(main)!.async("string"), "application/xml")
const table: WordTable = { theme: "forest", header: true, align: ["left", "right"],
  rows: [[" Lugar ", "Día"], ["Oeste & <sur>", " 17 "], ["🍏", ""], ["=2+2", "01"]] }

describe("local Word table drafts", () => {
  it("pastes a rectangular selection and grows it in both directions without rewriting neighbouring cells", () => {
    const start = setTableCell(blankTable(), 0, 0, "Antes")
    const draft = pasteTable(start, '2,4\t"Con ""comillas"""\r\n=34\t\r\n', { row: 2, col: 2 })
    expect(draft.rows).toEqual([["Antes", "", "", ""], ["", "", "", ""], ["", "", "2,4", 'Con "comillas"'], ["", "", "=34", ""]])
    expect(start).toEqual(setTableCell(blankTable(), 0, 0, "Antes"))
    expect(draft.align).toHaveLength(4)
  })

  it("imports complete Markdown and CSV, without discarding surrounding text or broken rows", () => {
    const text = "| A | B |\n| -- | -- |\n| 1 | x\\|y |"
    expect(pasteTable(table, text).rows).toEqual([["A", "B"], ["1", "x|y"]])
    expect(pasteTable(table, 'A;B\r\n"1;2";03').rows).toEqual([["A", "B"], ["1;2", "03"]])
    expect(() => pasteTable(table, "Texto\n" + text)).toThrow("invalidTable")
    expect(() => pasteTable(table, "A,B\n1,2,3")).toThrow("invalidTable")
    expect(() => pasteTable(table, 'A,B\n"con\nsaltos",3')).toThrow("invalidTable")
    expect(() => pasteTable(table, "A".repeat(4001))).toThrow("limit")
    expect(() => pasteTable(table, "A\t".repeat(12))).toThrow("limit")
    expect(() => pasteTable(table, "1\n".repeat(201))).toThrow("limit")
  })

  it("moves whole axes with the alignment, inserts and removes without changing the original", () => {
    const moved = changeTableShape(changeTableShape(table, "col", 1, "before"), "row", 1, "after")
    expect(moved.align).toEqual(["right", "left"])
    expect(moved.rows[2]).toEqual([" 17 ", "Oeste & <sur>"])
    const inserted = changeTableShape(changeTableShape(moved, "row", 0, "insert"), "col", 0, "insert")
    expect(inserted.rows[1]).toEqual(["", "", ""])
    expect(changeTableShape(changeTableShape(inserted, "col", 1, "remove"), "row", 1, "remove")).toEqual(moved)
    expect(table.rows[1]).toEqual(["Oeste & <sur>", " 17 "])
    expect(() => changeTableShape(moved, "row", 0, "before")).toThrow("invalidTable")
    expect(() => changeTableShape(pasteTable(table, "uno"), "col", 0, "remove")).toThrow("invalidTable")
  })
})


describe("inserting native Word tables into copies", () => {
  it("inserts after the second occurrence, separates adjacent tables and preserves other parts byte for byte", async () => {
    const input = await base()
    const pristine = input.slice(0)
    const doc = await editOffice("docx", input)
    expect(doc.blocks[1].text).toBe(doc.blocks[2].text)
    expect(doc.blocks[2].tableAnchor).toBe(true)
    const added = changeTable(freshReview(), doc.blocks, 2, table)
    expect(hasReviewChanges(added)).toBe(true)
    expect(hasReviewChanges(revision(added, "undo"))).toBe(false)
    expect(revision(revision(added, "undo"), "redo").design.wordTables?.get(2)).toEqual(table)
    expect(hasReviewChanges(resetBlock(added, 2))).toBe(false)
    expect(hasReviewChanges(changeTable(added, doc.blocks, 2, null))).toBe(false)
    const result = await bytes(await doc.save(added.value, added.design))
    const check = await editOffice("docx", result)
    expect(check.blocks.slice(0, 3).map(b => b.text)).toEqual(["Observatorio", "Zona sur", "Zona sur"])
    expect(check.blocks.filter(b => b.cell?.sheet === "T1").map(b => b.text)).toEqual(table.rows.flat())
    expect(check.blocks.filter(b => b.cell?.sheet === "T2").map(b => b.text)).toEqual(["Nube", "Día", "Alta", "Martes"])
    const original = await JSZip.loadAsync(input)
    const copy = await JSZip.loadAsync(result, { checkCRC32: true })
    for (const name of Object.keys(original.files)) {
      if (name === main || original.files[name].dir) continue
      expect(await copy.file(name)!.async("uint8array"), name).toEqual(await original.file(name)!.async("uint8array"))
    }
    const root = await xml(copy)
    const [created, old] = all(root, WORD, "tbl")
    expect(created.nextElementSibling?.localName).toBe("p")
    expect(created.nextElementSibling?.nextElementSibling).toBe(old)
    expect(all(created, WORD, "tblHeader")).toHaveLength(1)
    expect(all(created, WORD, "fldChar")).toHaveLength(0)
    expect(attribute(first(created, WORD, "shd")!, WORD, "fill")).toBe("15564D")
    expect(attribute(all(created, WORD, "jc")[1], WORD, "val")).toBe("right")
    expect(first(created, WORD, "t")!.getAttribute("xml:space")).toBe("preserve")
    expect(new Uint8Array(input)).toEqual(new Uint8Array(pristine))
    const edited = await editOffice("docx", await bytes(await check.save(new Map([[3, "Lugar"], [10, "02"]]))))
    expect(edited.blocks[3].text).toBe("Lugar")
    expect(edited.blocks[10].text).toBe("02")
    expect(edited.blocks[11].text).toBe("Nube")
  })

  it("keeps physical locations around skipped paragraphs, split lines, existing cells, layout and comments", async () => {
    const zip = await JSZip.loadAsync(await base())
    const root = await xml(zip)
    const p = all(root, WORD, "p")[1]
    const skipped = p.cloneNode(true) as Element
    first(skipped, WORD, "r")!.append(root.createElementNS(WORD, "w:br"))
    p.before(skipped)
    zip.file(main, new XMLSerializer().serializeToString(root))
    const doc = await editOffice("docx", await zip.generateAsync({ type: "arraybuffer" }))
    const i = (text: string) => doc.blocks.findIndex(b => b.text === text)
    let state = editReview(freshReview(), doc.blocks, new Map([[1, "Primera\nContinuación"], [2, "Segunda\nAquí"], [i("Alta"), "Baja"]]))
    state = changeWordLayout(state, doc.blocks, 2, { align: "center", after: 6 })
    state = changeComment(state, doc.blocks, 2, { start: 8, end: 12 }, "Control")
    for (const index of [i("Fin"), 2, 1]) state = changeTable(state, doc.blocks, index, {
      theme: "paper", header: false, align: ["center"], rows: [["Tabla de " + index]],
    })
    const result = await bytes(await doc.save(state.value, state.design))
    const blocks = (await editOffice("docx", result)).blocks
    expect(blocks.map(b => b.text)).toEqual(["Observatorio", "Primera", "Continuación", "Tabla de 1", "Segunda", "Aquí",
      "Tabla de 2", "Nube", "Día", "Baja", "Martes", "Fin", "Tabla de " + i("Fin")])
    expect(blocks[5].originalComments).toEqual([{ start: 0, end: 4, text: "Control" }])
    expect(blocks[7].cell?.sheet).toBe("T3")
    expect(blocks.at(-1)?.cell?.sheet).toBe("T4")
    expect(blocks.at(-1)?.location).toBe("15")
  })

  it("isolates an in-flight export and validates all table inputs even for non-UI callers", async () => {
    const doc = await editOffice("docx", await base())
    const exportAt = (data: WordTable, i = 2) => doc.save(new Map(), { marks: new Map(), wordTables: new Map([[i, data]]) })
    const draft = [["Sierra"]]
    const out = exportAt({ ...table, rows: draft, align: ["left"] })
    draft[0][0] = "Cambio posterior"
    const edited = await editOffice("docx", await bytes(await out))
    expect(edited.blocks[3].text).toBe("Sierra")
    await expect(exportAt({ ...table, theme: "invalid" as never })).rejects.toThrow("invalidTable")
    await expect(exportAt({ ...table, align: ["left", "illegal" as never] })).rejects.toThrow("invalidTable")
    await expect(exportAt({ ...table, rows: [["a"]] })).rejects.toThrow("invalidTable")
    await expect(exportAt({ ...table, rows: [["a", "\u0000"]] })).rejects.toThrow("encoding")
    await expect(exportAt({ ...table, rows: [["a", "\n"]] })).rejects.toThrow("invalidTable")
    await expect(exportAt(table, 3)).rejects.toThrow("protected")
    await expect(exportAt(table, -1)).rejects.toThrow("protected")
    const editedText = editReview(freshReview(), doc.blocks, new Map([[2, "Zonas"]]))
    const added = changeTable(editedText, doc.blocks, 2, table)
    expect(() => wordDecision(added, doc.blocks, 2, "suggest")).toThrow("unsupported")
    const suggested = wordDecision(editedText, doc.blocks, 2, "suggest")
    expect(() => changeTable(suggested, doc.blocks, 2, table)).toThrow("protected")
    await expect(doc.save(added.value, { ...added.design, wordReview: suggested.design.wordReview })).rejects.toThrow("unsupported")
    const clean = await editOffice("docx", await bytes(await doc.save(editedText.value)))
    expect(clean.blocks.filter(b => b.cell)).toHaveLength(4)
  })


  it("rejects a changed cell, a missing header and a table at the wrong duplicate anchor on reopen", async () => {
    const doc = await editOffice("docx", await base())
    const added = changeTable(freshReview(), doc.blocks, 2, table)
    const data = await bytes(await doc.save(added.value, added.design))
    const pkg = await openPackage(data)
    const reopened = await editOffice("docx", data)
    for (const block of reopened.blocks) pkg.add(main, { ...block }, () => {})
    const spec = { number: 1, after: 3, separator: true, spec: table }
    expect(await verifyWordTables(pkg, [spec])).toHaveLength(doc.blocks.length)
    await expect(verifyWordTables(pkg, [{ ...spec, after: 2 }])).rejects.toThrow("verify")
    pkg.targets[3].block.text = "Otro lugar"
    await expect(verifyWordTables(pkg, [spec])).rejects.toThrow("verify")
    pkg.targets[3].block.text = table.rows[0][0]
    first(await pkg.xml(main), WORD, "tblHeader")!.remove()
    await expect(verifyWordTables(pkg, [spec])).rejects.toThrow("verify")
  })

  it("keeps insertion out of cross-paragraph field results, bookmarks and permission ranges", () => {
    const root = new DOMParser().parseFromString('<w:document xmlns:w="' + WORD + '"><w:body>' +
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p><w:p/>' +
      '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
      '<w:bookmarkStart w:id="1"/><w:p/><w:permStart w:id="1"/><w:bookmarkEnd w:id="1"/><w:p/>' +
      '<w:permEnd w:id="1"/><w:p/></w:body></w:document>', "application/xml")
    const safe = tableBoundaries(root)
    expect(all(root, WORD, "p").map(p => safe.has(p))).toEqual([false, false, true, false, false, true])
  })
})


describe("Word table undo scopes", () => {
  it("groups typing only in one cell and restores the selected column through structural edits", () => {
    const at = { row: 1, col: 0 }
    const typing = { type: "text" as const, at, text: "E", paste: false, when: 100 }
    let draft = editTable(draftTable(table), typing)
    draft = editTable(draft, { ...typing, text: "Este", when: 400 })
    expect(draft.undo).toHaveLength(1)
    draft = editTable(draft, { type: "col", shape: "after" })
    expect(draft.table.align).toEqual(["right", "left"])
    expect(draft.at).toEqual({ row: 1, col: 1 })
    expect(draft.table.rows[1][1]).toBe("Este")
    const moved = draft.table
    draft = editTable(draft, { type: "undo" })
    expect(draft.at).toEqual(at)
    expect(draft.table.rows[1][0]).toBe("Este")
    expect(editTable(draft, { type: "redo" }).table).toEqual(moved)
    draft = editTable(draft, { type: "undo" })
    expect(draft.table).toEqual(table)
    draft = editTable(draft, { type: "text", at, text: "A\tB", paste: true, when: 700 })
    expect(draft.table.rows[1]).toEqual(["A", "B"])
    expect(draft.redo).toEqual([])
  })

  it("holds the last valid rectangle on paste and caps independent undo steps", () => {
    const at = { row: 0, col: 1 }
    const bad = { type: "text" as const, text: "A\tB\nC", paste: true, at, when: 200 }
    let draft = editTable(draftTable(table), bad)
    expect(draft.table).toEqual(table)
    expect(draft.error).toBe("tableInvalid")
    expect(draft.undo).toHaveLength(0)
    for (let i = 0; i < 30; i++) draft = editTable(draft, { ...bad, text: String(i) })
    expect(draft.undo).toHaveLength(24)
    expect(draft.error).toBeUndefined()
    const moved = editTable(draft, { type: "move", at: { row: -1, col: 20 } })
    expect(moved.at).toEqual(at)
  })
})
