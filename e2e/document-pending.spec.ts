import { expect, test, type Page, type TestInfo } from "@playwright/test"
import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })
const run = promisify(execFile)

async function start(page: Page, info: TestInfo, width: number, independent = false) {
  await page.setViewportSize({ width, height: width > 600 ? 900 : 844 })
  const state = await launch(page, true)
  const book = new ExcelJS.Workbook()
  book.addWorksheet("Ventas").addRow([9, 4, { formula: "A1*B1", result: 36 }])
  const summary = book.addWorksheet("Informe")
  const internal = book.addWorksheet("Interna", { state: "veryHidden" })
  for (const sheet of [summary, internal]) {
    sheet.getCell("A1").value = { formula: independent ? "B1*4" : "Ventas!C1", result: 36 }
    sheet.getCell("B1").value = 9
  }
  await summary.protect("", {})
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer())
  const main = "xl/workbook.xml"
  zip.file(main, (await zip.file(main)!.async("string")).replace("<calcPr ", '<calcPr calcMode="manual" '))
  const input = await zip.generateAsync({ type: "nodebuffer" })
  const original = info.outputPath("Ventas.xlsx")
  await writeFile(original, input)
  const downloads: string[] = []
  page.on("download", item => downloads.push(item.suggestedFilename()))
  await state.dialog.getByTestId("studio-picker").setInputFiles(original)
  await expect(state.dialog.getByText("Ventas.xlsx", { exact: true })).toBeVisible()
  const editor = state.dialog.getByTestId("studio-revision")
  await expect(editor).toHaveValue("9")
  await editor.fill("12")
  const save = state.dialog.getByTestId("studio-download")
  await expect(save).toHaveAccessibleName("Descargar copia")
  await expect(save).toBeEnabled()
  return { ...state, downloads, editor, save, original, input }
}

async function verify(page: Page, info: TestInfo, fixture: Awaited<ReturnType<typeof start>>,
  act: () => Promise<void>, independent = false) {
  const [download] = await Promise.all([page.waitForEvent("download"), act()])
  expect(await download.failure()).toBeNull()
  expect(download.suggestedFilename()).toBe("Ventas-v2.xlsx")
  const output = info.outputPath("Ventas-v2.xlsx")
  await download.saveAs(output)
  expect(fixture.downloads).toEqual(["Ventas-v2.xlsx"])
  expect((await readFile(fixture.original)).equals(fixture.input)).toBe(true)
  const [before, after] = await Promise.all([JSZip.loadAsync(fixture.input), JSZip.loadAsync(await readFile(output))])
  const workbook = await after.file("xl/workbook.xml")!.async("string")
  expect(workbook).toContain('calcMode="manual"')
  expect(workbook.includes('calcCompleted="0"')).toBe(!independent)
  for (const path of ["xl/worksheets/sheet2.xml", "xl/worksheets/sheet3.xml"]) {
    expect(await after.file(path)!.async("string")).toBe(await before.file(path)!.async("string"))
  }
  const saved = new ExcelJS.Workbook()
  await saved.xlsx.readFile(output)
  expect(saved.getWorksheet("Ventas")!.getCell("A1").value).toBe(12)
  expect(saved.getWorksheet("Ventas")!.getCell("C1").formula).toBe("A1*B1")
  expect(saved.getWorksheet("Ventas")!.getCell("C1").result).toBeUndefined()
  expect(saved.getWorksheet("Informe")!.getCell("A1").result).toBe(36)
  expect(saved.getWorksheet("Interna")!.state).toBe("veryHidden")
  if (process.env.SIRA_TEST_LIBREOFFICE === "1") {
    // Inspect the exact downloaded package, before any recalculating reader.
    await run("python3", ["-IB", "-c", `
from openpyxl import load_workbook
import sys
src, copy = [load_workbook(path) for path in sys.argv[1:3]]
pending = sys.argv[3] == 'pending'
assert src['Ventas']['A1'].value == 9 and copy['Ventas']['A1'].value == 12
assert copy['Ventas']['C1'].value == '=A1*B1'
assert copy['Informe'].protection.sheet and copy['Interna'].sheet_state == 'veryHidden'
assert copy.calculation.calcMode == 'manual' and (copy.calculation.calcCompleted is False) == pending
cached = load_workbook(sys.argv[2], data_only=True)
assert cached['Ventas']['C1'].value is None
for name in ['Informe','Interna']:
    assert src[name]['A1'].value == copy[name]['A1'].value == ('=Ventas!C1' if pending else '=B1*4')
    assert cached[name]['A1'].value == 36
`, fixture.original, output, independent ? "local" : "pending"],
    { env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: info.outputDir, TMPDIR: info.outputDir, LANG: "C.UTF-8" }, timeout: 20_000 })
  }
  expect(fixture.uploads).toEqual([])
  expect(fixture.errors).toEqual([])
}

for (const width of [1366, 320]) {
  test("requires informed download and blocks sending a pending manual calculation at " + width, async ({ page }, info) => {
    const fixture = await start(page, info, width)
    const { dialog, editor, downloads, uploads, save } = fixture
    const warning = page.getByRole("dialog", { name: "Esta copia necesita un recálculo" })
    await save.click()
    await expect(warning).toBeVisible()
    await expect(warning).toContainText("El original se conserva")
    expect(await warning.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: info.outputPath("aviso.png"), animations: "disabled" })
    await warning.getByRole("button", { name: "Cancelar" }).click()
    await expect(warning).not.toBeVisible()
    await expect(editor).toHaveValue("12")
    expect(downloads).toEqual([])
    const consents: string[] = []
    page.once("dialog", async question => {
      consents.push(question.message())
      await question.accept()
    })
    await dialog.getByTestId("studio-attach").click()
    await expect(dialog.getByRole("alert")).toContainText("No se adjuntó la copia")
    expect(consents).toEqual([expect.stringContaining("3 hojas")])
    expect(uploads).toEqual([])
    expect(downloads).toEqual([])
    await editor.press("Control+s")
    const confirm = warning.getByRole("button", { name: "Descargar para recalcular" })
    await expect(confirm).toBeVisible()
    expect(downloads).toEqual([])
    await verify(page, info, fixture, () => width > 600 ? confirm.press("Enter") : confirm.click())
  })
}

test("downloads an independent protected sheet without a recalculation prompt", async ({ page }, info) => {
  const fixture = await start(page, info, 390, true)
  await verify(page, info, fixture, () => fixture.save.click(), true)
  await expect(page.getByTestId("studio-recalculate")).toHaveCount(0)
})
