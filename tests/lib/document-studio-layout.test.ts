import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { editOffice } from "@/lib/documents/office"
import { all, attribute, first, WORD } from "@/lib/documents/xml-package"
import { changeComment, editReview, freshReview, hasReviewChanges, resetBlock,
  revision, toggleEmphasis, wordDecision } from "@/lib/documents/history"
import { changeWordLayout, wordOutline } from "@/lib/documents/word-outline"
import type { EditableCopy, WordLayout } from "@/lib/documents/model"

const path = "word/document.xml"
const styles = "word/styles.xml"
const content = "# Informe\nTexto normal.\nLa misma sección\nLa misma sección\nDescripción\n## Referencias\n| Zona | Año |\n| --- | --- |\n| Norte | 2026 |"

function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const load = async (input = content) => JSZip.loadAsync(await buffer(await markdownToDocxBlob(input)))
const serialize = (zip: JSZip) => zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
const read = async (z: JSZip, name = path) => new DOMParser().parseFromString(await z.file(name)!.async("string"), "application/xml")
const put = (z: JSZip, name: string, xml: XMLDocument) => z.file(name, new XMLSerializer().serializeToString(xml))
const attr = (el: Element, key: string) => attribute(first(el, WORD, key)!, WORD, "val")
function prop(p: Element, name: string, fields: Record<string, string> = {}) {
  const node = p.ownerDocument.createElementNS(WORD, "w:" + name)
  for (const [key, value] of Object.entries(fields)) node.setAttributeNS(WORD, "w:" + key, value)
  p.appendChild(node)
  return node
}
async function save(doc: EditableCopy, index: number, spec: WordLayout) {
  return buffer(await doc.save(new Map(), { marks: new Map(), wordLayout: new Map([[index, spec]]) }))
}

