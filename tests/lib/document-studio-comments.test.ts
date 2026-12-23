import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { editOffice } from "@/lib/documents/office"
import { changeComment, editReview, freshReview, replaceMatches, resetBlock, revision, toggleEmphasis } from "@/lib/documents/history"
import { hasEmptyComment } from "@/lib/documents/comments"
import { all, attribute, first, REL, RID, WORD } from "@/lib/documents/xml-package"

function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
async function xml(zip: JSZip, name: string) {
  return new DOMParser().parseFromString(await zip.file(name)!.async("string"), "application/xml")
}
const paragraph = "Lima y Lima, Perú."
const range = { start: 7, end: 11 }
const note = { ...range, text: "Confirma la fuente <2026> & versión.\nRevisar con el equipo." }
const rels = "word/_rels/document.xml.rels"
const types = "[Content_Types].xml"
const part = "word/comments.xml"

async function source(blank: boolean) {
  const initial = await buffer(await markdownToDocxBlob(paragraph + "\n\n" + paragraph))
  if (!blank) return initial
  const zip = await JSZip.loadAsync(initial)
  zip.remove(part)
  for (const file of [types, rels]) {
    const doc = await xml(zip, file)
    const type = file === types ? "PartName" : "Target"
    const tag = file === types ? "Override" : "Relationship"
    for (const el of all(doc, "*", tag)) if (el.getAttribute(type)?.endsWith("comments.xml")) el.remove()
    zip.file(file, new XMLSerializer().serializeToString(doc))
  }
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("Word range comments", () => {
  it.each([true, false])("anchors the second repeated word in the second paragraph and preserves all other parts (missing part %s)", async missing => {
    const bytes = await source(missing)
    const snapshot = bytes.slice(0)
    const copy = await editOffice("docx", bytes)
    const i = copy.blocks.findLastIndex(b => b.text === paragraph)
    expect(i).toBeGreaterThan(0)
    expect(copy.blocks[i].commentable).toBe(true)
    let state = changeComment(freshReview(), copy.blocks, i, note, note.text)
    state = toggleEmphasis(state, copy.blocks, i, 8, 13, "italic")
    const data = await buffer(await copy.save(state.value, state.design))
    const result = await JSZip.loadAsync(data)
    const actual = await xml(result, "word/document.xml")
    const start = all(actual, WORD, "commentRangeStart")
    expect(start).toHaveLength(1)
    expect(start[0].parentNode).toBe(all(actual, WORD, "p").at(-1))
    const end = first(actual, WORD, "commentRangeEnd")!
    let selected = ""
    for (let node = start[0].nextElementSibling; node && node !== end; node = node.nextElementSibling) {
      selected += node.textContent
    }
    expect(selected).toBe("Lima")
    const id = attribute(start[0], WORD, "id")
    const comment = first(await xml(result, part), WORD, "comment")!
    expect([end, comment, first(actual, WORD, "commentReference")!].every(el => attribute(el, WORD, "id") === id)).toBe(true)
    expect(all(comment, WORD, "t").map(node => node.textContent).join("\n")).toBe(note.text)
    expect(all(await xml(result, rels), REL, "Relationship").filter(el => el.getAttribute("Type") === RID + "/comments")).toHaveLength(1)
    expect(all(await xml(result, types), "*", "Override").filter(el => el.getAttribute("PartName") === "/" + part)).toHaveLength(1)
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array(snapshot))
    const original = await JSZip.loadAsync(bytes)
    for (const file of Object.keys(original.files)) {
      if (original.files[file].dir || ["word/document.xml", part, ...(missing ? [rels, types] : [])].includes(file)) continue
      expect(await result.file(file)!.async("uint8array")).toEqual(await original.file(file)!.async("uint8array"))
    }
    const reopened = await editOffice("docx", data)
    expect(reopened.blocks[i]).toMatchObject({ protectedText: true, originalComments: [note], text: paragraph })
    expect(reopened.blocks[0].originalComments).toBeUndefined()
    expect(replaceMatches(reopened.blocks, new Map(), "Lima", "Puno").has(i)).toBe(false)
    await expect(reopened.save(new Map([[i, "Otro texto"]]))).rejects.toThrow("protected")
    state = changeComment(freshReview(), reopened.blocks, 0, { start: 0, end: 4 }, "Otra nota")
    const again = await editOffice("docx", await buffer(await reopened.save(state.value, state.design)))
    expect(again.blocks[i].originalComments).toEqual([note])
    expect(again.blocks[0].originalComments?.[0].text).toBe("Otra nota")
  })

  it("protects ambiguous anchors and shifts a stable suffix on changes before it", async () => {
    const copy = await editOffice("docx", await source(false))
    const state = changeComment(freshReview(), copy.blocks, 0, range, note.text)
    const shifted = editReview(state, copy.blocks, new Map([[0, "A " + paragraph]]))
    expect(shifted.design.comments?.get(0)?.[0]).toEqual({ ...note, start: 9, end: 13 })
    const reopened = await editOffice("docx", await buffer(await copy.save(shifted.value, shifted.design)))
    expect(reopened.blocks[0].originalComments).toEqual(shifted.design.comments?.get(0))
    expect(() => editReview(state, copy.blocks, new Map([[1, "Reemplazo"], [0, "Lima, Perú."]]))).toThrow("commentAnchor")
    expect(() => editReview(state, copy.blocks, new Map([[0, "Lima y Puno, Perú."]]))).toThrow("commentAnchor")
    expect(state.value.size).toBe(0)
    expect(state.design.comments?.get(0)).toEqual([note])
  })

  it("groups typing, keeps undo and redo, forbids overlaps, blank exports and unsafe characters", async () => {
    const copy = await editOffice("docx", await source(false))
    const empty = changeComment(freshReview(), copy.blocks, 0, range, "")
    expect(hasEmptyComment(empty.design.comments)).toBe(true)
    await expect(copy.save(empty.value, empty.design)).rejects.toThrow("commentEmpty")
    const typed = changeComment(empty, copy.blocks, 0, range, "Rev", 2000)
    const state = changeComment(typed, copy.blocks, 0, range, "Revisar", 2100)
    expect(hasEmptyComment(state.design.comments)).toBe(false)
    const undo = revision(state, "undo")
    expect(undo.design.comments).toEqual(empty.design.comments)
    expect(revision(undo, "redo").design).toEqual(state.design)
    expect(resetBlock(state, 0).design.comments?.size).toBe(0)
    expect(changeComment(state, copy.blocks, 0, range, null).design.comments?.size).toBe(0)
    expect(() => changeComment(state, copy.blocks, 0, { start: 9, end: 13 }, "se cruza")).toThrow("commentOverlap")
    expect(() => changeComment(state, copy.blocks, 0, range, "x".repeat(2001))).toThrow("limit")
    expect(() => changeComment(state, copy.blocks, 0, range, "\u0000")).toThrow("encoding")
    expect(() => changeComment(state, copy.blocks, 0, { start: -1, end: 1 }, "mal")).toThrow("commentAnchor")
    const next = changeComment(state, copy.blocks, 0, { start: 11, end: 12 }, "Revisar coma")
    const reopened = await editOffice("docx", await buffer(await copy.save(next.value, next.design)))
    expect(reopened.blocks[0].originalComments).toEqual(next.design.comments?.get(0))
  })

  it("never mutates imported threaded comments, conflicting metadata or links", async () => {
    for (const name of ["word/commentsExtended.xml", "word/people.xml", "word/COMMENTS.xml"]) {
      const zip = await JSZip.loadAsync(await source(name === "word/COMMENTS.xml"))
      zip.file(name, "<test/>")
      const copy = await editOffice("docx", await zip.generateAsync({ type: "arraybuffer" }))
      expect(copy.blocks[0].commentable).toBeFalsy()
      await expect(copy.save(new Map(), { marks: new Map(), comments: new Map([[0, [note]]]) })).rejects.toThrow("protected")
    }
  })
})
