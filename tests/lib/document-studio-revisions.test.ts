import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { editOffice } from "@/lib/documents/office"
import { all, attribute, first, WORD } from "@/lib/documents/xml-package"
import { changeComment, editReview, effectiveText, freshReview, replaceMatches, resetBlock, revision, toggleEmphasis, wordDecision } from "@/lib/documents/history"
import { reviewSegments, revisionText } from "@/lib/documents/review-text"
import type { Design } from "@/lib/documents/model"

async function bytes(blob: Blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.readAsArrayBuffer(blob)
  })
}

const part = "word/document.xml"
const line = "Lima y Lima, Perú."
const next = "Lima y Cusco, Perú."
const design = (index: number, action: "suggest" | "accept" | "reject"): Design =>
  ({ marks: new Map(), wordReview: new Map([[index, action]]) })

async function parse(input: ArrayBuffer) {
  const zip = await JSZip.loadAsync(input)
  const xml = new DOMParser().parseFromString(await zip.file(part)!.async("string"), "application/xml")
  return { zip, xml, paragraphs: all(xml, WORD, "p") }
}

function projection(p: Element, original: boolean) {
  return all(p, WORD, "*").filter(el => {
    if (el.localName === "delText") return original
    return el.localName === "t" && !(original && el.parentElement?.parentElement?.localName === "ins")
  }).map(node => node.textContent).join("")
}

describe("Word text revisions", () => {
  it("marks only the second repeated name of the second paragraph, preserving other parts and source bytes", async () => {
    const source = await bytes(await markdownToDocxBlob(line + "\n\n" + line))
    const original = source.slice(0)
    const copy = await editOffice("docx", source)
    const index = copy.blocks.findLastIndex(b => b.text === line)
    expect(index).toBeGreaterThan(0)
    const edited = await bytes(await copy.save(new Map([[index, next]]), design(index, "suggest")))
    const { paragraphs, xml, zip } = await parse(edited)
    const deleted = all(xml, WORD, "del"), inserted = all(xml, WORD, "ins")
    expect(deleted).toHaveLength(1)
    expect(inserted).toHaveLength(1)
    expect(first(deleted[0], WORD, "delText")!.textContent).toBe("Lima")
    expect(first(inserted[0], WORD, "t")!.textContent).toBe("Cusco")
    expect(first(deleted[0], WORD, "t")).toBeNull()
    expect(attribute(inserted[0], WORD, "id")).not.toBe(attribute(deleted[0], WORD, "id"))
    expect(attribute(inserted[0], WORD, "author")).toBe("SiraGPT")
    expect(inserted[0].parentElement).toBe(deleted[0].parentElement)
    const matching = paragraphs.filter(p => projection(p, true) === line)
    expect(matching.map(p => projection(p, false))).toEqual([line, next])
    expect(first(matching[0], WORD, "ins")).toBeNull()
    expect(new Uint8Array(source)).toEqual(new Uint8Array(original))
    const pristine = await JSZip.loadAsync(original)
    expect(Object.keys(zip.files).sort()).toEqual(Object.keys(pristine.files).sort())
    for (const key of Object.keys(zip.files)) {
      if (key !== part && !zip.files[key].dir) {
        expect(await zip.file(key)!.async("uint8array")).toEqual(await pristine.file(key)!.async("uint8array"))
      }
    }
    const pending = await editOffice("docx", edited)
    expect(pending.blocks[index]).toMatchObject({ protectedText: true, text: next })
    for (const choice of ["accept", "reject"] as const) {
      const resolved = await bytes(await pending.save(new Map(), design(index, choice)))
      const { xml: checked } = await parse(resolved)
      expect([...all(checked, WORD, "ins"), ...all(checked, WORD, "del"), ...all(checked, WORD, "delText")]).toHaveLength(0)
      const clean = await editOffice("docx", resolved)
      expect(clean.blocks[index].text).toBe(choice === "accept" ? next : line)
    }
  })
})

async function fixture(paragraph: string, settings = "") {
  const source = await markdownToDocxBlob("Sin cambios")
  const { zip, xml, paragraphs } = await parse(await bytes(source))
  const snippet = new DOMParser().parseFromString('<w:body xmlns:w="' + WORD + '">' + paragraph + "</w:body>", "application/xml")
  for (const child of Array.from(snippet.documentElement.children)) {
    paragraphs[0].parentElement!.insertBefore(xml.importNode(child, true), paragraphs[0])
  }
  zip.file(part, new XMLSerializer().serializeToString(xml))
  if (settings) zip.file("word/settings.xml", '<w:settings xmlns:w="' + WORD + '">' + settings + "</w:settings>")
  return zip.generateAsync({ type: "arraybuffer" })
}

