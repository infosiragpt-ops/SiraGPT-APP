import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { editOffice } from "@/lib/documents/office"
import { editReview, freshReview, wordDecision, changeComment, revision } from "@/lib/documents/history"
import { all, WORD, first } from "@/lib/documents/xml-package"
import type { Mark } from "@/lib/documents/model"

const path = "word/document.xml"
const original = "Dato **igual**."
const content = "# Estudio\n" + original + "\n" + original + "\n| Zona | Año |\n| --- | --- |\n| Norte | 2026 |\nFin"

function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
const xmlOf = async (zip: JSZip) => new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml")
async function source() {
  const zip = await JSZip.loadAsync(await buffer(await markdownToDocxBlob(content)))
  const doc = await xmlOf(zip)
  const paragraphs = all(doc, WORD, "p")
  paragraphs[2].setAttributeNS("http://schemas.microsoft.com/office/word/2010/wordml", "w14:paraId", "ABCDEF01")
  // A skipped manual line break in the physical body still counts for offsets.
  const line = doc.createElementNS(WORD, "w:p")
  const run = doc.createElementNS(WORD, "w:r")
  const text = doc.createElementNS(WORD, "w:t")
  text.textContent = "Oculto al editor"
  run.append(text, doc.createElementNS(WORD, "w:br"))
  line.append(run)
  paragraphs[2].before(line)
  zip.file(path, new XMLSerializer().serializeToString(doc))
  return zip
}
const zipBytes = (zip: JSZip) => zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })

