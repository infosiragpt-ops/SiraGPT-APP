import { expect, test } from "@playwright/test"
import JSZip from "jszip"
import { posix } from "node:path"
import Presentation from "pptxgenjs"
import { photo } from "./helpers/office-pictures"
import { download, launch } from "./helpers/document-studio"

test.use({ locale: "es-PE", hasTouch: true })
test.describe.configure({ timeout: 100_000 })

async function deck(onlyPhoto = false) {
  const initial = await photo()
  const pptx = new Presentation()
  pptx.layout = "LAYOUT_WIDE"
  pptx.author = "QA"
  const data = "data:image/png;base64," + initial.buffer.toString("base64")
  for (const title of onlyPhoto ? ["Foto"] : ["Plan", "Seguimiento"]) {
    const slide = pptx.addSlide()
    if (!onlyPhoto) {
      slide.addText(title, { x: 1, y: .5, w: 10, h: .75, bold: true, fontSize: 36 })
      slide.addNotes("Notas " + title)
    }
    slide.addImage({ data, objectName: title + " A", x: 1, y: 2, w: 5, h: 3 })
  }
  const archive = await JSZip.loadAsync(await pptx.write({ outputType: "nodebuffer", compression: true }) as Buffer)
  if (!onlyPhoto) {
    // Deliberately make all three drawings share one bitmap and two of
    // them the same relationship. Swapping media bytes alone breaks both.
    const rels = "ppt/slides/_rels/slide2.xml.rels"
    const target = await archive.file(rels)!.async("string")
    expect(target).toContain("image-2-1.png")
    archive.file(rels, target.replace("image-2-1.png", "image-1-1.png"))
    archive.remove("ppt/media/image-2-1.png")
    const slide = "ppt/slides/slide1.xml"
    const xml = await archive.file(slide)!.async("string")
    const clone = xml.match(/<p:pic>[\s\S]*?<\/p:pic>/)![0]
      .replace(/cNvPr id="\d+"/, 'cNvPr id="78"').replace("Plan A", "Plan B")
      .replace('x="914400"', 'x="6400800"')
    archive.file(slide, xml.replace("</p:spTree>", clone + "</p:spTree>"))
  }
  const buffer = await archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
  return { name: "Horizonte.pptx", mimeType: "application/octet-stream", buffer }
}

// Read the part actually referenced by the drawing without using the product
// picture resolver or trusting a matching file somewhere under ppt/media.
async function pictures(buffer: Buffer, number: number) {
  const archive = await JSZip.loadAsync(buffer, { checkCRC32: true })
  const rels = await archive.file("ppt/slides/_rels/slide" + number + ".xml.rels")!.async("string")
  const body = await archive.file("ppt/slides/slide" + number + ".xml")!.async("string")
  const bytes: Buffer[] = []
  for (const [pic] of body.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)) {
    const rel = pic.match(/r:embed="([^"]+)"/)![1]
    const edge = rels.match(/<Relationship\b[^>]*>/g)!.find(node => node.includes('Id="' + rel + '"'))!
    const path = posix.join("ppt/slides", edge.match(/Target="([^"]+)"/)![1])
    bytes.push(await archive.file(path)!.async("nodebuffer"))
  }
  return bytes
}

