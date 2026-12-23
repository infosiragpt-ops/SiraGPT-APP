import { cellValue } from "./formula"
import { validateFormulaChanges } from "./formula-range"
import { DocumentProblem, MAX_BLOCKS, MAX_CHARS, checkText, requireValue, type TextBlock } from "./model"
import { parseRows } from "./structured-text"

export type SheetDraft = Readonly<{ name: string; text: string; math: boolean }>
export const MAX_SHEETS = 32

export function singleDraft(text: string, name = "Data", math = false): SheetDraft {
  return { name, text, math }
}

export function nextSheetName(sheets: readonly SheetDraft[], label: string) {
  const existing = new Set(sheets.map(s => s.name.trim().normalize("NFKC").toUpperCase()))
  for (let i = sheets.length + 1; ; i++) {
    const name = label + " " + i
    if (!existing.has(name.normalize("NFKC").toUpperCase())) return name
  }
}

// Validate the entire workbook before creating any ZIP parts. Excel's sheet
// identity is case-insensitive. Never let the writer truncate/rename a tab.
export function checkSheetNames(sheets: readonly SheetDraft[]) {
  requireValue(sheets.length && sheets.length <= MAX_SHEETS, "limit")
  const names = new Set<string>()
  for (const sheet of sheets) {
    const name = sheet.name
    const key = name.normalize("NFKC").toUpperCase()
    requireValue(name === name.trim() && name.length > 0 && name.length <= 31 &&
      !/^'|'$|[\u0000-\u001F\u007F:\\/?*\[\]\u202a-\u202e\u2066-\u2069]|[\uD800-\uDFFF]/u.test(name) &&
      key !== "HISTORY", "sheetTitle")
    requireValue(!names.has(key), "sheetDuplicate")
    names.add(key)
  }
}

export function workbookData(drafts: readonly SheetDraft[]) {
  checkSheetNames(drafts)
  let characters = 0
  const blocks: TextBlock[] = []
  const formulas = new Map<number, string>()
  const result = drafts.map(({ name, text, math }) => {
    checkText(text)
    requireValue(text.trim(), "emptySheet")
    requireValue((characters += text.length) <= MAX_CHARS, "limit")
    const rows = parseRows(text).map((row, y) => row.map((raw, x) => {
      requireValue(blocks.length < MAX_BLOCKS, "limit")
      const value = cellValue(raw, math)
      const kind = typeof value === "object" ? "formula" : typeof value === "number" ? "number" : "cell"
      if (kind === "formula") formulas.set(blocks.length, raw)
      blocks.push({ kind, location: name, text: raw, cell: { sheet: name, row: y + 1, col: x + 1 } })
      return value
    }))
    return { name, rows }
  })
  // The same bounds, missing-cell rules and cycle checks as manual edits.
  validateFormulaChanges(blocks, formulas, new Set())
  return result
}

export async function createWorkbook(drafts: readonly SheetDraft[]) {
  const data = workbookData(drafts)
  const { createXlsxSheets } = await import("@/lib/xlsx-client")
  try {
    return await createXlsxSheets(data, { filterHeader: true })
  } catch (error) {
    if (error instanceof DocumentProblem) throw error
    throw new DocumentProblem("invalidTable")
  }
}
