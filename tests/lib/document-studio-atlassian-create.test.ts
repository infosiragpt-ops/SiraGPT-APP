import { describe, expect, it } from "vitest"
import { atlasTable, createAtlas } from "@/lib/documents/atlassian-create"
import { example } from "@/lib/documents/templates"
import { openDocumentBytes } from "@/lib/documents/studio"

describe("building a new local Atlassian body", () => {
  it.each([true, false])("creates the template from ordinary text and reopens it in the same editor (Spanish %s)", async es => {
    const input = example("tplAtlas", es)
    const blob = createAtlas(input)
    const doc = await openDocumentBytes("Resumen.json", await blob.arrayBuffer())
    expect(doc.atlas?.family).toBe("adf")
    expect(doc.atlas?.parts.map(row => row.role)).toEqual([
      "heading", "paragraph", "heading", "table", "table", "table", "table", "table", "table", "heading", "list", "list",
    ])
    expect(blob.type).toBe("application/json")
    const parsed = JSON.parse(await blob.text())
    expect(parsed.version).toBe(1)
    expect(parsed.type).toBe("doc")
    expect(parsed.content.map((item: { type: string }) => item.type)).toEqual([
      "heading", "paragraph", "heading", "table", "heading", "bulletList",
    ])
    expect(parsed.content[3].content.map((row: { content: { type: string }[] }) => row.content[0].type))
      .toEqual(["tableHeader", "tableCell", "tableCell"])
    const saved = await doc.save(new Map([[6, "019"]]))
    expect((await saved.text())).toBe((await blob.text()).replace('"text":"18"', '"text":"019"'))
  })

  it("keeps list numbering, language-neutral code, quoted text, escaped pipes and malformed rows visible", async () => {
    const blob = createAtlas([
      "## Acuerdos", "5. Revisar", "6. Validar", "9. Archivar", "> Sin publicar",
      "~~~text", "<img src=\"https://example.invalid\">", "- una línea", "~~~",
      "| Sede | Visitas |", "| --- | --- |", "| Norte \\| Centro | 28 |", "",
      "A | B", "---|---", "No | descartar | nada",
    ].join("\r\n"))
    const parsed = JSON.parse(await blob.text())
    const nodes = parsed.content
    expect(nodes[0].attrs).toEqual({ level: 2 })
    expect(nodes[1]).toMatchObject({ type: "orderedList", attrs: { order: 5 } })
    expect(nodes[1].content).toHaveLength(2)
    expect(nodes[2]).toMatchObject({ type: "orderedList", attrs: { order: 9 } })
    expect(nodes[3].type).toBe("blockquote")
    expect(nodes[4].type).toBe("codeBlock")
    expect(nodes[4].content[0].text).toBe('<img src="https://example.invalid">\n- una línea')
    expect(nodes[5].content[1].content[0].content[0].content[0].text).toBe("Norte | Centro")
    expect(nodes.at(-1).content[0].text).toBe("No | descartar | nada")
    expect(await blob.text()).not.toContain('"href"')
  })

  it("emits literal cells, empty paragraphs and explicit hard breaks without interpreting formulas or mentions", async () => {
    const blob = atlasTable([["Grupo", "Resultado"], ["00123", "=2+2"], ["", "Inicio\r\n@persona"]])
    const doc = await openDocumentBytes("Indicadores.json", await blob.arrayBuffer())
    expect(doc.blocks.map(row => row.text)).toEqual(["Grupo", "Resultado", "00123", "=2+2", "Inicio", "@persona"])
    const rows = JSON.parse(await blob.text()).content[0].content
    expect(rows[2].content[0].content[0]).toEqual({ type: "paragraph", content: [] })
    expect(rows[2].content[1].content[0].content[1]).toEqual({ type: "hardBreak" })
    expect(await blob.text()).not.toContain('"type":"mention"')
  })

  it("declines oversized, nonrectangular, invalid or blank material as a whole", () => {
    expect(() => atlasTable([])).toThrow("invalidTable")
    expect(() => atlasTable([["A", "B"], ["C"]])).toThrow("invalidTable")
    expect(() => atlasTable([["\u0000"]])).toThrow("encoding")
    expect(() => atlasTable([Array(51).fill("A")])).toThrow("limit")
    expect(() => atlasTable(Array(51).fill(Array(50).fill("valor")))).toThrow("limit")
    expect(() => atlasTable(Array(1002).fill(["x"]))).toThrow("limit")
    expect(() => createAtlas("  \n  ")).toThrow("noContent")
    expect(() => createAtlas("x".repeat(999_999))).toThrow("limit")
  })
})
