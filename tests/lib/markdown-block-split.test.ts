import { describe, expect, it } from "vitest"

import { splitStableHead, streamingMarkdownBlocks } from "@/lib/markdown-block-split"

const intro = "Estos son los pasos que debes seguir para configurar el proyecto:"

describe("splitStableHead", () => {
  it("cuts on a blank line followed by a column-0 block", () => {
    const content = `${intro}\n\nSegundo párrafo en curso`
    const { head, tail } = splitStableHead(content)
    expect(head).toBe(`${intro}\n`)
    expect(tail).toBe("Segundo párrafo en curso")
  })

  it("does not cut before an indented list continuation", () => {
    const content = `${intro}\n\n1. **Paso**\n\n   Explicación del paso`
    const { head, tail } = splitStableHead(content)
    expect(head).toBe(`${intro}\n`)
    expect(tail).toBe("1. **Paso**\n\n   Explicación del paso")
  })

  it("does not cut before a 4-space nested bullet", () => {
    const content = `${intro}\n\n- Elemento\n\n    - sub`
    const { tail } = splitStableHead(content)
    expect(tail.startsWith("- Elemento")).toBe(true)
  })

  it("waits for the next non-blank line before cutting on a trailing blank", () => {
    const content = `${intro}\n\n- Elemento con texto suficiente\n\n`
    const { tail } = splitStableHead(content)
    expect(tail.startsWith("- Elemento")).toBe(true)
  })

  it("never cuts inside a fenced code block", () => {
    const content = `${intro}\n\n\`\`\`js\nconst a = 1\n\nconst b = 2\n\`\`\``
    const { tail } = splitStableHead(content)
    expect(tail.startsWith("```js")).toBe(true)
  })
})

describe("streamingMarkdownBlocks", () => {
  const lead = "Una introducción sin dependencias. ".repeat(20) + "\n\n"

  it("keeps a stable prefix and exact source across growing, replaced and shorter replies", () => {
    const text = lead.repeat(6) + "Pendiente **"
    const blocks = streamingMarkdownBlocks(text)
    expect(blocks.length).toBeGreaterThan(2)
    expect(blocks.join("")).toBe(text)
    expect(streamingMarkdownBlocks(text + "final**").slice(0, -1)).toEqual(blocks.slice(0, -1))
    const replacement = text.replaceAll("introducción", "actualización")
    expect(streamingMarkdownBlocks(replacement).join("")).toBe(replacement)
    expect(streamingMarkdownBlocks("Fin")).toEqual(["Fin"])
    expect(streamingMarkdownBlocks("")).toEqual([""])
  })

  it.each([
    ["links", "[Guía][x]\n\n" + lead + "[x]: https://ejemplo.test/guia"],
    ["footnotes", "Informe[^1]\n\n" + lead + "[^1]: Nota"],
    ["lists", "- Primero\n\n" + "  Explicación. ".repeat(48) + "\n\n- Segundo"],
    ["ordered", "1. " + "Inicio ".repeat(96) + "\n\n2. Fin"],
    ["setext", "Tema\n====\n\n" + lead + "Tema\n===="],
    ["ATX", "## Tema\n\n" + lead + "## Tema"],
    ["HTML", "<div>\n\n" + lead + "</div>"],
    ["directive", ":::note\n\n" + lead + ":::"],
    ["math", "$$\n\n" + lead + "$$"],
    ["code", "````text\n```\n\n" + lead + "````js\n\n[pendiente"],
  ])("does not partition a context-sensitive suffix (%s)", (_name, suffix) => {
    const blocks = streamingMarkdownBlocks(lead + suffix)
    expect(blocks).toEqual([lead, suffix])
  })

  it("can freeze ordinary paragraphs after a heading while retaining the slug scope if another arrives", () => {
    const report = "## Resumen\n\n" + lead.repeat(4) + "Cierre"
    expect(streamingMarkdownBlocks(report).length).toBeGreaterThan(2)
    const extended = report + "\n\nResumen\n======="
    expect(streamingMarkdownBlocks(extended)).toEqual([extended])
  })

  it("reuses closed code as one block, without mistaking code for headings or links", () => {
    const sample = "~~~md\n" + lead + "# Ejemplo\n\n[link][x]\n\n~~~\n\n"
    expect(streamingMarkdownBlocks(sample + "Después")).toEqual([sample, "Después"])
  })
})
