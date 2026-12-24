import { expect, test, type Page, type Locator, type TestInfo } from "@playwright/test"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { execFile } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { verifyWithCalc } from "./helpers/verify-calc"
import { promisify } from "node:util"
import { download, launch } from "./helpers/document-studio"

const run = promisify(execFile)
const csv = [
  "Zona,Mes,Importe,Tienda", "Sur,Enero,10.1,001", "Norte,Enero,2,002", "Norte,Febrero,6,002",
  "Sur,Enero,0.2,003", "Sur,Febrero,8,001", "Sur,Febrero,8,001", "Este,Marzo,0,004",
].join("\n")

test.use({ locale: "es-PE", viewport: { width: 1440, height: 960 } })

async function start(page: Page) {
  const state = await launch(page)
  await state.dialog.getByTestId("studio-format").selectOption("csv")
  const source = state.dialog.getByTestId("studio-source")
  await source.fill(csv)
  await state.dialog.getByTestId("transfer-open").click()
  const panel = page.getByTestId("studio-transfer")
  await panel.getByTestId("analysis-toggle").click()
  return { ...state, panel, source, target: panel.getByTestId("transfer-target") }
}

async function filter(panel: Locator, index: number, column: number, rule: string, query = "") {
  await panel.getByTestId("analysis-add-filter").click()
  const row = panel.getByTestId("analysis-filter-" + index)
  await row.locator("select").first().selectOption(String(column))
  await row.locator("select").last().selectOption(rule)
  if (query) await row.locator("input").fill(query)
}

async function visibleRows(panel: Locator) {
  return panel.locator("table tr").evaluateAll(rows =>
    rows.map(row => Array.from(row.querySelectorAll("th,td")).map(cell => cell.textContent)))
}

async function renderInCalc(buffer: Buffer, info: TestInfo) {
  const folder = info.outputPath("calc")
  await mkdir(folder, { recursive: true })
  const name = join(folder, "Resumen.xlsx")
  await writeFile(name, buffer)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const env = await verifyWithCalc(info, folder, folder, [name], "pdf")
  const { stdout } = await run("pdftotext", [join(folder, "Resumen.pdf"), "-"], { env, timeout: 10_000 })
  for (const label of ["Zona", "Enero", "Febrero", "Sur", "Norte", "Total", "18.3", "26.3"]) {
    expect(stdout.replace(/,/g, ".")).toContain(label)
  }
}

async function pivot(panel: Locator) {
  await filter(panel, 0, 2, "above", "0")
  await panel.getByTestId("analysis-dedupe").check()
  await panel.getByTestId("analysis-summary").click()
  await panel.getByTestId("analysis-group").selectOption("0")
  await panel.getByTestId("analysis-across").selectOption("1")
  await panel.getByTestId("analysis-operation").selectOption("sum")
  await panel.getByTestId("analysis-value").selectOption("2")
  await panel.getByTestId("analysis-order").selectOption("highest")
  await panel.getByTestId("analysis-totals").check()
  await expect(panel.getByTestId("analysis-info")).toContainText("Se usan 5 de 7 filas")
  await expect(panel.getByTestId("analysis-info")).toContainText("1 duplicado omitido")
}

const result = [
  ["Zona", "Enero", "Febrero", "Total"], ["Sur", "10.3", "8", "18.3"],
  ["Norte", "2", "6", "8"], ["Total", "12.3", "14", "26.3"],
]

