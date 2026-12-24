import { expect, test } from "@playwright/test"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { download, launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })

for (const width of [1366, 390, 320]) {
  test("Previsualiza, deshace y reabre reglas nativas de color a " + width + " px", async ({ page }, info) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height: width === 320 ? 640 : 850 })
    if (width === 390) await page.emulateMedia({ colorScheme: "dark" })
    const { dialog, editor, errors, sent } = await launch(page, true)
    // The shared fixture initially pins the light theme on all devices.
    if (width === 390) await page.evaluate(() => {
      document.documentElement.classList.remove("light")
      document.documentElement.classList.add("dark")
    })
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet("Ventas")
    sheet.addRow(["Zona", "Importe", "Escala", "Total"])
    for (const n of [-50, 0, 50, 100, 150]) sheet.addRow(["Sur", n, n])
    sheet.getCell("D2").value = { formula: "B2+C2", result: -100 }
    const source = Buffer.from(await book.xlsx.writeBuffer()), backup = Buffer.from(source)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "ventas.xlsx", buffer: source, mimeType: "application/octet-stream" })

    const grid = dialog.getByTestId("studio-sheet")
    const cell = (id: string) => grid.locator('[data-cell="' + id + '"]')
    const modal = page.getByTestId("range-dialog"), check = modal.getByTestId("range-check")
    const apply = modal.getByTestId("range-apply")
    const field = (id: string) => modal.getByTestId("condition-" + id)
    const preview = (id: string) => modal.getByTestId("condition-preview").locator('[data-edit="' + id + '"] td').last()
    async function choose(col: string, op: string, low: string, high: string, color: string) {
      await cell(col + "2").click()
      await grid.getByTestId("open-range").click()
      await modal.getByTestId("range-to").fill(col + "6")
      const mode = modal.getByTestId("range-mode-condition")
      await expect(mode).toHaveAccessibleName("Formato condicional")
      await mode.click()
      await expect(field("op")).toHaveAccessibleName(/Regla de formato condicional/i)
      await field("op").selectOption(op)
      await field("low").fill(low)
      await field("high").fill(high)
      await field(color).click()
      await expect(field(color)).toHaveAttribute("aria-pressed", "true")
      for (const item of [modal, modal.locator(".sira-range-body")]) {
        expect(await item.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
      }
      if (width < 768) {
        const size = await modal.locator("button:visible").evaluateAll(items => Math.min(...items.flatMap(item => {
          const { width, height } = item.getBoundingClientRect()
          return [width, height]
        })))
        expect(size).toBeGreaterThanOrEqual(44)
      }
      if (low === "0") await page.screenshot({ path: info.outputPath("condition-form-" + width + ".png"), animations: "disabled" })
      await check.click()
    }

    await choose("B", "between", "0", "100", "green")
    await expect(preview("B3")).toHaveCSS("background-color", "rgb(163, 232, 196)")
    await expect(preview("B3")).toHaveCSS("color", "rgb(23, 34, 56)")
    await expect(preview("B5")).toHaveAttribute("data-condition", "#A3E8C4")
    await expect(preview("B2")).not.toHaveAttribute("data-condition")
    await expect(preview("B2")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    const table = modal.getByRole("table", { name: "Vista previa del formato condicional" })
    await expect(table.getByRole("columnheader", { name: "Formato" })).toHaveCount(1)
    await expect(table.getByRole("cell", { name: "Sin relleno" })).toHaveCount(2)
    await expect(table.getByRole("cell", { name: "Verde" })).toHaveCount(3)
    await expect(modal.getByRole("status")).toContainText("3 de 5 celdas con relleno")
    await expect(apply).toBeInViewport()
    await page.screenshot({ path: info.outputPath("condition-" + width + ".png"), animations: "disabled" })
    await apply.click()
    await expect(cell("B3")).toHaveAttribute("data-condition", "#A3E8C4")
    await expect(cell("B3")).toHaveText("0")
    await expect(cell("B3")).toHaveAccessibleName(/Relleno Verde/)
    await expect(cell("B3")).toHaveCSS("background-color", "rgb(163, 232, 196)")
    await expect(cell("B3")).toHaveCSS("color", "rgb(23, 34, 56)")
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(grid.locator("[data-condition]")).toHaveCount(0)
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(cell("B3")).toHaveAttribute("data-condition", "#A3E8C4")

    await choose("C", "colorScale", "-50", "150", "blue")
    await expect(preview("C4")).toHaveAttribute("data-condition", "#CDDFFF")
    await expect(table.getByRole("cell", { name: "Tono al 50 %" })).toHaveCount(1)
    await expect(preview("C6")).toHaveCSS("color", "rgb(23, 34, 56)")
    await apply.click()
    const saved = await download(page)
    const zip = await JSZip.loadAsync(saved.buffer, { checkCRC32: true })
    const xml = await zip.file("xl/worksheets/sheet1.xml")!.async("string")
    expect(xml).toContain('sqref="B2:B6"')
    expect(xml).toContain('sqref="C2:C6"')
    expect(xml).toContain('type="colorScale"')
    expect(xml).toContain("<f>B2+C2</f><v>-100</v>")
    await picker.setInputFiles(saved)
    await expect(dialog.getByRole("button", { name: "Deshacer", exact: true })).toBeDisabled()
    await expect(cell("B3")).toHaveAttribute("data-condition", "#A3E8C4")
    await expect(cell("C4")).toHaveAttribute("data-condition", "#CDDFFF")
    await expect(cell("C4")).toHaveAccessibleName(/Escala Azul al 50 %/)
    await choose("B", "between", "1", "20", "gold")
    await expect(modal.getByText(/se cruza con otra regla/)).toBeVisible()
    await expect(apply).toHaveCount(0)
    await modal.getByRole("button", { name: "Cancelar" }).click()
    expect(source.equals(backup)).toBe(true)
    await expect(editor).toHaveValue("Borrador del chat")
    expect(errors).toEqual([])
    for (const url of ["/files/upload", "/ai/generate", "/memory", "/chats"]) expect(sent(url)).toHaveLength(0)
  })
}
