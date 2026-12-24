import { describe, expect, it } from "vitest"
import { createDocument, openDocumentBytes } from "@/lib/documents/studio"
import { decodeText } from "@/lib/documents/structured-text"
import { chosenReplacements, planReplacements, replaceMatches } from "@/lib/documents/replacements"
import { editReview, freshReview, revision } from "@/lib/documents/history"
import { readJsonFields } from "@/lib/documents/json-fields"
import { MAX_BLOCKS } from "@/lib/documents/model"

const bytes = (input: string) => new TextEncoder().encode(input).buffer
const open = (input: string) => openDocumentBytes("Documento.JSON", bytes(input))
const text = async (input: Promise<Blob>) => decodeText(await (await input).arrayBuffer())
const body = (content: unknown[]) => ({ type: "doc", version: 1, content })
const node = (text: string) => ({ type: "text", text })
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content })
const repeated = "Atención 🪻"
const regular = node(repeated)
const strong = { ...regular, marks: [{ type: "strong" }, { type: "link", attrs: { href: "https://example.invalid/pilot" } }] }
const table = {
  type: "table", attrs: { layout: "default" }, content: [{ type: "tableRow", content: [{
    type: "tableCell", attrs: { colspan: 2 }, content: [paragraph(regular)],
  }] }],
}
const mention = { type: "mention", attrs: { text: "No seleccionado", id: "ficticio" } }
const document = body([
  { type: "heading", attrs: { level: 2 }, content: [node("Piloto")] },
  paragraph(regular, mention, strong, { type: "hardBreak" }, { type: "status", attrs: { text: repeated } }),
  { type: "extension", attrs: { text: repeated }, content: [paragraph(node("No editar"))] },
  table,
])
const wide = "90071992547409931111"
const json = (data: unknown) => JSON.stringify(data, null, 2).replaceAll("\n", "\r\n")
const documentText = json(document)

