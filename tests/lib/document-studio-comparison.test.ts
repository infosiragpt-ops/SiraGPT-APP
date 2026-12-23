import { createHash } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { comparisonSource, copyDisplayName } from "@/lib/documents/comparison-source"
import { compareDocuments, CopyMismatch, markDifference, readComparison, type Difference } from "@/lib/documents/comparison"
import type { TextBlock } from "@/lib/documents/model"
import { createWorkbook, singleDraft } from "@/lib/documents/workbook-draft"
import { createDeck } from "@/lib/documents/slides"
import { editOffice } from "@/lib/documents/office"
import { markdownToDocxBlob } from "@/lib/chat/document-editor"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"

const input = "Una oración.\nUna oración.\nCierre."
const output = "Una oración.\nUn cambio.\nCierre."
const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const proof = { passed: true, documentEdit: { sourceFilename: "Tema.txt", sourceFileId: "file-1", parentArtifactId: null },
  inputSha256: hash(input), outputSha256: hash(output) }
const artifact = { type: "doc", filename: "Tema-editado.txt", artifactId: "fedcba", format: "txt", validation: proof,
  url: "https://invalid.example/ignored", dataUrl: "data:text/plain,ignored" }
const selected = comparisonSource(artifact)!
const word = (...paragraphs: string[]) => ({ format: "docx", skipped: 0, blocks: paragraphs.map((text, i): TextBlock =>
  ({ kind: "paragraph", location: String(i + 1), text })) })
const file = (text: string) => ({ name: "Tema.txt", size: text.length,
  arrayBuffer: async () => new TextEncoder().encode(text).buffer } as File)
async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
describe("exact input and output of a delivered edit", () => {
  it("requires sealed identifiers and never parses a URL or data payload", () => {
    expect(selected.before.reference).toBe("file-1")
    expect(selected.after.reference).toBe("artifact:fedcba")
    expect(JSON.stringify(selected)).not.toContain("ignored")
    const parent = comparisonSource({ ...artifact, validation: { ...proof, documentEdit: {
      ...proof.documentEdit, parentArtifactId: "abcdef",
    } } })
    expect(parent?.before.reference).toBe("artifact:abcdef")
    expect(parent?.parent).toBe(true)
  })
  it.each([
    { type: "image" }, { filename: "Tema.pdf", format: "pdf" }, { filename: "x.docx" }, { artifactId: "" },
    { artifactId: "abcdef/.." }, { validation: null }, { validation: { ...proof, passed: false } },
    { validation: { ...proof, outputSha256: "broken" } }, { validation: { ...proof, inputSha256: "" } },
    ...[{ parentArtifactId: "bad" }, { parentArtifactId: "fedcba" }, { parentArtifactId: "" },
      { sourceFileId: "temp-1" }, { sourceFileId: "artifact:abcd12" }, { sourceFilename: "../Tema.txt" },
    ].map(v => ({ validation: { ...proof, documentEdit: { ...proof.documentEdit, ...v } } })),
  ])("declines missing or contradictory references %#", override => {
    expect(comparisonSource({ ...artifact, ...override })).toBeUndefined()
  })
  it("checks both hashes and opens exactly the linked pair", async () => {
    const calls: string[] = []
    const result = await readComparison(selected, new AbortController().signal, async source => {
      calls.push(source.reference)
      return file(calls.length === 1 ? input : output)
    })
    expect(calls).toEqual(["file-1", "artifact:fedcba"])
    expect(result.differences).toMatchObject([{ kind: "updated", before: { location: "2", text: "Una oración." }, after: { text: "Un cambio." } }])
  })
  it.each([0, 1])("fails closed on a digest mismatch at index %s", async index => {
    let calls = 0
    await expect(readComparison(selected, new AbortController().signal, async () => {
      const i = calls++
      return file(i === index ? "otra versión" : i ? output : input)
    })).rejects.toBeInstanceOf(CopyMismatch)
    expect(calls).toBe(index + 1)
  })
  it.each(["abort", "account"])("cancels before opening the other side on %s", async reason => {
    const controller = new AbortController()
    const read = vi.fn(async () => {
      if (reason === "account") invalidateAuthSession()
      else controller.abort()
      return file(input)
    })
    await expect(readComparison(selected, controller.signal, read)).rejects.toMatchObject({ name: "AbortError" })
    expect(read).toHaveBeenCalledTimes(1)
  })
  it("normalizes only the editor's automatic historical suffix", () => {
    const filename = "Plan__editado_v2_.docx"
    expect(copyDisplayName({ ...artifact, filename })).toBe("Plan-editado_v2.docx")
    expect(copyDisplayName({ ...artifact, filename: "Plan_-_editado_.docx" })).toBe("Plan-editado.docx")
    expect(copyDisplayName({ ...artifact, filename, validation: {} })).toBeUndefined()
    expect(copyDisplayName({ ...artifact, filename: "Plan_editado_final.docx" })).toBeUndefined()
  })
})

