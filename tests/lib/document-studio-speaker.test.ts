import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { createOdf } from "@/lib/documents/opendocument"
import { createDeck } from "@/lib/documents/slides"
import { slideOutline } from "@/lib/documents/structured-text"
import { hasPresenterContent } from "@/lib/documents/presenter"
import { changeSpeaker, freshReview, editReview, orderReview, revision } from "@/lib/documents/history"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const notes = "Cierre <5% & turno de Ana\n\nEscuchar preguntas"
const talk = "# Apertura\n- Saludo\n---\n# Cifras\n- Puntos\n:::notes\n" + notes + "\n---\n# Final"
const create = async (format: string, outline = talk) => buffer(format === "pptx" ? await createDeck(outline) : await createOdf("odp", outline))

it("keeps a native presenter section separate from slide text and quoted content", () => {
  const outline = slideOutline(talk)
  expect(outline[1]).toEqual({ title: "Cifras", lines: ["Puntos"], notes })
  expect(slideOutline("Intro\n> Cita\n- :::notes")).toEqual([{ title: "Intro", lines: ["> Cita", ":::notes"] }])
  expect(() => slideOutline("Intro\n:::notes\nA\n:::notes\nB")).toThrow("invalidSlides")
  expect(() => slideOutline("Intro\n:::notes\n" + "x".repeat(12001))).toThrow("limit")
})

describe.each(["pptx", "odp"])("%s presenter notes", format => {
  it("separates speaker text from body, preserves references on reorder and changes the original slide only", async () => {
    const input = await create(format)
    const snapshot = input.slice(0)
    const doc = await editOffice(format, input)
    expect(doc.blocks.map(b => b.text)).toEqual(["Apertura", "Saludo", "Cifras", "Puntos", "Final"])
    expect(doc.slides).toEqual([0, 2, 4])
    expect(doc.blocks.map(block => block.speaker)).toEqual([0, 0, 2, 2, 4])
    expect(Array.from(doc.speakerNotes!)).toEqual([[0, ""], [2, notes], [4, ""]])
    const review = editReview(freshReview(), doc.blocks, new Map([[3, "Datos"]]))
    const moved = orderReview(review, doc.slides!, [1, 2, 0])
    const replacement = "Nuevo & <dato>\n\nParte 2 con  doble espacio"
    const out = await buffer(await doc.save(moved.value, {
      ...moved.design, speakerNotes: new Map([[2, replacement], [4, "Terminamos"]]),
    }))
    const reopened = await editOffice(format, out)
    expect(reopened.blocks.map(b => b.text)).toEqual(["Cifras", "Datos", "Final", "Apertura", "Saludo"])
    expect(Array.from(reopened.speakerNotes!)).toEqual([[0, replacement], [2, "Terminamos"], [3, ""]])
    expect(reopened.slides).toEqual([0, 2, 3])
    expect(new Uint8Array(input)).toEqual(new Uint8Array(snapshot))
    expect(revision(moved, "undo")).toMatchObject({ value: review.value })
    const cleared = await buffer(await reopened.save(new Map(), { marks: new Map(), speakerNotes: new Map([[0, ""]]) }))
    expect(Array.from((await editOffice(format, cleared)).speakerNotes!)).toEqual([[0, ""], [2, "Terminamos"], [3, ""]])
  })
})

