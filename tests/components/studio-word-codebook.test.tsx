import React from "react"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeAll, expect, it, vi } from "vitest"
import { Document, Packer, Paragraph } from "docx"
import StudioWordCategories from "@/components/chat/studio-word-categories"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

const group = "ef7b45cc-9790-4147-8a6c-849a9dd8a823"
const child = "ac8a2293-db0b-4879-8c09-588c5cfde50c"
const xml = '<CodeBook xmlns="urn:QDA-XML:codebook:1.0"><Codes>' +
  '<Code name="Derivaciones" guid="' + group + '" isCodable="false">' +
  '<Code name="Tiempo total" guid="' + child + '" isCodable="true" color="#2544AF">' +
  '<Description>Plazo en días</Description></Code></Code></Codes></CodeBook>'
const book = (value = xml) => new File([value], "Equipo.QDC")
let doc: ArrayBuffer

beforeAll(async () => {
  doc = Uint8Array.from(await Packer.toBuffer(new Document({
    sections: [{ children: [new Paragraph("Un día. Un día.")] }],
  }))).buffer
}, 20_000)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function launch(locale = "es") {
  const messages = locale === "es" ? es : en
  const errors = vi.fn(), close = vi.fn(), snapshot = vi.fn(async () => doc)
  const view = render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC" onError={errors}>
    <StudioWordCategories materialize={snapshot} changed={false} onClose={close} />
  </NextIntlClientProvider>)
  const picker = await screen.findByTestId("codes-book", {}, { timeout: 8_000 })
  const choose = (file: File) => fireEvent.change(picker, { target: { files: [file] } })
  return { ...view, choose, errors, close, snapshot, t: messages.codes }
}

it.each(["es", "en"])("previews, cancels, adds and reuses categories without losing a selection in %s", async locale => {
  const { choose, errors, close, snapshot, t } = await launch(locale)
  const field = (id: string) => screen.getByTestId("codes-" + id) as HTMLInputElement
  const trigger = screen.getByRole("button", { name: t.importBook })
  const text = field("text")
  fireEvent.change(field("name"), { target: { value: "Borrador" } })
  expect(trigger).toBeDisabled()
  choose(book())
  expect(screen.queryByTestId("codes-preview")).toBeNull()
  expect(field("name")).toHaveValue("Borrador")
  fireEvent.click(field("create"))
  act(() => {
    text.focus()
    text.setSelectionRange(8, 15)
    fireEvent.select(text)
  })
  fireEvent.change(field("memo"), { target: { value: "Segunda cita" } })
  expect(trigger).toBeDisabled()
  fireEvent.click(field("assign"))
  const existing = field("active").value
  choose(book())
  const dialog = await screen.findByTestId("codes-preview")
  expect(within(dialog).getByRole("heading", { name: t.preview })).toHaveFocus()
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(2)
  expect(field("assign")).toBeDisabled()
  expect(screen.queryByTestId("codes-xlsx")).toBeNull()
  fireEvent.click(field("cancel"))
  expect(field("active").value).toBe(existing)
  expect(trigger).toHaveFocus()
  expect(field("link")).toHaveTextContent("Segunda cita")
  choose(book())
  fireEvent.click(await screen.findByTestId("codes-import"))
  expect(field("active")).toHaveValue(child)
  expect(field("detail")).toHaveTextContent("Derivaciones")
  expect(field("detail")).toHaveTextContent("#2544AF")
  expect(field("detail")).toHaveTextContent("Plazo en días")
  expect(field("assign")).toBeEnabled()
  expect([text.selectionStart, text.selectionEnd]).toEqual([8, 15])
  fireEvent.change(field("active"), { target: { value: group } })
  expect(field("detail")).toHaveTextContent(t.groupHelp)
  expect(field("assign")).toBeDisabled()
  expect(screen.getByRole("button", { name: t.removeCode })).toBeDisabled()
  fireEvent.change(field("active"), { target: { value: child } })
  fireEvent.click(field("assign"))
  expect(screen.getAllByTestId("codes-link")).toHaveLength(2)
  choose(book())
  expect(await screen.findByText(t.unchanged)).toBeVisible()
  expect(screen.queryByTestId("codes-import")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: t.cancelImport }))
  expect(field("active").children).toHaveLength(3)
  expect(field("active")).toHaveValue(child)
  choose(book(xml.replace(child, crypto.randomUUID())))
  expect(await screen.findByRole("alert")).toHaveTextContent(t.errors.conflict)
  expect(screen.getAllByTestId("codes-link")).toHaveLength(2)
  expect(screen.getAllByTestId("codes-link")[0]).toHaveTextContent("Segunda cita")
  expect(field("active")).toHaveValue(child)
  expect(snapshot).toHaveBeenCalledOnce()
  expect(close).not.toHaveBeenCalled()
  expect(errors).not.toHaveBeenCalled()
}, 20_000)

it("prevents a pending read from replacing newer work or reopening a closed analysis", async () => {
  const { choose, t, unmount, close } = await launch()
  const other = new File([xml], "work.qdpx")
  choose(other)
  expect(screen.getByRole("alert")).toHaveTextContent(t.errors.invalidBook)
  const delayed = Promise.withResolvers<ArrayBuffer>()
  const first = book()
  Object.defineProperty(first, "arrayBuffer", { value: () => delayed.promise })
  choose(first)
  expect(screen.getByTestId("codes-name")).toBeDisabled()
  const second = book(xml.replace("Tiempo total", "Otra copia"))
  const read = vi.spyOn(second, "arrayBuffer")
  choose(second)
  expect(read).not.toHaveBeenCalled()
  expect(screen.getByRole("button", { name: t.close })).toBeDisabled()
  unmount()
  await act(async () => delayed.resolve(await book().arrayBuffer()))
  await waitFor(() => expect(screen.queryByTestId("codes-preview")).toBeNull())
  expect(close).not.toHaveBeenCalled()
})
