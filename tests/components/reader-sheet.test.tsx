import { NextIntlClientProvider } from "next-intl"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import DocumentStudio from "@/components/chat/document-studio"
import { ReaderNotes } from "@/components/chat/reader-notes"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { addQuote, captureReading, freshNotebook, storeReading } from "@/lib/chat/reader-notebook"
import type { EditableCopy } from "@/lib/documents/model"
import { checkSheetText } from "@/lib/documents/sheet-rows"
import { openReadingSheet, type ReadingSheet } from "@/lib/documents/reader-sheet"
import { type ReadingDraft, readingSheetRows } from "@/lib/documents/reader-report"
import es from "@/messages/es.json"

const source = { url: "https://faro.example.org/registro", title: "Faro", domain: "faro.example.org" }
const selected = [source]
const reading = captureReading(source.url, { ...source, kind: "page", text: "00042\n=2*3", truncated: true }, 100)
const first = addQuote(storeReading(freshNotebook(), reading), { reading, index: 0, from: 0, to: 5, note: "Privada" })
const book = addQuote(first, { reading, index: 1, from: 0, to: 4, note: "Privada" })
const intl = { messages: es, locale: "es", timeZone: "UTC" }

// Exercise the actual controls and Studio's history separately from the
// binary round trip in document-studio-sheet-citation.test.ts.
vi.mock("@/lib/documents/reader-sheet", () => ({ openReadingSheet: vi.fn() }))
const input = new File(["synthetic"], "origen.xlsx")
const data = readingSheetRows(book, selected, true, checkSheetText)
const original: EditableCopy = {
  format: "xlsx", worksheetCount: 1, skipped: 0, save: vi.fn(),
  blocks: [{ kind: "cell", location: "Datos · A1", text: "Origen", cell: { sheet: "Datos", col: 1, row: 1 } }],
}
const result: EditableCopy = {
  ...original, worksheetCount: 2, blocks: [...original.blocks,
    { kind: "cell", location: "Citas · A1", text: "#", cell: { sheet: "Citas", col: 1, row: 1 } }],
}
const draft: ReadingDraft = { name: input.name, document: original,
  sheet: { document: result, file: new File(["copy"], "copia.xlsx"), name: "Citas", index: 1 } }
const preview = vi.fn<ReadingSheet["preview"]>(async rows => ({ draft, name: "Citas", rows: rows.slice() }))
const table: ReadingSheet = { ...data, name: input.name, fits: () => true, preview }
vi.mocked(openReadingSheet).mockResolvedValue(table)

function panel() {
  const edit = vi.fn<(draft: ReadingDraft) => void>()
  function markup(chat: string) {
    return <NextIntlClientProvider {...intl}>
      <ReaderNotes key={chat} book={book} selected={selected} onEdit={edit} onShow={vi.fn()} change={vi.fn()} />
    </NextIntlClientProvider>
  }
  const { container, rerender } = render(markup("same"))
  const picker = () => container.querySelector<HTMLInputElement>('input[type="file"]')!
  const pick = () => fireEvent.click(screen.getByTestId("reader-cite-sheet"))
  const choose = (input: File) => fireEvent.change(picker(), { target: { files: [input] } })
  return { pick, picker, choose, edit, switchChat: () => rerender(markup("other")) }
}

it("requires a verified preview of exactly the current selection and explicit confirmation", async () => {
  const { pick, picker, choose, edit } = panel()
  expect(screen.getAllByTestId("reader-cite-sheet")).toHaveLength(1)
  pick()
  expect(picker().accept).toBe(".xlsx")
  fireEvent(picker(), new Event("cancel"))
  choose(input)
  expect(screen.queryByTestId("reader-sheet")).toBeNull()
  pick()
  choose(new File(["invalid"], "otro.docx"))
  expect(screen.getByRole("alert")).toHaveTextContent(es.readerCitation.sheetError)
  pick()
  choose(input)
  const check = await screen.findByTestId("reader-sheet-check")
  expect(check).toBeDisabled()
  fireEvent.click(screen.getByLabelText("Incluir la cita 2"))
  fireEvent.click(check)
  const region = await screen.findByTestId("reader-sheet-preview")
  expect(region).toHaveTextContent("=2*3")
  expect(region).not.toHaveTextContent("00042")
  expect(region).not.toHaveTextContent("Privada")
  expect(region.querySelector("a")).toBeNull()
  fireEvent.click(screen.getByLabelText("Incluir la cita 1"))
  expect(screen.queryByTestId("reader-sheet-add")).toBeNull()
  fireEvent.click(screen.getByTestId("reader-sheet-check"))
  const confirm = await screen.findByTestId("reader-sheet-add")
  expect(screen.getByTestId("reader-sheet-preview").querySelectorAll("dl")).toHaveLength(2)
  expect(edit).not.toHaveBeenCalled()
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  expect(edit).toHaveBeenCalledTimes(1)
  expect(edit.mock.calls[0][0].sheet?.name).toBe("Citas")
})

