import { expect, test, type Locator, type TestInfo } from "@playwright/test"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { writeFile, mkdir } from "node:fs/promises"
import { Document, FootnoteReferenceRun, Packer, Paragraph, TextRun } from "docx"
import JSZip from "jszip"
import { download, launch } from "./helpers/document-studio"

const run = promisify(execFile)
test.use({ locale: "es-PE" })

async function sample() {
  return Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph("Informe de campo"),
      new Paragraph({ children: [
        new TextRun("Norte y "), new TextRun({ text: "Norte", bold: true }),
        new FootnoteReferenceRun(1), new TextRun(" al cierre."),
      ] }),
      new Paragraph("Norte y Norte al cierre."),
    ] }],
    footnotes: { 1: { children: [new Paragraph("Atlas municipal, p. 42.")] } },
  }))
}

async function verify(info: TestInfo, data: Buffer, render: boolean) {
  const archive = await JSZip.loadAsync(data, { checkCRC32: true })
  const notes = await archive.file("word/footnotes.xml")!.async("string")
  expect(notes).toContain("Atlas municipal, p. 48.")
  expect(notes).toContain("Anexo 3. Serie regional.")
  expect(notes).not.toContain("p. 42.")
  const doc = await archive.file("word/document.xml")!.async("string")
  expect(doc.match(/<w:footnoteReference\b/g)).toHaveLength(2)
  if (!render || process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const home = info.outputPath("footnotes")
  const file = join(home, "informe.docx")
  await mkdir(home, { recursive: true })
  await writeFile(file, data)
  const profile = pathToFileURL(join(home, "profile")).href
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", HOME: home, LANG: "C.UTF-8", TMPDIR: home, PATH: process.env.PATH }
  await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore", "--convert-to",
    "pdf:writer_pdf_Export", "--outdir", home, file], { env, timeout: 55_000 })
  const result = await run("python3", ["-IB", resolve("scripts/workspace-qa/check-footnotes.py"), home], { env, timeout: 30_000 })
  expect(result.stdout.trim()).toBe("OK")
}