describe("native body paragraph breaks in a Word copy", () => {
  it("expands only the second occurrence and reopens adjacent changes by their original identity", async () => {
    const zip = await source()
    const bytes = await zipBytes(zip)
    const snapshot = bytes.slice(0)
    const doc = await editOffice("docx", bytes)
    const second = 2
    const index = (value: string) => doc.blocks.findIndex(b => b.text === value)
    expect(doc.blocks[second].location).toBe("4")
    const value = "Dato igual.\nSegundo 🛰️\n\nDespués igual."
    const changes = new Map([[second, value], [index("Norte"), "Sur"], [index("Fin"), "Fin\nFirma"]])
    const out = await buffer(await doc.save(changes))
    const copy = await editOffice("docx", out)
    expect(copy.blocks.map(b => b.text)).toEqual([
      "Estudio", "Dato igual.", "Dato igual.", "Segundo 🛰️", "", "Después igual.", "Zona", "Año", "Sur", "2026", "Fin", "Firma",
    ])
    expect(copy.blocks.map(b => b.location)).toEqual(["1", "2", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13"])
    expect(copy.skipped).toBe(1)
    const checked = await JSZip.loadAsync(out)
    const xml = await xmlOf(checked)
    expect((await checked.file(path)!.async("string")).match(/ABCDEF01/g)).toHaveLength(1)
    expect(all(xml, WORD, "br")).toHaveLength(1)
    expect(all(xml, WORD, "tbl")).toHaveLength(1)
    expect(all(xml, WORD, "t").some(node => /[\r\n]/.test(node.textContent ?? ""))).toBe(false)
    for (const name of Object.keys(zip.files)) {
      if (name === path || zip.files[name].dir) continue
      expect(await checked.file(name)!.async("uint8array"), name).toEqual(await zip.file(name)!.async("uint8array"))
    }
    const clean = await editOffice("docx", await buffer(await doc.save(new Map([[1, "Solo aquí"]]))))
    expect(clean.blocks).toHaveLength(doc.blocks.length)
    expect(clean.blocks[2].text).toBe("Dato igual.")
    expect(bytes).toEqual(snapshot)
  })

  it("keeps inline marks on both sides and anchors the comment to its chosen new paragraph", async () => {
    const doc = await editOffice("docx", await zipBytes(await source()))
    const next = "Dato igual.\nDato igual."
    const start = next.lastIndexOf("igual")
    const note = { start, end: start + 5, text: "Solo segunda" }
    const marks: Mark[] = [{ style: "underline", start: 5, end: next.length - 1 }]
    const out = await buffer(await doc.save(new Map([[2, next]]), {
      marks: new Map([[2, marks]]), comments: new Map([[2, [note]]]),
    }))
    const xml = await xmlOf(await JSZip.loadAsync(out))
    const paragraphs = all(xml, WORD, "p")
    for (const i of [3, 4]) expect(first(paragraphs[i], WORD, "u")).toBeTruthy()
    expect(first(paragraphs[3], WORD, "commentRangeStart")).toBeFalsy()
    expect(first(paragraphs[4], WORD, "commentRangeStart")).toBeTruthy()
    const copy = await editOffice("docx", out)
    expect(copy.blocks[3].originalComments).toEqual([{ text: note.text, start: 5, end: 10 }])
    await expect(doc.save(new Map([[2, next]]), {
      marks: new Map(), comments: new Map([[2, [{ ...note, start: 5 }]]]),
    })).rejects.toThrow("commentAnchor")
  })

  it("rejects a break in the middle of a comment or tracked suggestion before export and preserves undo", async () => {
    const doc = await editOffice("docx", await zipBytes(await source()))
    const { blocks } = doc
    const both = "Dato\nigual."
    const changed = editReview(freshReview(), blocks, new Map([[2, both]]))
    const undo = revision(changed, "undo")
    expect(undo.value.size).toBe(0)
    expect(revision(undo, "redo").value.get(2)).toBe(both)
    expect(() => wordDecision(changed, blocks, 2, "suggest")).toThrow("paragraphBreak")
    expect(() => changeComment(changed, blocks, 2, { start: 0, end: both.length }, "Nota")).toThrow("commentAnchor")
    const direct = editReview(freshReview(), blocks, new Map([[2, "Otro dato"]]))
    const pending = wordDecision(direct, blocks, 2, "suggest")
    expect(() => editReview(pending, blocks, new Map([[2, both]]))).toThrow("paragraphBreak")
    expect(pending.value.get(2)).toBe("Otro dato")
    const table = blocks.findIndex(b => b.text === "Norte")
    expect(() => editReview(direct, blocks, new Map([[2, both], [table, both]]))).toThrow("paragraphBreak")
    expect(direct.value.get(2)).toBe("Otro dato")
  })

  it("never duplicates section boundaries, table rows, or unreviewed tracked text", async () => {
    const zip = await source()
    const xml = await xmlOf(zip)
    const firstBody = all(xml, WORD, "p")[1]
    const props = first(firstBody, WORD, "pPr")!
    props.appendChild(xml.createElementNS(WORD, "w:sectPr"))
    zip.file(path, new XMLSerializer().serializeToString(xml))
    const doc = await editOffice("docx", await zipBytes(zip))
    for (const i of [1, doc.blocks.findIndex(b => b.text === "Norte")])
      await expect(doc.save(new Map([[i, "A\nB"]]))).rejects.toThrow("invalidValue")
    await expect(doc.save(new Map([[2, "x".repeat(4) + "\na".repeat(12000)]]))).rejects.toThrow("limit")
    const settings = await zip.file("word/settings.xml")!.async("string")
    zip.file("word/settings.xml", settings.replace("</w:settings>", "<w:trackRevisions/></w:settings>"))
    const tracked = await editOffice("docx", await zipBytes(zip))
    expect(tracked.blocks[2].tracking).toBe(true)
    await expect(tracked.save(new Map([[2, "Texto\nNuevo"]]))).rejects.toThrow()
  })
})

describe("native Word tab stops and inline tabs", () => {
  const stops = '<w:pPr><w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr>'
  const mixed = '<w:r><w:t>Dato</w:t><w:tab/></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Dato</w:t></w:r>'
  async function tabSource(children: string, tracking = false) {
    const zip = await source()
    const doc = await xmlOf(zip)
    const p = new DOMParser().parseFromString('<w:p xmlns:w="' + WORD + '">' + children + '</w:p>', "application/xml")
    all(doc, WORD, "p")[3].replaceWith(doc.importNode(p.documentElement, true))
    zip.file(path, new XMLSerializer().serializeToString(doc))
    if (tracking) zip.file("word/settings.xml", '<w:settings xmlns:w="' + WORD + '"><w:trackRevisions/></w:settings>')
    return zipBytes(zip)
  }

  it("keeps inline tabs and the tab stop when replacing only the second match", async () => {
    const file = await tabSource(stops + mixed)
    const doc = await editOffice("docx", file)
    const i = doc.blocks.findIndex(b => b.text === "Dato\tDato")
    expect(i).toBeGreaterThan(-1)
    expect(doc.blocks[i]).toMatchObject({ location: "4", fixedTabs: 1 })
    const copy = await buffer(await doc.save(new Map([[i, "Dato\tAzul 27"]])))
    const p = all(await xmlOf(await JSZip.loadAsync(copy)), WORD, "p")[3]
    expect(all(p, WORD, "tab")).toHaveLength(2)
    expect(first(p, WORD, "tab")!.getAttributeNS(WORD, "pos")).toBe("1440")
    const runs = all(p, WORD, "r")
    expect(runs.map(r => r.textContent)).toEqual(["Dato", "Azul 27"])
    expect(first(runs[1], WORD, "b")).toBeTruthy()
    expect((await editOffice("docx", copy)).blocks[i].text).toBe("Dato\tAzul 27")
    expect((await editOffice("docx", file)).blocks[i].text).toBe("Dato\tDato")
  })

  it("never counts a position in w:pPr as text", async () => {
    const doc = await editOffice("docx", await tabSource(stops + '<w:r><w:t>Informe</w:t></w:r>'))
    const i = doc.blocks.findIndex(b => b.text === "Informe")
    expect(i).toBeGreaterThan(-1)
    expect(doc.blocks[i].fixedTabs).toBeUndefined()
    const copy = await buffer(await doc.save(new Map([[i, "Balance"]])))
    expect(first(all(await xmlOf(await JSZip.loadAsync(copy)), WORD, "p")[3], WORD, "tab")).toBeTruthy()
  })

  it("allows leading, adjacent and trailing tabs and rejects a changed tab count in history and export", async () => {
    const doc = await editOffice("docx", await tabSource("<w:r><w:tab/><w:tab/><w:t>Centro</w:t><w:tab/></w:r>"))
    const i = doc.blocks.findIndex(b => b.text === "\t\tCentro\t")
    expect(i).toBeGreaterThan(-1)
    for (const text of ["A\tB", "A\tB\tC\tD\tE", "X\t\tA\nB\t"]) {
      const changes = new Map([[i, text]])
      expect(() => editReview(freshReview(), doc.blocks, changes)).toThrow()
      await expect(doc.save(changes)).rejects.toThrow()
    }
    const state = editReview(freshReview(), doc.blocks, new Map([[i, "A\tB\tCentro\tD"]]))
    const copy = await buffer(await doc.save(state.value))
    expect((await editOffice("docx", copy)).blocks[i]).toMatchObject({ text: "A\tB\tCentro\tD", fixedTabs: 3 })
  })

  it("preserves unsupported fields, revisions and hidden text", async () => {
    for (const markup of ['<w:r><w:fldChar w:fldCharType="begin"/></w:r>', '<w:r><w:rPr><w:vanish/></w:rPr><w:t>Hidden</w:t></w:r>',
      '<w:ins w:id="10"><w:r><w:t>New</w:t></w:r></w:ins>', '<w:r><w:br/></w:r>']) {
      const doc = await editOffice("docx", await tabSource(mixed + markup))
      expect(doc.blocks.some(block => block.location === "4" && !block.protectedText)).toBe(false)
    }
    const doc = await editOffice("docx", await tabSource(mixed, true))
    expect(doc.blocks.some(block => block.location === "4" && !block.protectedText)).toBe(false)
  })
})