test("a grouped view reaches actual Excel and PowerPoint bytes without sending the original", async ({ page }, info) => {
  const { panel, target, source, errors, sent } = await start(page)
  await pivot(panel)
  expect(await visibleRows(panel)).toEqual(result)
  await page.screenshot({ path: info.outputPath("analysis-desktop.png"), animations: "disabled" })
  await panel.getByTestId("analysis-toggle").click()
  await panel.getByTestId("transfer-name").fill("Resumen")
  const workbook = await download(page, true)
  expect(workbook.name).toBe("Resumen.xlsx")
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(Uint8Array.from(workbook.buffer).buffer)
  const sheet = book.worksheets[0]
  expect(sheet.rowCount).toEqual(result.length)
  expect(sheet.columnCount).toEqual(result[0].length)
  result.forEach((row, r) => row.forEach((text, c) => {
    expect(sheet.getCell(r + 1, c + 1).value).toEqual(r && c ? Number(text) : text)
  }))

  await panel.getByTestId("analysis-toggle").click()
  await panel.getByTestId("analysis-totals").uncheck()
  await target.selectOption("pptx")
  const deck = await download(page, true)
  expect(deck.name).toBe("Resumen.pptx")
  const zip = await JSZip.loadAsync(deck.buffer, { checkCRC32: true })
  const [xml] = zip.file(/^ppt\/charts\/chart\d+\.xml$/)
  const chart = await xml.async("string")
  for (const text of ["Enero", "Febrero", "Sur", "Norte", "10.3", "8", "2", "6"]) {
    expect(chart).toContain("<c:v>" + text + "</c:v>")
  }
  for (const removed of ["Marzo", "Este", "Total", "Tienda", "001"]) expect(chart).not.toContain(removed)
  const [data] = zip.file(/^ppt\/embeddings\/.+\.xlsx$/)
  const chartBook = await JSZip.loadAsync(await data.async("nodebuffer"), { checkCRC32: true })
  const embedded = await chartBook.file("xl/worksheets/sheet1.xml")!.async("string")
  expect(embedded).toMatch(/r="B2"[^>]*><v>10\.3<\/v>/)
  expect(embedded).toMatch(/r="C3"[^>]*><v>6<\/v>/)
  expect(embedded).not.toContain("Total")
  await panel.getByRole("button", { name: "Cerrar editor", exact: true }).click()
  await expect(source).toHaveValue(csv)
  expect(errors).toEqual([])
  expect(sent("/files/upload")).toEqual([])
  await renderInCalc(workbook.buffer, info)
})

for (const width of [390, 320]) {
  test("mobile filters and ordering at " + width + " keep the download synchronized with the preview", async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 })
    const { panel, source, errors, target, sent } = await start(page)
    await target.selectOption("csv")
    await filter(panel, 0, 0, "equals", "sur")
    await filter(panel, 1, 2, "atLeast", "8")
    await panel.getByTestId("analysis-dedupe").check()
    await panel.getByTestId("analysis-add-sort").click()
    const order = panel.getByTestId("analysis-sort-0").locator("select")
    await order.first().selectOption("2")
    await order.last().selectOption("desc")
    await panel.getByTestId("analysis-add-sort").click()
    await panel.getByTestId("analysis-sort-1").locator("select").first().selectOption("1")
    expect(await visibleRows(panel)).toEqual([["Zona", "Mes", "Importe", "Tienda"],
      ["Sur", "Enero", "10.1", "001"], ["Sur", "Febrero", "8", "001"]])
    await expect(panel.getByTestId("analysis-info")).toContainText("Se usan 2 de 7 filas")
    await panel.getByTestId("analysis-toggle").scrollIntoViewIfNeeded()
    expect(await panel.locator(".transfer-window").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("analysis-filters-" + width + ".png"), animations: "disabled" })
    const file = await download(page, true)
    expect(file.buffer.toString().trim()).toBe(
      '"Zona","Mes","Importe","Tienda"\r\n"Sur","Enero","10.1","001"\r\n"Sur","Febrero","8","001"')
    await panel.getByTestId("analysis-combine").selectOption("any")
    await expect(panel.getByTestId("analysis-info")).toContainText("Se usan 3 de 7 filas")
    await panel.getByTestId("analysis-clear").click()
    await expect(panel.locator("tbody tr")).toHaveCount(7)
    await pivot(panel)
    await panel.getByTestId("analysis-settings").scrollIntoViewIfNeeded()
    expect(await panel.locator(".transfer-window").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("analysis-summary-" + width + ".png"), animations: "disabled" })
    await panel.getByTestId("analysis-show").click()
    await expect(panel.getByTestId("analysis-info")).toBeFocused()
    await expect(panel.locator("table")).toBeInViewport({ ratio: 0.85 })
    await page.screenshot({ path: info.outputPath("analysis-result-" + width + ".png"), animations: "disabled" })
    expect(await visibleRows(panel)).toEqual(result)
    await page.keyboard.press("Escape")
    await expect(source).toHaveValue(csv)
    expect(sent("/files/upload")).toEqual([])
    expect(errors).toEqual([])
  })
}