async function removeNotes(all: boolean) {
  const zip = await JSZip.loadAsync(await create("pptx"))
  for (const [name, part] of Object.entries(zip.files)) {
    if (part.dir) continue
    if (/^ppt\/notesSlides\//.test(name) || all && name.startsWith("ppt/notesMasters/")) {
      zip.remove(name)
      continue
    }
    if (name === "[Content_Types].xml" || name.startsWith("ppt/slides/_rels/") ||
      name === "ppt/presentation.xml" || name === "ppt/_rels/presentation.xml.rels") {
      let xml = await part.async("string")
      xml = xml.replace(/<(?:Relationship|Override) [^>]*\/notesSlides?[/"][^>]*\/>/g, "")
      if (all) xml = xml.replace(/<(?:Relationship|Override) [^>]*\/notesMasters?[/"][^>]*\/>/g, "")
        .replace(/<p:notesMasterIdLst>.*?<\/p:notesMasterIdLst>/g, "")
      zip.file(name, xml)
    }
  }
  return zip.generateAsync({ type: "arraybuffer" })
}

it.each([true, false])("adds only the necessary slides to a deck without notes, missing master %s", async all => {
  const source = await removeNotes(all)
  const doc = await editOffice("pptx", source)
  expect(doc.unreviewedNotes).toBe(false)
  expect(Array.from(doc.speakerNotes!)).toEqual([[0, ""], [2, ""], [4, ""]])
  const out = await buffer(await doc.save(new Map(), {
    marks: new Map(), slideOrder: [2, 0, 1], speakerNotes: new Map([[4, "Hacer una pausa"], [2, "Texto <con> & caracteres"]]),
  }))
  const reopened = await editOffice("pptx", out)
  expect(Array.from(reopened.speakerNotes!)).toEqual([[0, "Hacer una pausa"], [1, ""], [3, "Texto <con> & caracteres"]])
  expect(reopened.unreviewedNotes).toBe(false)
  const before = await JSZip.loadAsync(source), after = await JSZip.loadAsync(out)
  const files = Object.keys(after.files)
  expect(files.filter(p => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(p))).toHaveLength(2)
  expect(files.filter(p => /^ppt\/notesMasters\/notesMaster\d+\.xml$/.test(p))).toHaveLength(1)
  // The note part names reflect creation order, not slide position.
  for (const [i, page] of [1, 3].entries()) {
    const xml = await after.file("ppt/notesSlides/notesSlide" + (i + 1) + ".xml")!.async("string")
    const field = new DOMParser().parseFromString(xml, "application/xml").querySelector('[type="slidenum"]')
    expect(field?.textContent).toBe(String(page))
  }
  for (const name of ["ppt/slides/slide1.xml", "ppt/slides/_rels/slide1.xml.rels", "ppt/theme/theme1.xml"]) {
    expect(await before.file(name)!.async("string")).toBe(await after.file(name)!.async("string"))
  }
})

it("creates the first speaker note on a later slide without requiring a reorder", async () => {
  const zip = await JSZip.loadAsync(await removeNotes(true))
  const main = "ppt/presentation.xml"
  zip.file(main, (await zip.file(main)!.async("string")).replace("<p:presentation ", '<p:presentation firstSlideNum="0" '))
  const source = await zip.generateAsync({ type: "arraybuffer" })
  const pristine = source.slice(0)
  const doc = await editOffice("pptx", source)
  const next = changeSpeaker(freshReview(), doc.speakerNotes!, doc.slides![2], "Nota para el final")
  const saved = await buffer(await doc.save(next.value, next.design))
  const xml = await (await JSZip.loadAsync(saved)).file("ppt/notesSlides/notesSlide1.xml")!.async("string")
  const field = new DOMParser().parseFromString(xml, "application/xml").querySelector('[type="slidenum"]')
  expect(field?.textContent).toBe("2")
  const reopened = await editOffice("pptx", saved)
  expect(reopened.speakerNotes!.get(reopened.slides![2])).toBe("Nota para el final")
  expect(source).toEqual(pristine)
})

it("limits undo groups to one note, protects other fields and requires consent while any notes remain", async () => {
  const source = await create("pptx")
  const doc = await editOffice("pptx", source)
  const initial = doc.speakerNotes!
  expect(hasPresenterContent(doc)).toBe(true)
  const empty = changeSpeaker(freshReview(), initial, 2, "")
  expect(hasPresenterContent(doc, empty.design.speakerNotes)).toBe(false)
  const start = changeSpeaker(empty, initial, 0, "A", 1000)
  const typed = changeSpeaker(start, initial, 0, "AB", 1200)
  const next = changeSpeaker(typed, initial, 4, "ABC", 1300)
  expect(hasPresenterContent(doc, next.design.speakerNotes)).toBe(true)
  expect(revision(next, "undo").design).toEqual(typed.design)
  expect(revision(typed, "undo").design).toEqual(empty.design)
  expect(() => changeSpeaker(empty, initial, 1, "Invalid")).toThrow("protected")
  await expect(doc.save(new Map(), { marks: new Map(), speakerNotes: new Map([[1, "Invalid"]]) })).rejects.toThrow("protected")
  await expect(doc.save(new Map(), { marks: new Map(), speakerNotes: new Map([[0, "x".repeat(12_001)]]) })).rejects.toThrow("limit")
  await expect(doc.save(new Map(), { marks: new Map(), speakerNotes: new Map([[0, "x\0y"]]) })).rejects.toThrow("encoding")
})

it.each(["hidden", "locked", "reverse", "duplicate", "field", "styled", "link"])("preserves %s note content but never guesses a target", async mode => {
  const zip = await JSZip.loadAsync(await create("pptx"))
  const path = "ppt/notesSlides/notesSlide2.xml"
  const modify = async (file: string, search: string, next: string) => {
    const xml = await zip.file(file)!.async("string")
    expect(xml).toContain(search)
    zip.file(file, xml.replace(search, next))
  }
  if (mode === "hidden") await modify("ppt/slides/slide2.xml", "<p:sld ", '<p:sld show="0" ')
  if (mode === "locked") await modify(path, '<a:spLocks noGrp="1"/>', '<a:spLocks noGrp="1" noTextEdit="true"/>')
  if (mode === "reverse") await modify("ppt/notesSlides/_rels/notesSlide2.xml.rels", "../slides/slide2.xml", "../slides/slide1.xml")
  if (mode === "duplicate") await modify("ppt/slides/_rels/slide3.xml.rels", "notesSlide3.xml", "notesSlide2.xml")
  if (mode === "field") await modify(path, "<a:p><a:r>", '<a:p><a:fld type="date"><a:t>Hoy</a:t></a:fld><a:r>')
  if (mode === "styled") await modify(path, "<a:p><a:r>", '<a:p><a:r><a:rPr b="1"/><a:t>Antes</a:t></a:r><a:r>')
  if (mode === "link") await modify(path, "<a:r>", '<a:r><a:rPr><a:hlinkClick r:id="rId4"/></a:rPr>')
  const source = await editOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }))
  expect(source.unreviewedNotes).toBe(true)
  if (mode !== "hidden") expect(source.speakerNotes?.has(2)).toBe(false)
  expect(Array.from(source.speakerNotes?.values() || [])).not.toContain(notes)
  expect(hasPresenterContent(source)).toBe(true)
  if (mode === "locked") {
    expect(() => changeSpeaker(freshReview(), source.speakerNotes!, 2, "Cambio")).toThrow("protected")
    await expect(source.save(new Map(), { marks: new Map(), speakerNotes: new Map([[2, "Cambio"]]) })).rejects.toThrow("protected")
  }
  const result = await JSZip.loadAsync(await buffer(await source.save(new Map([[0, "Apertura nueva"]]))))
  expect(await result.file(path)!.async("string")).toBe(await zip.file(path)!.async("string"))
})
