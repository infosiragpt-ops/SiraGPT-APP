import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { createDeck } from "@/lib/documents/slides"
import { editOffice } from "@/lib/documents/office"
import { freshReview, editReview, toggleEmphasis, revision, resetBlock } from "@/lib/documents/history"
import { DRAW, WORD, all, first } from "@/lib/documents/xml-package"
import { rebaseMarks, segments } from "@/lib/documents/marks"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

describe("precise document emphasis", () => {
  it.each(["docx", "pptx"])("styles only the second repeated phrase in %s with native runs while preserving original parts", async format => {
    const value = "Lima es azul. Lima es azul."
    const word = format === "docx"
    const source = await buffer(word ? await markdownToDocxBlob(value + "\n\nTexto vecino") : await createDeck("# Resultados\n" + value + "\nTexto vecino"))
    const backup = source.slice(0)
    const copy = await editOffice(format, source)
    const index = copy.blocks.findIndex(b => b.text === value)
    expect(copy.blocks[index].styleable).toBe(true)
    const at = value.lastIndexOf("Lima")
    let state = toggleEmphasis(freshReview(), copy.blocks, index, at, at + 4, "bold")
    state = toggleEmphasis(state, copy.blocks, index, at + 2, at + 7, "italic")
    state = toggleEmphasis(state, copy.blocks, index, at + 5, at + 7, "underline")
    if (word) state = toggleEmphasis(state, copy.blocks, index, at, at + 4, "highlight")
    expect(state.value.size).toBe(0)
    const bytes = await buffer(await copy.save(state.value, state.design))
    const pkg = await JSZip.loadAsync(bytes)
    const file = word ? "word/document.xml" : "ppt/slides/slide1.xml"
    const ns = word ? WORD : DRAW
    const parsed = new DOMParser().parseFromString(await pkg.file(file)!.async("string"), "application/xml")
    const p = all(parsed, ns, "p").find(el => all(el, ns, "t").map(t => t.textContent).join("") === value)!
    const runs = all(p, ns, "r")
    const styled = (name: string) => runs.filter(r => {
      const props = first(r, ns, "rPr")
      return props && (word ? first(props, ns, name) : ["1", "sng"].includes(props.getAttribute(name)!))
    }).map(r => first(r, ns, "t")?.textContent || "").join("")
    expect(styled("b")).toBe("Lima")
    expect(styled("i")).toBe("ma es")
    expect(styled("u")).toBe("es")
    if (word) expect(styled("highlight")).toBe("Lima")
    expect(first(runs[0], ns, "t")?.textContent).toBe("Lima es azul. ")
    const original = await JSZip.loadAsync(backup)
    for (const name of Object.keys(original.files)) {
      if (name === file || original.files[name].dir) continue
      expect(await pkg.file(name)!.async("uint8array")).toEqual(await original.file(name)!.async("uint8array"))
    }
    expect((await editOffice(format, bytes)).blocks.map(b => b.text)).toEqual(copy.blocks.map(b => b.text))
    expect(new Uint8Array(source)).toEqual(new Uint8Array(backup))
  })

  it("preserves pre-existing bold across runs during a separate overlapping italic edit", async () => {
    const source = await buffer(await markdownToDocxBlob("Lima **es** azul"))
    const doc = await editOffice("docx", source)
    const state = toggleEmphasis(freshReview(), doc.blocks, 0, 3, 9, "italic")
    const output = await JSZip.loadAsync(await buffer(await doc.save(state.value, state.design)))
    const xml = new DOMParser().parseFromString(await output.file("word/document.xml")!.async("string"), "application/xml")
    const middle = all(xml, WORD, "r").find(run => first(run, WORD, "t")?.textContent === "es")!
    expect(first(middle, WORD, "b")).not.toBeNull()
    expect(first(middle, WORD, "i")).not.toBeNull()
  })

  it("rebases unaffected positions, never guesses the target, undoes and restores text and style together", () => {
    const blocks = [{ kind: "paragraph" as const, styleable: true, text: "Sur Sur", location: "1" }]
    const formatted = toggleEmphasis(freshReview(), blocks, 0, 4, 7, "italic")
    expect(toggleEmphasis(formatted, blocks, 0, 4, 7, "italic").design.marks.size).toBe(0)
    const edited = editReview(formatted, blocks, new Map([[0, "Centro Sur"]]))
    expect(edited.design.marks.get(0)).toEqual([{ start: 7, end: 10, style: "italic" }])
    const overlapping = editReview(edited, blocks, new Map([[0, "Centro Norte"]]))
    expect(overlapping.design.marks.size).toBe(0)
    expect(revision(overlapping, "undo").design).toEqual(edited.design)
    expect(revision(revision(edited, "undo"), "redo").design).toEqual(edited.design)
    const reset = resetBlock(edited, 0)
    expect(reset.design.marks.size + reset.value.size).toBe(0)
    expect(revision(reset, "undo").value.get(0)).toBe("Centro Sur")
    expect(rebaseMarks("Sur Sur", "Sur", formatted.design.marks.get(0)!)).toEqual([])
    const first = [{ start: 0, end: 3, style: "italic" as const }]
    expect(rebaseMarks("Sur Sur", "Sur", first)).toEqual([])
    expect(rebaseMarks("Sur", "Sur Sur", first)).toEqual([])
    expect(rebaseMarks("Sur Sur Año", "Sur Año", [{ ...first[0], start: 8, end: 11 }])).toEqual([{ ...first[0], start: 4, end: 7 }])
  })

  it("rejects untrusted design data and checks text and formatting against a stable snapshot", async () => {
    const doc = await editOffice("docx", await buffer(await markdownToDocxBlob("Texto original")))
    const span = { start: 0, end: 5, style: "bold" as const }
    const text = new Map([[0, "Texto nuevo"]])
    const marks = new Map([[0, [span]]])
    const pending = doc.save(text, { marks })
    span.end = 200
    text.set(0, "Texto tardío")
    const zip = await JSZip.loadAsync(await buffer(await pending))
    const xml = new DOMParser().parseFromString(await zip.file("word/document.xml")!.async("string"), "application/xml")
    const runs = all(xml, WORD, "r")
    expect(runs.map(run => run.textContent)).toEqual(["Texto", " nuevo"])
    expect(first(runs[0], WORD, "b")).toBeTruthy()
    expect(first(runs[1], WORD, "b")).toBeNull()
    await expect(doc.save(text, { marks })).rejects.toThrow("invalidValue")
    await expect(doc.save(new Map(), { marks: new Map([[1, [span]]]) })).rejects.toThrow("unsupported")
    await expect(doc.save(new Map(), { marks: new Map([[0, Array(97).fill(span)]]) })).rejects.toThrow("limit")
    expect(doc.blocks[0].text).toBe("Texto original")
  })

  it("rejects broken unicode boundaries, invalid ranges, unsupported fields, and split slide highlights", () => {
    const block = { kind: "paragraph" as const, styleable: true, text: "A🌻B", location: "1" }
    for (const [a, b] of [[0, 0], [1, 2], [2, 3], [-1, 1], [1, 5], [1, 0]]) {
      expect(() => toggleEmphasis(freshReview(), [block], 0, a, b, "bold")).toThrow("invalidValue")
    }
    expect(() => toggleEmphasis(freshReview(), [{ ...block, styleable: false }], 0, 0, 1, "bold")).toThrow("unsupported")
    expect(() => toggleEmphasis(freshReview(), [{ ...block, kind: "slide" }], 0, 0, 1, "highlight")).toThrow("unsupported")
    expect(segments(4, [{ start: 1, end: 3, style: "italic" }]).map(s => [...s.styles])).toEqual([[], ["italic"], []])
  })
})
