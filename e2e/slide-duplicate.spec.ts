import { expect, test, type TestInfo } from "@playwright/test"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import JSZip from "jszip"
import Presentation from "pptxgenjs"
import { download, launch } from "./helpers/document-studio"

const run = promisify(execFile)
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
test.use({ locale: "es-PE" })

async function example(animated = false) {
  const deck = new Presentation()
  deck.layout = "LAYOUT_WIDE"
  deck.author = "QA"
  const first = deck.addSlide()
  first.addText("Balance", { x: 1, y: .7, w: 10, h: 1, fontSize: 32, bold: true })
  first.addText("Entrada", { x: 1, y: 2, w: 6, h: 1 })
  first.addText("Entrada", { x: 1, y: 4, w: 6, h: 1 })
  first.addText("Referencia", { x: 1, y: 6, w: 6, h: .7, hyperlink: { url: "https://ejemplo.invalid/estudio" } })
  first.addImage({ x: 10, y: .8, w: 1, h: 1, data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" })
  first.addNotes("Notas del balance")
  const last = deck.addSlide()
  last.addText("Cierre", { x: 1, y: 1, w: 10, h: 1, fontSize: 32 })
  const source = await deck.write({ outputType: "nodebuffer", compression: true }) as Buffer
  const zip = await JSZip.loadAsync(source)
  if (animated) {
    const name = "ppt/slides/slide1.xml"
    zip.file(name, (await zip.file(name)!.async("string")).replace("</p:sld>", "<p:timing/></p:sld>"))
  }
  return { name: "Balance.pptx", mimeType: "application/octet-stream", buffer: animated ? await zip.generateAsync({ type: "nodebuffer" }) : source }
}

async function render(info: TestInfo, original: Buffer, updated: Buffer, kind: string) {
  const folder = info.outputPath(kind)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "source.pptx"), original)
  await writeFile(join(folder, "updated.pptx"), updated)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", HOME: folder, TMPDIR: folder, LANG: "C.UTF-8", PATH: process.env.PATH }
  const profile = pathToFileURL(join(folder, "profile")).href
  await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore",
    "--convert-to", "pdf", "--outdir", folder, join(folder, "updated.pptx")], { env, timeout: 45_000 })
  const result = await run("python3", ["-I", "-B", "scripts/workspace-qa/check-slide-duplicate.py", folder, kind],
    { env, timeout: 20_000 })
  expect(result.stdout.trim()).toBe("OK")
}

for (const width of [1366, 390, 320]) {
  test("forks an imported slide with pending edits, keeps links and notes, and reopens at " + width, async ({ page }, info) => {
    test.setTimeout(130_000)
    await page.setViewportSize({ width, height: width === 320 ? 640 : 868 })
    const { dialog, editor, errors, sent } = await launch(page, true)
    const original = await example()
    const digest = hash(original.buffer)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles(original)
    const rail = dialog.getByTestId("slide-order")
    const titles = rail.locator("[data-slide-id] strong")
    const duplicate = rail.getByRole("button", { name: "Duplicar diapositiva" })
    const text = dialog.getByTestId("studio-revision")
    const selected = rail.locator("[aria-pressed=true]")
    const note = dialog.getByTestId("speaker-text")
    const toggle = dialog.getByTestId("speaker-toggle")
    await expect(titles).toHaveText(["Balance", "Cierre"])
    await dialog.locator('[data-block-index="2"]').click()
    await expect(text).toHaveValue("Entrada")
    await text.fill("Previsión")
    await toggle.click()
    await note.fill("Para la reunión")
    await dialog.getByLabel("Buscar texto o posición").fill("Previsión")
    await duplicate.click()
    await expect(titles).toHaveText(["Balance", "Balance", "Cierre"])
    await expect(selected).toHaveAttribute("data-slide-id", "2")
    await expect(rail).toContainText("Copia")
    await expect(text).toHaveValue("Balance")
    await expect(dialog.getByLabel("Buscar texto o posición")).toHaveValue("")
    await dialog.getByRole("button", { name: "Deshacer" }).click()
    await expect(titles).toHaveText(["Balance", "Cierre"])
    await dialog.getByRole("button", { name: "Rehacer" }).click()
    await expect(selected).toHaveAttribute("data-slide-id", "2")
    await text.fill("Alternativa")
    await toggle.click()
    await expect(note).toHaveValue("Para la reunión")
    await note.fill("Solo para la alternativa")
    await toggle.click()
    await dialog.locator('[data-block-index="7"]').click()
    await expect(text).toHaveValue("Previsión")
    await text.fill("Escenario alto")
    await expect(titles).toHaveText(["Balance", "Alternativa", "Cierre"])
    await duplicate.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath("duplicate-" + width + ".png"), animations: "disabled" })
    for (const el of [dialog, rail, rail.locator(".studio-order-bar")]) {
      expect(await el.evaluate(e => e.scrollWidth - e.clientWidth), await el.getAttribute("class") || "dialog").toBeLessThanOrEqual(1)
    }
    if (width <= 390) {
      const smallest = await rail.locator(".studio-order-bar button").evaluateAll(items =>
        Math.min(...items.flatMap(item => [item.clientWidth, item.clientHeight])))
      expect(smallest).toBeGreaterThanOrEqual(44)
      if (width === 320) expect(await rail.getByRole("status").evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el.firstChild!)
        return range.getClientRects().length
      })).toBe(1)
    }
    const result = await download(page)
    expect(hash(original.buffer)).toBe(digest)
    const zip = await JSZip.loadAsync(result.buffer, { checkCRC32: true })
    expect(zip.file(/^ppt\/media\/.+\.png$/i)).toHaveLength(1)
    const relations = await zip.file("ppt/slides/_rels/slide3.xml.rels")!.async("string")
    expect(relations).toContain("https://ejemplo.invalid/estudio")
    expect(relations).toContain("../notesSlides/notesSlide3.xml")
    await picker.setInputFiles(result)
    await expect(titles).toHaveText(["Balance", "Alternativa", "Cierre"])
    await expect(selected).toHaveAttribute("data-slide-id", "0")
    await toggle.click()
    await expect(note).toHaveValue("Para la reunión")
    await rail.locator('[data-slide-id="1"]').click()
    await toggle.click()
    await expect(note).toHaveValue("Solo para la alternativa")
    await expect(editor).toHaveValue("Borrador del chat")
    if (width === 1366) await render(info, original.buffer, result.buffer, "text")
    for (const url of ["/files/upload", "/ai/generate", "/memory", "/chats", "ejemplo.invalid"]) expect(sent(url)).toHaveLength(0)
    expect(errors).toEqual([])
  })
}