const simple = "<w:p><w:r><w:t>Antes</w:t></w:r></w:p>"
const incoming = '<w:p><w:r><w:t xml:space="preserve">Cifra: </w:t></w:r>' +
  '<w:del w:id="0" w:author="QA"><w:r><w:rPr><w:i/></w:rPr><w:delText>15</w:delText></w:r></w:del>' +
  '<w:ins w:id="3" w:author="QA"><w:r><w:rPr><w:b/></w:rPr><w:t>75</w:t></w:r></w:ins></w:p>'

it("resolves only the chosen pending paragraph and preserves other native revisions and distinct ids", async () => {
  const data = await fixture(incoming + simple)
  const copy = await editOffice("docx", data)
  expect(copy.blocks[0].text).toBe("Cifra: 75")
  expect(copy.blocks[0].protectedText).toBe(true)
  expect(replaceMatches(copy.blocks, new Map(), "75", "100").size).toBe(0)
  await expect(copy.save(new Map([[0, "100"]]))).rejects.toMatchObject({ code: "protected" })
  expect(() => editReview(freshReview(), copy.blocks, new Map([[0, "Evadir"]]))).toThrow()
  const extra = await bytes(await copy.save(new Map([[1, "Luego"]]), design(1, "suggest")))
  const doc = await parse(extra)
  const markers = [...all(doc.xml, WORD, "ins"), ...all(doc.xml, WORD, "del")]
  expect(markers).toHaveLength(4)
  expect(new Set(markers.map(m => attribute(m, WORD, "id"))).size).toBe(4)
  const more = await editOffice("docx", extra)
  const reviewed = wordDecision(freshReview(), more.blocks, 0, "reject")
  expect(effectiveText(more.blocks[0], 0, reviewed)).toBe("Cifra: 15")
  const undone = revision(reviewed, "undo")
  expect(effectiveText(more.blocks[0], 0, undone)).toBe("Cifra: 75")
  expect(revision(undone, "redo").design.wordReview?.get(0)).toBe("reject")
  expect(resetBlock(reviewed, 0).design.wordReview?.size).toBe(0)
  const resolved = await bytes(await more.save(reviewed.value, reviewed.design))
  const { paragraphs } = await parse(resolved)
  expect(first(paragraphs[0], WORD, "i")).not.toBeNull()
  expect(first(paragraphs[0], WORD, "b")).toBeNull()
  expect(first(paragraphs[1], WORD, "delText")!.textContent).toBe("Antes")
  const reopened = await editOffice("docx", resolved)
  expect(reopened.blocks[0].text).toBe("Cifra: 15")
  expect(reopened.blocks[0].revision).toBeUndefined()
  expect(reopened.blocks[1].revision).toEqual(more.blocks[1].revision)
})

it("keeps tracking on, while a document with enforced protection remains blocked", async () => {
  const hyperlink = "<w:p><w:hyperlink><w:r><w:t>Enlace</w:t></w:r></w:hyperlink></w:p>"
  const data = await fixture(simple + hyperlink + incoming, "<w:trackRevisions/>")
  const copy = await editOffice("docx", data)
  expect(copy.blocks[0]).toMatchObject({ tracking: true, canSuggest: true, styleable: false })
  expect(copy.blocks[1]).toMatchObject({ tracking: true, protectedText: true })
  const state = editReview(freshReview(), copy.blocks, new Map([[0, "Después"]]))
  expect(state.design.wordReview?.get(0)).toBe("suggest")
  expect(() => wordDecision(state, copy.blocks, 0, null)).toThrow()
  expect(() => toggleEmphasis(state, copy.blocks, 0, 1, 2, "bold")).toThrow()
  expect(() => changeComment(state, copy.blocks, 0, { start: 1, end: 2 }, "x")).toThrow()
  // The serializer enforces tracking independently of the interaction model.
  const saved = await bytes(await copy.save(new Map([[0, "Después"]])))
  const { paragraphs, zip } = await parse(saved)
  expect(projection(paragraphs[0], false)).toBe("Después")
  expect(projection(paragraphs[0], true)).toBe("Antes")
  expect(await zip.file("word/settings.xml")!.async("string")).toContain("<w:trackRevisions/>")
  await expect(copy.save(new Map([[1, "Otro enlace"]]))).rejects.toMatchObject({ code: "protected" })
  const protectedData = await fixture(simple + incoming, '<w:trackRevisions/><w:documentProtection w:enforcement="on" w:edit="trackedChanges"/>')
  await expect(editOffice("docx", protectedData)).rejects.toMatchObject({ code: "protected" })
})

