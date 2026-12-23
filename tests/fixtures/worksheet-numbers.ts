import ExcelJS from "exceljs"

export const numberSheetName = "Ventas"

export async function numbersFixture(date1904 = false, customize?: (ws: ExcelJS.Worksheet, book: ExcelJS.Workbook) => void) {
  const book = new ExcelJS.Workbook()
  book.creator = "QA"
  book.properties.date1904 = date1904
  const sheet = book.addWorksheet(numberSheetName)
  sheet.addRows([
    ["Lote", "Fecha", "Tasa", "Costo", "Resultado"],
    ["Norte", 45658, 0.15, 1234.5, { formula: "C2*D2", result: 185.175 }],
    ["Sur", 60, 0.245, 1.005, { formula: "C3*D3", result: 0.246225 }],
    ["Centro", 61, -0.12555, -1200.5, { formula: "C4*D4", result: 150.722775 }],
  ])
  const style = {
    font: { bold: true, color: { argb: "FF183B60" } },
    fill: { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFF0FAFA" } },
    border: { bottom: { style: "thin" as const, color: { argb: "FF174EA6" } } },
    alignment: { horizontal: "right" as const },
  }
  for (const address of ["D2", "D3", "D4"]) sheet.getCell(address).style = style
  sheet.getCell("B4").numFmt = "dd/mm/yyyy"
  sheet.getCell("C4").numFmt = "0.0%"
  sheet.getCell("E2").numFmt = "0.00"
  sheet.views = [{ state: "frozen", ySplit: 1 }]
  sheet.autoFilter = "A1:E4"
  const other = book.addWorksheet("Control")
  other.getCell("A1").value = { formula: "Ventas!E2", result: 185.175 }
  other.getCell("A2").value = 1234.5
  other.getCell("A2").style = style
  customize?.(sheet, book)
  return new Uint8Array(await book.xlsx.writeBuffer()).buffer
}
