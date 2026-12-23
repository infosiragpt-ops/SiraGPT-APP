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

async function sample() {
  const book = new ExcelJS.Workbook()
  for (const name of ["Ventas", "Ventas 2"]) {
    const sheet = book.addWorksheet(name)
    sheet.addRow(["Zona", "Unidades", "Precio", "Importe"])
    for (let i = 1; i <= 11; i++) {
      sheet.addRow([i < 3 ? "Norte" : "Local " + i, i, [1.8, 2.4, 4.8][i - 1] ?? 12, 0])
    }
    sheet.getCell("C3").numFmt = "0.00"
    sheet.autoFilter = "A1:D12"
  }
  return Buffer.from(await book.xlsx.writeBuffer())
}

async function verify(info: TestInfo, original: Buffer, data: Buffer, recalculate: boolean) {
  const copy = new ExcelJS.Workbook()
  await copy.xlsx.load(Uint8Array.from(data).buffer)
  const sales = copy.getWorksheet("Ventas")!
  expect(["A2", "A3", "A4"].map(id => sales.getCell(id).value)).toEqual(["Norte", "=1+2", "0012"])
  expect(["B2", "B3", "B4"].map(id => sales.getCell(id).value)).toEqual([3, 5, 7])
  expect(["C2", "C3", "C4"].map(id => sales.getCell(id).value)).toEqual([2.25, 3, 6])
  expect(sales.getCell("C3").numFmt).toBe("0.00")
  expect(sales.getCell("D4").formula).toBe("ROUND(B4*C4,2)")
  expect(copy.getWorksheet("Ventas 2")!.getCell("C2").value).toBe(1.8)
  if (!recalculate || process.env.SIRA_TEST_LIBREOFFICE !== "1") return

  const home = info.outputPath("range")
  const checked = join(home, "checked")
  const file = join(home, "ventas.xlsx")
  await mkdir(checked, { recursive: true })
  await writeFile(join(home, "source.xlsx"), original)
  await writeFile(file, data)
  const env = await verifyWithCalc(info, home, checked, [file])
  const result = await run("python3", ["-IB", resolve("scripts/workspace-qa/check-sheet-range.py"), home], { env, timeout: 30_000 })
  expect(result.stdout.trim()).toBe("OK")
}

