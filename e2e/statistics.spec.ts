import { expect, test, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import ExcelJS from "exceljs"
import { launch, download } from "./helpers/document-studio"

const run = promisify(execFile)
const text = [
  "Campaña,Visitas,Coste,Canal",
  "Sur,1,7,001",
  "Norte,3,3,001",
  "Sur,,800,002",
  "Sur,4,1,002",
  "Sur,6,-3,001",
  "D'Ávila,100,,002",
  "Norte,,,001",
].join("\n")

async function start(page: Page, raw = text) {
  const state = await launch(page)
  await state.dialog.getByTestId("studio-format").selectOption("csv")
  const source = state.dialog.getByTestId("studio-source")
  await source.fill(raw)
  await state.dialog.getByTestId("transfer-open").click()
  const dialog = page.getByTestId("studio-transfer")
  await dialog.getByTestId("transfer-target").selectOption("sps")
  return {
    ...state, source, panel: dialog, mode: dialog.getByTestId("study-mode"),
    first: dialog.getByTestId("study-first"), second: dialog.getByTestId("study-second"),
    results: dialog.getByTestId("study-results"),
    book: dialog.getByTestId("study-workbook"),
  }
}

test.use({ locale: "es-PE" })
for (const width of [1440, 390, 320]) {
  test("inspect, export and re-open a paired analysis without changing source data at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 900 ? 980 : 844 })
    const { panel, editor, source, mode, first, second, results, book, sent, errors } = await start(page)
    await expect(mode).toHaveValue("data")
    await panel.getByTestId("transfer-name").fill("Estudio")
    await mode.selectOption("two")
    await first.selectOption("1")
    await second.selectOption("2")
    await expect(results).toContainText("4 incluidos · 3 excluidos")
    await expect(results.locator(".study-metrics dd")).toHaveText(["-1", "1", "-2", "9"])
    await expect(results).toContainText("no demuestra causalidad")
    const plot = results.getByTestId("study-plot")
    await plot.scrollIntoViewIfNeeded()
    const box = await plot.boundingBox()
    expect(box!.width).toBeGreaterThan(195)
    await plot.click({ position: { x: box!.width * .84, y: box!.height * .92 } })
    await expect(results.locator("output")).toHaveText("Caso 5 · X = 6 · Y = -3")
    await results.getByRole("slider").press("ArrowLeft")
    await expect(results.locator("output")).toHaveText("Caso 4 · X = 4 · Y = 1")
    await page.screenshot({ path: info.outputPath("study-" + width + ".png"), animations: "disabled" })
    const overflow = () => panel.evaluate(root => [root, ...root.querySelectorAll(".studio-study,.study-results,.study-metrics,.study-figure,select")]
      .filter(el => el.scrollWidth - el.clientWidth > 2).map(el => [el.className, el.scrollWidth, el.clientWidth]))
    expect(await overflow()).toEqual([])
    const event = page.waitForEvent("download")
    await book.click()
    const report = await event
    expect(report.suggestedFilename()).toBe("Estudio.xlsx")
    const path = await report.path()
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(Uint8Array.from(await readFile(path)).buffer)
    expect(workbook.worksheets.map(s => s.name)).toEqual(["Resumen", "Resultados", "Casos", "Diccionario"])
    const cases = workbook.getWorksheet("Casos")!
    expect(cases.rowCount).toBe(8)
    expect(cases.getRow(1).values).toEqual([undefined, "Caso", "Estado", "v2 · Visitas", "v3 · Coste"])
    expect(cases.getCell("B4").value).toBe("Excluido")
    expect(cases.getCell("C4").value).toBeNull()
    expect(cases.getCell("D4").value).toBe(800)
    expect(workbook.getWorksheet("Resumen")!.getCell("B9").value).toBe(-2)
    if (width === 1440 && process.env.SIRA_TEST_LIBREOFFICE === "1") {
      const outcome = await run("python3", ["-I", "-B", "scripts/workspace-qa/check-study-report.py", path], {
        timeout: 30_000, env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8" },
      })
      expect(outcome.stdout.trim()).toBe("OK")
    }
    await panel.getByText("Ver sintaxis", { exact: true }).click()
    const sps = await download(page, true)
    expect(sps.name).toBe("Estudio.sps")
    const script = sps.buffer.toString()
    expect(script).toBe(await panel.locator("pre").textContent())
    expect(script).toContain("3 'D''Ávila'")
    expect(script).toContain("CORRELATIONS\n /VARIABLES=v2 v3")
    expect(script).toContain(" /DEPENDENT v3\n /METHOD=ENTER v2.")
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await expect(source).toHaveValue(text)
    await expect(editor).toHaveValue("Borrador del chat")
    expect(sent("/files/upload")).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })
}

