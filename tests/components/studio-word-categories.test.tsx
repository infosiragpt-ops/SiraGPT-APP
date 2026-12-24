import React from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeAll, expect, it, vi } from "vitest"
import { Document, Packer, Paragraph } from "docx"
import StudioWordCategories from "@/components/chat/studio-word-categories"
import { addCategory, assign, evidence, passage, prepare } from "@/lib/documents/word-categories"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

let source: ArrayBuffer
let workbook: File

beforeAll(async () => {
  const doc = new Document({ sections: [{
    children: [new Paragraph("Entrevista"), new Paragraph("La espera. La espera.")],
  }] })
  source = Uint8Array.from(await Packer.toBuffer(doc)).buffer
  const ref = await prepare(source)
  let analysis = addCategory({ codes: [], links: [] }, "Atención & respeto", "Primera categoría")
  analysis = addCategory(analysis, "Plazos", "")
  for (const start of [0, 11]) {
    for (const { guid } of analysis.codes) {
      analysis = assign(ref, analysis, { ...passage(ref, 2, start, start + 10), guid, memo: "" })
    }
  }
  workbook = new File([await evidence(ref, analysis, "es")], "evidencias.xlsx")
}, 20_000)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each(["es", "en"])("keeps current assignments on declined changes and requires consent to replace them in %s", async locale => {
  const messages = locale === "es" ? es : en
  const t = messages.codes
  const intlError = vi.fn()
  const materialize = vi.fn(async () => source)
  const onClose = vi.fn()
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false)
  render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC" onError={intlError}>
    <StudioWordCategories materialize={materialize} changed onClose={onClose} />
  </NextIntlClientProvider>)

  const paragraph = await screen.findByTestId("codes-paragraph", {}, { timeout: 5_000 })
  expect(materialize).toHaveBeenCalledOnce()
  fireEvent.change(paragraph, { target: { value: "2" } })
  const node = screen.getByTestId("codes-text") as HTMLTextAreaElement
  act(() => {
    node.focus()
    node.setSelectionRange(11, 21)
    fireEvent.select(node)
  })
  expect(screen.getByTestId("codes-range").textContent).toContain("La espera.")
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
  fireEvent.change(screen.getByTestId("codes-name"), { target: { value: "Sesión local" } })
  click(t.add)
  click(t.removeCode)
  expect(confirm).toHaveBeenLastCalledWith(t.confirmCode)
  expect(screen.getByTestId("codes-active").textContent).toBe("Sesión local")
  fireEvent.change(screen.getByTestId("codes-memo"), { target: { value: "Segunda mención" } })
  click(t.assign)
  click(t.remove)
  expect(confirm).toHaveBeenLastCalledWith(t.confirmRemove)
  click(t.close)
  expect(confirm).toHaveBeenLastCalledWith(t.discard)
  expect(onClose).not.toHaveBeenCalled()

  const upload = () => fireEvent.change(screen.getByTestId("codes-file"), { target: { files: [workbook] } })
  upload()
  await waitFor(() => expect(confirm).toHaveBeenLastCalledWith(t.replace), { timeout: 5_000 })
  expect(screen.getByTestId("codes-link").textContent).toContain("Segunda mención")
  expect(screen.getByTestId("codes-active").textContent).toBe("Sesión local")
  confirm.mockReturnValue(true)
  upload()
  await waitFor(() => expect(screen.getAllByTestId("codes-link")).toHaveLength(4), { timeout: 5_000 })
  expect(screen.getByTestId("codes-active").textContent).not.toContain("Sesión local")
  expect(screen.getByTestId("codes-active").textContent).toContain("Atención & respeto")
  expect(screen.getByRole("status").textContent).toBe(t.restored)
  expect(intlError).not.toHaveBeenCalled()
}, 20_000)
