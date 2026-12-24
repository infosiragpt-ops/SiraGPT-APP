import JSZip from "jszip"
import { beforeAll, expect, it } from "vitest"
import { addQuote, captureReading, freshNotebook, storeReading } from "@/lib/chat/reader-notebook"
import { changeSpeaker, freshReview, orderReview, revision } from "@/lib/documents/history"
import { hasPresenterContent, speakerCitation } from "@/lib/documents/presenter"
import { openReadingCitation } from "@/lib/documents/reader-report"
import { createDeck } from "@/lib/documents/slides"
import { editOffice } from "@/lib/documents/office"

const sources = ["https://uno.example.org/buscar", "https://dos.example.org/buscar"].map(url =>
  ({ url, domain: new URL(url).hostname, title: "Resultado" }))
const line = "Río <a:br/> & sol"
const destination = "https://datos.example.org/boletin?mes=5&zona=sur"
const pages = sources.map(({ url }, i) => captureReading(url, {
  kind: "page", url: destination, title: "Boletín", text: line + "\n" + line,
  domain: "datos.example.org", truncated: i === 1,
}, Date.UTC(2026, 0, 2, 10 + i)))
const book = pages.reduce((prior, reading, i) => addQuote(storeReading(prior, reading),
  { reading, index: i, from: 0, to: line.length, note: "Nota del cuaderno" }), freshNotebook())

const previous = "Primera línea\n\nPausa con énfasis."
const part = "ppt/notesSlides/notesSlide2.xml"
let fixture: ArrayBuffer
beforeAll(async () => {
  const body = "# Norte\n- Dato\n:::notes\nAntes\n---\n# Norte\n- Dato\n:::notes\n" + previous + "\n---\n# Cierre"
  const zip = await JSZip.loadAsync(await (await createDeck(body)).arrayBuffer())
  const xml = await zip.file(part)!.async("string")
  // PptxGenJS stores multiple lines in one run. Keep its styling when
  // appending another paragraph rather than splitting the source run.
  zip.file(part, xml.replace(/<a:rPr ([^>]*\/>)<a:t>Primera/, '<a:rPr b="1" $1<a:t>Primera'))
  fixture = await zip.generateAsync({ type: "arraybuffer" })
})
const draft = (data: ArrayBuffer) =>
  openReadingCitation(new File([data], "Balance.PPTX"), book, sources, book.quotes[1], true)

function append(current: string, text: string) {
  const plan = speakerCitation(current, text)
  if (plan.status !== "ready") throw new Error(plan.status)
  return plan.text
}

it("appends only to the chosen slide, preserves original multiline formatting and keeps citations out of the projection", async () => {
  const original = fixture.slice(0)
  const before = original.slice(0)
  const { document: doc, citations, citation } = await draft(original)
  const target = doc.slides![1]
  expect(doc.speakerNotes!.get(target)).toBe(previous)
  expect(citation).toBe(citations!.initial.text)
  expect(citation).toContain("Fuente [2]")
  expect(citation).toContain("Pasaje 2")
  expect(citation).toContain("Lectura parcial")
  expect(citation).toContain(destination)
  const next = append(previous, citation!)
  expect(speakerCitation(next, citation!)).toEqual({ status: "present" })
  const review = changeSpeaker(freshReview(), doc.speakerNotes!, target, next)
  const undone = revision(review, "undo")
  expect(undone.design.speakerNotes?.size ?? 0).toBe(0)
  const applied = revision(undone, "redo")
  const output = await (await doc.save(applied.value, applied.design)).arrayBuffer()
  const reopened = await editOffice("pptx", output)
  expect([...reopened.speakerNotes!.values()]).toEqual(["Antes", previous + "\n" + citation, ""])
  expect(reopened.blocks.map(b => b.text)).toEqual(doc.blocks.map(b => b.text))
  const a = await JSZip.loadAsync(original), b = await JSZip.loadAsync(output, { checkCRC32: true })
  for (const key of Object.keys(a.files)) {
    if (a.files[key].dir || key === part) continue
    expect((await b.file(key)!.async("nodebuffer")).equals(await a.file(key)!.async("nodebuffer")), key).toBe(true)
  }
  function paragraphs(xml: string) {
    const parsed = new DOMParser().parseFromString(xml, "application/xml")
    const body = Array.from(parsed.getElementsByTagName("p:sp")).find(shape =>
      shape.getElementsByTagName("p:ph")[0]?.getAttribute("type") === "body")!
    return Array.from(body.getElementsByTagName("a:p"))
  }
  const initial = paragraphs(await a.file(part)!.async("string"))
  const xml = await b.file(part)!.async("string")
  const edited = paragraphs(xml)
  expect(initial).toHaveLength(1)
  expect(initial[0].getElementsByTagName("a:rPr")[0].getAttribute("b")).toBe("1")
  expect(edited).toHaveLength(2)
  expect(edited[0].isEqualNode(initial[0])).toBe(true)
  expect(edited[1].textContent).toBe(citation)
  expect(xml).not.toMatch(/Nota del cuaderno|dos\.example|<a:br\/>/)
  expect(Buffer.from(original).equals(Buffer.from(before))).toBe(true)
})

it("uses the current note and original slide identity even after reorder, and permits the same citation on another slide", async () => {
  const { document: doc, citations } = await draft(fixture.slice(0))
  const [a, b] = citations!.options
  const second = doc.slides![1], last = doc.slides![2]
  const review = changeSpeaker(freshReview(), doc.speakerNotes!, second, "Texto revisado")
  const moved = orderReview(review, doc.slides!, [1, 2, 0])
  const text = append(append(moved.design.speakerNotes!.get(second)!, a.text), b.text)
  expect(a.text).not.toEqual(b.text)
  expect(speakerCitation(text, a.text).status).toBe("present")
  const included = changeSpeaker(moved, doc.speakerNotes!, second, text)
  const complete = changeSpeaker(included, doc.speakerNotes!, last, append("", a.text))
  expect(hasPresenterContent(doc, complete.design.speakerNotes)).toBe(true)
  const result = await (await doc.save(complete.value, complete.design)).arrayBuffer()
  const reopened = await editOffice("pptx", result)
  expect([...reopened.speakerNotes!.values()]).toEqual(["Texto revisado\n" + a.text + "\n" + b.text, a.text, "Antes"])
})

it("refuses ambiguous slide maps, locked notes and additions that would exceed the note limits", async () => {
  const zip = await JSZip.loadAsync(fixture.slice(0))
  const slide = "ppt/slides/slide1.xml"
  const publicSlide = await zip.file(slide)!.async("string")
  zip.file(slide, publicSlide.replace("<p:sld ", '<p:sld show="0" '))
  await expect(draft(await zip.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("protected")
  zip.file(slide, publicSlide)
  for (let n = 1; n <= 3; n++) {
    const name = "ppt/notesSlides/notesSlide" + n + ".xml"
    const xml = await zip.file(name)!.async("string")
    zip.file(name, xml.replaceAll('<a:spLocks noGrp="1"/>', '<a:spLocks noGrp="1" noTextEdit="1"/>'))
  }
  await expect(draft(await zip.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("protected")
  expect(speakerCitation("a".repeat(11998), "b").status).toBe("ready")
  expect(speakerCitation("a".repeat(11999), "b").status).toBe("limit")
  expect(speakerCitation("\n".repeat(299), "b").status).toBe("limit")
  expect(append("  ", "b")).toBe("  \nb")
  expect(() => speakerCitation("previa", "texto\nnuevo")).toThrow("invalidValue")
})
