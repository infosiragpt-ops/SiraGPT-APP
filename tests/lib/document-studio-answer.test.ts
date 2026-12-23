import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { answerSource } from "@/lib/chat/answer-source"
import { createWordClipboardPayloadFromMarkdown, stripNonCopyableArtifactBlocks } from "@/lib/rich-clipboard"
import { serializeBranchedMessageMetadata } from "@/lib/chat/branch-metadata"
import { answerDeck, answerRows, answerTables, sourceAppendix } from "@/lib/documents/answer"
import { parseRows, slideOutline } from "@/lib/documents/structured-text"
import { createDocument } from "@/lib/documents/studio"
import { editOffice } from "@/lib/documents/office"

function bytesOf(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const data = [
  "# Ciclo solar", "", "Datos parciales de dos regiones [3].", "",
  "Ciudad | MWh | Observación", ":--|--:|---", 'Lima | 12 | "Mide" \\| otra vez', "Cusco | 0 | 0012", "",
  "## Segundo cálculo", "", "| Acción | Valor |", "|---|---|", "| Fila | =1+2 |", "| 📡 |  |", "",
  "```md", "A | B", "---|---", "no | copiar", "```",
].join("\n")
const internal = '```agent-task-state\n{"done":true,"artifacts":[{"url":"privado"}]}\n```'

describe("reuse a settled answer locally", () => {
  it("uses only the visible answer for copy, speech, memory and exports", () => {
    const card = '```agent-task-state\n{"meta":{"taskId":"test"},"reasoning":"private note"}\n```'
    const visible = "Resumen\n\n```js\nconst answer = 1\n```"
    for (const value of [card + "\n" + visible, visible + "\n" + card, visible + "\r\n~~~agent-task-state\r\npartial"]) {
      expect(stripNonCopyableArtifactBlocks(value)).toBe(visible)
      expect(answerSource(value)?.text).toBe(visible)
    }
    expect(stripNonCopyableArtifactBlocks(card)).toBe("")
  })

  it("takes only the answer text, removing task envelopes and artifacts wherever they occur", () => {
    const sample = internal + "\nTexto\n<artifact type='text/html'>secreto</artifact>\n\n" + internal
    expect(answerSource(sample, [])?.text).toBe("Texto")
    expect(answerSource(internal, [])).toBeNull()
    expect(answerSource("Resumen\n```agent-task-state\nsecreto", [])?.text).toBe("Resumen")
    expect(answerSource("\n\n", [])).toBeNull()
    expect(answerSource("x".repeat(1_000_001), [])).toBeNull()
    expect(answerSource("Código\n```ts\nconst x = 2\n```", [])?.text).toContain("const x = 2")
  })

  it("only offers safe public links, preserves reference numbers and never includes metadata or excerpts", () => {
    const safe = "https://energia.example.org/mapa"
    const draft = answerSource(data, [
      { url: "http://127.0.0.1:8080/privado" }, { url: "data:text/html,private" },
      { url: safe + "#frag", truncated: true, readerIndex: 3, title: "nota privada", snippet: "secreto" },
      { url: safe }, { url: safe + "?token=abc" }, { url: "https://example.org/oauth/privado" },
      { url: "https://example.org/fichas", readerIndex: -1 }, null, "invalid", { url: {} },
    ])!
    expect(draft.text).toBe(data)
    expect(draft.sources).toEqual([
      { n: 3, url: safe, partial: true }, { n: 7, url: "https://example.org/fichas", partial: false },
    ])
    expect(sourceAppendix(draft.sources, "Fuentes", "parcial", "Enlace no disponible")).toBe(
      "## Fuentes\n\n[3] " + safe + " (parcial)\n\n[7] https://example.org/fichas")
    expect(JSON.stringify(draft)).not.toMatch(/privad|token|secreto|frag/)
  })

  it("keeps two different citation numbers for a shared display address", () => {
    const url = "https://research.example.org/series"
    expect(answerSource("Informe [1] [3]", [{ readerIndex: 1, url }, { readerIndex: 3, url }])?.sources.map(link => link.n))
      .toEqual([1, 3])
  })

  it("keeps reference numbers after a chat copy and omits shortened links from Word and clipboard", async () => {
    const url = "https://atlas.example.org/series"
    const metadata = JSON.stringify({
      idempotencyKey: "original",
      webSources: [
        { readerIndex: 1, title: "Resumen A", url },
        { readerIndex: 3, title: "Resumen B", url, truncated: true },
        { readerIndex: 4, title: "Resumen C", url: "", urlWithheld: true },
        { readerIndex: 5, title: "Resumen D", url: "https://atlas.example.org/costa" },
      ],
    })
    const copied = serializeBranchedMessageMetadata(metadata)!
    expect(copied).not.toContain("idempotencyKey")
    const draft = answerSource("Balance [1] [3] [4] [5]", JSON.parse(copied).webSources)!
    expect(draft.sources.map(source => source.n)).toEqual([1, 3, 4, 5])
    const appendix = sourceAppendix(draft.sources, "Fuentes", "parcial", "Enlace no disponible")
    expect(appendix).toContain("[1] Enlace no disponible")
    expect(appendix).toContain("[3] Enlace no disponible (parcial)")
    expect(appendix).toContain("[4] Enlace no disponible")
    expect(appendix).toContain("[5] https://atlas.example.org/costa")
    const content = draft.text + "\n\n" + appendix
    const payload = createWordClipboardPayloadFromMarkdown(content)
    expect(payload.text).toContain("Enlace no disponible")
    const bytes = await bytesOf(await createDocument("docx", content))
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
    const xml = await zip.file("word/document.xml")!.async("string")
    expect(xml).toContain("[3] Enlace no disponible (parcial)")
    expect(xml).toContain("https://atlas.example.org/costa")
    expect(xml + JSON.stringify(payload)).not.toMatch(/\/series|Resumen [A-D]/)
  })

  it("exports only prepared evidence with stable numbers and accepts older messages without scope flags", () => {
    const original = ["a", "b", "c"].map(id => ({ url: "https://atlas.example.org/" + id }))
    const list = original.map((entry, i) => ({ ...entry, contextIncluded: i !== 1 }))
    const prepared = answerSource("Informe [1] y [3]", list)!
    expect(prepared.sources.map(item => item.n)).toEqual([1, 3])
    expect(prepared.sources.map(item => item.url)).toEqual([original[0].url, original[2].url])
    expect(answerSource("Anterior", original)?.sources.map(item => item.n)).toEqual([1, 2, 3])
  })

  it("copies prose to one column without treating prose punctuation as table separators", () => {
    const lines = ['Una ciudad, otra', '"Dato" y valor', "", "Cero; Uno", "=7+1", "a\tb"]
    expect(parseRows(answerRows(lines.join("\n"), "Texto"))).toEqual([["Texto"], ...lines.map(line => [line])])
    expect(() => answerRows("x".repeat(32768), "Texto")).toThrow()
  })

  it("exports each real GFM table separately, preserving quotes, escaped pipes, empty cells and zeros", () => {
    const tables = answerTables(data)
    expect(tables).toHaveLength(2)
    expect(parseRows(tables[0])).toEqual([
      ["Ciudad", "MWh", "Observación"], ["Lima", "12", '"Mide" | otra vez'], ["Cusco", "0", "0012"],
    ])
    expect(parseRows(tables[1])).toEqual([["Acción", "Valor"], ["Fila", "=1+2"], ["📡", ""]])
    expect(answerTables("A | B\n--- | ---\n1 | 2 | 3")).toEqual([])
    expect(answerTables("~~~\nA | B\n--- | ---\n1 | 2\n~~~")).toEqual([])
  })

  it("exports an untrusted formula literally until a person explicitly enables arithmetic", async () => {
    const sheet = answerTables(data)[1]
    const bytes = await bytesOf(await createDocument("xlsx", sheet))
    const zip = await JSZip.loadAsync(bytes)
    expect(await zip.file("xl/worksheets/sheet1.xml")!.async("string")).not.toMatch(/<f[ >]/)
    expect((await editOffice("xlsx", bytes)).blocks.some(b => b.text === "=1+2")).toBe(true)
  })

  it("builds editable slides without silent truncation, broken unicode or hidden speaker notes", () => {
    const last = "a".repeat(107) + "🛰️".repeat(54)
    const outline = answerDeck("# Título\nPunto **fuerte**\n## Datos\n" + "Región: Norte. ".repeat(122) +
      "\n:::notes\nEs texto público\n" + last, "Respuesta")
    const pages = slideOutline(outline)
    expect(pages.length).toBeGreaterThan(3)
    expect(pages[0]).toEqual({ title: "Título", lines: ["Punto fuerte"] })
    expect(pages.at(-1)!.title).toContain("Datos")
    expect(pages.every(s => s.notes === undefined)).toBe(true)
    const lines = pages.flatMap(s => s.lines)
    expect(lines).toContain(":::notes")
    expect(lines.join(" ")).toContain("Es texto público")
    expect(lines.join(" ").match(/Región:/g)).toHaveLength(122)
    expect(lines.join("")).toContain(last)
    for (const line of lines) expect(line).not.toMatch(/[\ud800-\udfff]/u)
  })

  it("keeps code and separator text and refuses more pages than the native writer accepts", () => {
    const pages = slideOutline(answerDeck("Un título muy largo ".repeat(12) + "\n```sh\n# Bien\n---\n```", "Respuesta"))
    expect(pages.flatMap(s => s.lines)).toEqual(expect.arrayContaining(["# Bien", "---"]))
    expect(() => answerDeck("# A\ntexto\n".repeat(81), "Respuesta")).toThrow()
  })

  it("produces the same two real tables in Word as in the spreadsheet selector", async () => {
    const bytes = await bytesOf(await createDocument("docx", data))
    const xml = await (await JSZip.loadAsync(bytes)).file("word/document.xml")!.async("string")
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2)
    expect(xml.match(/<w:tr>/g)).toHaveLength(6)
    expect(xml.match(/<w:tc>/g)).toHaveLength(15)
    expect(xml).toContain(" | otra vez")
    expect(xml).toContain("no | copiar")
  })
})
