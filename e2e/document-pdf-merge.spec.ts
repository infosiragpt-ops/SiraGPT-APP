import { expect, test, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { degrees, PDFDocument } from "pdf-lib"
import { download, launch } from "./helpers/document-studio"

test.describe.configure({ timeout: 90_000 })
test.use({ locale: "es-PE", hasTouch: true })

async function pdf(label: string, width: number, turn = 0, withForm = false) {
  const doc = await PDFDocument.create()
  const page = doc.addPage([width, 600])
  page.setRotation(degrees(turn))
  page.drawText(label, { x: 40, y: 360 })
  if (withForm) doc.getForm().createTextField("Respuesta").addToPage(page, { x: 40, y: 80 })
  return { name: label + ".pdf", mimeType: "application/pdf", buffer: Buffer.from(await doc.save()) }
}

async function merged(page: Page) {
  const event = page.waitForEvent("download")
  await page.getByTestId("merge-download").click()
  const file = await event
  expect(await file.failure()).toBeNull()
  const buffer = await readFile(await file.path())
  const doc = await PDFDocument.load(buffer)
  return { name: file.suggestedFilename(), buffer, pages: doc.getPages().map(p => [p.getWidth(), p.getRotation().angle]) }
}

for (const width of [1366, 390, 320]) {
  test("verify a local PDF merge, change order and edit the reopened copy at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 856 })
    const { dialog, editor, uploads, sent, errors } = await launch(page, true)
    const a = await pdf("Informe", 390)
    const b = await pdf("Mapa", 455, 90)
    if (width > 700) await dialog.getByTestId("studio-picker").setInputFiles([a, b])
    else {
      await dialog.getByTestId("merge-start").tap()
      await page.getByTestId("merge-picker").setInputFiles([a, b])
    }
    const panel = page.getByTestId("pdf-merge")
    const row = panel.getByTestId("merge-input")
    const order = panel.getByRole("list", { name: "Orden de los documentos" })
    await expect(row).toHaveCount(2)
    await row.nth(1).getByRole("button", { name: "Subir el archivo 2" }).tap()
    await expect(row.first()).toContainText("Mapa.pdf")
    await expect(order).toBeVisible()
    await panel.getByRole("textbox").fill("Propuesta")
    await panel.getByTestId("merge-submit").click()
    await expect(panel.getByRole("status")).toContainText("2 páginas verificadas")
    await expect(panel.getByRole("status")).toBeInViewport({ ratio: .95 })
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    for (const control of [panel.getByTestId("merge-download"), panel.getByTestId("merge-edit"), row.nth(0)]) {
      const bounds = await control.boundingBox()
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1)
    }
    await page.screenshot({ path: info.outputPath("pdf-merge-" + width + ".png"), animations: "disabled" })
    const first = await merged(page)
    expect(first.name).toBe("Propuesta.pdf")
    expect(first.pages).toEqual([[455, 90], [390, 0]])
    // Old bytes must never remain downloadable after changing the selection.
    await row.nth(0).getByRole("button", { name: "Bajar el archivo 1" }).click()
    await expect(panel.getByTestId("merge-download")).toHaveCount(0)
    await panel.getByTestId("merge-submit").click()
    const second = await merged(page)
    expect(second.pages).toEqual([[390, 0], [455, 90]])
    await panel.getByTestId("merge-edit").click()
    await expect(panel).toHaveCount(0)
    await expect(dialog.getByTestId("studio-pdf-page")).toBeVisible()
    const direct = await download(page)
    expect(direct.name).toBe("Propuesta.pdf")
    expect(direct.buffer.equals(second.buffer)).toBe(true)
    await dialog.getByRole("button", { name: "Buscar en el PDF" }).click()
    const find = dialog.getByRole("search", { name: "Buscar en el PDF" })
    await find.getByRole("textbox").fill("Mapa")
    await find.getByRole("textbox").press("Enter")
    await expect(find.getByRole("status")).toContainText("Original 2")
    await page.keyboard.press("Escape")
    await dialog.getByRole("button", { name: "Girar 90° a la derecha" }).click()
    const turned = await download(page)
    const copy = await PDFDocument.load(turned.buffer)
    expect(copy.getPages().map(p => p.getRotation().angle)).toEqual([0, 180])
    await expect(editor).toHaveValue("Borrador del chat")
    for (const path of ["/files/upload", "/ai/generate", "/agent/task", "/chats", "/memory"]) expect(sent(path)).toEqual([])
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
  })
}

test("a disallowed PDF cannot erase the current edit or an earlier input, and cancellation keeps the source", async ({ page }) => {
  const { dialog, errors, uploads, sent } = await launch(page, true)
  const file = await pdf("Base", 340)
  await dialog.getByTestId("studio-picker").setInputFiles(file)
  await expect(dialog.getByTestId("studio-pdf-page")).toBeVisible()
  await dialog.getByRole("button", { name: "Girar 90° a la derecha" }).click()
  await dialog.getByTestId("merge-start").click()
  const panel = page.getByTestId("pdf-merge")
  const row = panel.getByTestId("merge-input")
  await expect(row.first()).toContainText("Copia actual con cambios")
  const picker = panel.getByTestId("merge-picker")
  await picker.setInputFiles(await pdf("Formulario", 450, 0, true))
  await panel.getByTestId("merge-submit").click()
  await expect(panel.getByRole("alert")).toContainText("formularios")
  await expect(panel.getByTestId("merge-download")).toHaveCount(0)
  await expect(row).toHaveCount(2)
  await row.last().getByRole("button", { name: "Quitar el archivo 2" }).click()
  await expect(panel.getByTestId("merge-submit")).toBeDisabled()
  await picker.setInputFiles({ name: "hoja.xls", mimeType: "application/octet-stream", buffer: Buffer.from("synthetic") })
  await expect(panel.getByRole("alert")).toContainText("solo archivos PDF")
  await expect(row).toHaveCount(1)
  await picker.setInputFiles(await pdf("Anexo", 475))
  await panel.getByTestId("merge-submit").click()
  expect((await merged(page)).pages).toEqual([[340, 90], [475, 0]])
  page.once("dialog", modal => void modal.dismiss())
  await panel.getByTestId("merge-edit").click()
  await expect(panel).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  const current = await download(page)
  expect(current.name).toBe("Base-v2.pdf")
  const restored = await PDFDocument.load(current.buffer)
  expect(restored.getPageCount()).toBe(1)
  expect(restored.getPage(0).getRotation().angle).toBe(90)
  expect((await PDFDocument.load(file.buffer)).getPage(0).getRotation().angle).toBe(0)
  expect(uploads).toEqual([])
  expect(sent("/agent/task")).toEqual([])
  expect(errors).toEqual([])
})
