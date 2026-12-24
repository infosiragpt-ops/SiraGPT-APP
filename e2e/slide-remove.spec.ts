import { expect, test } from "@playwright/test"
import { createHash } from "node:crypto"
import JSZip from "jszip"
import Presentation from "pptxgenjs"
import { download, launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })

async function deck(linked = false) {
  const ppt = new Presentation()
  ppt.layout = "LAYOUT_WIDE"
  ppt.author = "QA"
  for (const [index, text] of ["Inicio", "Anexo interno", "Resultados"].entries()) {
    const slide = ppt.addSlide()
    slide.addText(text, { x: 1, y: 1, w: 9, h: 1, fontSize: 36, bold: true })
    slide.addNotes("Nota de " + text)
    if (!index && linked) {
      slide.addText("Visitar otra página", { x: 1, y: 2, w: 5, h: 1, hyperlink: { slide: 2 } })
    }
  }
  const buffer = await ppt.write({ outputType: "nodebuffer", compression: true }) as Buffer
  return { name: "Estudio.pptx", mimeType: "application/octet-stream", buffer }
}

for (const width of [1366, 390, 320]) {
  test("removes only the confirmed slide in display order and can undo, redo and reopen at " + width, async ({ page }, info) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height: width === 320 ? 640 : 860 })
    const { dialog, errors, sent, editor } = await launch(page, true)
    const original = await deck()
    const digest = () => createHash("sha256").update(original.buffer).digest("hex")
    const first = digest()
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles(original)
    const rail = dialog.getByTestId("slide-order")
    const titles = rail.locator("[data-slide-id] strong")
    const remove = rail.getByTestId("slide-remove")
    const confirm = page.getByTestId("slide-remove-confirm")
    const submit = confirm.getByRole("button", { name: "Quitar de la copia" })
    const text = dialog.getByTestId("studio-revision")
    await expect(titles).toHaveText(["Inicio", "Anexo interno", "Resultados"])
    await rail.locator('[data-slide-id="2"]').click()
    await text.fill("Resultados revisados")
    await rail.locator('[data-slide-id="1"]').click()
    await rail.getByTestId("slide-earlier").click()
    await expect(titles).toHaveText(["Anexo interno", "Inicio", "Resultados revisados"])

    await remove.click()
    await expect(confirm).toContainText("¿Quitar la diapositiva 1 de la copia?")
    await expect(confirm).toContainText("Anexo interno")
    await expect(confirm.getByRole("button", { name: "Conservar" })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(confirm).not.toBeVisible()
    await expect(remove).toBeFocused()
    await expect(titles).toHaveCount(3)

    await remove.click()
    await expect(submit).toBeVisible()
    await page.screenshot({ path: info.outputPath("slide-remove-" + width + ".png"), animations: "disabled" })
    for (const box of [dialog, rail, rail.locator(".studio-order-bar"), confirm]) {
      expect(await box.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    }
    await submit.click()
    await expect(titles).toHaveText(["Inicio", "Resultados revisados"])
    await expect(text).toHaveValue("Inicio")
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(titles).toHaveText(["Anexo interno", "Inicio", "Resultados revisados"])
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(titles).toHaveText(["Inicio", "Resultados revisados"])

    const saved = await download(page)
    const archive = await JSZip.loadAsync(saved.buffer, { checkCRC32: true })
    expect(archive.file(/^ppt\/slides\/slide\d+\.xml$/)).toHaveLength(2)
    expect(archive.file(/^ppt\/notesSlides\/notesSlide\d+\.xml$/)).toHaveLength(2)
    const parts = await Promise.all(archive.file(/\.(?:xml|rels)$/).map(p => p.async("string")))
    expect(parts.join(" ")).not.toContain("Anexo interno")
    expect(parts.join(" ")).toContain("Nota de Resultados")
    expect(digest()).toBe(first)
    await picker.setInputFiles(saved)
    await expect(titles).toHaveText(["Inicio", "Resultados revisados"])
    await rail.locator('[data-slide-id="1"]').click()
    await dialog.getByTestId("speaker-toggle").click()
    await expect(dialog.getByTestId("speaker-text")).toHaveValue("Nota de Resultados")
    await remove.click()
    await submit.click()
    await expect(remove).toHaveCount(0)
    await expect(text).toHaveValue("Inicio")
    await expect(editor).toHaveValue("Borrador del chat")
    expect(sent("/files/upload")).toHaveLength(0)
    expect(sent("/ai/generate")).toHaveLength(0)
    expect(errors).toEqual([])
  })
}

test("a live internal link prevents an unsafe removal without discarding other edits", async ({ page }) => {
  const { dialog, errors } = await launch(page, true)
  await dialog.getByTestId("studio-picker").setInputFiles(await deck(true))
  const rail = dialog.getByTestId("slide-order")
  await dialog.getByTestId("studio-revision").fill("Inicio revisado")
  await rail.locator('[data-slide-id="1"]').click()
  await rail.getByTestId("slide-remove").click()
  await page.getByRole("button", { name: "Quitar de la copia" }).click()
  await expect(dialog).toContainText("No se pudo quitar esta diapositiva")
  await expect(rail.locator("[data-slide-id] strong")).toHaveText(["Inicio revisado", "Anexo interno", "Resultados"])
  const saved = await download(page)
  const archive = await JSZip.loadAsync(saved.buffer, { checkCRC32: true })
  expect(archive.file(/^ppt\/slides\/slide\d+\.xml$/)).toHaveLength(3)
  expect(await archive.file("ppt/slides/_rels/slide1.xml.rels")!.async("string")).toContain("slide2.xml")
  expect(errors).toEqual([])
})
