import * as React from "react"
import { act, cleanup, render, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import ReactMarkdown from "react-markdown"
import Message from "@/components/message-component"
import ChatMarkdown, { markdownRehypePlugins, markdownRemarkPlugins } from "@/components/markdown/chat-markdown"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "es" }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/agentes", useSearchParams: () => new URLSearchParams() }))
const math = vi.hoisted(() => ({ requested: vi.fn(), gate: Promise.withResolvers<void>(), pause: false }))
vi.mock("rehype-katex", async load => {
  math.requested()
  if (math.pause) await math.gate.promise
  return load()
})
const importsAtStartup = math.requested.mock.calls.length
afterEach(cleanup)

it("renders ordinary chat rows, GFM and activity synchronously without loading math", async () => {
  expect(importsAtStartup).toBe(0)
  const before = math.requested.mock.calls.length
  const content = [
    "Saldo $10 y [fuente](https://example.org/doc).",
    "| Producto | Precio |\n|:--|--:|\n| A | 10 |",
    "```js\nconst math = '$x$'\n```",
    '<button type="button" class="agentic-search-status" data-search-activity-id="msg-1">Buscando</button>',
  ].join("\n\n")
  const row = (streaming: boolean) => <Message message={{ id: "m1", role: "ASSISTANT", content, files: null }}
    user={null} onRegenerate={vi.fn()} updateMessageInChat={vi.fn()} isStreaming={streaming} />
  const { container, rerender } = render(row(true))
  const article = container.querySelector('[data-message-id="m1"]')
  expect(article).toHaveTextContent("Saldo $10")
  expect(article?.querySelector("a[href]")).toHaveAttribute("href", "https://example.org/doc")
  expect(article?.querySelector("td:last-child")).toHaveStyle({ textAlign: "right" })
  expect(article?.querySelector("pre code")).toHaveTextContent("math")
  rerender(row(false))
  expect(container.querySelector("article")).toBe(article)
  expect(article?.querySelector(".chat-code-block")).toHaveTextContent("math")
  expect(article?.querySelector('[data-search-activity-id="msg-1"]')).toHaveTextContent("Buscando")
  await act(async () => {})
  expect(math.requested.mock.calls).toHaveLength(before)
})

it("shows safe TeX, retains the message and unrelated nodes, then matches the synchronous pipeline", async () => {
  math.pause = true
  const content = [
    "Resumen con [fuente](https://example.org/doc).",
    "En línea $x^2$.",
    "$$\ny^2\n$$",
    "```math\nz+1\n```",
    '<code class="language-math"><a href="https://example.org/extra">w+1</a></code>',
    '<script>contenido no visible</script>',
  ].join("\n\n")
  const rendered = render(<ChatMarkdown remarkPlugins={markdownRemarkPlugins} rehypePlugins={markdownRehypePlugins}>
    {content}
  </ChatMarkdown>)
  const lead = "Texto ya visible. ".repeat(43) + "\n\n"
  const row = (text: string, chatId = "a") =>
    <Message message={{ id: "m1", role: "ASSISTANT", content: text, chatId, files: null }}
      user={null} onRegenerate={vi.fn()} updateMessageInChat={vi.fn()} isStreaming />
  const stable = render(row(lead + "$a_1$"))
  const changed = render(row("$b_2$"))
  const article = stable.container.querySelector('[data-message-id="m1"]')
  const paragraph = article?.querySelector("p")
  const link = rendered.container.querySelector("a")
  try {
    expect(paragraph).toHaveTextContent("Texto ya visible")
    expect(article).toHaveTextContent("a_1")
    expect(rendered.container).toHaveTextContent("x^2")
    expect(rendered.container).toHaveTextContent("z+1")
    expect(rendered.container.querySelector("script, .katex, a[href$='/extra']")).toBeNull()
    expect(rendered.container).not.toHaveTextContent("contenido no visible")
    await waitFor(() => expect(math.requested).toHaveBeenCalledOnce())
    stable.rerender(row(lead + "$c_3$"))
    changed.rerender(row("Nueva conversación", "b"))
  } finally {
    await act(async () => { math.gate.resolve() })
  }
  await waitFor(() => expect(rendered.container.querySelectorAll(".katex")).toHaveLength(4))
  await waitFor(() => expect(stable.container.querySelector("annotation")).toHaveTextContent("c_3"))
  expect(math.requested).toHaveBeenCalledOnce()
  const canonical = await import("@/lib/markdown-sanitize")
  const expected = render(<ReactMarkdown remarkPlugins={canonical.markdownRemarkPlugins}
    rehypePlugins={canonical.markdownRehypePlugins}>{content}</ReactMarkdown>)
  expect(rendered.container.innerHTML).toEqual(expected.container.innerHTML)
  expect(rendered.container.querySelector("a")).toBe(link)
  expect(stable.container.querySelector("article")).toBe(article)
  expect(stable.container.querySelector("p")).toBe(paragraph)
  expect(changed.container).toHaveTextContent("Nueva conversación")
  expect(changed.container.querySelector(".katex")).toBeNull()
  expect(math.requested).toHaveBeenCalledOnce()
})

it("keeps the formula readable on chunk failure and allows a later formula to retry", async () => {
  vi.resetModules()
  const missing = vi.fn(async () => { throw new Error("offline") })
  vi.doMock("rehype-katex", missing)
  const { default: ChatMarkdown, markdownRemarkPlugins, markdownRehypePlugins } = await import("@/components/markdown/chat-markdown")
  const row = (id: string) => <ChatMarkdown key={id} remarkPlugins={markdownRemarkPlugins}
    rehypePlugins={markdownRehypePlugins}>{"Estudio $x+1$."}</ChatMarkdown>
  const { container, rerender } = render(row("a"))
  await waitFor(() => expect(missing).toHaveBeenCalledOnce())
  expect(container).toHaveTextContent("Estudio x+1.")
  expect(container.querySelector(".katex")).toBeNull()
  rerender(row("a"))
  expect(missing).toHaveBeenCalledOnce()
  vi.doUnmock("rehype-katex")
  rerender(row("b"))
  await waitFor(() => expect(container.querySelector(".katex")).toBeTruthy())
})
