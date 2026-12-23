import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { editReview, freshReview } from "@/lib/documents/history"
import { editOffice } from "@/lib/documents/office"
import { replaceMatches } from "@/lib/documents/replacements"
import { all, attribute, first, WORD } from "@/lib/documents/xml-package"

const path = "word/document.xml"
const text = (value: string) => '<w:r><w:t xml:space="preserve">' + value + "</w:t></w:r>"
const p = (children: string) => "<w:p>" + children + "</w:p>"
const ptab = '<w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/>'
const hard = "\u2011", soft = "\u00ad"
const controls = p(text("Pre") + "<w:r><w:noBreakHyphen/></w:r>" + text("venta")) +
  p("<w:r><w:t>Anti</w:t><w:softHyphen/><w:t>gua</w:t></w:r>") +
  p(text("Inicio") + "<w:r>" + ptab + "</w:r>" + text("Final"))

async function fixture(body: string, header?: string) {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file(path, '<w:document xmlns:w="' + WORD + '"><w:body>' + body + p(text("Control")) + "</w:body></w:document>")
  if (header) zip.file("word/header1.xml", '<w:hdr xmlns:w="' + WORD + '">' + header + "</w:hdr>")
  return zip.generateAsync({ type: "arraybuffer" })
}

function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function xml(file: ArrayBuffer, part = path) {
  const contents = await (await JSZip.loadAsync(file)).file(part)!.async("string")
  return new DOMParser().parseFromString(contents, "application/xml")
}

describe("native Word inline characters in the local copy", () => {
  it("finds actual text, never the spurious join, and removes only the replaced hyphens", async () => {
    const file = await fixture(controls)
    const doc = await editOffice("docx", file)
    const snapshot = file.slice(0)
    expect(doc.blocks.map(b => b.text)).toEqual(["Pre" + hard + "venta", "Anti" + soft + "gua", "Inicio\tFinal", "Control"])
    for (const ghost of ["Preventa", "Antigua", "InicioFinal"]) {
      expect(replaceMatches(doc.blocks, new Map(), ghost, "Oferta").size).toBe(0)
    }
    const state = editReview(freshReview(), doc.blocks, replaceMatches(doc.blocks, new Map(), "Pre" + hard + "venta", "Oferta"))
    const edits = editReview(state, doc.blocks, replaceMatches(doc.blocks, state.value, "Anti" + soft + "gua", "Nueva"))
    const copy = await bytes(await doc.save(edits.value, edits.design))
    const saved = await xml(copy)
    expect(first(saved, WORD, "softHyphen")).toBeNull()
    expect(first(saved, WORD, "noBreakHyphen")).toBeNull()
    expect(all(saved, WORD, "p").map(node => node.textContent)).toEqual(["Oferta", "Nueva", "InicioFinal", "Control"])
    expect((await editOffice("docx", copy)).blocks.map(b => b.text)).toEqual(["Oferta", "Nueva", "Inicio\tFinal", "Control"])
    expect(file).toEqual(snapshot)
  })

  it("preserves native separator positions, run formatting and positional tab attributes on both sides", async () => {
    const file = await fixture(p('<w:r><w:rPr><w:b/></w:rPr><w:t>Dato</w:t></w:r>' +
      '<w:r><w:noBreakHyphen/></w:r>' + text("Dato") + '<w:r>' + ptab + '<w:t>Otro</w:t><w:softHyphen/><w:t>Dato</w:t><w:tab/></w:r>'))
    const doc = await editOffice("docx", file)
    expect(doc.blocks[0]).toMatchObject({ text: "Dato" + hard + "Dato\tOtro" + soft + "Dato\t", fixedTabs: 2 })
    const value = "Antes" + hard + "después\tDos" + soft + "partes\tFinal"
    const copy = await bytes(await doc.save(new Map([[0, value]])))
    const saved = await xml(copy)
    const runs = all(first(saved, WORD, "p")!, WORD, "r")
    expect(runs.map(run => run.textContent)).toEqual(["Antes", "", "después", "DospartesFinal"])
    expect(first(runs[0], WORD, "b")).toBeTruthy()
    expect(runs[1].firstElementChild?.localName).toBe("noBreakHyphen")
    expect(Array.from(runs[3].children, elem => elem.localName)).toEqual(["ptab", "t", "softHyphen", "t", "tab", "t"])
    expect(first(saved, WORD, "ptab")!.isEqualNode(first(await xml(file), WORD, "ptab"))).toBe(true)
    expect((await editOffice("docx", copy)).blocks[0].text).toBe(value)
  })

  it("edits around consecutive controls and does not carry an old separator into an empty replacement", async () => {
    const file = await fixture(p("<w:r><w:noBreakHyphen/><w:noBreakHyphen/><w:t>X</w:t>" +
      ptab + "<w:softHyphen/><w:tab/></w:r>") + p(text("A") + "<w:r><w:noBreakHyphen/></w:r>" + text("B")))
    const doc = await editOffice("docx", file)
    expect(doc.blocks[0].text).toBe(hard + hard + "X\t" + soft + "\t")
    const result = "Uno" + hard + "Dos" + hard + "Tres\tA" + soft + "B\tFin"
    const copy = await bytes(await doc.save(new Map([[0, result], [1, ""]])))
    const saved = all(await xml(copy), WORD, "p")
    expect(all(saved[0], WORD, "t").map(t => t.textContent)).toEqual(["Uno", "Dos", "Tres", "A", "B", "Fin"])
    expect(all(saved[0], WORD, "noBreakHyphen")).toHaveLength(2)
    expect(first(saved[1], WORD, "noBreakHyphen")).toBeNull()
    expect((await editOffice("docx", copy)).blocks.map(b => b.text)).toEqual([result, "", "Control"])
  })

  it("rejects dropping a positional tab through history and direct export", async () => {
    const doc = await editOffice("docx", await fixture(controls))
    const changes = new Map([[2, "Resumen"]])
    expect(() => editReview(freshReview(), doc.blocks, changes)).toThrow("tabCount")
    await expect(doc.save(changes)).rejects.toMatchObject({ code: "tabCount" })
    const copy = await bytes(await doc.save(new Map([[2, "Origen\tDestino"]])))
    expect((await editOffice("docx", copy)).blocks[2].text).toBe("Origen\tDestino")
    expect(attribute(first(await xml(copy), WORD, "ptab")!, WORD, "leader")).toBe("dot")
  })

  it("keeps ambiguous controls outside the writable surface, including mixed hidden text", async () => {
    const file = await fixture(p('<w:hyperlink w:anchor="Dato">' + text("Pre") + "<w:r><w:noBreakHyphen/></w:r>" + text("venta") + "</w:hyperlink>") +
      p(text("Inicio") + '<w:r><w:rPr><w:vanish/></w:rPr><w:t>Privado</w:t></w:r><w:r>' + ptab + "</w:r>" + text("Fin")))
    const doc = await editOffice("docx", file)
    expect(doc.blocks.map(b => b.text)).toEqual(["Control"])
    const copy = await bytes(await doc.save(new Map([[0, "Listo"]])))
    const before = all(await xml(file), WORD, "p"), after = all(await xml(copy), WORD, "p")
    for (const i of [0, 1]) expect(after[i].isEqualNode(before[i])).toBe(true)
  })
})

