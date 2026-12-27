import { describe, expect, it, vi } from "vitest"
import { act, fireEvent, render } from "@testing-library/react"
import * as React from "react"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "es" }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/agentes", useSearchParams: () => new URLSearchParams() }))

const parser = vi.hoisted(() => ({ chars: 0 }))
vi.mock("react-markdown", async load => {
  const { default: Markdown } = await load<typeof import("react-markdown")>()
  return {
    default: (props: React.ComponentProps<typeof Markdown>) => {
      parser.chars += props.children?.length || 0
      return <Markdown {...props} />
    },
  }
})
const copyCode = vi.hoisted(() => vi.fn(async (_text: string) => ({ ok: true })))
vi.mock("@/lib/native/clipboard", () => ({ writeText: copyCode }))

import MessageComponent from "@/components/message-component"

const renderMessage = (message: Record<string, unknown>, isStreaming = false, owner?: string) => (
  <MessageComponent
    message={{ id: "m1", role: "ASSISTANT", files: null, ...message }}
    user={owner ? { id: owner } : null}
    onRegenerate={() => {}}
    updateMessageInChat={() => {}}
    isStreaming={isStreaming}
  />
)

describe("MessageComponent markdown rendering", () => {
  it("keeps an interrupted numbered list counting (ol start passes through)", () => {
    const content = "1. Instala:\n\n```bash\nnpm i\n```\n\n2. Ejecuta:\n\n```bash\nnpm run dev\n```\n\n3. Abre el navegador"
    const { container } = render(renderMessage({ content }))
    const lists = Array.from(container.querySelectorAll("ol"))
    expect(lists.map((ol) => ol.getAttribute("start"))).toEqual([null, "2", "3"])
  })

  it("does not wrap fenced code cards in an extra prose <pre>", () => {
    const { container } = render(renderMessage({ content: "Mira:\n\n```js\nconst a = 1\n```\n" }))
    expect(container.querySelector(".chat-code-block")).not.toBeNull()
    expect(container.querySelector("pre .chat-code-block")).toBeNull()
  })

  it("shows the colour of each colour code, and copies as before", () => {
    const content = "| Color | Código |\n|---|---|\n| Azul marino | `#14234B` |\n\nY `npm run dev`, `#123`.\n"
    for (const streaming of [false, true]) {
      const { container, unmount } = render(renderMessage({ content }, streaming))
      const samples = Array.from(container.querySelectorAll<HTMLElement>(".colour-sample"))
      expect(samples.map((sample) => [sample.style.backgroundColor, sample.parentElement?.textContent])).toEqual([["rgb(20, 35, 75)", "#14234B"]])
      unmount()
    }
  })

  it("keeps GFM column alignment on table cells", () => {
    const content = "| Producto | Precio |\n|:--|--:|\n| A | 10 |\n"
    const { container } = render(renderMessage({ content }))
    const cells = Array.from(container.querySelectorAll("td"))
    expect(cells[1]?.style.textAlign).toBe("right")
  })

  it("fits a small table on the phone and says a wide one scrolls", () => {
    const table = (columns: number) => [
      `|${" Título |".repeat(columns)}`, `|${"---|".repeat(columns)}`, `|${" 10 |".repeat(columns)}`, "",
    ].join("\n")
    for (const [columns, scrolls] of [[2, false], [3, false], [4, true]] as const) {
      for (const streaming of [false, true]) {
        const { container, queryByText, unmount } = render(renderMessage({ content: table(columns) }, streaming))
        expect(Boolean(container.querySelector("table")!.style.minWidth), `${columns} columns`).toBe(scrolls)
        expect(Boolean(queryByText("Desliza para ver la tabla completa")), `${columns} columns`).toBe(scrolls)
        unmount()
      }
    }
  })

  it("does not remount already-rendered markdown while the answer streams", () => {
    const { container, rerender } = render(renderMessage({ content: "Primer párrafo.\n\nSegundo" }, true))
    const first = Array.from(container.querySelectorAll("p")).find((p) => p.textContent === "Primer párrafo.")
    expect(first).toBeTruthy()
    rerender(renderMessage({ content: "Primer párrafo.\n\nSegundo párrafo que sigue llegando" }, true))
    const after = Array.from(container.querySelectorAll("p")).find((p) => p.textContent === "Primer párrafo.")
    expect(after).toBe(first)
  })

  it("parses only the growing group and keeps the first paragraph mounted across boundaries", () => {
    const frame = (i: number) => ("Párrafo " + i + " " + "síntesis ".repeat(18)).slice(0, 126) + "\n\n"
    let content = frame(1)
    parser.chars = 0
    let whole = content.length
    const { container, rerender } = render(renderMessage({ content }, true))
    const paragraphs = () => container.querySelectorAll("[data-sgpt-rich-copy-root] p")
    const first = paragraphs()[0]
    for (let i = 2; i <= 16; i++) {
      content += frame(i)
      whole += content.length
      rerender(renderMessage({ content }, true))
      expect(paragraphs()[0]).toBe(first)
      expect(paragraphs()[i - 1]?.textContent).toBe(frame(i).trim())
    }
    // Count input to the real parser, instead of measuring CPU on a busy CI host.
    expect(parser.chars).toBeGreaterThanOrEqual(content.length)
    expect(parser.chars).toBeLessThan(whole / 2)
    const before = container.querySelector("[data-sgpt-rich-copy-root]")?.textContent
    rerender(renderMessage({ content }))
    expect(container.querySelector("[data-sgpt-rich-copy-root]")?.textContent).toBe(before)
  })

  it.each([
    ["a late definition", "Consulta [la fuente][x]. " + "Texto. ".repeat(80) + "\n\n", "[x]: https://ejemplo.test/guia", 'a[href="https://ejemplo.test/guia"]'],
    ["a footnote", "Comentario[^1] " + "Texto. ".repeat(80) + "\n\n", "[^1]: Información adicional", "section[data-footnotes]"],
    ["setext slugs", "Resumen\n=======\n\n" + "Texto. ".repeat(80) + "\n\n", "Resumen\n=======", 'h1 a[href="#resumen-1"]'],
    ["loose lists", "- Primero " + "Texto. ".repeat(80) + "\n\n", "- Segundo", "ul > li:nth-child(2)"],
    ["GFM task lists", "- [x] Hecho " + "Texto. ".repeat(80) + "\n\n", "- [ ] Pendiente", "li:nth-child(2) input[type=checkbox]"],
    ["GFM table", "| Nombre | Total |\n|---|---:|\n| A | 8 |\n\n", "Comentario", "td:nth-child(2)"],
    ["formatted inline link", "Lee [**la guía**](https://ejemplo.test/ayuda)\n\n", "Continuación", "a > strong"],
  ])("resolves %s in the same visible tree during streaming and after completion", (_case, start, end, selector) => {
    const lead = "Párrafo independiente. ".repeat(28) + "\n\n"
    const startText = lead + start
    const content = startText + end
    const { container, rerender } = render(renderMessage({ content: startText }, true))
    const tree = () => Array.from(container.querySelectorAll(
      "[data-sgpt-rich-copy-root] :is(p, h1, ul, li, a[href], sup, section, table, th, td, input)",
    )).map(el => [el.tagName, el.id, el.textContent?.trim(), el.getAttribute("href"), el.getAttribute("style"), el.hasAttribute("checked")])
    rerender(renderMessage({ content }, true))
    expect(container.querySelector(selector)).toBeTruthy()
    const streamed = tree()
    rerender(renderMessage({ content }))
    expect(tree()).toEqual(streamed)
  })

  it("keeps an incomplete nested fence as code and copies the exact final code after Stop", async () => {
    const lead = "Explicación. ".repeat(48) + "\n\n"
    const code = "Primera línea\n```\n\n[argumento pendiente"
    const content = lead + "````text\n" + code
    const { container, rerender } = render(renderMessage({ content }, true))
    expect(container.querySelector("pre")?.textContent).toContain(code)
    rerender(renderMessage({ content, metadata: { stoppedByUser: true } }))
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Copiar código"]')
    expect(button).toBeTruthy()
    await act(async () => { fireEvent.click(button!) })
    expect(copyCode).toHaveBeenCalledExactlyOnceWith(code)
  })

  it("does not keep stale blocks when replacing, navigating to a reused message id or stopping", () => {
    const previous = "Primera lectura. ".repeat(50) + "\n\nFin A"
    const replacement = "Segunda lectura. ".repeat(50) + "\n\nFin B"
    const { container, rerender } = render(renderMessage({ content: previous, chatId: "a" }, true))
    rerender(renderMessage({ content: replacement, chatId: "a" }, true))
    expect(container.textContent).not.toContain("Primera lectura")
    expect(container.textContent).toContain("Fin B")
    const first = container.querySelector("[data-sgpt-rich-copy-root] p")
    rerender(renderMessage({ content: replacement, chatId: "b" }, true))
    const nextChat = container.querySelector("[data-sgpt-rich-copy-root] p")
    expect(nextChat).not.toBe(first)
    rerender(renderMessage({ content: replacement, chatId: "b" }, true, "another-account"))
    expect(container.querySelector("[data-sgpt-rich-copy-root] p")).not.toBe(nextChat)
    rerender(renderMessage({ content: "Texto [pendiente", chatId: "b" }, true))
    expect(container.textContent).not.toContain("Segunda lectura")
    expect(container.textContent).not.toContain("[pendiente")
    rerender(renderMessage({ content: "Texto [pendiente", chatId: "b", metadata: { stoppedByUser: true } }))
    expect(container.textContent).toContain("Texto [pendiente")
  })
})