describe("local Atlassian JSON copies", () => {
  it("keeps an exact range for duplicate strings and keys which need escaping", () => {
    const original = '{"x":"ABC","\\u0074ext":"ABC","count":' + wide + '}'
    const { value, fieldRange } = readJsonFields(original)
    const range = fieldRange(value as object, "text")
    expect(original.slice(range.start, range.end)).toBe('"ABC"')
    expect(range.start).toBe(original.lastIndexOf('"ABC"'))
    expect(() => fieldRange({}, "text")).toThrow("verify")
  })

  it("edits just the second repeated text, leaving marks, mentions, opaque nodes and the input untouched", async () => {
    const source = "\uFEFF \r\n" + documentText + "\r\n"
    const original = bytes(source)
    const doc = await openDocumentBytes("Piloto.json", original)
    expect(doc.atlas?.family).toBe("adf")
    expect(doc.blocks.map(b => b.text)).toEqual(["Piloto", repeated, repeated, repeated])
    expect(doc.atlas?.parts[2]).toEqual({
      role: "paragraph", section: "body", line: [1, "mention", 2, "break", "locked"], marks: ["strong", "link"],
    })
    expect(doc.skipped).toBe(4)
    expect(doc.atlas?.parts[3].role).toBe("table")
    expect(new Set(doc.blocks.map(item => item.location)).size).toBe(4)
    const plan = planReplacements(doc.blocks, new Map(), doc.blocks.keys(), repeated, 'Atención "Norte"')
    expect(plan.matches.map(row => row.index)).toEqual([1, 2, 3])
    const next = chosenReplacements(plan, new Set([1]), doc.blocks, new Map())
    const state = editReview(freshReview(), doc.blocks, next)
    expect(revision(state, "undo").value.size).toBe(0)
    const applied = revision(revision(state, "undo"), "redo")
    const output = doc.save(applied.value, applied.design)
    next.clear()
    const result = await text(output)
    const where = source.indexOf(repeated, source.indexOf(repeated) + repeated.length)
    expect(result).toBe(source.slice(0, where) + 'Atención \\"Norte\\"' + source.slice(where + repeated.length))
    expect((await open(result)).blocks[2].text).toBe('Atención "Norte"')
    expect(decodeText(original)).toBe(source)
  })

  it("leaves wide Jira IDs and opaque metadata literal, including summaries stored after the body", async () => {
    const source = '{"id":' + wide + ',"fields":{"description":' + documentText +
      ',"environment":' + json(body([paragraph(node("Ambiente"))])) + ',"summary":"Piloto","customfield_1":{"text":"Piloto"}}}'
    const doc = await open(source)
    expect(doc.atlas?.family).toBe("jira")
    expect(doc.atlas?.parts.map(part => part.section)).toEqual([
      "summary", "description", "description", "description", "description", "environment",
    ])
    const changes = replaceMatches(doc.blocks, new Map(), "Piloto", "Estudio")
    changes.set(5, "Pruebas")
    const updated = await text(doc.save(changes))
    expect(updated).toBe(source.replace('"text": "Piloto"', '"text": "Estudio"')
      .replace('"summary":"Piloto"', '"summary":"Estudio"').replace('"Ambiente"', '"Pruebas"'))
    expect((await open(updated)).blocks[0].text).toBe("Estudio")
    await expect(doc.save(new Map([[0, "x".repeat(256)]]))).rejects.toThrow("adfText")
    await expect(doc.save(new Map([[0, "  "]]))).rejects.toThrow("adfText")
  })

  it.each(["field", "direct", "page"] as const)("keeps the original escaping outside the Confluence %s target", async form => {
    const escaped = JSON.stringify(documentText).replaceAll("/", "\\/").replace("Piloto", "Pil\\u006fto")
      .replaceAll("🪻", "\\ud83e\\udebb")
    const encoded = '{"representation":"atlas_doc_format","value":' + escaped + '}'
    const source = "  " + (form === "direct" ? encoded : '{"title":"Manual", "type":"page","id":' + wide + ',"body":' +
      (form === "page" ? encoded : '{"atlas_doc_format":' + encoded + ',"storage":{"value":"<p>Piloto</p>"}}') + '}') + "\n"
    const doc = await open(source)
    expect(doc.atlas?.family).toBe("confluence")
    const revised = 'Campus "Sur" \\ área 🧭'
    const index = doc.blocks.findIndex(row => row.text === "Piloto")
    const result = await text(doc.save(new Map([[index, revised]])))
    expect(result).toBe(source.replace("Pil\\u006fto", JSON.stringify(JSON.stringify(revised).slice(1,-1)).slice(1,-1)))
    expect((await open(result)).blocks[index].text).toBe(revised)
  })

  it("keeps untouched escapes on either side of two extensions in an encoded body", async () => {
    const inner = json(body([paragraph(node("Primero"), node("Centro 🪻"), node("Último"))]))
    const value = JSON.stringify(inner).replace("Centro 🪻", "Centr\\u006f \\ud83e\\udebb")
    const input = '{"value":' + value + ',"representation":"atlas_doc_format"}'
    const doc = await open(input)
    const changes = new Map([[2, "Final"], [0, "Inicio"]])
    const result = doc.save(changes)
    changes.clear()
    expect(await text(result)).toBe(input.replace("Primero", "Inicio").replace("Último", "Final"))
  })

  it("preserves comment visibility, user objects, tasks and inline code", async () => {
    const tasks = body([
      { type: "taskList", attrs: { localId: "team" }, content: [{ type: "taskItem",
        attrs: { localId: "action", state: "TODO" }, content: [node("Revisar")] }] },
      { type: "codeBlock", attrs: { language: "text" }, content: [node("Uno\nDos")] },
    ])
    const source = json({ body: tasks, author: { displayName: "Revisar" }, visibility: { type: "role", value: "Equipo" } })
    const doc = await open(source)
    expect(doc.atlas?.family).toBe("comment")
    expect(doc.atlas?.parts.map(part => part.role)).toEqual(["task", "codeBlock"])
    const result = await text(doc.save(new Map([[0, "Recibir"], [1, "Uno\nDos\nTres"]])))
    expect(result).toBe(source.replace('"text": "Revisar"', '"text": "Recibir"').replace("Uno\\nDos", "Uno\\nDos\\nTres"))
  })

  it("retains the current source editor for ordinary JSON, even when a result embeds a doc", async () => {
    for (const obj of [{ text: "Resumen" }, { results: [document] }, { type: "doc", name: "Resumen" },
      { fields: { description: "Texto antiguo" } }, { body: { storage: { representation: "storage", value: "<p>Dato</p>" } } }]) {
      const input = JSON.stringify(obj)
      const source = await createDocument("json", input)
      const copy = await openDocumentBytes("data.json", await source.arrayBuffer())
      expect(copy.atlas).toBeUndefined()
      expect(copy.blocks[0].text).toBe(input)
    }
  })

  it.each([
    ["ambiguous document", json({ ...document, fields: { description: document } })],
    ["duplicate key", documentText.replace('"Piloto"', '"Piloto","t\\u0065xt":"Otro"')],
    ["unknown version", json({ ...document, version: 2 })],
    ["missing text", json(body([paragraph({ type: "text", attrs: { text: "Present" } })]))],
    ["bad mark", json(body([paragraph({ ...regular, marks: [null] })]))],
    ["opaque extension alone", json(body([document.content[2]]))],
    ["missing node type", json(body([{}]))],
    ["malformed inner JSON", json({ representation: "atlas_doc_format", value: "bad" })],
    ["two encoded bodies", json({ representation: "atlas_doc_format", value: documentText,
      body: { atlas_doc_format: { representation: "atlas_doc_format", value: documentText } } })],
    ["too many runs", JSON.stringify(body([paragraph(...Array(MAX_BLOCKS + 1).fill(node("a")))]))],
  ])("declines a recognized document with %s without reverting to raw editing", async (_, data) => {
    await expect(open(data)).rejects.toThrow(/^(?:invalidAdf|invalidJson|limit)$/)
  })

  it("checks every target before a download and never writes a blank or multiline paragraph node", async () => {
    const doc = await open(documentText)
    for (const invalid of ["", "una\notra", "una\rotra", "\ud800", "\0"]) {
      await expect(doc.save(new Map([[0, "Otro"], [2, invalid]]))).rejects.toThrow(/adfText|encoding/)
    }
    await expect(doc.save(new Map([[1, repeated]]))).rejects.toThrow("noContent")
    await expect(doc.save(new Map([[13, "Otro"]]))).rejects.toThrow()
    const output = await text(doc.save(new Map([[1, "Válido"]])))
    expect(output).toBe(documentText.replace(repeated, "Válido"))
  })
})
