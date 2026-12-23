import { expect, test, type Locator, type Page } from "@playwright/test"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { join } from "node:path"
import { writeFile, mkdir } from "node:fs/promises"
import { createHash } from "node:crypto"
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName } from "pdf-lib"
import { download, launch } from "./helpers/document-studio"

test.describe.configure({ timeout: 120_000 })
test.use({ locale: "es-PE", hasTouch: true })
const hash = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex")
const note = "Verificar la segunda cifra 🧭."

async function original() {
  const source = await PDFDocument.create()
  source.addPage([360, 540]).drawText("Ficha anterior")
  const page = source.addPage([420, 680])
  page.setCropBox(20, 30, 360, 600)
  page.drawText("Informe de resultados", { x: 56, y: 549, size: 23 })
  page.drawText("Meta de ventas", { x: 56, y: 464, size: 16 })
  page.drawText("Meta de ventas", { x: 56, y: 321, size: 16 })
  source.addPage([400, 500]).drawText("Anexo")
  return Buffer.from(await source.save())
}

async function draw(page: Page, root: Locator, finger: boolean) {
  const target = root.getByTestId("pdf-draw")
  await target.evaluate(el => el.scrollIntoView({ block: "center" }))
  const rect = (await target.boundingBox())!
  const point = (x: number, y: number) => ({ x: rect.x + x * rect.width, y: rect.y + y * rect.height })
  const from = point(.08, .468), until = point(.73, .544)
  if (!finger) {
    await page.mouse.move(until.x, until.y)
    await page.mouse.down()
    await page.mouse.move(from.x, from.y, { steps: 10 })
    await page.mouse.up()
    return
  }
  const session = await page.context().newCDPSession(page)
  try {
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] })
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [until] })
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  } finally { await session.detach() }
}


for (const width of [1366, 390, 320]) {
  test("PDF highlight stays on the second phrase after crop, rotation and extraction at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 920 })
    const { dialog, uploads, errors, sent } = await launch(page, true)
    const input = await original()
    const before = hash(input)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "metas.pdf", mimeType: "application/pdf", buffer: input })
    const button = (name: string) => dialog.getByRole("button", { name, exact: true })
    const canvas = dialog.getByTestId("studio-pdf-page")
    const mark = dialog.getByTestId("pdf-highlight")
    const block = (index: number) => dialog.locator('[data-block-index="' + index + '"]')
    const include = dialog.getByTestId("studio-pdf-include")
    await block(1).click()
    await expect(canvas).toBeVisible()
    await button("Ampliar página").click()
    await button("Resaltar").click()
    await draw(page, dialog, width !== 1366)
    await expect(mark).toHaveCount(1)
    await expect(dialog.getByTestId("studio-download")).toBeEnabled()
    await expect(include).toBeDisabled()
    await button("Verde").click()
    const comment = dialog.getByLabel("Comentario del resaltado")
    await comment.fill(note)
    await button("Reducir página").click()
    await canvas.evaluate(el => el.scrollIntoView({ block: "center" }))
    await page.screenshot({ path: info.outputPath("highlight-" + width + ".png") })
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await button("Quitar resaltado").click()
    await expect(mark).toHaveCount(0)
    await expect(include).toBeEnabled()
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await button("Deshacer").click()
    await expect(comment).toHaveValue(note)
    await button("Girar 90° a la derecha").click()
    await expect(mark).toBeVisible()
    const relative = await mark.evaluate(el => {
      const m = el.getBoundingClientRect()
      const page = el.parentElement!.getBoundingClientRect()
      return [(m.x - page.x) / page.width, (m.y - page.y) / page.height, m.width / page.width, m.height / page.height]
    })
    for (const [i, expected] of [.456, .08, .076, .65].entries()) {
      expect(Math.abs(relative[i] - expected)).toBeLessThan(.012)
    }
    await dialog.getByLabel("Mover a la posición").selectOption("0")
    await block(0).click()
    await expect(mark).toHaveCount(0)
    await include.uncheck()
    await block(1).click()
    await expect(comment).toHaveValue(note)
    await expect(dialog.getByTestId("studio-pdf")).toContainText("Original 2 · Copia 1 de 2")
    const prompts: string[] = []
    page.once("dialog", async prompt => { prompts.push(prompt.message()); await prompt.dismiss() })
    await dialog.getByTestId("studio-attach").click()
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain("comentarios en los resaltados")
    expect(uploads).toEqual([])

    const result = await download(page)
    expect(result.name).toBe("metas-v2.pdf")
    const pdf = await PDFDocument.load(result.buffer)
    expect(pdf.getPageCount()).toBe(2)
    const target = pdf.getPage(0)
    expect(target.getRotation().angle).toBe(90)
    const annot = target.node.Annots()!.lookup(0, PDFDict)
    expect(annot.get(PDFName.of("P"))).toBe(target.ref)
    expect(annot.lookup(PDFName.of("Subtype"))).toBe(PDFName.of("Highlight"))
    expect(annot.lookup(PDFName.of("Contents"), PDFHexString).decodeText()).toBe(note)
    expect(annot.lookup(PDFName.of("C"), PDFArray).asArray().map(Number)).toEqual([.17, .85, .51])
    if (process.env.SIRA_TEST_PDF === "1") {
      const dir = info.outputPath("native")
      await mkdir(dir)
      await writeFile(join(dir, "source.pdf"), input)
      await writeFile(join(dir, "copy.pdf"), result.buffer)
      await promisify(execFile)("python3", ["-B", "scripts/workspace-qa/check-pdf-marks.py", dir], { timeout: 30_000 })
    }
    await picker.setInputFiles(result)
    await expect(dialog.getByTestId("studio-pdf")).toContainText("Original 1 · Copia 1 de 2")
    await expect(mark).toHaveCount(0)
    await expect(canvas).toBeVisible()
    await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext("2d")!
      const [r, g, b] = ctx.getImageData(.49 * el.width, .61 * el.height, 1, 1).data
      return g > r + 12 && g > b + 5
    })).toBe(true)
    expect(hash(input)).toBe(before)
    for (const endpoint of ["/agent/task", "/files/upload", "/ai/generate", "/chats", "/memory"]) expect(sent(endpoint)).toEqual([])
    expect(uploads).toEqual([])
    expect(errors).toEqual([])
  })
}


