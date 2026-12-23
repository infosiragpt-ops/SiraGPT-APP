import { expect, test, type Page } from "@playwright/test"
import JSZip from "jszip"
import { wordRowsFixture } from "../tests/fixtures/word-rows"
import { download, launch } from "./helpers/document-studio"

async function inspectTables(page: Page, bytes: Buffer) {
  const archive = await JSZip.loadAsync(bytes, { checkCRC32: true })
  const data = await archive.file("word/document.xml")!.async("string")
  return page.evaluate(xml => {
    const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    const root = new DOMParser().parseFromString(xml, "application/xml")
    const elements = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS(ns, name))
    return elements(root, "tbl").map(table => ({
      headerRows: elements(table, "tblHeader").length,
      rows: elements(table, "tr").map(row => elements(row, "tc").map(cell => cell.textContent)),
      codes: elements(table, "tr").map(row => elements(elements(row, "tc")[1], "shd")[0]?.getAttributeNS(ns, "fill")),
    }))
  }, data)
}

for (const width of [1366, 390, 320]) {
  test("Pega filas como texto en la segunda tabla de Word y reabre la copia a " + width + " px", async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 670 : 870 })
    const { dialog, sent, errors } = await launch(page, true)
    const buffer = Buffer.from(await wordRowsFixture())
    const original = Buffer.from(buffer)
    const before = await inspectTables(page, buffer)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "zonas.docx", mimeType: "application/octet-stream", buffer })
    const second = dialog.locator("[data-block-index]").filter({ hasText: "Tabla T2 · A1" })
    await second.click()
    const grid = dialog.getByTestId("studio-sheet")
    const cell = (address: string) => grid.locator('[data-cell="' + address + '"]')
    await expect(grid.getByLabel("Tabla", { exact: true })).toHaveValue("T2")
    const open = grid.getByRole("button", { name: "Añadir filas", exact: true })
    await expect(open).toHaveText("Filas")
    if (width < 768) {
      const targets = await grid.locator(".sheet-nav :is(button,input,select):visible").evaluateAll(items =>
        items.map(item => {
          const { width, height } = item.getBoundingClientRect()
          return Math.min(width, height)
        }))
      expect(targets.length).toBeGreaterThanOrEqual(4)
      expect(Math.min(...targets)).toBeGreaterThanOrEqual(44)
    }
    await open.focus()
    await page.keyboard.press("Enter")
    const editor = page.getByTestId("rows-dialog")
    const input = editor.getByTestId("rows-source")
    const apply = editor.getByTestId("rows-apply")
    await expect(input).toBeFocused()
    await expect(input).toHaveAccessibleName(/Pega datos sin cabecera.*3 columnas/)
    await expect(editor.getByRole("checkbox")).toHaveCount(0)
    await expect(editor).toContainText("Los valores se guardan como texto")
    await input.fill("Norte,002,=1+2")
    await expect(editor.getByRole("alert")).toContainText("3 columnas separadas por tabulaciones")
    await expect(apply).toBeDisabled()
    await input.fill("Norte\t002\t=1+2\nEste\t12,50\tSol <luz> & mar")
    const preview = editor.getByTestId("rows-preview")
    await expect(preview).toContainText("A3:C4")
    await expect(preview).toContainText("Código")
    await expect(preview.locator("td")).toHaveText(["Norte", "002", "=1+2", "Este", "12,50", "Sol <luz> & mar"])
    expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("word-rows-preview-" + width + ".png"), animations: "disabled" })
    await apply.click()
    await expect(editor).toHaveCount(0)
    await expect(cell("A3")).toBeFocused()
    await expect(cell("B3")).toHaveText("002")
    await expect(cell("C3")).toHaveText("=1+2")
    await expect(grid.getByTestId("open-formula")).toHaveCount(0)
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(cell("A3")).toHaveCount(0)
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await cell("B3").click()
    await dialog.getByTestId("studio-revision").fill("009")
    await expect(cell("B3")).toHaveText("009")
    await expect(dialog.getByRole("button", { name: "Cambios · 6", exact: true })).toBeVisible()
    await grid.scrollIntoViewIfNeeded()
    for (const area of [dialog, grid]) {
      expect(await area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    await page.screenshot({ path: info.outputPath("word-rows-grid-" + width + ".png"), animations: "disabled" })
    const output = await download(page)
    expect(buffer.equals(original)).toBe(true)
    const after = await inspectTables(page, output.buffer)
    expect(after).toEqual([before[0], {
      headerRows: 1,
      rows: [...before[1].rows, ["Norte", "009", "=1+2"], ["Este", "12,50", "Sol <luz> & mar"]],
      codes: [...before[1].codes, "F2FAFF", "F2FAFF"],
    }])
    await picker.setInputFiles(output)
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await second.click()
    await expect(cell("B3")).toHaveText("009")
    await expect(cell("C4")).toHaveText("Sol <luz> & mar")
    await expect(open).toBeEnabled()
    expect(sent("/files/upload")).toEqual([])
    expect(errors).toEqual([])
  })
}
