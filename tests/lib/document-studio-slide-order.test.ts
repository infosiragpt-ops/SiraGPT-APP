import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { all, DRAW, first } from "@/lib/documents/xml-package"
import { createOdf } from "@/lib/documents/opendocument"
import { createDeck } from "@/lib/documents/slides"
import { editReview, freshReview, orderReview, revision, toggleEmphasis } from "@/lib/documents/history"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const outline = "# Intro\nRepetida\nPrimera\n---\n# Mercado\nRepetida\n---\n# Final\nDespedida"
const create = async (format: string) => buffer(format === "pptx" ? await createDeck(outline) : await createOdf("odp", outline))

const notePath = (n: number) => "ppt/notesSlides/notesSlide" + n + ".xml"
async function noteField(zip: JSZip, page: number) {
  const doc = new DOMParser().parseFromString(await zip.file(notePath(page))!.async("string"), "application/xml")
  const fields = all(doc, DRAW, "fld").filter(f => f.getAttribute("type") === "slidenum")
  expect(fields).toHaveLength(1)
  return { doc, number: first(fields[0], DRAW, "t")! }
}

describe.each(["pptx", "odp"])("%s slide order", (format) => {
  it("moves native pages and keeps pending edits tied to original targets through undo and redo", async () => {
    const original = await create(format)
    const before = new Uint8Array(original.slice(0))
    const doc = await editOffice(format, original)
    expect(doc.slides).toEqual([0, 3, 5])
    const index = doc.blocks.findLastIndex(block => block.text === "Repetida")
    const edit = editReview(freshReview(), doc.blocks, new Map([[index, "Nueva línea"]]))
    const styled = format === "pptx" ? toggleEmphasis(edit, doc.blocks, index, 6, 11, "bold") : edit
    const order = [1, 2, 0]
    const current = orderReview(styled, doc.slides!, order)
    order.reverse()
    expect(current.design.slideOrder).toEqual([1, 2, 0])
    const back = revision(current, "undo")
    expect(back.design.slideOrder).toBeUndefined()
    expect(back.value).toEqual(edit.value)
    const forward = revision(back, "redo")
    expect(forward.design).toEqual(current.design)
    const again = orderReview(forward, doc.slides!, [0, 1, 2])
    expect(again.design.slideOrder).toBeUndefined()
    expect(again.design.marks).toEqual(styled.design.marks)
    const out = await buffer(await doc.save(forward.value, forward.design))
    const reopened = await editOffice(format, out)
    expect(reopened.slides).toEqual([0, 2, 4])
    expect(reopened.blocks.map(b => b.text)).toEqual(["Mercado", "Nueva línea", "Final", "Despedida", "Intro", "Repetida", "Primera"])
    expect(reopened.blocks.map(b => b.slide)).toEqual([0, 0, 1, 1, 2, 2, 2])
    expect(reopened.blocks.map(b => b.location.split(" · ")[0])).toEqual(["1", "1", "2", "2", "3", "3", "3"])
    const zip = await JSZip.loadAsync(original)
    const copy = await JSZip.loadAsync(out)
    const diff: string[] = []
    for (const [name, f] of Object.entries(zip.files)) {
      if (!f.dir && await f.async("base64") !== await copy.file(name)!.async("base64")) diff.push(name)
    }
    expect(diff.sort()).toEqual(format === "pptx"
      ? [notePath(1), notePath(2), notePath(3), "ppt/presentation.xml", "ppt/slides/slide2.xml"]
      : ["content.xml"])
    if (format === "pptx") {
      for (const [i, position] of [3, 1, 2].entries()) {
        const source = await noteField(zip, i + 1)
        const saved = await noteField(copy, i + 1)
        expect(source.number.textContent).toBe(String(i + 1))
        source.number.textContent = String(position)
        expect(source.doc.documentElement.isEqualNode(saved.doc.documentElement)).toBe(true)
      }
    }
    expect(new Uint8Array(original)).toEqual(before)
    const onlyOrder = orderReview(freshReview(), doc.slides!, [2, 0, 1])
    const moved = await buffer(await doc.save(onlyOrder.value, onlyOrder.design))
    if (format === "pptx") {
      const archive = await JSZip.loadAsync(moved)
      for (const [i, position] of [2, 3, 1].entries())
        expect((await noteField(archive, i + 1)).number.textContent).toBe(String(position))
    }
    const reloaded = await editOffice(format, moved)
    expect(reloaded.blocks.map(b => b.text)).toEqual(["Final", "Despedida", "Intro", "Repetida", "Primera", "Mercado", "Repetida"])
  })

  it("rejects fabricated, duplicate and incomplete orders", async () => {
    const doc = await editOffice(format, await create(format))
    for (const order of [[2, 0, 2], [1, 2], [], [1, 2, 3], [1.5, 2, 0], [-1, 0, 1], [0, 1, 2, 3]]) {
      expect(() => orderReview(freshReview(), doc.slides!, order)).toThrow("invalidSlides")
      await expect(doc.save(new Map(), { marks: new Map(), slideOrder: order })).rejects.toThrow("invalidSlides")
    }
    await expect(doc.save(new Map(), { marks: new Map(), slideOrder: [0, 1, 2] })).rejects.toThrow("noContent")
  })
})

