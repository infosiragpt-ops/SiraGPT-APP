import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { StudioBibliography } from "@/components/chat/studio-bibliography"
import { FootnoteEditor } from "@/components/chat/studio-footnotes"
import { freshReview, type Review } from "@/lib/documents/history"
import type { EditableCopy } from "@/lib/documents/model"
import { bindReaderCopy } from "@/lib/documents/reader-reference"
import type { ReaderCitations } from "@/lib/documents/reader-report"
import { bibliographyFor, insertReaderNote } from "@/lib/documents/word-bibliography"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

function setup() {
  const reference = { title: "Ríos de la costa", url: "https://rios.example.org/mapa", accessed: "2026-03-01" }
  const choice = { number: 1, source: 1, passage: 2, offset: 9, end: 13, partial: false, reference,
    text: "«Luna» · Fuente [1] · Ríos de la costa · https://rios.example.org/mapa" }
  const citations: ReaderCitations = { options: [choice], initial: choice, skipped: 0 }
  const save = vi.fn<EditableCopy["save"]>()
  const doc: EditableCopy = { format: "docx", skipped: 0, save, blocks: [
    { kind: "paragraph", location: "1", text: "Luna y Luna", footnoteTarget: true, tableAnchor: true },
  ] }
  const note = { start: 7, end: 11, text: "" }
  const state = freshReview()
  bindReaderCopy(doc, citations)
  const change = vi.fn()
  return { doc, state, citations, note, choice, change, save }
}

it.each([true, false])("links only an explicit unchanged citation, even when retyped verbatim (edited %s)", edited => {
  const { doc, state, citations, note, choice, change } = setup()
  render(<NextIntlClientProvider messages={es} locale="es" timeZone="UTC">
    <FootnoteEditor entry={{ doc, base: state, note, index: 0 }} doc={doc} state={state}
      readerCitation={citations} locate={vi.fn()} close={vi.fn()} save={change} />
  </NextIntlClientProvider>)
  fireEvent.click(screen.getByTestId("footnote-use-citation"))
  const body = screen.getByTestId("footnote-body")
  if (edited) {
    fireEvent.change(body, { target: { value: "Otro texto" } })
    fireEvent.change(body, { target: { value: choice.text } })
  }
  fireEvent.click(screen.getByTestId("footnote-save"))
  const result: Review = change.mock.calls[0][0]
  expect(result.design.footnotes?.get(0)).toEqual([{ ...note, text: choice.text }])
  const plan = bibliographyFor(doc, result, citations, 0, "appearance", true)
  if (edited) expect(plan).toBeUndefined()
  else expect(plan?.rows).toEqual(["[1] Ríos de la costa · Consulta en UTC 2026-03-01 · https://rios.example.org/mapa"])
})

it.each(["cancel", "replace", "fail", "apply"])("verifies a copy once before applying and handles %s", async action => {
  const { doc, state, citations, choice, note, save, change } = setup()
  let complete!: (value: Blob) => void
  let fail!: (error: Error) => void
  const wait = new Promise<Blob>((resolve, reject) => { complete = resolve; fail = reject })
  save.mockReturnValueOnce(wait)
  const reviewed = insertReaderNote(state, doc, 0, note, citations, choice)
  const ui = (review: Review) => <NextIntlClientProvider messages={en} locale="en" timeZone="UTC">
    <StudioBibliography doc={doc} index={0} state={review} citations={citations} onChange={change} />
  </NextIntlClientProvider>
  const { rerender } = render(ui(reviewed))
  fireEvent.click(screen.getByRole("button", { name: "Review bibliography · 1" }))
  expect(screen.getByRole("combobox", { name: "Source order" })).toHaveValue("appearance")
  expect(screen.getByRole("listitem")).toHaveTextContent("Accessed in UTC 2026-03-01")
  expect(save).not.toHaveBeenCalled()
  const add = screen.getByRole("button", { name: "Add table" })
  fireEvent.click(add)
  expect(add).toBeDisabled()
  fireEvent.click(add)
  expect(save).toHaveBeenCalledTimes(1)
  expect(change).not.toHaveBeenCalled()
  if (action === "replace") rerender(ui(freshReview()))
  if (action === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  await act(async () => {
    if (action === "fail") fail(new Error("verify"))
    else complete(new Blob(["synthetic"]))
    await wait.catch(() => {})
  })
  if (action === "apply") {
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1))
    const result: Review = change.mock.calls[0][0]
    rerender(ui(result))
    expect(screen.getByTestId("bibliography-existing")).toHaveTextContent("paragraph 1")
    expect(screen.queryByTestId("bibliography-review")).not.toBeInTheDocument()
  } else expect(change).not.toHaveBeenCalled()
  if (action === "fail") expect(screen.getByRole("alert")).toHaveTextContent(en.wordBibliography.failed)
  else expect(screen.queryByTestId("bibliography")).not.toBeInTheDocument()
})