for (const width of [1366, 390, 320]) {
  test("change one of three shared images in the edited slide order at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 860 })
    const { dialog, sent, errors, editor } = await launch(page, true)
    const file = await deck()
    const initial = await photo()
    const update = await photo(true)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles(file)
    const rail = dialog.getByTestId("slide-order")
    const titles = rail.locator("[data-slide-id] strong")
    await expect(titles).toHaveText(["Plan", "Seguimiento"])
    const text = dialog.getByTestId("studio-revision")
    await text.fill("Plan revisado")
    await rail.locator('[data-slide-id="1"]').click()
    await rail.getByTestId("slide-earlier").click()
    await expect(titles).toHaveText(["Seguimiento", "Plan revisado"])
    await dialog.getByTestId("picture-start").click()
    const panel = page.getByTestId("studio-slide-picture")
    const choices = panel.getByRole("combobox")
    const next = panel.getByRole("button", { name: "Imagen siguiente" })
    const prev = panel.getByRole("button", { name: "Imagen anterior" })
    await expect(choices.locator("option")).toHaveCount(3)
    await expect(choices.locator("option").first()).toContainText("Seguimiento A")
    await expect(prev).toBeDisabled()
    await next.click()
    await next.click()
    await expect(next).toBeDisabled()
    await prev.click()
    await expect(choices).toHaveValue("1")
    await expect(panel).toContainText("diapositiva 2")
    const submit = panel.getByTestId("picture-submit")
    await expect(submit).toBeDisabled()
    await panel.getByTestId("picture-picker").setInputFiles(update)
    await expect(submit).toBeEnabled()
    await expect(panel.locator("img")).toHaveCount(2)
    for (const section of [dialog, panel, panel.locator(".picture-scroll")]) {
      expect(await section.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    await expect(submit).toBeInViewport({ ratio: .98 })
    await page.screenshot({ path: info.outputPath("picture-" + width + ".png"), animations: "disabled" })
    page.once("dialog", modal => void modal.accept())
    await submit.click()
    await expect(panel).toHaveCount(0)
    await expect(text).toHaveValue("Plan revisado")
    await expect(dialog.getByRole("status").filter({ hasText: "Se cambió la imagen" })).toContainText("diapositiva 2")
    const copy = await download(page)
    expect(copy.name).toBe("Horizonte-v2.pptx")
    expect(await pictures(copy.buffer, 1)).toEqual([update.buffer, initial.buffer])
    expect(await pictures(copy.buffer, 2)).toEqual([initial.buffer])
    expect(await pictures(file.buffer, 1)).toEqual([initial.buffer, initial.buffer])
    await picker.setInputFiles(copy)
    await expect(titles).toHaveText(["Seguimiento", "Plan revisado"])
    await rail.locator('[data-slide-id="1"]').click()
    await dialog.getByTestId("speaker-toggle").click()
    await expect(dialog.getByTestId("speaker-text")).toHaveValue("Notas Plan")
    await expect(editor).toHaveValue("Borrador del chat")
    expect(sent("/files/upload")).toHaveLength(0)
    expect(sent("/ai/generate")).toHaveLength(0)
    expect(errors).toEqual([])
  })
}

test("an invalid or unchanged replacement never arms a stale photo or discards text", async ({ page }) => {
  const { dialog, errors, uploads } = await launch(page, true)
  const picker = dialog.getByTestId("studio-picker")
  await picker.setInputFiles(await deck())
  const text = dialog.getByTestId("studio-revision")
  await text.fill("Guardar el título")
  const start = dialog.getByTestId("picture-start")
  await start.click()
  const panel = page.getByTestId("studio-slide-picture")
  const upload = panel.getByTestId("picture-picker")
  const submit = panel.getByTestId("picture-submit")
  const change = await photo(true)
  await upload.setInputFiles(change)
  await expect(submit).toBeEnabled()
  await upload.setInputFiles({ ...change, buffer: Buffer.from("Datos de prueba sin imagen") })
  await expect(panel.getByRole("alert")).toContainText("No se pudo abrir")
  await expect(panel.locator("img")).toHaveCount(1)
  await expect(submit).toBeDisabled()
  await upload.setInputFiles(await photo())
  await submit.click()
  await expect(panel.getByRole("alert")).toContainText("idéntica")
  await upload.setInputFiles(change)
  page.once("dialog", modal => void modal.dismiss())
  await submit.click()
  await expect(submit).toBeEnabled()
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(text).toHaveValue("Guardar el título")
  const saved = await download(page)
  const original = await photo()
  expect(await pictures(saved.buffer, 1)).toEqual([original.buffer, original.buffer])
  expect(uploads).toEqual([])
  expect(errors).toEqual([])
})

test("an image-only presentation can be replaced and reopened without inventing text", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { dialog, errors, uploads } = await launch(page, true)
  const picker = dialog.getByTestId("studio-picker")
  const file = await deck(true)
  await picker.setInputFiles(file)
  await expect(dialog).toContainText("no contiene texto editable")
  await expect(dialog.getByTestId("studio-revision")).toHaveCount(0)
  await expect(dialog.getByTestId("studio-download")).toBeDisabled()
  const start = dialog.getByTestId("picture-start")
  await start.click()
  const panel = page.getByTestId("studio-slide-picture")
  const update = await photo(true)
  await panel.getByTestId("picture-picker").setInputFiles(update)
  await panel.getByTestId("picture-submit").click()
  await expect(panel).toHaveCount(0)
  const saved = await download(page)
  expect(await pictures(saved.buffer, 1)).toEqual([update.buffer])
  await picker.setInputFiles(saved)
  await start.click()
  await expect(panel.getByRole("combobox").locator("option")).toHaveCount(1)
  await expect(panel.getByRole("button", { name: "Imagen siguiente" })).toBeDisabled()
  await expect(panel.locator("img")).toHaveJSProperty("naturalWidth", 400)
  await expect(panel.locator("img")).toHaveJSProperty("naturalHeight", 240)
  expect(uploads).toEqual([])
  expect(errors).toEqual([])
})
