import { expect, test, type Locator, type Page } from "@playwright/test"
import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import ExcelJS from "exceljs"
import { statisticalSav } from "../lib/documents/statistical-sav"
import { launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 105_000 })

async function capture(page: Page, button: Locator, filename: string) {
  const downloaded = page.waitForEvent("download", { timeout: 20_000 })
  await button.click()
  const file = await downloaded
  expect(file.suggestedFilename()).toEqual(filename)
  expect(await file.failure()).toBeNull()
  return file.path()
}

for (const width of [1366, 320]) {
  test("native SAV dates give signed, pairwise calendar intervals at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 900 })
    const { dialog, editor, errors, uploads, sent } = await launch(page, true)
    const rows = [
      ["Inicio", "Fin", "Nota privada"],
      ["2024-02-28", "2024-03-01", "Omitir esta columna"],
      ["2024-03-01", "", "Omitir esta columna"],
      ["2024-02-29", "2024-02-29", ""],
      ["", "2024-02-29", ""],
    ]
    const file = statisticalSav(rows, undefined, new Set([0, 1]))
    const bytes = Buffer.from(await file.arrayBuffer())
    const source = info.outputPath("Periodos.sav")
    await writeFile(source, bytes)
    await dialog.getByTestId("studio-picker").setInputFiles(source)
    const sheet = dialog.getByTestId("studio-sheet")
    await sheet.locator('[data-cell="B3"]').click()
    await expect(dialog.getByTestId("sav-field")).toContainText("Fecha SDATE10")
    const edit = dialog.getByTestId("studio-revision")
    await edit.fill("2024-02-29")
    await edit.blur()
    await expect(sheet.locator('[data-cell="B3"]')).toHaveText("2024-02-29")
    await dialog.getByTestId("sav-analyze").click()
    const panel = page.getByTestId("sav-study")
    const results = panel.getByTestId("study-results")
    await expect(results).toContainText("Período observado")
    await expect(results).toContainText("2024-03-01")
    await panel.getByTestId("study-mode").selectOption("two")
    await expect(results).toContainText("Diferencias en días")
    await expect(results).toContainText("3 incluidos")
    await expect(results.locator("tbody tr").last().locator("td").last()).toHaveText("2")
    // Chromium exposes disabled on the option, even though its enclosing
    // select remains interactive. End must skip the unpaired text column.
    const second = panel.getByTestId("study-second")
    await expect(second).toBeEnabled()
    await expect(second.locator('option[value="2"]')).toHaveJSProperty("disabled", true)
    await expect(second.locator('option[value="1"]')).toHaveJSProperty("disabled", false)
    await second.press("End")
    await expect(second).toHaveValue("1")
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("intervalos-" + width + ".png"), animations: "disabled" })
    const path = await capture(page, panel.getByTestId("study-workbook"), "Periodos-v1-v2.xlsx")
    const book = new ExcelJS.Workbook()
    await book.xlsx.readFile(path)
    const cases = book.getWorksheet("Casos")!
    expect(cases.columnCount).toBe(5)
    expect([2, 3, 4, 5].map(i => cases.getCell("E" + i).value)).toEqual([2, -1, 0, null])
    expect(cases.getCell("D3").text).toBe("2024-02-29")
    expect(JSON.stringify(book.worksheets.map(s => s.getSheetValues()))).not.toContain("Omitir esta columna")
    await writeFile(info.outputPath("Intervalos.xlsx"), await readFile(path))
    await panel.getByTestId("study-first").selectOption("1")
    await expect(panel.getByTestId("study-second")).toHaveValue("0")
    await expect(results.locator("tbody tr").last().locator("td").last()).toHaveText("1")
    expect(await readFile(source)).toEqual(bytes)
    await expect(editor).toHaveValue("Borrador del chat")
    expect(errors).toEqual([])
    expect(uploads).toEqual([])
    expect(sent("/files/upload")).toEqual([])
  })
}

