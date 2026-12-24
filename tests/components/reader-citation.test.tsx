import { NextIntlClientProvider } from "next-intl"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, expect, it, vi } from "vitest"
import { ReaderNotes } from "@/components/chat/reader-notes"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { addQuote, captureReading, freshNotebook, storeReading } from "@/lib/chat/reader-notebook"
import { openReadingCitation, type ReadingDraft } from "@/lib/documents/reader-report"
import es from "@/messages/es.json"

vi.mock("@/lib/documents/reader-report", () => ({ openReadingCitation: vi.fn() }))

const source = { url: "https://faro.example.org/noticia", title: "Fuente", domain: "faro.example.org" }
const reading = captureReading(source.url, { ...source, kind: "page", text: "Luz local", truncated: false }, 100)
const quote = { reading, index: 0, from: 0, to: 3, note: "" }
const book = addQuote(storeReading(freshNotebook(), reading), quote)
const local = new File(["fixture"], "local.docx")
const deck = new File(["fixture"], "trayecto.pptx")
const draft = { name: local.name, document: { format: "docx" }, citation: "Luz" } as ReadingDraft
const open = vi.mocked(openReadingCitation)
beforeEach(() => { open.mockReset() })

function panel() {
  const edit = vi.fn()
  const ui = (chat: string) => (
    <NextIntlClientProvider messages={es} locale="es" timeZone="UTC">
      <ReaderNotes key={chat} book={book} selected={[source]} onEdit={edit} onShow={vi.fn()} change={vi.fn()} />
    </NextIntlClientProvider>
  )
  const { container, rerender } = render(ui("original"))
  const pick = () => fireEvent.click(screen.getByTestId("reader-cite-word"))
  const picker = () => container.querySelector<HTMLInputElement>('input[type="file"]')!
  const choose = (file = local) => fireEvent.change(picker(), { target: { files: [file] } })
  const slides = () => fireEvent.click(screen.getByTestId("reader-cite-slides"))
  return { pick, slides, picker: picker(), choose, edit, switchChat: () => rerender(ui("other")) }
}

it.each(["session", "chat"])("discards the open file selector after a %s change", reason => {
  const { edit, pick, choose, switchChat } = panel()
  pick()
  if (reason === "session") invalidateAuthSession()
  else switchChat()
  choose()
  expect(screen.queryByText(es.readerCitation.opening)).not.toBeInTheDocument()
  expect(open).not.toHaveBeenCalled()
  expect(edit).not.toHaveBeenCalled()
})

it("keeps the selected target, clears cancellation and rejects a mismatched file before opening", async () => {
  const { slides, pick, picker, choose, edit } = panel()
  slides()
  expect(picker).toHaveAttribute("accept", ".pptx")
  fireEvent(picker, new Event("cancel"))
  choose(deck)
  expect(open).not.toHaveBeenCalled()
  slides()
  choose()
  expect(screen.getByRole("alert")).toHaveTextContent(es.readerCitation.errorSlides)
  expect(open).not.toHaveBeenCalled()
  pick()
  expect(picker).toHaveAttribute("accept", ".docx")
  choose(deck)
  expect(screen.getByRole("alert")).toHaveTextContent(es.readerCitation.error)
  expect(edit).not.toHaveBeenCalled()
})

it.each(["session", "chat", "none"])("rechecks %s ownership on returning a PPTX citation draft", async reason => {
  let resolve!: (value: ReadingDraft) => void
  const waiting = new Promise<ReadingDraft>(done => { resolve = done })
  open.mockReturnValueOnce(waiting)
  const { slides, choose, edit, switchChat } = panel()
  slides()
  choose(deck)
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(deck, book, [source], quote, true))
  expect(screen.getByTestId("reader-cite-word")).toBeDisabled()
  expect(screen.getByTestId("reader-cite-slides")).toBeDisabled()
  if (reason === "session") invalidateAuthSession()
  if (reason === "chat") switchChat()
  const copy = { ...draft, name: deck.name, document: { format: "pptx" } } as ReadingDraft
  await act(async () => { resolve(copy); await waiting })
  if (reason === "none") expect(edit).toHaveBeenCalledExactlyOnceWith(copy)
  else expect(edit).not.toHaveBeenCalled()
})

it.each(["session", "chat", "none"])("checks %s changes again after the selected DOCX is read", async reason => {
  let resolve!: (value: ReadingDraft) => void
  const waiting = new Promise<ReadingDraft>(done => { resolve = done })
  open.mockReturnValueOnce(waiting)
  const { edit, pick, choose, switchChat } = panel()
  pick()
  choose()
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(local, book, [source], quote, true))
  expect(screen.getByTestId("reader-cite-word")).toBeDisabled()
  if (reason === "session") invalidateAuthSession()
  if (reason === "chat") switchChat()
  await act(async () => { resolve(draft); await waiting })
  if (reason === "none") expect(edit).toHaveBeenCalledExactlyOnceWith(draft)
  else expect(edit).not.toHaveBeenCalled()
  expect(screen.getByTestId("reader-cite-word")).toBeEnabled()
})