it("reorders numeric note fields from firstSlideNum without rewriting formatted, nonnumeric or locked content", async () => {
  const zip = await JSZip.loadAsync(await create("pptx"))
  const main = "ppt/presentation.xml"
  zip.file(main, (await zip.file(main)!.async("string")).replace("<p:presentation ", '<p:presentation firstSlideNum="10" '))
  for (const [i, value] of ["10", "Parte II", "12"].entries()) {
    const { doc, number } = await noteField(zip, i + 1)
    number.textContent = value
    first(number.parentElement!, DRAW, "rPr")!.setAttribute("b", "1")
    if (i === 2) all(doc, DRAW, "spLocks").at(-1)!.setAttribute("noTextEdit", "1")
    zip.file(notePath(i + 1), new XMLSerializer().serializeToString(doc))
  }
  const source = await zip.generateAsync({ type: "arraybuffer" })
  const pristine = source.slice(0)
  const doc = await editOffice("pptx", source)
  const review = orderReview(freshReview(), doc.slides!, [2, 0, 1])
  const saved = await JSZip.loadAsync(await buffer(await doc.save(review.value, review.design)))
  const firstPage = await noteField(saved, 1)
  expect(firstPage.number.textContent).toBe("11")
  expect(first(firstPage.number.parentElement!, DRAW, "rPr")?.getAttribute("b")).toBe("1")
  for (const i of [2, 3]) {
    expect(await saved.file(notePath(i))!.async("string")).toBe(await zip.file(notePath(i))!.async("string"))
  }
  expect(source).toEqual(pristine)
})

describe("deck constraints", () => {
  it.each(["pptx", "odp"])("does not reorder or expose hidden slides in %s", async format => {
    const zip = await JSZip.loadAsync(await create(format))
    const path = format === "pptx" ? "ppt/slides/slide2.xml" : "content.xml"
    const xml = await zip.file(path)!.async("string")
    const marked = format === "pptx" ? xml.replace("<p:sld ", '<p:sld show="0" ') :
      xml.replace('draw:name="S2"', 'draw:name="S2" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" presentation:visibility="hidden"')
    expect(marked).not.toBe(xml)
    zip.file(path, marked)
    const doc = await editOffice(format, await zip.generateAsync({ type: "arraybuffer" }))
    expect(doc.slides).toBeUndefined()
    expect(doc.skipped).toBeGreaterThan(0)
    expect(doc.blocks.map(b => b.text)).not.toContain("Mercado")
    await expect(doc.save(new Map(), { marks: new Map(), slideOrder: [1, 0] })).rejects.toThrow("invalidSlides")
  })

  it("uses the actual native order and keeps section-bound decks text-only", async () => {
    const path = "ppt/presentation.xml"
    const zip = await JSZip.loadAsync(await create("pptx"))
    const xml = await zip.file(path)!.async("string")
    const reversed = xml.replace(/(<p:sldId [^>]+\/>)\s*(<p:sldId [^>]+\/>)/, "$2$1")
    zip.file(path, reversed)
    const opened = await editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
    expect(opened.blocks[0].text).toBe("Mercado")
    const out = await buffer(await opened.save(new Map([[0, "Costes"]]), { marks: new Map(), slideOrder: [2, 0, 1] }))
    const moved = await editOffice("pptx", out)
    expect(moved.slides!.map(index => moved.blocks[index].text)).toEqual(["Final", "Costes", "Intro"])
    const edited = await JSZip.loadAsync(out)
    expect(await edited.file("ppt/slides/slide2.xml")!.async("string")).toContain("Costes")
    zip.file(path, xml.replace("</p:presentation>", '<p:extLst><p:ext uri="sections"><s:sectionLst xmlns:s="urn:office:section"/></p:ext></p:extLst></p:presentation>'))
    const complex = await editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
    expect(complex.slides).toBeUndefined()
    expect(await complex.save(new Map([[0, "Actualizado"]]))).toBeInstanceOf(Blob)
  })
})
