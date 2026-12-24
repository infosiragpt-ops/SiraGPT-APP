import { useState } from "react"
import { fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { StudioSpeaker } from "@/components/chat/studio-speaker"
import { freshReview, revision } from "@/lib/documents/history"
import type { ReaderCitations } from "@/lib/documents/reader-report"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

const first = { number: 1, source: 1, passage: 3, offset: 5, end: 9, partial: false,
  text: "«Nube» · Fuente [1] · https://faro.example.org/", requested: "https://uno.example.org/" }
const chosen = { ...first, number: 2, source: 2, partial: true, text: "«Nube» · Fuente [2] · https://faro.example.org/",
  requested: "https://dos.example.org/" }
const citations: ReaderCitations = { options: [first, chosen], initial: chosen, skipped: 0 }

function renderNotes(original: string, english = false) {
  const error = vi.fn()
  const notes = new Map([[0, "Otra diapositiva"], [4, original]])
  function Host() {
    const [review, onChange] = useState(freshReview)
    return <NextIntlClientProvider locale={english ? "en" : "es"} messages={english ? en : es} timeZone="UTC">
      <StudioSpeaker notes={notes} review={review} index={4} onChange={onChange} onError={error}
        notebook={{ page: 3, citations }} />
      <button type="button" onClick={() => onChange(revision(review, "undo"))} disabled={!review.undo.length}>Undo</button>
    </NextIntlClientProvider>
  }
  render(<Host />)
  const toggle = screen.getByTestId("speaker-toggle")
  expect(screen.queryByTestId("speaker-use-citation")).not.toBeInTheDocument()
  fireEvent.click(toggle)
  return { toggle, notes, error, text: screen.getByTestId("speaker-text"), select: screen.getByTestId("speaker-citations"),
    append: screen.getByTestId("speaker-use-citation"), undo: screen.getByText("Undo") }
}

it.each([false, true])("appends the reviewed reference once, preserving manual edits (English %s)", english => {
  const { notes, error, text, select, append, undo } = renderNotes("Notas iniciales", english)
  expect(select).toHaveValue("2")
  expect(append).toHaveAccessibleName(english ? "Add citation to slide 3" : "Añadir cita a la diapositiva 3")
  expect(screen.getByTestId("speaker-citation-preview")).toHaveTextContent(chosen.requested)
  expect(text).toHaveValue("Notas iniciales")
  expect(undo).toBeDisabled()
  fireEvent.change(text, { target: { value: "Revisión\nmanual" } })
  fireEvent.change(select, { target: { value: "1" } })
  expect(text).toHaveValue("Revisión\nmanual")
  fireEvent.click(append)
  expect(text).toHaveValue("Revisión\nmanual\n" + first.text)
  expect(append).toBeDisabled()
  expect(screen.getByRole("status")).toHaveTextContent(english ? en.readerCitation.alreadyInSlide : es.readerCitation.alreadyInSlide)
  fireEvent.click(append)
  fireEvent.click(undo)
  expect(text).toHaveValue("Revisión\nmanual")
  expect(append).toBeEnabled()
  expect([...notes.values()]).toEqual(["Otra diapositiva", "Notas iniciales"])
  expect(error).not.toHaveBeenCalled()
})

it("does not insert anything on closing the preview or truncate a full slide", () => {
  const original = "a".repeat(11_999)
  const { text, toggle, select, append, undo } = renderNotes(original)
  fireEvent.change(select, { target: { value: "1" } })
  expect(append).toBeDisabled()
  expect(screen.getByRole("status")).toHaveTextContent(es.readerCitation.slideFull)
  expect(text).toHaveValue(original)
  fireEvent.click(toggle)
  expect(screen.queryByTestId("speaker-text")).not.toBeInTheDocument()
  expect(undo).toBeDisabled()
})