it("never offers an oversized selection or a copy that failed the reopen check", async () => {
  const failure = vi.fn<ReadingSheet["preview"]>(async () => { throw Error("verify") })
  vi.mocked(openReadingSheet).mockResolvedValueOnce({
    ...table, fits: rows => rows.length < 2, preview: failure,
  })
  const { pick, choose, edit } = panel()
  pick()
  choose(input)
  const check = await screen.findByTestId("reader-sheet-check")
  const a = screen.getByLabelText("Incluir la cita 1")
  expect(a).toHaveAccessibleDescription(expect.stringContaining("[0, 5)"))
  fireEvent.click(a)
  fireEvent.click(screen.getByLabelText("Incluir la cita 2"))
  expect(screen.getByRole("alert")).toHaveTextContent(es.readerCitation.sheetLimit)
  expect(check).toBeDisabled()
  expect(failure).not.toHaveBeenCalled()
  fireEvent.click(a)
  fireEvent.click(check)
  expect(await screen.findByRole("alert")).toHaveTextContent(es.readerCitation.sheetError)
  expect(screen.queryByTestId("reader-sheet-add")).toBeNull()
  expect(edit).not.toHaveBeenCalled()
})

it.each(["session", "chat", "back"])("cancels a pending XLSX after %s changes", async reason => {
  let finish!: (value: Awaited<ReturnType<ReadingSheet["preview"]>>) => void
  const waiting = new Promise<Awaited<ReturnType<ReadingSheet["preview"]>>>(done => { finish = done })
  preview.mockReturnValueOnce(waiting)
  const { pick, choose, edit, switchChat } = panel()
  pick()
  choose(input)
  const check = await screen.findByTestId("reader-sheet-check")
  fireEvent.click(screen.getByLabelText("Incluir la cita 1"))
  fireEvent.click(check)
  if (reason === "session") invalidateAuthSession()
  else if (reason === "chat") switchChat()
  else fireEvent.click(screen.getByText(es.readerExcerpts.back))
  await act(async () => { finish({ draft, name: "Citas", rows: [table.rows[0]] }); await waiting })
  await waitFor(() => expect(screen.queryByTestId("reader-sheet-check")).not.toBeInTheDocument())
  expect(screen.queryByTestId("reader-sheet-add")).not.toBeInTheDocument()
  expect(edit).not.toHaveBeenCalled()
})

it("undoes the native tab separately from cell edits, restores focus on redo and requires consent to attach", async () => {
  const attach = vi.fn(async () => false)
  const consent = vi.spyOn(window, "confirm").mockReturnValue(false)
  try {
    render(<NextIntlClientProvider {...intl}>
      <DocumentStudio start="edit" onAttach={attach} onClose={vi.fn()} prepared={draft} />
    </NextIntlClientProvider>)
    const button = (name: string) => screen.getByTitle(name)
    const value = () => screen.getByTestId("studio-revision")
    const undo = () => fireEvent.click(button("Deshacer"))
    const redo = () => fireEvent.click(button("Rehacer"))
    expect(value()).toHaveValue("#")
    expect(screen.getByLabelText("Hoja de cálculo")).toHaveValue("Citas")
    fireEvent.change(value(), { target: { value: "Nº" } })
    expect(value()).toHaveValue("Nº")
    undo()
    expect(value()).toHaveValue("#")
    undo()
    expect(value()).toHaveValue("Origen")
    expect(screen.getByTestId("studio-download")).toBeDisabled()
    redo()
    expect(value()).toHaveValue("#")
    expect(screen.getByTestId("studio-download")).toBeEnabled()
    redo()
    expect(value()).toHaveValue("Nº")
    await act(async () => { fireEvent.click(screen.getByTestId("studio-attach")) })
    expect(consent).toHaveBeenCalledWith(expect.stringContaining("2 hojas"))
    expect(attach).not.toHaveBeenCalled()
  } finally {
    consent.mockRestore()
  }
})