test("keyboard editing, cancellation and multiple highlights keep independent notes and bounds", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 920 })
  const { dialog, errors } = await launch(page, true)
  const input = await original()
  await dialog.getByTestId("studio-picker").setInputFiles({ name: "metas.pdf", mimeType: "application/pdf", buffer: input })
  const button = (name: string) => dialog.getByRole("button", { name, exact: true })
  const comment = dialog.getByLabel("Comentario del resaltado")
  const add = button("Añadir al centro")
  await button("Resaltar").press("Enter")
  await button("Cancelar selección").press("Enter")
  await expect(dialog.getByTestId("studio-download")).toBeDisabled()
  await button("Resaltar").press("Enter")
  await add.press("Enter")
  const mark = dialog.getByTestId("pdf-highlight")
  await expect(mark).toBeFocused()
  await mark.press("ArrowLeft")
  await mark.press("Shift+ArrowDown")
  await dialog.getByText("Posición y tamaño (%)").click()
  await expect(dialog.getByLabel("Izquierda", { exact: true })).toHaveValue("24.5")
  await expect(dialog.getByLabel("Alto", { exact: true })).toHaveValue("10.5")
  const y = dialog.getByLabel("Arriba", { exact: true })
  await y.fill("8.51")
  await y.press("Enter")
  await expect(y).toHaveValue("8.51")
  await comment.fill("Primero")
  await button("Resaltar").press("Enter")
  await button("Azul").press("Enter")
  await add.press("Enter")
  await expect(mark).toHaveCount(2)
  await comment.fill("Segundo")
  await dialog.getByLabel("Elegir resaltado de esta página").selectOption("0")
  await expect(comment).toHaveValue("Primero")
  await button("Quitar resaltado").click()
  await expect(comment).toHaveValue("Segundo")
  await expect(button("Azul")).toHaveAttribute("aria-pressed", "true")
  await button("Deshacer").click()
  const output = await PDFDocument.load((await download(page)).buffer)
  const marks = output.getPage(0).node.Annots()!
  expect(marks.size()).toBe(2)
  const contents = (i: number) => marks.lookup(i, PDFDict).lookup(PDFName.of("Contents"), PDFHexString).decodeText()
  expect([contents(0), contents(1)]).toEqual(["Primero", "Segundo"])
  expect(errors).toEqual([])
})
