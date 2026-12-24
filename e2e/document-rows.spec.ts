import { expect, test, type TestInfo } from "@playwright/test"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { join, resolve } from "node:path"
import { verifyWithCalc } from "./helpers/verify-calc"
import { writeFile, mkdir } from "node:fs/promises"
import ExcelJS from "exceljs"
import { download, launch } from "./helpers/document-studio"

const run = promisify(execFile)
test.use({ locale: "es-PE" })

async function verify(buffer: Buffer, info: TestInfo) {
  const home = info.outputPath("sheet-rows")
  const out = join(home, "checked")
  await mkdir(out, { recursive: true })
  const file = join(home, "ventas.xlsx")
  await writeFile(file, buffer)
  const copy = new ExcelJS.Workbook()
  await copy.xlsx.load(Uint8Array.from(buffer).buffer)
  const sales = copy.getWorksheet("Ventas")!
  expect(sales.rowCount).toBe(4)
  expect(sales.getCell("A3").value).toBe("002")
  expect(sales.getCell("A4").value).toBe("=1+2")
  expect(sales.getCell("D4").formula).toBe("B4*C4")
  expect(copy.getWorksheet("Archivo")!.getCell("B2").value).toBe(120)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const env = await verifyWithCalc(info, home, out, [file])
  await test.step("Verify original formulas and cached totals with openpyxl", async () => {
    await run("python3", ["-IB", resolve("scripts/workspace-qa/check-sheet-rows.py"), file, join(out, "ventas.xlsx")],
      { env, timeout: 20_000 })
  })
}

for (const width of [1440, 390, 320]) {
  test("appends editable rows, undoes and reapplies, then fills totals in a local XLSX at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 975 : 844 })
    const { dialog, errors, sent } = await launch(page, true)
    const book = new ExcelJS.Workbook()
    const sales = book.addWorksheet("Ventas")
    sales.addRows([["Código", "Precio", "Cantidad", "Importe"], ["001", 10, 3, 30]])
    sales.autoFilter = "A1:D2"
    const other = book.addWorksheet("Archivo")
    other.addRows([["Zona", "Total"], ["Sur", 100]])
    other.getCell("A2").font = { bold: true }
    const buffer = Buffer.from(await book.xlsx.writeBuffer())
    const original = Buffer.from(buffer)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "ventas.xlsx", buffer, mimeType: "application/octet-stream" })
    const grid = dialog.getByTestId("studio-sheet")
    const cell = (ref: string) => grid.locator('[data-cell="' + ref + '"]')
    await grid.getByTestId("open-rows").click()
    const editor = page.getByTestId("rows-dialog")
    const input = editor.getByTestId("rows-source")
    const apply = editor.getByTestId("rows-apply")
    await expect(input).toBeFocused()
    await input.fill("002,12,2,0\n003,9")
    await expect(editor.getByRole("alert")).toContainText("4 columnas")
    await expect(apply).toBeDisabled()
    await input.fill("002\t12.5\t2\t0\n=1+2\t9\t3\t0")
    const preview = editor.getByTestId("rows-preview")
    await expect(preview).toContainText("A3:D4")
    await expect(preview.locator('[data-kind="number"]')).toHaveCount(6)
    await editor.getByRole("checkbox").check()
    await expect(preview.locator('[data-kind="number"]')).toHaveCount(0)
    await editor.getByRole("checkbox").uncheck()
    await expect(preview.locator('[data-kind="number"]')).toHaveCount(6)
    expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: info.outputPath("rows-preview-" + width + ".png"), animations: "disabled" })
    await apply.click()
    await expect(editor).not.toBeVisible()
    await expect(cell("A3")).toHaveText("002")
    await expect(cell("A4")).toHaveAttribute("data-kind", "cell")
    await expect(cell("A4")).toHaveText("=1+2")
    await expect(cell("A3")).toBeFocused()
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(cell("A3")).toHaveCount(0)
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await cell("C4").click()
    await dialog.getByTestId("studio-revision").fill("4")
    await cell("D3").click()
    await grid.getByTestId("open-formula").click()
    await grid.getByLabel("Fórmula inicial").fill("=B3*C3")
    await grid.getByLabel("Hasta la celda").fill("D4")
    await grid.getByTestId("formula-check").click()
    await grid.getByTestId("formula-apply").click()
    await expect(cell("D4")).toHaveText("=B4*C4")
    await expect(grid.getByTestId("sheet-stats")).toContainText("1 valor numérico")
    await page.screenshot({ path: info.outputPath("rows-sheet-" + width + ".png"), animations: "disabled" })
    await grid.getByLabel("Hoja de cálculo").selectOption("Archivo")
    await cell("B2").click()
    await dialog.getByTestId("studio-revision").fill("120")
    const output = await download(page)
    expect(buffer.equals(original)).toBe(true)
    await picker.setInputFiles(output)
    await expect(cell("D4")).toHaveText("=B4*C4")
    await expect(cell("A3")).toHaveText("002")
    expect(sent("/files/upload")).toEqual([])
    expect(errors).toEqual([])
    await verify(output.buffer, info)
  })
}

test("leaves a protected cell range outside the append operation", async ({ page }) => {
  const { dialog, errors } = await launch(page, true)
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet("Control")
  sheet.addRows([["Lugar", "Total"], ["Sur", 2], ["Reserva", 4]])
  sheet.getRow(3).hidden = true
  const buffer = Buffer.from(await book.xlsx.writeBuffer())
  await dialog.getByTestId("studio-picker").setInputFiles({ name: "control.xlsx", buffer, mimeType: "application/octet-stream" })
  const grid = dialog.getByTestId("studio-sheet")
  await expect(grid.locator('[data-cell="A2"]')).toHaveText("Sur")
  await expect(grid.locator('[data-cell="A3"]')).toHaveCount(0)
  await expect(grid.getByTestId("open-rows")).toHaveCount(0)
  expect(errors).toEqual([])
})
