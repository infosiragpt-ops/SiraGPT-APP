import type { SourceLink } from "@/lib/chat/browser-reader"
import type { Notebook } from "@/lib/chat/reader-notebook"
import { MAX_BLOCKS, MAX_CHARS, requireValue } from "./model"
import { type ReadingDraft, readingSheetRows } from "./reader-report"
import { checkSheetText } from "./sheet-rows"
import { openDocument, resultFile } from "./studio"
import { appendLiteralWorksheet } from "./workbook-append"

export type ReadingSheet = Awaited<ReturnType<typeof openReadingSheet>>
export type ReadingSheetRow = ReadingSheet["rows"][number]

/** The user's source and the catalogue remain local. A preview receives
 * just the chosen public fields and a verified tab in an independent copy. */
export async function openReadingSheet(file: File, book: Notebook, selected: readonly SourceLink[], es: boolean) {
  requireValue(/\.xlsx$/i.test(file.name), "unsupported")
  const table = readingSheetRows(book, selected, es, value => {
    requireValue(value.length)
    checkSheetText(value)
  })
  const document = await openDocument(file)
  requireValue(document.format === "xlsx" && document.workbookBytes && document.worksheetCount, "protected")
  const source = document.workbookBytes
  const count = document.worksheetCount
  const { headers, rows } = table
  const width = headers.length
  const room = Math.floor((MAX_BLOCKS - document.blocks.length) / width) - 1
  const length = (cells: readonly string[]) => cells.reduce((count, value) => count + value.length, 0)
  const space = MAX_CHARS - document.blocks.reduce((count, block) => count + block.text.length, 0) - length(headers)
  requireValue(room > 0 && rows.some(row => length(row.fields) <= space), "limit")

  function fits(choice: readonly (typeof rows)[number][]) {
    return choice.length <= room && choice.reduce((count, row) => count + length(row.fields), 0) <= space
  }

  async function preview(choice: readonly (typeof rows)[number][]) {
    const included = rows.filter(row => choice.includes(row))
    requireValue(included.length && included.length === choice.length, "invalidValue")
    requireValue(fits(included), "limit")
    const cells = [headers, ...included.map(row => row.fields)]
    const appended = await appendLiteralWorksheet(source(), table.label, cells)
    const copy = resultFile(appended.blob, file.name, "xlsx", true)
    const reopened = await openDocument(copy)
    const index = document.blocks.length
    requireValue(reopened.format === "xlsx" && reopened.worksheetCount === count + 1 &&
      reopened.blocks.length === index + cells.length * width && cells.every((row, y) => row.every((text, x) => {
        const block = reopened.blocks[index + width * y + x]
        return block?.cell?.sheet === appended.name && block.cell.row === y + 1 && block.cell.col === x + 1 &&
          block.kind === "cell" && block.text === text
      })), "verify")
    const sheet = Object.freeze({ name: appended.name, document: reopened, file: copy, index })
    const draft: ReadingDraft = { name: file.name, document, sheet }
    return { draft, name: sheet.name, rows: included }
  }

  return { ...table, name: file.name, fits, preview }
}
