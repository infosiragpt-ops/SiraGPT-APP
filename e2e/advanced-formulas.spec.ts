import { expect, test, type Locator, type TestInfo } from "@playwright/test"
import { join } from "node:path"
import { verifyWithCalc } from "./helpers/verify-calc"
import { readFile, writeFile, mkdir } from "node:fs/promises"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { launch, download } from "./helpers/document-studio"

const weighted = "=SUMPRODUCT($B$2:$B$4,$C$2:$C$4)/SUM($C$2:$C$4)"
const lookup = '=IFERROR(VLOOKUP(A2,$A$2:$C$4,2,0)+SUMIF($B$2:B2,">=2",$C$2:C2),0)'
const counts = '=COUNTIFS(B$2:B2,">0",C$2:C2,">=2")'
const condition = "=IF(AND(B2>0,C2>=2),ROUND(B2/C2,2),0)"
const match = "=INDEX($B$2:$C$4,MATCH(A2,$A$2:$A$4,0),2)"
const expected = [
  [5.5, 1, 1, 0.5, 2],
  [5.5, 5, 1, 0, 1],
  [5.5, 13, 2, 3, 3],
]

async function apply(grid: Locator, col: string, formula: string) {
  await grid.locator('[data-cell="' + col + '2"]').click()
  await grid.getByTestId("open-formula").click()
  await grid.getByLabel("Fórmula inicial").fill(formula)
  await grid.getByLabel("Hasta la celda").fill(col + "4")
  await grid.getByTestId("formula-check").click()
  await expect(grid.getByRole("status")).toContainText("3 celdas")
  await grid.getByTestId("formula-apply").click()
}

async function recalculate(buffer: Buffer, info: TestInfo) {
  const home = info.outputPath("check")
  const out = join(home, "output")
  await mkdir(out, { recursive: true })
  const name = "ejemplo.xlsx"
  await writeFile(join(home, name), buffer)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  await verifyWithCalc(info, home, out, [join(home, name)])
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(Uint8Array.from(await readFile(join(out, name))).buffer)
  const data = book.worksheets[0]
  const values = expected.map((row, i) => row.map((_, j) => data.getCell(i + 2, j + 4).result))
  expect(values).toEqual(expected)
}

test.use({ locale: "es-PE" })
for (const width of [1440, 390]) {
  test("confirmed formulas from the workbook editor at " + width + " use bounded local references", async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 })
    const { dialog, errors, sent } = await launch(page, true)
    const book = new ExcelJS.Workbook()
    book.addWorksheet("Prueba").addRows([
      ["ID", "Valor", "Peso", "Media", "Acumulado", "Recuento", "Ajustado", "Consulta"],
      [11, 1, 2, 0, 0, 0, 0, 0],
      [12, 4, 1, 0, 0, 0, 0, 0],
      [13, 9, 3, 0, 0, 0, 0, 0],
    ])
    const original = Buffer.from(await book.xlsx.writeBuffer())
    const before = Buffer.from(original)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "ejemplo.xlsx", buffer: original, mimeType: "application/octet-stream" })
    const grid = dialog.getByTestId("studio-sheet")
    const cell = (ref: string) => grid.locator('[data-cell="' + ref + '"]')
    await cell("D2").click()
    await grid.getByTestId("open-formula").click()
    const initial = grid.getByLabel("Fórmula inicial")
    const options = grid.getByTestId("formula-examples")
    await options.selectOption("weighted")
    await expect(grid.locator(".formula-examples code")).toHaveText(weighted)
    await expect(initial).toHaveValue("=")
    await expect(cell("D2")).toHaveText("0")
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await page.screenshot({ path: info.outputPath("formula-examples-" + width + ".png"), animations: "disabled" })
    await grid.getByTestId("formula-use").click()
    await expect(initial).toHaveValue(weighted)
    await grid.getByLabel("Hasta la celda").fill("D4")
    await grid.getByTestId("formula-check").click()
    await expect(grid.getByTestId("formula-apply")).toBeVisible()
    await options.selectOption("lookup")
    await expect(grid.getByTestId("formula-apply")).toHaveCount(0)
    await expect(initial).toHaveValue(weighted)
    await options.selectOption("")
    await grid.getByTestId("formula-check").click()
    await expect(grid.getByRole("status")).toContainText("D4 · " + weighted)
    await page.screenshot({ path: info.outputPath("formula-checked-" + width + ".png"), animations: "disabled" })
    await grid.getByTestId("formula-apply").click()
    await expect(cell("D4")).toHaveText(weighted)
    for (const [i, formula] of [lookup, counts, condition, match].entries()) {
      await apply(grid, "EFGH"[i], formula)
    }

    const output = await download(page)
    const zip = await JSZip.loadAsync(output.buffer, { checkCRC32: true })
    const sheet = await zip.file("xl/worksheets/sheet1.xml")!.async("string")
    expect(sheet.match(/<f>/g)).toHaveLength(15)
    expect(sheet).toContain("MATCH(A4,")
    expect(await zip.file("xl/workbook.xml")!.async("string")).toContain('forceFullCalc="1"')
    expect(original.equals(before)).toBe(true)
    await picker.setInputFiles(output)
    await expect(cell("E4")).toHaveText('=IFERROR(VLOOKUP(A4,$A$2:$C$4,2,0)+SUMIF($B$2:B4,">=2",$C$2:C4),0)')
    await expect(cell("G3")).toHaveText("=IF(AND(B3>0,C3>=2),ROUND(B3/C3,2),0)")
    expect(sent("/files/upload")).toEqual([])
    expect(errors).toEqual([])
    await recalculate(output.buffer, info)
  })
}