const start = '<w:bookmarkStart w:id="42" w:name="Estado"/>'
const end = '<w:bookmarkEnd w:id="42"/>'
const field = p(text("Estado mostrado: ") +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> RE</w:instrText></w:r>' +
  '<w:r><w:instrText>F Estado \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  text("Pendiente") + '<w:r><w:fldChar w:fldCharType="end"/></w:r>')

describe("bookmarked Word text and dependent fields", () => {
  it("keeps the source of a split REF protected, even in a batch with an unrelated homonym", async () => {
    const file = await fixture(p(text("Estado: ") + start + text("Pendiente") + end) + p(text("Estado: Pendiente")) + field)
    const doc = await editOffice("docx", file)
    expect(doc.blocks[0]).toMatchObject({ text: "Estado: Pendiente", protectedText: true, styleable: false })
    const changes = replaceMatches(doc.blocks, new Map(), "Pendiente", "Listo")
    expect([...changes]).toEqual([[1, "Estado: Listo"]])
    const unsafe = new Map([[0, "Estado: Listo"], ...changes])
    expect(() => editReview(freshReview(), doc.blocks, unsafe)).toThrow("protected")
    await expect(doc.save(unsafe)).rejects.toMatchObject({ code: "protected" })
    const copy = await bytes(await doc.save(changes))
    const before = all(await xml(file), WORD, "p"), after = all(await xml(copy), WORD, "p")
    for (const i of [0, 2]) expect(after[i].isEqualNode(before[i])).toBe(true)
    expect(after[1].textContent).toBe("Estado: Listo")
    expect((await editOffice("docx", copy)).blocks[0].protectedText).toBe(true)
  })

  it("does not unlock the middle of a duplicated range ID or extend an orphan into unrelated text", async () => {
    const orphan = '<w:bookmarkStart w:id="51" w:name="Incompleto"/>'
    const file = await fixture(p(start + text("Uno")) + p(start + text("Dos") + end) +
      p(text("A") + "<w:r><w:softHyphen/></w:r>" + text("B")) + p(text("Cuatro") + end) +
      p(orphan + text("Cinco")) + p(text("Seis")) + field)
    const doc = await editOffice("docx", file)
    expect(doc.blocks.map(b => !!b.protectedText)).toEqual([true, true, true, true, true, false, false])
    await expect(doc.save(new Map([[2, "AB"]]))).rejects.toMatchObject({ code: "protected" })
    const copy = await bytes(await doc.save(new Map([[5, "Último"]])))
    expect(all(await xml(copy), WORD, "bookmarkStart")).toHaveLength(3)
    expect((await editOffice("docx", copy)).blocks[5].text).toBe("Último")
  })

  it("protects the complete range across paragraphs, including a header REF, without locking an unrelated cursor", async () => {
    const header = p('<w:fldSimple w:instr=" REF Estado ">' + text("Inicio Centro Fin") + "</w:fldSimple>")
    const cursor = '<w:bookmarkStart w:id="45" w:name="Otro"/><w:bookmarkEnd w:id="45"/>'
    const file = await fixture(p(start + text("Inicio")) + p(text("Centro")) + p(text("Fin") + end) + p(text("Centro") + cursor), header)
    const doc = await editOffice("docx", file)
    expect(doc.blocks.map(b => !!b.protectedText)).toEqual([true, true, true, false, false])
    const changes = replaceMatches(doc.blocks, new Map(), "Centro", "Sur")
    expect([...changes]).toEqual([[3, "Sur"]])
    const copy = await bytes(await doc.save(changes))
    expect((await xml(copy, "word/header1.xml")).isEqualNode(await xml(file, "word/header1.xml"))).toBe(true)
    expect((await editOffice("docx", copy)).blocks.map(b => b.text)).toEqual(["Inicio", "Centro", "Fin", "Sur", "Control"])
  })
})
