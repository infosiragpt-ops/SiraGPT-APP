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

async function sample() {
  const deck = new Presentation()
  deck.layout = "LAYOUT_WIDE"
  deck.author = "QA"
  const first = deck.addSlide()
  first.addText("Informe de ventas", { x: .9, y: .7, w: 7, h: 1, fontSize: 30, bold: true, color: "102953" })
  first.addText("Norte", { x: .9, y: 2.2, w: 5, h: 1, fontSize: 20 })
  first.addText("Norte", { x: .9, y: 4.5, w: 5, h: 1, fontSize: 20 })
  first.addNotes("Abrir el informe")
  const last = deck.addSlide()
  last.addText("Cierre", { x: .9, y: 1, w: 10, h: 1, fontSize: 32 })
  last.addNotes("Última lámina")
  const buffer = await deck.write({ outputType: "nodebuffer", compression: true }) as Buffer
  return { name: "Informe.pptx", mimeType: "application/octet-stream", buffer }
}

async function independent(info: TestInfo, source: Buffer, updated: Buffer) {
  const folder = info.outputPath("render")
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "source.pptx"), source)
  await writeFile(join(folder, "updated.pptx"), updated)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", HOME: folder, TMPDIR: folder, LANG: "C.UTF-8", PATH: process.env.PATH }
  const profile = pathToFileURL(join(folder, "profile")).href
  await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore",
    "--convert-to", "pdf", "--outdir", folder, join(folder, "updated.pptx")], { env, timeout: 45_000 })
  const result = await run("python3", ["-I", "-B", "scripts/workspace-qa/check-slide-insert.py", folder],
    { env, timeout: 20_000 })
  expect(result.stdout.trim()).toBe("OK")
}

for (const width of [1366, 390, 320]) test("adds editable text and a badge without losing another slide's edits at " + width, async ({ page }, info) => {
  test.setTimeout(125_000)
  await page.setViewportSize({ width, height: width === 320 ? 640 : 868 })
  const { dialog, editor, errors, sent } = await launch(page, true)
  const original = await sample()
  const digest = hash(original.buffer)
  const picker = dialog.getByTestId("studio-picker")
  await picker.setInputFiles(original)
  const rail = dialog.getByTestId("slide-order")
  const docText = dialog.getByTestId("studio-revision")
  const open = dialog.getByTestId("slide-insert-open")
  const modal = page.getByTestId("slide-insert-dialog")
  const label = modal.getByRole("textbox", { name: "Texto" })
  const save = modal.getByTestId("slide-insert-save")
  const first = rail.locator('[data-slide-id="0"]'), last = rail.locator('[data-slide-id="1"]')
  await last.click()
  await docText.fill("Cierre 2026")
  await dialog.getByTestId("speaker-toggle").click()
  await dialog.getByTestId("speaker-text").fill("Cerrar con el equipo")
  await dialog.getByTestId("speaker-toggle").click()
  await first.click()
  await open.click()
  await expect(label).toBeFocused()
  await expect(save).toBeDisabled()
  await expect(modal.getByTestId("slide-insert-text")).toHaveCount(1)
  await label.fill("x".repeat(270))
  await expect(label).toHaveValue("x".repeat(270))
  await expect(save).toBeDisabled()
  await expect(modal.getByRole("alert")).toContainText("260")
  await label.fill("x".repeat(200))
  await expect(modal.getByRole("status").filter({ hasText: "espacio" })).toBeVisible()
  await expect(save).toBeEnabled()
  await label.fill("Descartar")
  expect(await label.evaluate(input => {
    const clipboardData = new DataTransfer()
    clipboardData.setData("text/plain", "uno\ndos")
    return input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true }))
  })).toBe(false)
  await expect(modal.getByRole("alert")).toContainText("sola línea")
  await expect(label).toHaveValue("Descartar")
  await expect(save).toBeDisabled()
  await modal.getByRole("button", { name: "Volver al texto" }).click()
  await expect(label).toBeFocused()
  await expect(save).toBeEnabled()
  await modal.getByRole("button", { name: "Cancelar" }).click()
  await expect(modal).toHaveCount(0)
  await expect(docText).toHaveValue("Informe de ventas")
  await open.click()
  await expect(label).toHaveValue("")
  await label.fill("+18 %")
  await modal.getByTestId("slide-ink-teal").click()
  await modal.getByTestId("slide-insert-size").selectOption("28")
  await modal.getByTestId("slide-slot-sw").click()
  await expect(modal.getByRole("status")).toContainText("superpone")
  await modal.getByTestId("slide-slot-se").click()
  await expect(modal.getByRole("status")).toHaveCount(0)
  await modal.getByTestId("slide-insert-preview").scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath("slide-insert-" + width + ".png"), animations: "disabled" })
  for (const el of [modal, modal.locator(".slide-box-body"), modal.locator(".slide-box-settings")])
    expect(await el.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  if (width === 320) {
    await modal.getByTestId("slide-slot-se").scrollIntoViewIfNeeded()
    await expect(modal.getByTestId("slide-slot-se")).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath("slide-insert-small-" + width + ".png"), animations: "disabled" })
  }
  if (width <= 390) {
    const minimum = await modal.locator(".item-presets button, .item-placement button, .item-colors button").evaluateAll(
      items => Math.min(...items.flatMap(e => [e.clientWidth, e.clientHeight])))
    expect(minimum).toBeGreaterThanOrEqual(44)
  }
  if (width === 1366) await save.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  else await save.click()
  await expect(modal).toHaveCount(0)
  await expect(docText).toHaveValue("+18 %")
  await dialog.getByRole("button", { name: "Deshacer" }).click()
  await expect(docText).toHaveValue("Informe de ventas")
  await dialog.getByRole("button", { name: "Rehacer" }).click()
  await expect(docText).toHaveValue("+18 %")
  await open.click()
  await modal.getByRole("button", { name: "Texto", exact: true }).click()
  await modal.getByTestId("slide-slot-ne").click()
  await label.fill("Proyección")
  await label.press("Enter")
  await expect(modal).toHaveCount(0)
  await expect(docText).toHaveValue("Proyección")
  await expect(dialog.getByTestId("slide-box-open")).toBeVisible()
  await last.click()
  await expect(docText).toHaveValue("Cierre 2026")
  await dialog.getByTestId("speaker-toggle").click()
  await expect(dialog.getByTestId("speaker-text")).toHaveValue("Cerrar con el equipo")
  await first.click()
  const result = await download(page)
  expect(hash(original.buffer)).toBe(digest)
  const zip = await JSZip.loadAsync(result.buffer, { checkCRC32: true })
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string")
  expect(xml.match(/\+18 %/g)).toHaveLength(1)
  expect(xml).not.toContain("Descartar")
  await picker.setInputFiles(result)
  await dialog.locator('[data-block-index="3"]').click()
  await expect(docText).toHaveValue("+18 %")
  await expect(editor).toHaveValue("Borrador del chat")
  if (width === 1366) await independent(info, original.buffer, result.buffer)
  for (const url of ["/files/upload", "/ai/generate", "/memory", "/chats"]) expect(sent(url)).toHaveLength(0)
  expect(errors).toEqual([])
})