test("switches analysis when measurements change and prevents a total from entering the sample", async ({ page }, info) => {
  await page.setViewportSize({ width: 1400, height: 920 })
  const { panel, mode, first, second, results, errors } = await start(page)
  await mode.selectOption("one")
  await expect(results).toContainText("Frecuencias")
  await expect(results.locator("tbody tr")).toHaveCount(3)
  await expect(results.locator("tbody tr").first()).toContainText("Sur")
  await mode.selectOption("two")
  await expect(results).toContainText("Comparación por grupos")
  await expect(results).toContainText("5 incluidos")
  await second.selectOption("3")
  await expect(results).toContainText("Tabla cruzada")
  await expect(results.locator("tbody tr")).toHaveCount(6)
  await expect(results).toContainText("frecuencias esperadas menores que 5")
  await results.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath("study-cross.png"), animations: "disabled" })
  const cross = await download(page, true)
  expect(cross.buffer.toString()).toContain("CROSSTABS\n /TABLES=v1 BY v4")
  await second.selectOption("2")
  await first.selectOption("1")
  await expect(results).toContainText("Correlación y ajuste lineal")
  await panel.getByLabel("Medición de Visitas").selectOption("nominal")
  await expect(results).toContainText("Comparación por grupos")
  const group = await download(page, true)
  expect(group.buffer.toString()).toContain("MEANS TABLES=v3 BY v2")
  expect(group.buffer.toString()).not.toContain("REGRESSION")
  await panel.getByTestId("analysis-toggle").click()
  await panel.getByTestId("analysis-summary").click()
  await panel.getByTestId("analysis-group").selectOption("0")
  await panel.getByTestId("analysis-totals").check()
  await expect(mode).toBeDisabled()
  await expect(mode).toHaveValue("data")
  await expect(results).toHaveCount(0)
  await panel.getByTestId("analysis-totals").uncheck()
  await expect(mode).toBeEnabled()
  await mode.selectOption("two")
  await expect(results).toContainText("3 incluidos")
  expect(errors).toEqual([])
})

test("empty samples and oversized crosstabs explain their limits and remain editable", async ({ page }) => {
  const { panel, results, mode, first, second, book, errors } = await start(page, [
    "Grupo,Código,A,B", ...Array.from({ length: 40 }, (_, i) => ["G" + i, "C" + i, i % 2 ? "1" : "", i % 2 ? "" : "2"].join(",")),
  ].join("\n"))
  await mode.selectOption("two")
  await expect(panel.getByRole("alert")).toContainText("1.000 combinaciones")
  await expect(panel.getByTestId("transfer-download")).toBeDisabled()
  await expect(book).toHaveCount(0)
  await first.selectOption("2")
  await second.selectOption("3")
  await expect(results).toContainText("Sin observaciones completas")
  await expect(results).toContainText("0 incluidos · 40 excluidos")
  await expect(panel.getByTestId("transfer-download")).toBeDisabled()
  await expect(panel.getByRole("alert")).toContainText("Solo datos y diccionario")
  await expect(book).toHaveCount(0)
  await mode.selectOption("one")
  await expect(book).toBeEnabled()
  await expect(results).toContainText("20 incluidos · 20 excluidos")
  await expect(panel.getByRole("alert")).toHaveCount(0)
  expect(errors).toEqual([])
})