for (const width of [1366, 390, 320]) {
  test("reviews a range, calculates sales and downloads native cells at " + width, async ({ page }, info) => {
    test.setTimeout(160_000)
    const desktop = width === 1366
    await page.setViewportSize({ width, height: width === 320 ? 640 : 880 })
    const { dialog, editor, errors, sent } = await launch(page, true)
    const buffer = await sample(), original = Buffer.from(buffer)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "ventas.xlsx", buffer, mimeType: "application/octet-stream" })
    const grid = dialog.getByTestId("studio-sheet")
    const cell = (id: string) => grid.locator('[data-cell="' + id + '"]')
    const open = grid.getByTestId("open-range")
    const modal = page.getByTestId("range-dialog")
    const field = (id: string) => modal.getByTestId("range-" + id)
    const choose = (id: string) => field("mode-" + id).click()
    const check = field("check"), apply = field("apply")
    const changed = (id: string) => modal.locator('[data-edit="' + id + '"] td').last()
    const shot = (id: string) => page.screenshot({ path: info.outputPath("range-" + id + "-" + width + ".png"), animations: "disabled" })
    async function layout() {
      for (const item of [modal, modal.locator(".sira-range-body")]) {
        expect(await item.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
      }
      if (!desktop) {
        const size = await modal.locator("button:visible").evaluateAll(items => Math.min(...items.flatMap(item => {
          const { width, height } = item.getBoundingClientRect()
          return [width, height]
        })))
        expect(size).toBeGreaterThanOrEqual(44)
      }
    }
    await cell("A2").click()
    await open.click()
    await field("to").fill("A12")
    await choose("text")
    await field("text-action").selectOption("prefix")
    await field("text-value").fill("Prueba ")
    await check.click()
    await expect(changed("A2")).toHaveText("Prueba Norte")
    await modal.getByRole("button", { name: "Cambios siguientes" }).click()
    await expect(changed("A12")).toHaveText("Prueba Local 11")
    await layout()
    await page.keyboard.press("Escape")
    await expect(check).toBeVisible()
    await modal.getByRole("button", { name: "Cancelar" }).click()
    await expect(cell("A2")).toHaveText("Norte")
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()

    if (desktop) {
      await cell("C4").scrollIntoViewIfNeeded()
      const a = (await cell("C4").boundingBox())!, b = (await cell("C2").boundingBox())!
      await page.mouse.move(a.x + 12, a.y + 12)
      await page.mouse.down()
      await page.mouse.move(b.x + 12, b.y + 12, { steps: 6 })
      await page.mouse.up()
      await expect(grid.getByTestId("range-selected")).toContainText("C2:C4")
      await expect(grid.locator('td[aria-selected=true]')).toHaveCount(3)
      await expect(grid.getByTestId("sheet-stats")).toContainText("Suma 9 · Promedio 3")
      await shot("selection")
    } else await cell("C2").click()
    await open.click()
    await expect(field("from")).toHaveValue("C2")
    if (desktop) await expect(field("to")).toHaveValue("C4")
    else await field("to").fill("C4")
    await choose("math")
    await field("operand").fill("12,5")
    await check.click()
    await expect(modal.getByRole("alert")).toContainText("C2")
    await field("operand").fill("25")
    await layout()
    await shot("setup")
    if (desktop) await check.dblclick()
    else await check.click()
    await expect(changed("C2")).toHaveText("2.25")
    await expect(changed("C4")).toHaveText("6")
    await layout()
    await shot("review")
    await apply.click()
    await expect(cell("C2")).toHaveText("2.25")
    await expect(cell("C2")).toBeFocused()
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(cell("C4")).toHaveText("4.8")
    await expect(cell("C2")).toHaveText("1.8")
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(cell("C3")).toHaveText("3.00")
    await cell("C3").click()
    await expect(grid.getByTestId("number-raw")).toHaveText("3")
    await expect(dialog.getByTestId("studio-revision")).toHaveValue("3")
    const source = new ExcelJS.Workbook()
    await source.xlsx.load(Uint8Array.from(original).buffer)
    expect(source.getWorksheet("Ventas")!.getCell("C3").value).toBe(2.4)
    expect(source.getWorksheet("Ventas")!.getCell("C3").numFmt).toBe("0.00")


    await cell("B2").click()
    await cell("B2").press("Shift+ArrowDown")
    await cell("B3").press("Shift+ArrowDown")
    await expect(grid.getByTestId("range-selected")).toContainText("B2:B4")
    await open.click()
    await choose("series")
    await field("first").fill("3")
    await field("step").fill("2")
    await check.click()
    await expect(changed("B4")).toHaveText("7")
    await apply.click()
    await expect(cell("B2")).toHaveText("3")
    await expect(cell("B4")).toHaveText("7")

    await cell("A3").click()
    await open.click()
    await choose("paste")
    await field("to").fill("A4")
    await field("paste-data").fill("=1+2\t0012")
    await check.click()
    await expect(modal.getByRole("alert")).toContainText("dimensiones")
    await field("paste-data").fill("=1+2\n0012")
    await check.click()
    await expect(changed("A3")).toHaveText("=1+2")
    await apply.click()
    await expect(cell("A3")).toHaveAttribute("data-kind", "cell")

    await cell("D4").click()
    await cell("D2").click({ modifiers: ["Shift"] })
    await expect(grid.getByTestId("range-selected")).toContainText("D2:D4")
    await open.click()
    await choose("formula")
    await field("expression").fill("=D2+1")
    await check.click()
    await expect(modal.getByRole("alert")).toContainText("circular")
    await field("expression").fill("=ROUND(B2*C2,2)")
    await check.click()
    await expect(changed("D4")).toHaveText("=ROUND(B4*C4,2)")
    await layout()
    await shot("formula")
    await apply.click()
    await expect(cell("D3")).toHaveAttribute("data-kind", "formula")
    await expect(cell("D4")).toHaveText("=ROUND(B4*C4,2)")
    const result = await download(page)
    expect(original.equals(buffer)).toBe(true)
    await picker.setInputFiles(result)
    await expect(cell("D3")).toHaveText("=ROUND(B3*C3,2)")
    await expect(cell("A4")).toHaveText("0012")
    await expect(editor).toHaveValue("Borrador del chat")
    expect(errors).toEqual([])
    for (const url of ["/files/upload", "/ai/generate", "/memory", "/chats"]) expect(sent(url)).toHaveLength(0)
    await verify(info, original, result.buffer, desktop)
  })
}

test("the visible selection summary retains a decimal balance between opposite amounts", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 886 })
  const { dialog, errors } = await launch(page, true)
  const book = new ExcelJS.Workbook()
  book.addWorksheet("Saldos").addRows([["Importe"], [100000000000000], [0.001], [-100000000000000], [42]])
  await dialog.getByTestId("studio-picker").setInputFiles({
    name: "saldos.xlsx", buffer: Buffer.from(await book.xlsx.writeBuffer()), mimeType: "application/octet-stream",
  })
  const grid = dialog.getByTestId("studio-sheet")
  await grid.locator('[data-cell="A2"]').click()
  await grid.locator('[data-cell="A4"]').click({ modifiers: ["Shift"] })
  await expect(grid.getByTestId("range-selected")).toContainText("A2:A4")
  await expect(grid.getByTestId("sheet-stats")).toContainText("Suma 0,001")
  await expect(dialog.getByTestId("studio-download")).toBeDisabled()
  expect(errors).toEqual([])
})

