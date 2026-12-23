import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { editOffice } from "@/lib/documents/office"
import { all, attribute, first, WORD } from "@/lib/documents/xml-package"
import { editReview, freshReview, hasReviewChanges, revision } from "@/lib/documents/history"
import { changeWordLayout } from "@/lib/documents/word-outline"
import type { EditableCopy } from "@/lib/documents/model"

const path = "word/document.xml"
const input = "# Balance\nTexto normal.\n## El mismo título\nPrimer párrafo.\n### Detalle\n## El mismo título\nÚltima línea."
const index = { title: "Índice y guía", depth: 2 }
const read = async (z: JSZip) => new DOMParser().parseFromString(await z.file(path)!.async("string"), "application/xml")
const zip = async () => JSZip.loadAsync(await buffer(await markdownToDocxBlob(input)))
const put = (z: JSZip, xml: XMLDocument) => z.file(path, new XMLSerializer().serializeToString(xml))
const bytes = (archive: JSZip) => archive.generateAsync({ type: "arraybuffer" })

function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const save = async (doc: EditableCopy, contents: typeof index | null = index) =>
  buffer(await doc.save(new Map(), { marks: new Map(), wordContents: contents }))

describe("Word contents and internal destinations", () => {
  it("creates one native index with distinct links to repeated headings without touching the original", async () => {
    const source = await bytes(await zip())
    const before = source.slice(0)
    const original = await editOffice("docx", source)
    const [output, another] = await Promise.all([save(original), save(original, { title: "Overview", depth: 1 })])
    const copied = await JSZip.loadAsync(output)
    const main = await read(copied)
    const entries = all(main, WORD, "hyperlink")
    expect(entries.map(e => e.textContent)).toEqual(["Balance", "El mismo título", "El mismo título"])
    const anchors = entries.map(e => attribute(e, WORD, "anchor"))
    expect(new Set(anchors).size).toBe(3)
    const starts = all(main, WORD, "bookmarkStart")
    const ends = all(main, WORD, "bookmarkEnd")
    expect(starts.map(el => attribute(el, WORD, "name"))).toEqual(anchors)
    expect(ends.map(el => attribute(el, WORD, "id"))).toEqual(starts.map(el => attribute(el, WORD, "id")))
    expect(starts.map(el => el.parentElement?.textContent)).toEqual(entries.map(e => e.textContent))
    expect(starts[1].parentElement?.nextElementSibling?.textContent).toBe("Primer párrafo.")
    expect(starts[2].parentElement?.nextElementSibling?.textContent).toBe("Última línea.")
    expect(all(main, WORD, "sdt")).toHaveLength(1)
    expect(all(main, WORD, "fldChar").map(el => attribute(el, WORD, "fldCharType"))).toEqual(["begin", "separate", "end"])
    expect(first(main, WORD, "instrText")?.textContent).toContain('TOC \\o "1-2"')
    expect(all(await read(await JSZip.loadAsync(another)), WORD, "hyperlink").map(e => e.textContent)).toEqual(["Balance"])
    const restored = await editOffice("docx", output)
    expect(restored.wordContents?.current).toEqual(index)
    expect(restored.blocks).toEqual(original.blocks)
    expect(restored.skipped).toBe(original.skipped)
    const originalZip = await JSZip.loadAsync(before)
    for (const part of Object.keys(originalZip.files)) {
      if (part === path || originalZip.files[part].dir) continue
      expect(await copied.file(part)!.async("uint8array")).toEqual(await originalZip.file(part)!.async("uint8array"))
    }
    expect(new Uint8Array(source)).toEqual(new Uint8Array(before))
  })

  it("refreshes titles and levels after reopen, then removes only its own rows and bookmarks", async () => {
    const original = await editOffice("docx", await bytes(await zip()))
    const saved = await editOffice("docx", await save(original))
    let state = changeWordLayout(freshReview(), saved.blocks, 3, { level: 2 })
    state = editReview(state, saved.blocks, new Map([[5, "Otra sección"], [0, "Balance final\nIntroducción"]]))
    const updated = await buffer(await saved.save(state.value, state.design))
    const xml = await read(await JSZip.loadAsync(updated))
    expect(all(xml, WORD, "sdt")).toHaveLength(1)
    expect(all(xml, WORD, "hyperlink").map(e => e.textContent)).toEqual([
      "Balance final", "El mismo título", "Primer párrafo.", "Otra sección",
    ])
    const restored = await editOffice("docx", updated)
    const clean = await save(restored, null)
    const body = await read(await JSZip.loadAsync(clean))
    for (const name of ["hyperlink", "bookmarkStart", "bookmarkEnd", "fldChar", "sdt"]) expect(all(body, WORD, name)).toHaveLength(0)
    expect((await editOffice("docx", clean)).blocks).toEqual(restored.blocks)
  })

  it("rejects unsafe titles, unknown depth and an outline with no eligible headings", async () => {
    const doc = await editOffice("docx", await bytes(await zip()))
    for (const invalid of [{ title: "", depth: 1 }, { title: "A\nB", depth: 1 },
      { title: "x".repeat(81), depth: 4 }, { title: "Índice", depth: 1.5 }, { title: "Índice", depth: 7 }]) {
      await expect(save(doc, invalid)).rejects.toThrow()
    }
    const none = await editOffice("docx", await buffer(await markdownToDocxBlob("Solo un párrafo")))
    await expect(save(none)).rejects.toThrow()
  })

  it("undoes, redoes and resets one document operation without editing paragraph text", async () => {
    const { changeWordContents } = await import("@/lib/documents/word-outline")
    const original = await editOffice("docx", await bytes(await zip()))
    expect(original.wordContents).toEqual({ current: null })
    const applied = changeWordContents(freshReview(), original.blocks, original.wordContents!, index)
    expect(hasReviewChanges(applied)).toBe(true)
    expect(applied.value.size).toBe(0)
    const reset = revision(applied, "undo")
    expect(hasReviewChanges(reset)).toBe(false)
    const again = revision(reset, "redo")
    expect(again.design.wordContents).toEqual(index)
    expect(changeWordContents(again, original.blocks, original.wordContents!, index)).toBe(again)
    const removed = changeWordContents(again, original.blocks, original.wordContents!, null)
    expect(hasReviewChanges(removed)).toBe(false)
    const reopened = await editOffice("docx", await save(original))
    const clean = changeWordContents(freshReview(), reopened.blocks, reopened.wordContents!, null)
    expect(clean.design.wordContents).toBeNull()
    expect(hasReviewChanges(clean)).toBe(true)
    expect(hasReviewChanges(revision(clean, "undo"))).toBe(false)
  })

  it.each(["field", "foreign link", "other text", "missing end", "another anchor", "duplicate id", "position"])(
    "preserves an externally modified index during a separate edit (%s)", async variant => {
      const source = await editOffice("docx", await bytes(await zip()))
      const archive = await JSZip.loadAsync(await save(source))
      const doc = await read(archive)
      const block = first(doc, WORD, "sdt")!
      const begin = first(doc, WORD, "bookmarkStart")!
      switch (variant) {
        case "field": first(doc, WORD, "instrText")!.textContent = " TOC "; break
        case "foreign link": first(block, WORD, "hyperlink")!.setAttributeNS(WORD, "w:anchor", "_Foreign"); break
        case "other text": first(block, WORD, "t")!.textContent = "Cambios de la autora"; break
        case "missing end": first(doc, WORD, "bookmarkEnd")!.remove(); break
        case "another anchor": begin.setAttributeNS(WORD, "w:name", "_Another"); break
        case "duplicate id": begin.after(begin.cloneNode(true)); break
        case "position": block.nextElementSibling!.after(block); break
      }
      put(archive, doc)
      const imported = await editOffice("docx", await bytes(archive))
      expect(imported.wordContents).toBeUndefined()
      await expect(save(imported, null)).rejects.toMatchObject({ code: "protected" })
      await expect(save(imported)).rejects.toMatchObject({ code: "protected" })
      const i = imported.blocks.findIndex(b => b.text === "Texto normal.")
      expect(i).toBeGreaterThanOrEqual(0)
      const saved = await buffer(await imported.save(new Map([[i, "Texto nuevo."]])))
      const out = await read(await JSZip.loadAsync(saved))
      expect(all(out, WORD, "sdt")).toHaveLength(1)
      expect(first(out, WORD, "sdt")!.isEqualNode(block)).toBe(true)
      expect(out.documentElement.textContent).toContain("Texto nuevo.")
    })

  it("refuses a second contents field from an external editor even when its instruction is split", async () => {
    const archive = await zip()
    const doc = await read(archive)
    const p = doc.createElementNS(WORD, "w:p")
    for (const text of [" T", 'OC \\o "1-3" ']) {
      const r = p.appendChild(doc.createElementNS(WORD, "w:r"))
      r.appendChild(doc.createElementNS(WORD, "w:instrText")).textContent = text
    }
    first(doc, WORD, "body")!.prepend(p)
    put(archive, doc)
    const imported = await editOffice("docx", await bytes(archive))
    expect(imported.wordContents).toBeUndefined()
    await expect(save(imported)).rejects.toMatchObject({ code: "protected" })
  })

  it("keeps the middle of external nested fields read-only, then resumes after the outer end", async () => {
    const archive = await zip()
    const doc = await read(archive)
    const original = all(doc, WORD, "p")[1]
    const field = (type: string) => {
      const p = doc.createElementNS(WORD, "w:p")
      const r = p.appendChild(doc.createElementNS(WORD, "w:r"))
      r.appendChild(doc.createElementNS(WORD, "w:fldChar")).setAttributeNS(WORD, "w:fldCharType", type)
      if (type === "begin") r.appendChild(doc.createElementNS(WORD, "w:instrText")).textContent = " TOC "
      return p
    }
    const cached = original.cloneNode(true) as Element
    original.before(field("begin"), field("separate"), field("begin"), field("end"), cached, field("end"))
    put(archive, doc)
    const imported = await editOffice("docx", await bytes(archive))
    expect(imported.wordContents).toBeUndefined()
    expect(imported.blocks.filter(b => b.text === "Texto normal.")).toHaveLength(1)
    expect(imported.skipped).toBe(1)
    const saved = await buffer(await imported.save(new Map([[1, "Solo el cuerpo."]])))
    const check = await read(await JSZip.loadAsync(saved))
    expect(all(check, WORD, "p")[5].isEqualNode(cached)).toBe(true)
    expect(all(check, WORD, "p")[7].textContent).toBe("Solo el cuerpo.")
  })

  it.each(["comments", "footnotes"] as const)("keeps title %s anchored across a second index save", async key => {
    const doc = await editOffice("docx", await bytes(await zip()))
    const edits = { marks: new Map(), wordContents: index,
      [key]: new Map([[0, [{ start: 0, end: 7, text: "Dato de prueba" }]]]) }
    const first = await editOffice("docx", await buffer(await doc.save(new Map(), edits)))
    const saved = await buffer(await first.save(new Map([[1, "Otro dato"], [5, "Otro título"]])))
    const again = await editOffice("docx", saved)
    const title = again.blocks[0]
    expect(title.text).toBe("Balance")
    expect(title.wordParagraph?.editable).toBe(false)
    expect((title.originalFootnotes ?? title.originalComments)?.[0].text).toBe("Dato de prueba")
    expect(again.wordContents?.current).toEqual(index)
    expect(all(await read(await JSZip.loadAsync(saved)), WORD, "hyperlink").map(t => t.textContent))
      .toEqual(["Balance", "El mismo título", "Otro título"])
  })

  it("reserves distinct IDs and leaves unrelated bookmarks unchanged", async () => {
    const archive = await zip()
    const doc = await read(archive)
    const p = all(doc, WORD, "p")[1]
    const start = doc.createElementNS(WORD, "w:bookmarkStart")
    start.setAttributeNS(WORD, "w:id", "1")
    start.setAttributeNS(WORD, "w:name", "NotaAnterior")
    const end = doc.createElementNS(WORD, "w:bookmarkEnd")
    end.setAttributeNS(WORD, "w:id", "1")
    p.append(start, end)
    put(archive, doc)
    const saved = await save(await editOffice("docx", await bytes(archive)))
    const copy = await read(await JSZip.loadAsync(saved))
    const starts = all(copy, WORD, "bookmarkStart")
    expect(new Set(starts.map(s => attribute(s, WORD, "id"))).size).toBe(4)
    expect(starts.filter(s => s.isEqualNode(start))).toHaveLength(1)
    const gone = await save(await editOffice("docx", saved), null)
    const after = await read(await JSZip.loadAsync(gone))
    expect(first(after, WORD, "body")!.isEqualNode(first(doc, WORD, "body"))).toBe(true)
  })

})