it.each([
  ["Antes", ""],
  ["", "Único texto"],
  ["Ayer y ayer", "Ayer, hoy y ayer"],
  ["🐈 🧑🏻‍🔬 y 🐈", "🐈 🧑🏻‍🔬 y 🐳"],
  ["안녕 mañana", "안녕 mañana  "],
  ["cafe\u0301 <&", "café <&>"],
  ["a".repeat(8300), "a".repeat(8000) + "z".repeat(415)],
])("roundtrips the two Unicode readings even across a wholly removed block (case %#)", async (before, after) => {
  const data = await fixture(simple.replace("Antes", before.replaceAll("&", "&amp;").replaceAll("<", "&lt;")))
  const doc = await editOffice("docx", data)
  const proposed = await bytes(await doc.save(new Map([[0, after]]), design(0, "suggest")))
  const { paragraphs } = await parse(proposed)
  expect(projection(paragraphs[0], true)).toBe(before)
  expect(projection(paragraphs[0], false)).toBe(after)
  const copy = await editOffice("docx", proposed)
  for (const choice of ["reject", "accept"] as const) {
    const result = await bytes(await copy.save(new Map(), design(0, choice)))
    const finalDoc = await editOffice("docx", result)
    expect(finalDoc.blocks[0].text).toBe(choice === "reject" ? before : after)
    expect(finalDoc.blocks[0].revision).toBeUndefined()
    expect(finalDoc.blocks[1].text).toBe("Sin cambios")
  }
})

it("keeps unchanged formatted runs between disjoint edits and treats incompatible combinations as errors", async () => {
  const data = await fixture("<w:p><w:r><w:t>Antes </w:t></w:r><w:r><w:rPr><w:b/></w:rPr>" +
    "<w:t>centro</w:t></w:r><w:r><w:t> al sur</w:t></w:r></w:p>")
  const copy = await editOffice("docx", data)
  const text = "Después centro al norte"
  const edits = new Map([[0, text]])
  const submitted = await bytes(await copy.save(edits, design(0, "suggest")))
  const { paragraphs } = await parse(submitted)
  const original = first(paragraphs[0], WORD, "b")!.parentElement!.parentElement!
  expect(original.parentElement).toBe(paragraphs[0])
  expect(first(original, WORD, "t")!.textContent).toBe("centro")
  const style = { start: 0, end: 1, style: "bold" as const }
  const note = { start: 0, end: 1, text: "Dato" }
  await expect(copy.save(edits, { ...design(0, "suggest"), marks: new Map([[0, [style]]]) })).rejects.toMatchObject({ code: "unsupported" })
  await expect(copy.save(edits, { ...design(0, "suggest"), comments: new Map([[0, [note]]]) })).rejects.toMatchObject({ code: "unsupported" })
  await expect(copy.save(edits, design(0, "accept"))).rejects.toMatchObject({ code: "unsupported" })
  await expect(copy.save(edits, design(15, "suggest"))).rejects.toMatchObject({ code: "unsupported" })
  await expect(copy.save(new Map([[0, "Original\ntexto"]]), design(0, "suggest"))).rejects.toMatchObject({ code: "invalidValue" })
  await expect(copy.save(new Map(), design(0, "suggest"))).rejects.toMatchObject({ code: "unsupported" })
  const state = wordDecision(editReview(freshReview(), copy.blocks, edits), copy.blocks, 0, "suggest")
  const reversed = editReview(state, copy.blocks, new Map([[0, copy.blocks[0].text]]))
  expect(reversed.value.size).toBe(0)
  expect(reversed.design.wordReview?.size).toBe(0)
  const direct = await bytes(await copy.save(edits))
  expect(first((await parse(direct)).xml, WORD, "ins")).toBeNull()
})

it("never interprets nested changes to a field, marker or hyperlink as a simple decision", async () => {
  const bad = [
    incoming.replace("<w:delText>", "<w:fldChar/><w:delText>"),
    incoming.replace('w:id="3"', 'w:id="0"'),
    incoming.replace("<w:b/>", "<w:rPrChange/>"),
    incoming.replace("<w:p>", "<w:p><w:bookmarkStart/>"),
    incoming.replace("<w:p>", "<w:p><w:hyperlink>").replace("</w:p>", "</w:hyperlink></w:p>"),
    incoming.replace("<w:p>", "<w:p><w:pPr><w:rPr><w:del/></w:rPr></w:pPr>"),
  ].join("")
  const copy = await editOffice("docx", await fixture(bad))
  expect(copy.skipped).toBe(6)
  expect(copy.blocks.map(b => b.text)).toEqual(["Sin cambios"])
  const result = await bytes(await copy.save(new Map([[0, "Texto"]])))
  expect(all((await parse(result)).xml, WORD, "ins")).toHaveLength(6)
})

it("reconstructs both originals without splitting supplementary characters across repeated words", () => {
  const tokens = ["", "Lima", "Lima ", "🙂", "🐈", "a\u0301", "甲乙", " "]
  const cases = tokens.flatMap(first => tokens.map(second => first + second))
  for (const before of cases) for (const after of cases) {
    const parts = reviewSegments(before, after)
    expect(revisionText(parts, "accept")).toBe(after)
    expect(revisionText(parts, "reject")).toBe(before)
    for (const part of parts) expect(part.text).not.toMatch(/[\ud800-\udfff]/u)
  }
})
