import { fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { FootnoteEditor } from "@/components/chat/studio-footnotes"
import { freshReview } from "@/lib/documents/history"
import type { EditableCopy } from "@/lib/documents/model"
import type { ReaderCitations } from "@/lib/documents/reader-report"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

const first = { number: 1, source: 1, passage: 2, offset: 9, end: 13, partial: false,
  text: "«Luna» · Fuente [1] · https://faro.example.org", requested: "https://uno.example.org/" }
const chosen = { ...first, number: 3, source: 2, partial: true, text: "«Luna» · Fuente [2] · https://faro.example.org",
  requested: "https://dos.example.org/" }
const citations: ReaderCitations = { options: [first, chosen], initial: chosen, skipped: 1 }

function setup(english = false) {
  const state = freshReview()
  const save = vi.fn(), close = vi.fn()
  const doc: EditableCopy = { format: "docx", skipped: 0, save: vi.fn(), blocks: [
    { kind: "paragraph", location: "1", text: "Luna y Luna", footnoteTarget: true },
  ] }
  const entry = { doc, base: state, index: 0, note: { start: 7, end: 11, text: "" } }
  const ui = (stale = false) => <NextIntlClientProvider messages={english ? en : es} locale={english ? "en" : "es"} timeZone="UTC">
    <FootnoteEditor doc={doc} state={stale ? freshReview() : state} entry={entry} close={close} save={save}
      locate={vi.fn()} readerCitation={citations} />
  </NextIntlClientProvider>
  const { rerender } = render(ui())
  return {
    doc, state, save, close, stale: () => rerender(ui(true)),
    body: screen.getByTestId("footnote-body"), picker: screen.getByTestId("footnote-citations"),
    use: screen.getByTestId("footnote-use-citation"), submit: screen.getByTestId("footnote-save"),
  }
}

it.each([false, true])("reviews a different citation at the exact repeated anchor before saving (English %s)", english => {
  const { body, picker, use, submit, save, close, state, doc } = setup(english)
  expect(screen.getByTestId("footnote-context").querySelector("mark")).toHaveTextContent("Luna")
  expect(picker).toHaveAccessibleName(english ? "Notebook quotation" : "Cita del cuaderno")
  expect(picker).toHaveValue("3")
  expect(screen.getAllByRole("option")).toHaveLength(2)
  expect(screen.getAllByRole("option")[1]).toHaveTextContent(english ? "Partial" : "Parcial")
  expect(screen.getByText(english ? /was skipped/ : /Se omitió/)).toBeInTheDocument()
  const preview = () => screen.getByTestId("footnote-citation-preview")
  expect(preview()).toHaveTextContent(chosen.requested)
  fireEvent.change(picker, { target: { value: "1" } })
  expect(preview()).toHaveTextContent(first.requested)
  expect(preview()).not.toHaveTextContent(chosen.requested)
  expect(body).toHaveValue("")
  expect(submit).toBeDisabled()
  fireEvent.click(use)
  expect(body).toHaveValue(first.text)
  expect(body).toHaveFocus()
  expect(save).not.toHaveBeenCalled()
  expect(screen.queryByTestId("footnote-citations")).not.toBeInTheDocument()
  fireEvent.click(submit)
  expect(save).toHaveBeenCalledTimes(1)
  expect(save.mock.calls[0][0].design.footnotes.get(0)).toEqual([{ start: 7, end: 11, text: first.text }])
  expect(state.design.footnotes).toBeUndefined()
  expect(close).toHaveBeenCalledTimes(1)
  expect(doc.save).not.toHaveBeenCalled()
})

it("does not overwrite personal text or commit a cancelled quotation", () => {
  const { body, save, close } = setup()
  fireEvent.change(body, { target: { value: "Nota manual sin enviar" } })
  expect(screen.queryByTestId("footnote-use-citation")).not.toBeInTheDocument()
  expect(screen.queryByTestId("footnote-citations")).not.toBeInTheDocument()
  fireEvent.change(body, { target: { value: "" } })
  fireEvent.click(screen.getByTestId("footnote-use-citation"))
  expect(body).toHaveValue(chosen.text)
  fireEvent.click(screen.getByRole("button", { name: es.studio.chartCancel }))
  expect(save).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
})

it("blocks a citation if the selection's document review is no longer current", () => {
  const { stale, save, submit, use } = setup()
  fireEvent.click(use)
  stale()
  expect(screen.getByRole("alert")).toHaveTextContent(es.studio.footnoteStale)
  expect(submit).toBeDisabled()
  fireEvent.click(submit)
  expect(save).not.toHaveBeenCalled()
})
