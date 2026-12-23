import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import ExcelJS from "exceljs"
import DocumentStudio from "@/components/chat/document-studio"
import { SpreadsheetPreview } from "@/components/viewers/spreadsheet-preview"
import * as delivery from "@/lib/documents/studio"
import { editOffice } from "@/lib/documents/office"
import * as xlsx from "@/lib/xlsx-client"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

beforeEach(() => {
  if (typeof File.prototype.arrayBuffer !== "function") {
    // Keep jsdom's File and Blob bytes. Older versions only expose FileReader.
    vi.stubGlobal("File", class extends File {
      arrayBuffer() {
        return new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result as ArrayBuffer)
          reader.onerror = () => reject(reader.error)
          reader.readAsArrayBuffer(this)
        })
      }
    })
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function fixture(independent = false) {
  const book = new ExcelJS.Workbook()
  book.addWorksheet("Ventas").addRow([9, 4])
  const locked = book.addWorksheet("Resumen")
  locked.getCell("A1").value = { formula: independent ? "B1*4" : "Ventas!A1*4", result: 36 }
  locked.getCell("B1").value = 9
  await locked.protect("", {})
  const source = new Uint8Array(await book.xlsx.writeBuffer()).slice().buffer
  const document = await editOffice("xlsx", source)
  return { document, name: "Ventas.xlsx" }
}

async function launch(independent = false) {
  const prepared = await fixture(independent)
  const check = xlsx.xlsxCalculationPending
  const received = vi.fn(async (_file: File) => false)
  const download = vi.spyOn(delivery, "downloadCopy").mockImplementation(() => {})
  const consent = vi.spyOn(window, "confirm").mockReturnValue(true)
  render(<NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
    <DocumentStudio start="edit" prepared={prepared} onAttach={received} onClose={vi.fn()} />
  </NextIntlClientProvider>)
  const dialog = screen.getByTestId("document-studio")
  const description = dialog.getAttribute("aria-describedby")
  const status = dialog.querySelector(".studio-status")
  expect(status).toBeTruthy()
  expect(description).toBeTruthy()
  expect(document.getElementById(description!)).toBe(status)
  expect(dialog).toHaveAccessibleDescription(status!.textContent!.trim())
  fireEvent.change(screen.getByTestId("studio-revision"), { target: { value: "12" } })
  // Await the real write and file check without polling the full Studio DOM.
  const choose = async (action: "attach" | "download") => {
    const checked = new Promise<boolean>((resolve, reject) => {
      vi.spyOn(xlsx, "xlsxCalculationPending").mockImplementationOnce(bytes => {
        const result = check(bytes)
        result.then(resolve, reject)
        return result
      })
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId("studio-" + action))
      expect(await checked).toBe(!independent)
    })
  }
  return { download, received, consent, choose }
}

it("keeps changes after cancel without sending or downloading", async () => {
  const { download, received, choose } = await launch()
  await choose("download")
  expect(await screen.findByRole("dialog", { name: es.studio.calculationTitle })).toHaveAccessibleDescription(es.studio.calculationWarning)
  expect(download).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: es.studio.calculationCancel }))
  expect(screen.getByTestId("studio-revision")).toHaveValue("12")
  expect(download).not.toHaveBeenCalled()
  expect(received).not.toHaveBeenCalled()
})

it("downloads the pending file only after explicit confirmation", async () => {
  const { download, received, choose } = await launch()
  await choose("download")
  fireEvent.click(await screen.findByRole("button", { name: es.studio.calculationDownload }))
  expect(download).toHaveBeenCalledTimes(1)
  const file = download.mock.calls[0][0]
  expect(await xlsx.xlsxCalculationPending(await file.arrayBuffer())).toBe(true)
  expect((await delivery.openDocument(file)).blocks[0].text).toBe("12")
  expect(received).not.toHaveBeenCalled()
})

it("does not attach a pending copy even with workbook consent", async () => {
  const { download, received, consent, choose } = await launch()
  await choose("attach")
  expect(await screen.findByRole("alert")).toHaveTextContent(es.studio.errorRecalculate)
  expect(consent).toHaveBeenCalledWith(expect.stringContaining("2 hojas"))
  expect(received).not.toHaveBeenCalled()
  expect(download).not.toHaveBeenCalled()
  expect(screen.getByTestId("studio-revision")).toHaveValue("12")
})

it("allows a copy with an independent locked formula to be attached after consent", async () => {
  const { download, received, consent, choose } = await launch(true)
  await choose("attach")
  await waitFor(() => expect(received).toHaveBeenCalledTimes(1))
  expect(consent).toHaveBeenCalledWith(expect.stringContaining("2 hojas"))
  expect(download).not.toHaveBeenCalled()
  expect(await xlsx.xlsxCalculationPending(await received.mock.calls[0][0].arrayBuffer())).toBe(false)
})

it.each([["es", es], ["en", en]] as const)("warns in %s and shows a formula instead of old results", async (locale, messages) => {
  const { document } = await fixture()
  const file = delivery.resultFile(await document.save(new Map([[0, "12"]])), "Ventas.xlsx", "xlsx", true)
  const data = await file.arrayBuffer()
  const read = vi.spyOn(xlsx, "readXlsxPreview")
  render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
    <SpreadsheetPreview buffer={data} />
  </NextIntlClientProvider>)
  await act(async () => { await read.mock.results[0].value })
  expect(screen.getByRole("status")).toHaveTextContent(messages.studio.calculationPreview)
  fireEvent.click(screen.getByRole("tab", { name: "Resumen" }))
  expect(screen.getByLabelText("A1: =Ventas!A1*4", { selector: "td" })).toBeInTheDocument()
  expect(screen.queryByText("36")).not.toBeInTheDocument()
})
