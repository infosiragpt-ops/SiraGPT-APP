import { expect, test, type Locator } from "@playwright/test"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { writeFile, mkdir } from "node:fs/promises"
import { join } from "node:path"
import { PDFDocument, PDFDict, PDFHexString, PDFName } from "pdf-lib"
import { download, launch } from "./helpers/document-studio"

test.describe.configure({ timeout: 110_000 })
test.use({ locale: "es-PE", hasTouch: true })

async function source() {
  const doc = await PDFDocument.create()
  doc.addPage([420, 560]).drawText("Lima", { x: 60, y: 440, size: 26 })
  const page = doc.addPage([460, 720])
  page.setCropBox(20, 30, 380, 600)
  page.drawText("Rutas comerciales", { x: 55, y: 552, size: 27 })
  page.drawText("Lima y Lima", { x: 55, y: 363, size: 32 })
  page.drawText("Destino sur", { x: 55, y: 72, size: 18 })
  doc.addPage([400, 500]).drawRectangle({ x: 50, y: 90, width: 180, height: 50 })
  return Buffer.from(await doc.save())
}

async function relative(node: Locator) {
  return node.evaluate(el => {
    const m = el.getBoundingClientRect(), page = el.parentElement!.getBoundingClientRect()
    return [(m.x - page.x) / page.width, (m.y - page.y) / page.height, m.width / page.width, m.height / page.height]
  })
}

for (const width of [1366, 390, 320]) {
  test("find the second occurrence on a line and save only that native mark at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 700 ? 920 : 844 })
    const { dialog, errors, sent, uploads } = await launch(page, true)
    const original = await source()
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "rutas.pdf", mimeType: "application/pdf", buffer: original })
    const button = (name: string) => dialog.getByRole("button", { name, exact: true })
    const canvas = dialog.getByTestId("studio-pdf-page")
    const block = (i: number) => dialog.locator('[data-block-index="' + i + '"]')
    const hit = dialog.getByTestId("pdf-find-hit")
    const mark = dialog.getByTestId("pdf-highlight")
    const bar = dialog.getByRole("search", { name: "Buscar en el PDF" })
    const input = bar.getByRole("textbox", { name: "Texto del PDF" })
    const status = bar.getByRole("status")
    await expect(canvas).toBeVisible()
    if (width === 1366) await button("Ampliar página").press("Control+f")
    else await button("Buscar en el PDF").tap()
    await expect(input).toBeFocused()
    await input.fill("LÍMA")
    await input.press("Enter")
    await expect(status).toContainText("1 de 3 · Original 1")
    await expect(status).toContainText("Una página sin texto legible")
    await expect(hit).toHaveAttribute("data-exact", "true")
    await input.press("Shift+Enter")
    await expect(status).toContainText("3 de 3 · Original 2")
    await expect(input).toBeFocused()
    await expect(hit).toHaveAttribute("data-exact", "true")
    await button("Coincidencia anterior").click()
    await expect(status).toContainText("2 de 3 · Original 2")
    await expect(hit).toBeVisible()
    const first = await relative(hit)
    await button("Siguiente coincidencia").click()
    await expect(status).toContainText("3 de 3 · Original 2")
    const second = await relative(hit)
    expect(second[0]).toBeGreaterThan(first[0] + first[2])
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await expect(mark).toHaveCount(0)
    await input.press("Escape")
    await expect(bar).toHaveCount(0)
    await expect(hit).toHaveCount(0)
    await expect(button("Buscar en el PDF")).toBeFocused()
    await dialog.getByLabel("Mover a la posición").selectOption("0")
    await button("Buscar en el PDF").click()
    await expect(input).toHaveValue("")
    await input.fill("Lima")
    await input.press("Enter")
    await expect(status).toContainText("1 de 3 · Original 2")
    await block(0).click()
    await expect(hit).toHaveCount(0)
    await dialog.getByTestId("studio-pdf-include").uncheck()
    await expect(hit).toHaveCount(0)
    await expect(status).toContainText("Busca en el texto")
    await input.press("Enter")
    await expect(status).toContainText("1 de 2 · Original 2")
    await input.press("Enter")
    await expect(status).toContainText("2 de 2 · Original 2")
    await expect(hit).toHaveAttribute("data-exact", "true")
    await page.screenshot({ path: info.outputPath("pdf-find-" + width + ".png"), animations: "disabled" })
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await button("Girar 90° a la derecha").click()
    await expect(hit).toBeVisible()
    const rotated = await relative(hit)
    for (const [i, value] of [1 - second[1] - second[3], second[0], second[3], second[2]].entries()) {
      expect(Math.abs(rotated[i] - value)).toBeLessThan(.012)
    }
    await button("Resaltar coincidencia").click()
    await expect(button("Ya resaltada")).toBeDisabled()
    await expect(mark).toHaveCount(1)
    expect(await relative(mark)).toEqual(rotated)
    await button("Deshacer").click()
    await expect(mark).toHaveCount(0)
    await button("Rehacer").click()
    await expect(mark).toHaveCount(1)
    await dialog.getByLabel("Comentario del resaltado").fill("Confirmar el destino")
    await input.fill(".*")
    await input.press("Enter")
    await expect(status).toContainText("Sin coincidencias")
    await expect(hit).toHaveCount(0)
    await button("Cerrar búsqueda en PDF").click()
    const result = await download(page)
    const output = await PDFDocument.load(result.buffer)
    expect(output.getPageCount()).toBe(2)
    expect(output.getPage(0).getRotation().angle).toBe(90)
    const notes = output.getPage(0).node.Annots()!
    expect(notes.size()).toBe(1)
    expect(notes.lookup(0, PDFDict).lookup(PDFName.of("Contents"), PDFHexString).decodeText()).toBe("Confirmar el destino")
    if (process.env.SIRA_TEST_PDF === "1") {
      const dir = info.outputPath("native")
      await mkdir(dir)
      await writeFile(join(dir, "source.pdf"), original)
      await writeFile(join(dir, "copy.pdf"), result.buffer)
      await promisify(execFile)("python3", ["-B", "scripts/workspace-qa/check-pdf-find.py", dir], { timeout: 30_000 })
    }
    for (const path of ["/files/upload", "/ai/generate", "/agent/task", "/chats", "/memory"]) expect(sent(path)).toEqual([])
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
  })
}

for (const width of [1366, 390]) {
  test("keep zoom and the next search target visible over page breaks at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 700 : 750 })
    const { dialog, errors } = await launch(page, true)
    await dialog.getByTestId("studio-picker").setInputFiles({ name: "rutas.pdf", mimeType: "application/pdf", buffer: await source() })
    await dialog.getByRole("button", { name: "Ampliar página" }).click()
    await dialog.getByRole("button", { name: "Buscar en el PDF" }).click()
    const input = dialog.getByRole("textbox", { name: "Texto del PDF" })
    for (const text of ["Destino sur", "Rutas comerciales", "Lima"]) {
      await input.fill(text)
      await input.press("Enter")
      const hit = dialog.getByTestId("pdf-find-hit")
      await expect(hit).toHaveAttribute("data-exact", "true")
      await expect(dialog.locator(".studio-pdf-preview")).toHaveAttribute("data-zoom", "true")
      await expect(input).toBeInViewport({ ratio: .95 })
      await expect(hit).toBeInViewport({ ratio: .95 })
      await expect.poll(() => hit.evaluate(el => el.getBoundingClientRect().top -
        el.closest(".studio-pdf")!.querySelector('[role="search"]')!.getBoundingClientRect().bottom)).toBeGreaterThan(0)
    }
    expect(errors).toEqual([])
  })
}
