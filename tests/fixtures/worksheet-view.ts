import ExcelJS from "exceljs"

export const viewSheet = "D'Angelo & Sur"

export async function worksheetFixture(customize?: (sheet: ExcelJS.Worksheet, book: ExcelJS.Workbook) => void) {
  const book = new ExcelJS.Workbook()
  book.creator = "QA"
  const sheet = book.addWorksheet(viewSheet)
  sheet.addRow(["Grupo", "Zona", "Unidades", "Importe"])
  for (const [i, city] of ["Sur", "Norte", "Centro"].entries()) {
    const n = (i + 1) * 23
    sheet.addRow(["Lote " + (i + 1), city, n, { formula: "C" + (i + 2) + "*2", result: n * 2 }])
  }
  sheet.getCell("A1").font = { bold: true, color: { argb: "FF174EA6" } }
  sheet.getCell("C3").numFmt = "0.00"
  sheet.getCell("C4").dataValidation = { type: "whole", operator: "greaterThanOrEqual", formulae: [0] }
  const summary = book.addWorksheet("Resumen")
  summary.getCell("A1").value = { formula: "'D''Angelo & Sur'!D2", result: 46 }
  customize?.(sheet, book)
  return new Uint8Array(await book.xlsx.writeBuffer()).buffer
}