async function verifySort(info: TestInfo, original: Buffer, data: Buffer) {
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const home = info.outputPath("sort")
  const checked = join(home, "checked")
  const file = join(home, "sorted.xlsx")
  await mkdir(checked, { recursive: true })
  await writeFile(join(home, "source.xlsx"), original)
  await writeFile(file, data)
  const env = await verifyWithCalc(info, home, checked, [join(home, "source.xlsx"), file])
  const result = await run("python3", ["-IB", resolve("scripts/workspace-qa/check-sheet-sort.py"), home], { env, timeout: 20_000 })
  expect(result.stdout).toContain("Verified stable records in both copies")
}

const visits = [
  ["Ciudad", "Saldo", "Código", "Vigente"],
  ["Tacna", -4.25, "001", true],
  ["Lima", 2, "002", false],
  ["Lima", 10, "003", true],
  ["Arequipa", 3, "=1+2", false],
  ["Lima", 10, "004", false],
]

for (const width of [1366, 390, 320]) {
  test("sorts whole records with a stable tie, source addresses and one undo at " + width, async ({ page }, info) => {
    test.setTimeout(150_000)
    await page.setViewportSize({ width, height: width === 320 ? 640 : 880 })
    const { dialog, errors, sent } = await launch(page, true)
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet("Visitas")
    ws.addRows(visits)
    ws.autoFilter = "A1:D6"
    wb.addWorksheet("Otra").addRows(visits)
    const data = Buffer.from(await wb.xlsx.writeBuffer())
    const pristine = Buffer.from(data)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "visitas.xlsx", buffer: data, mimeType: "application/octet-stream" })
    const grid = dialog.getByTestId("studio-sheet")
    const cell = (addr: string) => grid.locator('[data-cell="' + addr + '"]')
    const modal = page.getByTestId("range-dialog")
    const check = modal.getByTestId("range-check")
    const apply = modal.getByTestId("range-apply")
    const sort = (key: string) => modal.getByTestId("sort-" + key)
    const layout = async (name: string) => {
      for (const el of [modal, modal.locator(".sira-range-body")]) {
        expect(await el.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1)
      }
      await page.screenshot({ path: info.outputPath(name + "-" + width + ".png"), animations: "disabled" })
    }
    await cell("B2").click()
    await grid.getByTestId("open-range").click()
    await modal.getByTestId("range-mode-sort").click()
    await modal.getByTestId("range-to").fill("B6")
    await check.click()
    await expect(modal.getByRole("alert")).toContainText("todas las columnas")
    await sort("table").click()
    await expect(sort("header")).toBeChecked()
    await expect(modal.getByTestId("range-from")).toHaveValue("A1")
    await expect(modal.getByTestId("range-to")).toHaveValue("D6")
    await expect(sort("primary").locator("option:checked")).toContainText("Ciudad")
    await sort("header").uncheck()
    await check.click()
    await expect(modal.getByRole("alert")).toContainText("filtro")
    await sort("header").check()
    await sort("secondary").selectOption("2")
    await sort("tieDirection").selectOption("desc")
    await expect(sort("secondary").locator("option:checked")).toContainText("Saldo")
    await sort("secondary").evaluate(el => el.scrollIntoView({ block: "center" }))
    await layout("sort-options")
    await check.click()
    const first = modal.locator('[data-edit="A2"]')
    await expect(first.getByRole("rowheader")).toContainText("De A5")
    await expect(first.locator("td").last()).toHaveText("Arequipa")
    await expect(modal.locator('[data-edit="C2"] td').last()).toHaveText("=1+2")
    await layout("sort-preview")
    await apply.click()
    await expect(cell("A2")).toHaveText("Arequipa")
    await expect(cell("C2")).toHaveAttribute("data-kind", "cell")
    await expect(cell("C3")).toHaveText("003")
    await expect(cell("C4")).toHaveText("004")
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(cell("A2")).toHaveText("Tacna")
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    const file = await download(page)
    expect(pristine.equals(data)).toBe(true)
    const copy = new ExcelJS.Workbook()
    await copy.xlsx.load(Uint8Array.from(file.buffer).buffer)
    for (const [i, source] of [0, 4, 3, 5, 2, 1].entries()) {
      expect(copy.getWorksheet("Visitas")!.getRow(i + 1).values).toEqual([undefined, ...visits[source]])
      expect(copy.getWorksheet("Otra")!.getRow(i + 1).values).toEqual([undefined, ...visits[i]])
    }
    await picker.setInputFiles(file)
    await expect(dialog.getByRole("button", { name: "Deshacer", exact: true })).toBeDisabled()
    await expect(cell("C2")).toHaveText("=1+2")
    await expect(cell("C2")).toHaveAttribute("data-kind", "cell")
    await expect(cell("A6")).toHaveText("Tacna")
    expect(sent("/files/upload")).toEqual([])
    expect(errors).toEqual([])
    if (width === 1366) await verifySort(info, pristine, file.buffer)
  })
}