describe("native Word levels, layout properties and outline", () => {
  it("defines all six levels on new paragraph styles without forcing breaks on the body", async () => {
    const zip = await load(["# Uno", "## Dos", "### Tres", "#### Cuatro", "##### Cinco", "###### Seis", "Cuerpo"].join("\n"))
    const definitions = await read(zip, styles)
    const direct = all(await read(zip), WORD, "p")
    for (let n = 0; n < 6; n++) {
      const id = attr(direct[n], "pStyle")
      expect(id).toBe("Heading" + (n + 1))
      const style = all(definitions, WORD, "style").find(s => attribute(s, WORD, "styleId") === id)!
      expect(attr(style, "outlineLvl")).toBe(String(n))
      expect(first(style, WORD, "keepNext")).toBeTruthy()
      expect(first(direct[n], WORD, "outlineLvl")).toBeNull()
    }
    expect(first(direct[6], WORD, "pageBreakBefore")).toBeNull()
    const doc = await editOffice("docx", await serialize(zip))
    expect(wordOutline(doc.blocks, freshReview()).map(s => s.level)).toEqual([1, 2, 3, 4, 5, 6])
    expect(doc.blocks[0].splitParagraphs).toBe(true)
  })

  it("uses the source heading definitions and verifies the second match after a preceding paragraph split", async () => {
    const zip = await load()
    const bytes = await serialize(zip)
    const pristine = bytes.slice(0)
    const doc = await editOffice("docx", bytes)
    const original = freshReview()
    expect(wordOutline(doc.blocks, original).map(s => [s.index, s.text, s.level])).toEqual([
      [0, "Informe", 1], [5, "Referencias", 2],
    ])
    expect(doc.blocks[3].wordParagraph?.nativeLevels).toEqual([1, 2, 3, 4, 5, 6])
    let state = editReview(original, doc.blocks, new Map([[1, "Primero.\nSegundo."], [3, "La misma sección\nPárrafo interior"]]))
    state = changeWordLayout(state, doc.blocks, 3, { level: 3, pageBreak: true, keepNext: true,
      align: "center", after: 12, line: 360 })
    state = toggleEmphasis(state, doc.blocks, 3, 3, 8, "italic")
    state = changeComment(state, doc.blocks, 3, { start: 9, end: 16 }, "Revisar esta sección")
    expect(wordOutline(doc.blocks, state)[1]).toEqual({ index: 3, text: "La misma sección", level: 3, skipped: true })
    const result = await buffer(await doc.save(state.value, state.design))
    const output = await JSZip.loadAsync(result, { checkCRC32: true })
    const lines = all(await read(output), WORD, "p")
    const chosen = lines[4]
    expect(first(lines[3], WORD, "outlineLvl")).toBeNull()
    expect(first(lines[5], WORD, "outlineLvl")).toBeNull()
    expect(attr(chosen, "pStyle")).toBe("Heading3")
    expect(attr(chosen, "outlineLvl")).toBe("2")
    expect(attr(chosen, "jc")).toBe("center")
    expect(attr(chosen, "pageBreakBefore")).toBe("1")
    expect(attr(chosen, "keepNext")).toBe("1")
    expect(attribute(first(chosen, WORD, "spacing")!, WORD, "line")).toBe("360")
    expect(attribute(first(chosen, WORD, "spacing")!, WORD, "after")).toBe("240")
    expect(first(chosen, WORD, "i")).not.toBeNull()
    expect(first(chosen, WORD, "commentRangeStart")).not.toBeNull()
    expect(Array.from(first(chosen, WORD, "pPr")!.children, c => c.localName)).toEqual(
      ["pStyle", "keepNext", "pageBreakBefore", "spacing", "jc", "outlineLvl"])
    expect(await output.file(styles)!.async("string")).toBe(await zip.file(styles)!.async("string"))
    const again = await editOffice("docx", result)
    expect(wordOutline(again.blocks, original).map(s => [s.index, s.level])).toEqual([[0, 1], [4, 3], [7, 2]])
    expect(again.blocks[4].wordParagraph?.editable).toBe(false)
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array(pristine))
  })

  it("stores each layout gesture in undo, redo and block reset independently of the text", async () => {
    const doc = await editOffice("docx", await serialize(await load()))
    const initial = freshReview()
    const a = changeWordLayout(initial, doc.blocks, 1, { level: 2 })
    const b = changeWordLayout(a, doc.blocks, 1, { align: "right" })
    expect(changeWordLayout(b, doc.blocks, 1, { align: "right" })).toBe(b)
    const c = revision(b, "undo")
    expect(c.design.wordLayout?.get(1)).toEqual({ level: 2 })
    expect(revision(c, "redo").design).toEqual(b.design)
    expect(hasReviewChanges(a)).toBe(true)
    expect(hasReviewChanges(resetBlock(a, 1))).toBe(false)
    expect(hasReviewChanges(changeWordLayout(a, doc.blocks, 1, { level: undefined }))).toBe(false)
    const copy = editReview(b, doc.blocks, new Map([[1, "Cambio de texto"]]))
    expect(changeWordLayout(copy, doc.blocks, 1, null).value.get(1)).toBe("Cambio de texto")
    expect(() => wordDecision(copy, doc.blocks, 1, "suggest")).toThrow()
    const redline = wordDecision(editReview(initial, doc.blocks, new Map([[1, "Cambio"]])), doc.blocks, 1, "suggest")
    expect(() => changeWordLayout(redline, doc.blocks, 1, { level: 4 })).toThrow()
    await expect(doc.save(redline.value, { ...redline.design, wordLayout: a.design.wordLayout })).rejects.toThrow()
    const reopened = await editOffice("docx", await save(doc, 0, { level: 0, keepNext: false }))
    expect(reopened.blocks[0].wordParagraph?.level).toBe(0)
    expect(reopened.blocks[0].wordParagraph?.style).toBeUndefined()
    expect(wordOutline(reopened.blocks, initial).map(s => s.level)).toEqual([2])
  })

  it("preserves an unrelated style, indentation and spacing before, overriding only selected properties", async () => {
    const zip = await load()
    const source = await read(zip)
    const second = all(source, WORD, "p")[1]
    first(second, WORD, "pPr")?.remove()
    const props = prop(second, "pPr")
    second.prepend(props)
    prop(props, "pStyle", { val: "ResumenLocal" })
    prop(props, "spacing", { before: "180", afterLines: "220", afterAutospacing: "1" })
    prop(props, "ind", { left: "480" })
    prop(props, "rPr")
    put(zip, path, source)
    const doc = await editOffice("docx", await serialize(zip))
    const result = await read(await JSZip.loadAsync(await save(doc, 1, {
      pageBreak: false, keepNext: true, align: "both", after: 0, line: 276,
    })))
    const line = all(result, WORD, "p")[1]
    expect(attr(line, "pStyle")).toBe("ResumenLocal")
    expect(attribute(first(line, WORD, "ind")!, WORD, "left")).toBe("480")
    const spacing = first(line, WORD, "spacing")!
    expect(attribute(spacing, WORD, "before")).toBe("180")
    expect(attribute(spacing, WORD, "after")).toBe("0")
    expect(spacing.hasAttributeNS(WORD, "afterLines")).toBe(false)
    expect(spacing.hasAttributeNS(WORD, "afterAutospacing")).toBe(false)
    expect(attr(line, "pageBreakBefore")).toBe("0")
    expect(Array.from(first(line, WORD, "pPr")!.children, el => el.localName)).toEqual([
      "pStyle", "keepNext", "pageBreakBefore", "spacing", "ind", "jc", "rPr",
    ])
  })

  it("uses only unambiguous visible style IDs from the document even when IDs are localized", async () => {
    const zip = await load()
    const definition = await read(zip, styles)
    const style = (n: number) => all(definition, WORD, "style").find(s => attribute(s, WORD, "styleId") === "Heading" + n)!
    const current = style(3)
    current.setAttributeNS(WORD, "w:styleId", "TituloPersonal3")
    first(current, WORD, "name")!.setAttributeNS(WORD, "w:val", "Título 3")
    const hidden = style(4)
    prop(first(hidden, WORD, "rPr") || prop(hidden, "rPr"), "vanish")
    const duplicate = style(5).cloneNode(true) as Element
    duplicate.setAttributeNS(WORD, "w:styleId", "Otro5")
    definition.documentElement.appendChild(duplicate)
    first(style(6), WORD, "basedOn")!.setAttributeNS(WORD, "w:val", "Heading6")
    put(zip, styles, definition)
    const doc = await editOffice("docx", await serialize(zip))
    expect(doc.blocks[2].wordParagraph?.nativeLevels).toEqual([1, 2, 3])
    const result = await doc.save(new Map(), { marks: new Map(), wordLayout: new Map([
      [1, { level: 3 }], [2, { level: 4 }], [3, { level: 5 }], [4, { level: 6 }],
    ]) })
    const paragraphs = all(await read(await JSZip.loadAsync(await buffer(result))), WORD, "p")
    expect(attr(paragraphs[1], "pStyle")).toBe("TituloPersonal3")
    for (const i of [2, 3, 4]) {
      expect(first(paragraphs[i], WORD, "pStyle")).toBeNull()
      expect(attr(paragraphs[i], "outlineLvl")).toBe(String(i + 1))
    }
  })

  it("rejects invalid values, out-of-range targets and non-body paragraphs before export", async () => {
    const doc = await editOffice("docx", await serialize(await load()))
    for (const value of [{}, { level: 7 }, { level: -1 }, { level: "2" }, { level: 1.7 }, { align: "diagonal" },
      { after: 300 }, { pageBreak: "off" }, { keepNext: 1 }, { line: NaN }, { pStyle: "Injected" }, { toString: 2 }]) {
      await expect(save(doc, 1, value as WordLayout)).rejects.toThrow()
    }
    for (const i of [-1, 1.5, doc.blocks.length, doc.blocks.findIndex(b => b.cell)]) {
      await expect(save(doc, i, { align: "left" })).rejects.toThrow()
    }
    const output = await editOffice("docx", await save(doc, 2, { level: 1 }))
    expect(output.blocks[2].wordParagraph?.level).toBe(1)
  })

  it("protects section ends, numbered lists, tracked edits and ambiguous existing properties", async () => {
    const zip = await load()
    const xml = await read(zip)
    const paras = all(xml, WORD, "p")
    for (const [i, tag] of ["sectPr", "numPr", "framePr", "jc"].entries()) {
      const line = paras[i + 1]
      const props = first(line, WORD, "pPr") || prop(line, "pPr")
      line.prepend(props)
      prop(props, tag)
      if (tag === "jc") prop(props, tag)
    }
    put(zip, path, xml)
    const doc = await editOffice("docx", await serialize(zip))
    for (const i of [1, 2, 3, 4]) await expect(save(doc, i, { level: 2 })).rejects.toThrow()
    const settings = await read(zip, "word/settings.xml")
    prop(settings.documentElement, "trackRevisions")
    put(zip, "word/settings.xml", settings)
    const tracked = await editOffice("docx", await serialize(zip))
    expect(tracked.blocks[0].wordParagraph?.editable).toBe(false)
    await expect(save(tracked, 0, { level: 2 })).rejects.toThrow()
  })
})