test("keeps the previous revision intact when a slide depends on an unsupported animation", async ({ page }) => {
  const { dialog, errors } = await launch(page, true)
  await dialog.getByTestId("studio-picker").setInputFiles(await example(true))
  const duplicate = dialog.getByTestId("slide-duplicate")
  const input = dialog.getByTestId("studio-revision")
  const titles = dialog.locator("[data-slide-id] strong")
  await input.fill("Balance previo")
  await duplicate.click()
  await expect(dialog).toContainText("No se pudo duplicar esta diapositiva")
  await expect(titles).toHaveText(["Balance previo", "Cierre"])
  await expect(input).toHaveValue("Balance previo")
  await expect(duplicate).toBeEnabled()
  await dialog.locator('[data-slide-id="1"]').click()
  await duplicate.click()
  await expect(titles).toHaveText(["Balance previo", "Cierre", "Cierre"])
  await expect(dialog).not.toContainText("No se pudo duplicar esta diapositiva")
  const result = await download(page)
  const zip = await JSZip.loadAsync(result.buffer, { checkCRC32: true })
  expect(await zip.file("ppt/slides/slide1.xml")!.async("string")).toContain("<p:timing")
  expect(await zip.file("ppt/slides/slide3.xml")!.async("string")).not.toContain("<p:timing")
  expect(errors).toEqual([])
})

test("duplicates and edits a chart without sharing the native workbook", async ({ page }, info) => {
  test.setTimeout(135_000)
  await page.setViewportSize({ width: 1280, height: 880 })
  const { dialog, sent, errors } = await launch(page)
  await dialog.getByTestId("studio-format").selectOption("csv")
  await dialog.getByTestId("studio-source").fill("Ciudad,Energía\nLima,16\nPiura,32")
  await dialog.getByTestId("transfer-open").click()
  const transfer = page.getByTestId("studio-transfer")
  await transfer.getByTestId("transfer-target").selectOption("pptx")
  await transfer.getByTestId("transfer-name").fill("Consumo")
  const original = await download(page, true)
  await page.keyboard.press("Escape")
  page.once("dialog", prompt => prompt.accept())
  await dialog.getByRole("button", { name: "Editar copia" }).click()
  await dialog.getByTestId("studio-picker").setInputFiles(original)
  await expect(dialog.getByTestId("studio-download")).toBeDisabled()
  await dialog.getByTestId("slide-duplicate").click()
  await expect(dialog.getByTestId("studio-download")).toBeEnabled()
  await expect(dialog.getByTestId("slide-order")).toContainText("Diapositiva 2 de 2")
  const trigger = dialog.getByTestId("slide-plot-trigger")
  const graph = page.getByTestId("slide-plot-dialog")
  await trigger.click()
  await expect(graph.locator('[data-ref="B2"]')).toHaveValue("16")
  await graph.locator('[data-ref="B2"]').fill("45")
  await graph.getByTestId("slide-plot-title").fill("Propuesta")
  await graph.getByTestId("slide-plot-apply").click()
  await expect(trigger).toContainText("Propuesta")
  await dialog.locator('[data-slide-id="0"]').click()
  await expect(trigger).toContainText("Consumo")
  await trigger.click()
  await expect(graph.locator('[data-ref="B2"]')).toHaveValue("16")
  await page.keyboard.press("Escape")
  await expect(graph).toBeHidden()
  const revised = await download(page)
  const zip = await JSZip.loadAsync(revised.buffer, { checkCRC32: true })
  expect(zip.file(/^ppt\/embeddings\/.+\.xlsx$/)).toHaveLength(2)
  await render(info, original.buffer, revised.buffer, "chart")
  expect(sent("/files/upload")).toEqual([])
  expect(errors).toEqual([])
})