for (const width of [1366, 320]) {
  test("analyze current SAV values without recoding the source dictionary at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 900 })
    const { dialog, editor, errors, uploads, sent, calls } = await launch(page, true)
    const downloads: string[] = []
    page.on("download", item => downloads.push(item.suggestedFilename()))
    const file = statisticalSav([
      ["Sede", "Importe", "Clave", "Reserva", "Doble"],
      ["Lima", "4.12", "001", "", "8.24"],
      ["Sur", "8.24", "1", "", "16.48"],
      ["Sur", "", "001", "", ""],
      ["", "2.10", "=1+1", "", "4.20"],
    ])
    const original = Buffer.from(await file.arrayBuffer())
    const source = info.outputPath("Muestra.sav")
    await writeFile(source, original)
    await dialog.getByTestId("studio-picker").setInputFiles(source)
    const cell = (address: string) => dialog.getByTestId("studio-sheet").locator('[data-cell="' + address + '"]')
    await expect(cell("A2")).toHaveText("Lima")
    await expect(dialog.getByTestId("transfer-open")).toHaveCount(0)
    await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
    const open = dialog.getByTestId("sav-analyze")
    const panel = page.getByTestId("sav-study")
    const close = panel.getByRole("button", { name: "Cerrar análisis" })
    const mode = panel.getByTestId("study-mode")
    const first = panel.getByTestId("study-first")
    const second = panel.getByTestId("study-second")
    const results = panel.getByTestId("study-results")
    const exportReport = panel.getByTestId("study-workbook")
    await open.click()
    await expect(panel).toHaveAccessibleName("Análisis del SAV")
    await expect(results).toContainText("Frecuencias")
    await expect(results).toContainText("Lima")
    await close.click()
    await expect(panel).toBeHidden()

    // Remove the last occurrence of code 1 and leave a numeric edit pending.
    await cell("A2").click()
    await dialog.getByTestId("sav-choice").selectOption("Sur")
    await cell("B2").click()
    const amount = dialog.getByTestId("studio-revision")
    await amount.fill("6.001")
    await open.click()
    await expect(panel.getByRole("alert")).toContainText("decimales indicados")
    await expect(exportReport).toHaveCount(0)
    await close.click()
    await amount.fill("6.00")
    await amount.blur()
    await open.click()
    await expect(results).not.toContainText("Lima")
    await mode.selectOption("two")
    await expect(results).toContainText("Comparación por grupos")
    await expect(results).toContainText("2 incluidos · 2 excluidos")
    await expect(results.locator("tbody tr")).toHaveCount(1)
    for (const region of [panel, panel.locator(".transfer-window"), panel.getByTestId("studio-study")]) {
      expect(await region.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    }
    expect(downloads).toEqual([])
    await page.screenshot({ path: info.outputPath("sav-groups-" + width + ".png"), animations: "disabled" })
    const groups = await capture(page, exportReport, "Muestra-v1-v2.xlsx")
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(Uint8Array.from(await readFile(groups)).buffer)
    expect(book.getWorksheet("Resultados")!.getCell("C2").value).toBeCloseTo(7.12)
    const labels = book.getWorksheet("Diccionario")!
    expect([labels.getCell("D2").value, labels.getCell("E2").value]).toEqual([1, "Lima"])
    expect([labels.getCell("D3").value, labels.getCell("E3").value]).toEqual([2, "Sur"])

    await first.selectOption("1")
    await second.selectOption("4")
    await expect(results).toContainText("Correlación y ajuste lineal")
    await expect(results).toContainText("3 incluidos · 1 excluido")
    await expect(results.getByTestId("study-plot")).toBeVisible()
    await page.screenshot({ path: info.outputPath("sav-fit-" + width + ".png"), animations: "disabled" })
    const fit = await capture(page, exportReport, "Muestra-v2-v5.xlsx")
    await mode.selectOption("one")
    await first.selectOption("3")
    await expect(panel.getByRole("alert")).toContainText("No hay casos completos")
    await expect(exportReport).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await expect(cell("A2")).toHaveText("Sur")
    const saved = await capture(page, dialog.getByTestId("studio-download"), "Muestra-v2.sav")
    expect(downloads).toEqual(["Muestra-v1-v2.xlsx", "Muestra-v2-v5.xlsx", "Muestra-v2.sav"])
    expect(await readFile(source)).toEqual(original)
    const expected = Buffer.from(original)
    const start = original.length - 20 * 8
    expected.writeDoubleLE(2, start)
    expected.writeDoubleLE(6, start + 8)
    expect(await readFile(saved)).toEqual(expected)
    if (process.env.SIRA_TEST_PYREADSTAT === "1") {
      await promisify(execFile)("python3", ["-IB", "scripts/workspace-qa/check-sav-study.py", source, saved, groups, fit], {
        timeout: 30_000, env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir },
      })
    }
    await expect(dialog.getByTestId("transfer-open")).toHaveCount(0)
    await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(JSON.stringify(calls)).not.toContain("Muestra.sav")
    expect(errors).toEqual([])
    await dialog.getByRole("button", { name: "Cerrar editor", exact: true }).click()
    await expect(editor).toHaveValue("Borrador del chat")
  })
}