describe("local document comparison", () => {
  it("identifies changes on either side of repeated sentences without renumbering the rest", () => {
    const before = word("Inicio", "A", "A", "Conservar", "Final", "Otro")
    const after = word("Inicio", "A", "Cambió", "Conservar", "Insertado", "Final")
    expect(compareDocuments(before, after).differences).toMatchObject([
      { kind: "updated", before: { location: "3", text: "A" }, after: { location: "3", text: "Cambió" } },
      { kind: "added", after: { location: "5", text: "Insertado" } },
      { kind: "removed", before: { location: "6", text: "Otro" } },
    ])
    expect(compareDocuments(word("A", "A"), word("B", "A")).differences[0].before?.location).toBe("1")
  })
  it("opens a real Word package and compares the exact repeated paragraph and table cell", async () => {
    const blob = await markdownToDocxBlob("# Título\nMisma frase\nMisma frase\n| A | B |\n| --- | --- |\n| Norte | 23 |")
    const before = await editOffice("docx", await bytes(blob))
    const repeated = before.blocks.flatMap((b, i) => b.text === "Misma frase" ? [i] : [])
    expect(repeated).toHaveLength(2)
    const cell = before.blocks.findIndex(b => b.text === "23")
    expect(cell).toBeGreaterThan(-1)
    const after = await editOffice("docx", await bytes(await before.save(new Map([[repeated[1], "Segunda frase"], [cell, "48"]]))))
    expect(compareDocuments(before, after).differences).toMatchObject([
      { kind: "updated", before: { text: "Misma frase", location: before.blocks[repeated[1]].location }, after: { text: "Segunda frase" } },
      { kind: "updated", before: { location: "T1 · B2", text: "23" }, after: { text: "48" } },
    ])
    expect(compareDocuments(before, before).differences).toEqual([])
  })
  it("matches worksheet coordinates independently including formulas and missing cells", () => {
    const sheet = (name: string, row: number, text: string): TextBlock => ({
      kind: text.startsWith("=") ? "formula" : "number", location: "", cell: { sheet: name, col: 28, row }, text,
    })
    const a = sheet("Enero", 3, "7")
    const b = sheet("Febrero", 3, "=A3+1")
    const base = { format: "xlsx", blocks: [a, b], skipped: 1 }
    const result = compareDocuments(base, { ...base, blocks: [{ ...b, text: "=A3+2" }, sheet("Enero", 5, "7")] })
    expect(result.omitted).toBe(2)
    expect(result.differences).toMatchObject([
      { kind: "removed", before: { location: "Enero · AB3" } },
      { kind: "updated", after: { location: "Febrero · AB3", text: "=A3+2", kind: "formula" } },
      { kind: "added", after: { location: "Enero · AB5" } },
    ])
  })
  it("keeps notes separate from visible slide text and respects unreviewed notes", () => {
    const deck = { format: "pptx", skipped: 0, unreviewedNotes: true,
      blocks: [{ kind: "slide" as const, text: "Plan", location: "2 · 1" }], speakerNotes: new Map([[0, "Hablar"]]) }
    const result = compareDocuments(deck, { ...deck, speakerNotes: new Map([[0, "Escuchar"]]) })
    expect(result.omitted).toBeGreaterThan(0)
    expect(result.differences).toMatchObject([{ before: { kind: "note", text: "Hablar", location: "2" }, after: { text: "Escuchar" } }])
  })
  it("parses real XLSX formulas without mixing two sheets with the same addresses", async () => {
    const workbook = async (formula: string) => editOffice("xlsx", await bytes(await createWorkbook([
      singleDraft("Base,Total\n2,=A2*3", "Enero", true),
      singleDraft("Base,Total\n2," + formula, "Febrero", true),
    ])))
    const a = await workbook("=A2*3")
    const b = await workbook("=A2*4")
    expect(compareDocuments(a, b).differences).toMatchObject([{
      kind: "updated", before: { text: "=A2*3", kind: "formula", location: "Febrero · B2" },
      after: { text: "=A2*4", kind: "formula", location: "Febrero · B2" },
    }])
  })
  it("compares speaker notes from real PPTX copies without reporting unchanged slide titles", async () => {
    const deck = await editOffice("pptx", await bytes(await createDeck("# Apertura\n- Objetivos\n---\n# Plan\n- Visita\n:::notes\nHablar")))
    const copy = await deck.save(new Map(), { marks: new Map(), speakerNotes: new Map([[2, "Escuchar"]]) })
    const result = compareDocuments(deck, await editOffice("pptx", await bytes(copy)))
    expect(result.differences).toMatchObject([{
      kind: "updated", before: { text: "Hablar", location: "2", kind: "note" }, after: { text: "Escuchar", kind: "note" },
    }])
  })
  it("bounds large comparisons and preserves unique anchors", () => {
    const source = Array.from({ length: 12000 }, (_, i) => "Línea " + i)
    const after = ["Preámbulo", ...source.slice(1, -1), "Otros", "Final"]
    const result = compareDocuments(word(...source), word(...after))
    expect(result.approximate).toBe(true)
    expect(result.differences.map(d => d.kind)).toEqual(["updated", "updated", "added"])
  })
  it.each([["Mar 🐚 y azul", "Sol 🌊 y verde"], ["", "Añadido"], ["Eliminado", ""],
    ["\tAntes\n", "\tDespués\n"], ["A".repeat(10_000) + "👩", "A".repeat(10_000) + "👨"],
  ])("retains both exact strings with highlighted code points %#", (before, after) => {
    const fragments = markDifference({ kind: "updated", before: { text: before }, after: { text: after } } as Difference)
    expect(fragments.before.map(f => f.text).join("")).toBe(before)
    expect(fragments.after.map(f => f.text).join("")).toBe(after)
    for (const part of fragments.before.concat(fragments.after)) expect(part.text).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/)
  })
})