for (const width of [1366, 390, 320]) {
  test("edits a Word footnote and inserts another on the second Norte at " + width, async ({ page }, info) => {
    test.setTimeout(125_000)
    const desktop = width === 1366
    await page.setViewportSize({ width, height: width === 320 ? 640 : 880 })
    const { dialog, editor, sent, errors } = await launch(page, true)
    const buffer = await sample(), original = Buffer.from(buffer)
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles({ name: "informe.docx", buffer, mimeType: "application/octet-stream" })
    const input = dialog.getByTestId("studio-revision")
    const selection = () => input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])
    const index = page.getByTestId("footnote-index")
    const open = dialog.getByTestId("open-footnotes")
    const modal = page.getByTestId("footnote-editor")
    const note = modal.getByTestId("footnote-body")
    const save = modal.getByTestId("footnote-save")
    const list = dialog.getByTestId("footnote-list")
    const add = dialog.getByTestId("add-footnote")
    const block = (n: number) => dialog.locator('[data-block-index="' + n + '"]')
    const shot = (id: string) => page.screenshot({ path: info.outputPath("footnote-" + id + "-" + width + ".png"), animations: "disabled" })
    async function layout(panel: Locator) {
      for (const item of [panel, panel.locator(".footnote-editor")]) {
        expect(await item.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
      }
      if (!desktop) {
        const size = () => panel.locator("button:visible").evaluateAll(items => Math.min(...items.flatMap(item => {
          const { width, height } = item.getBoundingClientRect()
          return [width, height]
        })))
        await expect.poll(size).toBeGreaterThanOrEqual(44)
      }
    }

    await open.click()
    await expect(index.getByRole("searchbox")).toBeFocused()
    await index.getByRole("button", { name: /Atlas municipal/ }).click()
    await expect(block(1)).toHaveAttribute("aria-pressed", "true")
    await expect(input).toBeFocused()
    await expect.poll(selection).toEqual([8, 13])
    await expect(add).toBeEnabled()
    await list.getByTestId("footnote-change").click()
    await expect(note).toBeFocused()
    await expect(note).toHaveValue("Atlas municipal, p. 42.")
    await note.fill("Atlas municipal, p. 48.")
    await layout(modal)
    await shot("change")
    await save.click()
    await expect(list).toContainText("p. 48.")

    await block(2).click()
    await input.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(8, 13) })
    if (desktop) await input.press("Control+Alt+f")
    else await add.click()
    await expect(note).toBeFocused()
    await expect(modal.locator("mark")).toHaveText("Norte")
    await expect(modal.getByTestId("footnote-context")).toContainText("Norte y Norte✱ al cierre.")
    await note.fill("Se descarta")
    await note.press("Escape")
    await expect(modal).toBeHidden()
    await expect(list).toBeHidden()
    await expect.poll(selection).toEqual([8, 13])
    await add.click()
    await note.fill("Línea 1\nLínea 2")
    await expect(save).toBeDisabled()
    await expect(modal.getByRole("alert")).toBeVisible()
    await note.fill("Anexo 3. Serie regional.")
    await layout(modal)
    await shot("editor")
    await save.click()
    await expect(list).toContainText("Anexo 3.")
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(list).toBeHidden()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(list).toContainText("Serie regional.")
    await input.fill("En Norte y Norte al cierre.")
    await block(0).click()
    await open.click()
    await layout(index)
    await expect(index.locator("li")).toHaveCount(2)
    await shot("find")
    await index.getByRole("searchbox").fill("REGIONAL")
    await expect(index.locator("li")).toHaveCount(1)
    await index.getByRole("button", { name: /Anexo 3/ }).click()
    await expect(block(2)).toHaveAttribute("aria-pressed", "true")
    await expect(input).toBeFocused()
    await expect.poll(selection).toEqual([11, 16])
    await expect(add).toBeEnabled()
    await expect(dialog.getByText("Texto seleccionado", { exact: true })).toBeVisible()
    await expect(dialog.getByTestId("word-suggest")).toHaveCount(0)
    await shot("list")
    const copy = await download(page)
    await verify(info, copy.buffer, desktop)
    await picker.setInputFiles(copy)
    await expect(block(0)).toHaveAttribute("aria-pressed", "true")
    await block(2).click()
    await expect(list).toContainText("Serie regional.")
    await list.getByTestId("footnote-locate").click()
    await expect.poll(selection).toEqual([11, 16])
    await block(1).click()
    await expect(list).toContainText("p. 48.")
    expect(buffer.equals(original)).toBe(true)
    await expect(editor).toHaveValue("Borrador del chat")
    expect(errors).toEqual([])
    for (const url of ["/files/upload", "/ai/generate", "/memory", "/chats"]) expect(sent(url)).toHaveLength(0)
  })
}

test("moving to search as soon as the selected footnote appears does not lose the next keystroke", async ({ page }) => {
  const { dialog, errors } = await launch(page, true)
  await dialog.getByTestId("studio-picker").setInputFiles({
    name: "prueba.docx", buffer: await sample(), mimeType: "application/octet-stream",
  })
  await dialog.getByTestId("open-footnotes").click()
  const index = page.getByTestId("footnote-index")
  await expect(index.getByRole("searchbox")).toBeFocused()
  // Move focus at the first DOM commit, exactly between the block change
  // and any queued frame. A delayed selection must not take it back.
  await dialog.evaluate(root => {
    const filter = root.querySelector<HTMLInputElement>(".studio-search input")!
    const observer = new MutationObserver(() => {
      if (!root.querySelector('[data-block-index="1"][aria-pressed="true"]')) return
      observer.disconnect()
      filter.focus()
      requestAnimationFrame(() => requestAnimationFrame(() => { filter.dataset.jumped = "true" }))
    })
    observer.observe(root, { attributes: true, subtree: true, childList: true })
  })
  await index.getByRole("button", { name: /Atlas municipal/ }).click()
  const filter = dialog.getByLabel("Buscar texto o posición")
  await expect(filter).toHaveAttribute("data-jumped", "true")
  expect(await filter.evaluate(el => document.activeElement === el)).toBe(true)
  await page.keyboard.type("Informe")
  await expect(filter).toHaveValue("Informe")
  await expect(dialog.locator("[data-block-index]")).toHaveCount(1)
  await expect(dialog.getByTestId("studio-revision")).toHaveValue("Norte y Norte al cierre.")
  expect(errors).toEqual([])
})