test("invalid filters or fields take the previous result out of circulation", async ({ page }) => {
  const { panel, errors } = await start(page)
  const save = panel.getByTestId("transfer-download")
  await pivot(panel)
  await expect(save).toBeEnabled()
  await panel.getByTestId("analysis-value").selectOption("3")
  await expect(panel.getByRole("alert")).toContainText("Los códigos con ceros iniciales son texto")
  await expect(panel.getByRole("alert")).toBeInViewport({ ratio: 0.95 })
  await expect(save).toBeDisabled()
  await expect(panel.locator("tbody tr")).toHaveCount(0)
  await panel.getByTestId("analysis-value").selectOption("2")
  await expect(save).toBeEnabled()
  const query = panel.getByTestId("analysis-filter-0").locator("input")
  await query.fill("100")
  await expect(panel.getByRole("alert")).toContainText("Ninguna fila coincide")
  await expect(save).toBeDisabled()
  await query.fill("")
  await expect(panel.getByRole("alert")).toContainText("Completa el valor")
  await expect(save).toBeDisabled()
  await panel.getByTestId("analysis-clear").click()
  await expect(save).toBeEnabled()
  await expect(panel.locator("tbody tr")).toHaveCount(7)
  expect(errors).toEqual([])
})

test("analysis sees unsaved Excel changes, resets on range selection and preserves the editable source", async ({ page }) => {
  const { dialog, sent, errors } = await launch(page, true)
  const data = new ExcelJS.Workbook()
  data.addWorksheet("Ejemplo").addRows([
    ["Zona", "Cantidad", "Otro"], ["Este", 2, "A"], ["Este", 3, "B"], ["Sur", 4, "C"],
  ])
  data.addWorksheet("Privada").addRow(["Fuera del intervalo"])
  const original = Buffer.from(await data.xlsx.writeBuffer())
  const snapshot = Buffer.from(original)
  await dialog.getByTestId("studio-picker").setInputFiles({
    name: "Existencias.xlsx", buffer: original, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  })
  const sheet = dialog.getByTestId("studio-sheet")
  await sheet.locator('[data-cell="B2"]').click()
  const revision = dialog.getByTestId("studio-revision")
  await expect(revision).toHaveValue("2")
  await revision.fill("7")
  await sheet.getByTestId("transfer-open").click()
  const panel = page.getByTestId("studio-transfer")
  const range = panel.getByTestId("transfer-range")
  await range.fill("A1:B4")
  await panel.getByTestId("analysis-toggle").click()
  await panel.getByTestId("analysis-summary").click()
  await panel.getByTestId("analysis-operation").selectOption("sum")
  expect(await visibleRows(panel)).toEqual([["Zona", "Suma · Cantidad"], ["Este", "10"], ["Sur", "4"]])
  const file = await download(page, true)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(Uint8Array.from(file.buffer).buffer)
  expect(book.worksheets.length).toBe(1)
  expect(book.worksheets[0].getCell("B2").value).toBe(10)
  const xlsx = await JSZip.loadAsync(file.buffer)
  const values = await xlsx.file("xl/sharedStrings.xml")!.async("string")
  expect(values).not.toContain("Fuera del intervalo")
  expect(values).not.toContain("Otro")
  await range.fill("A1:C4")
  await expect(panel.getByTestId("analysis-info")).toHaveCount(0)
  await expect(panel.locator("tbody tr")).toHaveCount(3)
  await expect(panel.locator("tbody tr").first().locator("td")).toHaveText(["Este", "7", "A"])
  await page.keyboard.press("Escape")
  await expect(revision).toHaveValue("7")
  const copy = await download(page)
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(Uint8Array.from(copy.buffer).buffer)
  expect(reopened.worksheets).toHaveLength(2)
  expect(reopened.worksheets[0].getCell("B2").value).toBe(7)
  expect(reopened.worksheets[1].getCell("A1").value).toBe("Fuera del intervalo")
  expect(original.equals(snapshot)).toBe(true)
  expect(sent("/files/upload")).toEqual([])
  expect(errors).toEqual([])
})
