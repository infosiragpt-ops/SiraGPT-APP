import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { FootnoteIndex, FootnoteRows } from "@/components/chat/studio-footnotes"
import { freshReview } from "@/lib/documents/history"
import type { EditableCopy } from "@/lib/documents/model"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

const text = "Inicio. Río Claro y Río Claro al sur."
const list = [8, 20].map(start => ({ start, end: start + 9, text: "Fuente oficial" }))
const doc: EditableCopy = { format: "docx", skipped: 0, save: vi.fn(), blocks: [
  { kind: "paragraph", location: "7", text, footnoteTarget: true, originalFootnotes: list },
] }

it.each([false, true])("distinguishes identical anchors and notes on jump, edit and search (English %s)", async english => {
  const locate = vi.fn(), edit = vi.fn(), jump = vi.fn()
  const one = english ? /Note 1 of 2/ : /Nota 1 de 2/
  const two = english ? /Note 2 of 2/ : /Nota 2 de 2/
  render(<NextIntlClientProvider messages={english ? en : es} locale={english ? "en" : "es"} timeZone="UTC">
    <FootnoteRows text={text} list={list} onSelect={locate} onEdit={edit} />
    <FootnoteIndex doc={doc} state={freshReview()} locate={jump} />
  </NextIntlClientProvider>)
  const rows = screen.getAllByTestId("footnote-locate")
  expect(rows[0]).toHaveAccessibleName(one)
  expect(rows[0]).toHaveAccessibleDescription(/Inicio\.\s*‹Río Claro›\s*y Río Claro al sur/)
  expect(rows[1]).toHaveAccessibleName(two)
  const change = screen.getAllByTestId("footnote-change")[1]
  expect(change).toHaveAccessibleName(two)
  expect(change).toHaveAccessibleDescription(/Inicio\. Río Claro y\s*‹Río Claro›\s*al sur/)
  fireEvent.click(rows[0])
  fireEvent.click(change)
  expect(locate).toHaveBeenCalledWith(list[0])
  expect(edit).toHaveBeenCalledWith(list[1])
  fireEvent.click(screen.getByTestId("open-footnotes"))
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "OFICIAL" } })
  const options = screen.getAllByRole("button", { name: /Fuente oficial/ })
  expect(options).toHaveLength(2)
  expect(options[0]).toHaveAccessibleName(one)
  expect(options[1]).toHaveAccessibleName(two)
  expect(options[1]).toHaveAccessibleName(/Río Claro y\s*‹Río Claro›/)
  fireEvent.click(options[1])
  await waitFor(() => expect(jump).toHaveBeenCalledWith(0, list[1]))
})

it("keeps the original ordinal after filtering and uses the current text without splitting emoji", () => {
  const state = freshReview()
  const prefix = "🌱" + "a".repeat(27)
  const note = { start: prefix.length, end: prefix.length + 3, text: "Nueva" }
  const other = { start: 0, end: 2, text: "Otra" }
  state.design = { ...state.design, footnotes: new Map([[0, [other, note]]]) }
  state.value = new Map([[0, prefix + "Sur" + "b".repeat(27) + "🌱"]])
  render(<NextIntlClientProvider messages={es} locale="es" timeZone="UTC">
    <FootnoteIndex doc={doc} state={state} locate={vi.fn()} />
  </NextIntlClientProvider>)
  fireEvent.click(screen.getByTestId("open-footnotes"))
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Nueva" } })
  const target = screen.getByRole("button", { name: /Nota 2 de 2/ })
  expect(target).toHaveTextContent("…" + "a".repeat(27) + "‹Sur›" + "b".repeat(27) + "…")
  expect(target.textContent).not.toMatch(/[\ud800-\udfff]/)
})
