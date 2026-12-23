import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import DocumentStudio from "@/components/chat/document-studio"
import * as files from "@/lib/documents/studio"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const id = screen.getByTestId
const click = (name: string) => fireEvent.click(id(name))
const fill = (name: string, value: string) => fireEvent.change(id(name), { target: { value } })

function editor(start: "edit" | "new", locale: string) {
  const messages = locale === "es" ? es : en
  const errors = vi.fn(), attach = vi.fn(), close = vi.fn()
  const download = vi.spyOn(files, "downloadCopy").mockImplementation(() => undefined)
  render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC" onError={errors}>
    <DocumentStudio start={start} onAttach={attach} onClose={close} />
  </NextIntlClientProvider>)
  const receive = async () => {
    await waitFor(() => expect(download).toHaveBeenCalledOnce(), { timeout: 5_000 })
    const file = download.mock.calls[0][0]
    expect(file.name).toMatch(/\.json$/i)
    expect(file.type).toBe("application/json")
    expect(attach).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    return file.text()
  }
  return { receive, download, t: messages.studio }
}

it.each(["es", "en"])("creates from a text template and revises a single value before the local download in %s", async lang => {
  const { t, receive } = editor("new", lang)
  fireEvent.click(screen.getByRole("button", { name: t.tplAtlas }))
  expect(id("studio-format")).toHaveValue("json")
  expect(id("atlas-toggle")).toBeChecked()
  expect(screen.queryByTestId("studio-attach")).toBeNull()
  expect((id("studio-source") as HTMLTextAreaElement).value).toMatch(/^# /)
  click("studio-refine")
  await screen.findByTestId("atlas-context", {}, { timeout: 8_000 })
  fireEvent.click(screen.getByText("18"))
  expect(id("studio-revision")).toHaveValue("18")
  fill("studio-revision", "019")
  click("studio-download")
  const content = JSON.parse(await receive())
  expect(content.content[3].content[1].content[1].content[0].content[0].text).toBe("019")
}, 20_000)

it("keeps the JSON source option independent of the Atlassian mode", async () => {
  const { receive } = editor("new", "en")
  fill("studio-format", "json")
  expect(id("atlas-toggle")).not.toBeChecked()
  fill("studio-source", '{"quantity":123}')
  click("atlas-toggle")
  expect(screen.queryByTestId("studio-attach")).toBeNull()
  fill("studio-format", "txt")
  fill("studio-format", "json")
  expect(id("atlas-toggle")).not.toBeChecked()
  expect(id("studio-attach")).toBeEnabled()
  click("studio-download")
  expect(await receive()).toBe('{"quantity":123}')
}, 20_000)

it.each(["es", "en"])("renders inert context, never exposes mention identifiers, and checks the saved passage in %s", async lang => {
  const { t, receive, download } = editor("edit", lang)
  const body = { type: "doc", version: 1, content: [{ type: "paragraph", content: [
    { type: "text", text: "Pendiente" },
    { type: "mention", attrs: { id: "synthetic-identity", text: "Nombre privado" } },
    { type: "text", text: "Pendiente", marks: [
      { type: "link", attrs: { href: "https://example.invalid/ficticio" } }, { type: "em" },
    ] },
  ] }] }
  const input = JSON.stringify({ fields: { description: body } })
  const source = new File([input], "Incidencia.json", { type: "application/json" })
  fireEvent.change(id("studio-picker"), { target: { files: [source] } })
  const context = await screen.findByTestId("atlas-context", {}, { timeout: 8_000 })
  expect(context).toHaveTextContent(t.atlasSection.description)
  expect(context).toHaveTextContent(t.atlasMention)
  expect(context.innerHTML).not.toMatch(/example\.invalid|synthetic-identity|Nombre privado/)
  expect(context.querySelector("a")).toBeNull()
  expect(screen.queryByTestId("studio-attach")).toBeNull()
  click("atlas-part-1")
  expect(id("atlas-part-1")).toHaveAttribute("aria-current", "true")
  expect(context).toHaveTextContent(t.atlasMark.link)
  expect(context).toHaveTextContent(t.atlasMark.em)
  fill("studio-revision", "Dos\nlíneas")
  click("studio-download")
  await screen.findByText(t.errorAdfText)
  expect(download).not.toHaveBeenCalled()
  fill("studio-revision", "Confirmado")
  click("studio-download")
  const next = await receive()
  const start = input.lastIndexOf("Pendiente")
  expect(next).toBe(input.slice(0, start) + "Confirmado" + input.slice(start + "Pendiente".length))
  expect(await source.text()).toBe(input)
}, 20_000)

it("exports plain table values as a local ADF table in JSON", async () => {
  const { receive } = editor("new", "en")
  fill("studio-format", "csv")
  fill("studio-source", "Location,Code\nSouth,00123")
  click("transfer-open")
  fill("transfer-target", "atlas")
  expect(id("transfer-download")).toHaveTextContent(".json")
  click("transfer-download")
  const output = JSON.parse(await receive())
  expect(output.content[0].type).toBe("table")
  expect(output.content[0].content[1].content[1].content[0].content[0].text).toBe("00123")
}, 20_000)
