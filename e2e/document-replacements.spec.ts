import { expect, test, type TestInfo } from "@playwright/test"
import { Document, FootnoteReferenceRun, Packer, Paragraph, TextRun } from "docx"
import JSZip from "jszip"
import ExcelJS from "exceljs"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { promisify } from "node:util"
import { download, launch } from "./helpers/document-studio"

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 110_000 })
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex")
const repeated = "Ronda Norte con Norte"
const second = "Ronda Norte con Sur"
const finalText = "Ronda Centro con Sur"

async function proof(info: TestInfo, format: string, original: Buffer, reviewed: Buffer, filtered: Buffer) {
  for (const [name, buffer] of Object.entries({ original, reviewed, filtered })) {
    await writeFile(info.outputPath(name + "." + format), buffer)
  }
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", HOME: info.outputDir, TMPDIR: info.outputDir, LANG: "C.UTF-8", PATH: process.env.PATH }
  const { stdout } = await promisify(execFile)("python3",
    ["-IB", resolve("scripts/workspace-qa/check-replacements.py"), info.outputDir, format], { timeout: 20_000, env })
  expect(stdout.trim().split("\n").map(line => JSON.parse(line))).toEqual([
    [repeated, repeated], [repeated, second], [repeated, finalText],
  ])
}

for (const [format, width] of [["docx", 1366], ["docx", 390], ["xlsx", 1366], ["pptx", 390]] as const) {
  test("review one repeated occurrence then replace only within changes in " + format + " at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 400 ? 900 : 844 })
    const { dialog, errors, sent, editor } = await launch(page)
    await dialog.getByTestId("studio-format").selectOption(format)
    await dialog.getByTestId("studio-name").fill("Rondas")
    await dialog.getByTestId("studio-source").fill(format === "pptx"
      ? "# Enero\n" + repeated + "\n---\n# Febrero\n" + repeated
      : format === "xlsx" ? "Región,Cajas\n" + repeated + ",12\n" + repeated + ",13"
        : "# Informe\n" + repeated + "\n" + repeated)
    const original = await download(page)
    const hash = sha(original.buffer)
    await dialog.getByRole("button", { name: "Editar copia" }).click()
    const picker = dialog.getByTestId("studio-picker")
    await picker.setInputFiles(original)
    const query = dialog.getByLabel("Buscar texto o posición")
    const revision = dialog.getByTestId("studio-revision")
    const shown = dialog.locator("[data-block-index]")
    const open = dialog.getByRole("button", { name: "Elegir coincidencias" })
    const changes = dialog.getByRole("button", { name: /^Cambios ·/ })
    await query.fill("Norte")
    await expect(shown).toHaveCount(2)
    await dialog.getByLabel("Reemplazo", { exact: true }).fill("Sur")
    const review = page.getByRole("dialog", { name: "Elegir coincidencias" })
    const rows = review.getByTestId("replacement-row")
    await open.click()
    await expect(rows).toHaveCount(4)
    await expect(review.getByRole("button", { name: "Aplicar cambios" })).toBeDisabled()
    await rows.nth(1).click()
    await page.keyboard.press("Escape")
    await expect(review).toBeHidden()
    await expect(open).toBeFocused()
    await expect(dialog.getByTestId("studio-download")).toBeDisabled()
    await open.click()
    await expect(review.getByRole("checkbox", { checked: true })).toHaveCount(0)
    await rows.last().getByRole("checkbox").press("Space")
    await expect(rows.last().getByRole("checkbox")).toBeChecked()
    await expect(rows.last()).toContainText("Ronda Norte con")
    await expect(rows.last().locator("mark")).toHaveText("Norte")
    expect(await review.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("occurrences-" + format + "-" + width + ".png") })
    await review.getByRole("button", { name: "Aplicar cambios" }).click()
    await expect(review).toBeHidden()
    await expect(revision).toHaveValue(second)
    await expect(shown).toHaveCount(1)
    await expect(changes).toHaveAttribute("aria-pressed", "true")
    await dialog.getByRole("button", { name: "Deshacer" }).click()
    await expect(shown).toHaveCount(0)
    await dialog.getByRole("button", { name: "Rehacer" }).click()
    await expect(revision).toHaveValue(second)
    const reviewed = await download(page)
    expect(sha(reviewed.buffer)).not.toBe(hash)
    await query.fill("Norte")
    await dialog.getByLabel("Reemplazo", { exact: true }).fill("Centro")
    await open.click()
    await expect(rows).toHaveCount(1)
    await review.getByRole("button", { name: "Cancelar" }).click()
    let confirmation = ""
    page.once("dialog", async popup => { confirmation = popup.message(); await popup.accept() })
    await dialog.getByRole("button", { name: "Reemplazar en todos" }).click()
    await expect(revision).toHaveValue(finalText)
    expect(confirmation).toMatch(/1 elemento/)
    const filtered = await download(page)
    await picker.setInputFiles(filtered)
    await expect(dialog.locator(".studio-file span")).toHaveText(filtered.name)
    await query.fill("Ronda")
    await expect(shown).toHaveCount(2)
    await shown.first().click()
    await expect(revision).toHaveValue(repeated)
    await shown.last().click()
    await expect(revision).toHaveValue(finalText)
    expect(sha(original.buffer)).toBe(hash)
    for (const path of ["/files/upload", "/ai/generate", "/memory", "/chats"]) expect(sent(path)).toHaveLength(0)
    expect(await editor.inputValue()).toBe("Borrador del chat")
    expect(errors).toEqual([])
    await proof(info, format, original.buffer, reviewed.buffer, filtered.buffer)
  })
}

test("page choices survive navigation, reset on cancel and never export pending edits", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 })
  const { dialog, sent, errors } = await launch(page, true)
  const input = Array.from({ length: 9 }, (_, i) => "Destino " + (i + 1) + " Norte")
  await dialog.getByTestId("studio-picker").setInputFiles({
    name: "destinos.csv", mimeType: "text/csv", buffer: Buffer.from(input.join("\n")),
  })
  const downloaded: string[] = []
  page.on("download", file => downloaded.push(file.suggestedFilename()))
  const filter = dialog.getByLabel("Buscar texto o posición")
  await filter.fill("Norte")
  await expect(dialog.locator("[data-block-index]")).toHaveCount(9)
  await dialog.getByLabel("Reemplazo", { exact: true }).fill("Sur")
  const open = dialog.getByRole("button", { name: "Elegir coincidencias" })
  const review = page.getByRole("dialog", { name: "Elegir coincidencias" })
  await open.click()
  const choices = review.getByRole("checkbox")
  await expect(choices).toHaveCount(6)
  await review.getByRole("button", { name: "Seleccionar todas" }).click()
  await expect(review).toContainText("9 de 9 seleccionadas")
  await review.getByRole("button", { name: "Quitar selección" }).click()
  await choices.first().check()
  await review.getByRole("button", { name: "Coincidencias siguientes" }).click()
  await expect(choices).toHaveCount(3)
  await choices.last().check()
  await review.getByRole("button", { name: "Coincidencias anteriores" }).click()
  await expect(choices.first()).toBeChecked()
  await expect(review).toContainText("2 de 9 seleccionadas")
  await page.keyboard.press("Control+s")
  await expect(review).toBeVisible()
  await review.getByRole("button", { name: "Aplicar cambios" }).click()
  await expect(review).toBeHidden()
  await expect(dialog.locator("[data-block-index]")).toHaveCount(2)
  expect(downloaded).toEqual([])
  const result = await download(page)
  const rows = result.buffer.toString("utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/)
  expect(rows).toEqual(input.map((line, i) => i === 0 || i === 8 ? line.replace("Norte", "Sur") : line))
  expect(sent("/files/upload")).toHaveLength(0)
  expect(errors).toEqual([])
})

test("a native Word citation stays between chosen edits, a change on its text stays blocked", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 })
  const { dialog, errors, sent } = await launch(page, true)
  const buffer = await Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph({ children: [new TextRun("Río antes "), new TextRun({ text: "Atlas", bold: true }),
        new FootnoteReferenceRun(1), new TextRun(" después Río")] }),
      new Paragraph("Río antes Atlas después Río"),
    ] }],
    footnotes: { 1: { children: [new Paragraph("Cuaderno de campo, p. 18.")] } },
  }))
  const hash = sha(buffer)
  const picker = dialog.getByTestId("studio-picker")
  const input = dialog.getByTestId("studio-revision")
  const note = dialog.getByTestId("footnote-locate")
  await picker.setInputFiles({ name: "Citas.docx", buffer, mimeType: "application/octet-stream" })
  await expect(note).toBeVisible()
  const choose = async (phrase: string, replacement: string) => {
    await dialog.getByLabel("Buscar texto o posición").fill(phrase)
    await dialog.getByLabel("Reemplazo", { exact: true }).fill(replacement)
    await dialog.getByRole("button", { name: "Elegir coincidencias" }).click()
  }
  const review = page.getByRole("dialog", { name: "Elegir coincidencias" })
  const checks = review.getByRole("checkbox")
  const apply = review.getByRole("button", { name: "Aplicar cambios" })
  await choose("Atlas", "Museo")
  await review.getByRole("button", { name: "Seleccionar todas" }).click()
  await apply.click()
  await expect(review.getByRole("alert")).toBeVisible()
  await review.getByRole("button", { name: "Cancelar" }).click()
  await expect(dialog.getByTestId("studio-download")).toBeDisabled()
  await choose("Río", "Valle")
  await checks.nth(0).check()
  await checks.nth(1).check()
  await apply.click()
  await expect(review).toBeHidden()
  await note.click()
  await expect(input).toHaveValue("Valle antes Atlas después Valle")
  const selected = () => input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])
  await expect.poll(selected).toEqual([12, 17])
  const saved = await download(page)
  const zip = await JSZip.loadAsync(saved.buffer)
  const xml = await zip.file("word/document.xml")!.async("string")
  const refs = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, "application/xml")
    return Array.from(doc.getElementsByTagNameNS("*", "p")).map(p => {
      const runs = Array.from(p.getElementsByTagNameNS("*", "r"))
      const anchor = runs.findIndex(r => r.getElementsByTagNameNS("*", "footnoteReference").length)
      return {
        before: anchor >= 0 ? runs.slice(0, anchor).map(r => r.textContent).join("") : null,
        bold: runs.filter(r => r.getElementsByTagNameNS("*", "b").length).map(r => r.textContent),
        text: p.textContent,
      }
    })
  }, xml)
  expect(refs.slice(0, 2)).toEqual([
    { before: "Valle antes Atlas", text: "Valle antes Atlas después Valle", bold: ["Atlas"] },
    { before: null, text: "Río antes Atlas después Río", bold: [] },
  ])
  await picker.setInputFiles(saved)
  await expect(dialog.locator(".studio-file span")).toHaveText(saved.name)
  await note.click()
  await expect.poll(selected).toEqual([12, 17])
  expect(sha(buffer)).toBe(hash)
  expect(sent("/files/upload")).toHaveLength(0)
  expect(errors).toEqual([])
})

async function twoStyles(format: "docx" | "pptx" | "xlsx") {
  if (format === "xlsx") {
    const book = new ExcelJS.Workbook()
    const rich = { richText: [
      { font: { bold: true }, text: "Eco " },
      { font: { italic: true }, text: "Eco " },
      { text: "cierre" },
    ] }
    book.addWorksheet("Estilos").addRow([rich, rich])
    return Buffer.from(await book.xlsx.writeBuffer())
  }
  if (format === "docx") {
    return Packer.toBuffer(new Document({ sections: [{ children: [
      new Paragraph({ children: [
        new TextRun({ text: "Eco ", bold: true }),
        new TextRun({ text: "Eco ", italics: true }),
        new TextRun("cierre"),
      ] }),
    ] }] }))
  }
  const { default: Presentation } = await import("pptxgenjs")
  const slides = new Presentation()
  slides.addSlide().addText([
    { text: "Eco ", options: { bold: true } },
    { text: "Eco ", options: { italic: true } },
    { text: "cierre", options: {} },
  ], { x: 1, y: 1, w: 6, h: 1 })
  return Buffer.from(await slides.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer)
}

for (const format of ["docx", "pptx", "xlsx"] as const) {
  test("preserves the intended style after deleting either identical match in " + format, async ({ page }, info) => {
    await page.setViewportSize(format === "docx" ? { width: 390, height: 844 } : { width: 1366, height: 900 })
    const { dialog, sent, errors } = await launch(page, true)
    const original = await twoStyles(format)
    const hash = sha(original)
    await dialog.getByTestId("studio-picker").setInputFiles({
      name: "Eco." + format, mimeType: "application/octet-stream", buffer: original,
    })
    const field = dialog.getByTestId("studio-revision")
    const query = dialog.getByLabel("Buscar texto o posición")
    const undo = dialog.getByRole("button", { name: "Deshacer" })
    const next = dialog.getByRole("button", { name: "Siguiente coincidencia" })
    const phrase = "Eco Eco cierre"
    await expect(field).toHaveValue(phrase)
    await query.fill("Eco ")
    await next.click()
    const selection = () => field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])
    await expect.poll(selection).toEqual([0, 4])
    await dialog.getByRole("button", { name: "Reemplazar coincidencia exacta" }).click()
    await expect(field).toHaveValue("Eco cierre")
    await undo.click()
    await expect(field).toHaveValue(phrase)
    await dialog.getByRole("button", { name: "Rehacer" }).click()
    await expect(field).toHaveValue("Eco cierre")
    const first = (await download(page)).buffer
    await undo.click()
    await expect(field).toHaveValue(phrase)
    await dialog.getByRole("button", { name: "Elegir coincidencias" }).click()
    const review = page.getByRole("dialog", { name: "Elegir coincidencias" })
    await expect(review.getByTestId("replacement-row")).toHaveCount(format === "xlsx" ? 4 : 2)
    await review.getByTestId("replacement-row").nth(1).click()
    await review.getByRole("button", { name: "Aplicar cambios" }).click()
    await expect(field).toHaveValue("Eco cierre")
    const second = (await download(page)).buffer
    const bold = ["Eco ", true, false]
    const italics = ["Eco ", false, true]
    const end = ["cierre", false, false]
    const expected = [[bold, italics, end], [italics, end], [bold, end]]
    for (const [i, buffer] of [original, first, second].entries()) {
      await writeFile(info.outputPath("style-" + i + "." + format), buffer)
      const zip = await JSZip.loadAsync(buffer)
      const part = format === "docx" ? "word/document.xml" : format === "pptx" ? "ppt/slides/slide1.xml" :
        i === 0 ? "xl/sharedStrings.xml" : "xl/worksheets/sheet1.xml"
      const xml = await zip.file(part)!.async("string")
      const runs = await page.evaluate(({ xml, format, i }) => {
        const doc = new DOMParser().parseFromString(xml, "application/xml")
        const parent = format === "xlsx" ? doc.getElementsByTagNameNS("*", i ? "c" : "si")[0] : doc.documentElement
        if (format === "xlsx" && i && parent.getAttribute("t") !== "inlineStr") throw Error("Expected a private copy")
        return Array.from(parent.getElementsByTagNameNS("*", "r")).map(node => {
          const style = node.getElementsByTagNameNS("*", "rPr")[0]
          const has = (tag: string) => format === "pptx" ? style?.getAttribute(tag) === "1" : !!style?.getElementsByTagNameNS("*", tag).length
          return [node.textContent, has("b"), has("i")]
        }).filter(run => run[0])
      }, { xml, format, i })
      expect(runs).toEqual(expected[i])
    }
    if (process.env.SIRA_TEST_LIBREOFFICE === "1") {
      const env: NodeJS.ProcessEnv = { NODE_ENV: "test", HOME: info.outputDir, TMPDIR: info.outputDir, LANG: "C.UTF-8", PATH: process.env.PATH }
      const { stdout } = await promisify(execFile)("python3",
        ["-IB", resolve("scripts/workspace-qa/check-replacements.py"), info.outputDir, format, "styles"], { timeout: 20_000, env })
      expect(JSON.parse(stdout)).toEqual(expected)
    }
    expect(sha(original)).toBe(hash)
    expect(sent("/files/upload")).toHaveLength(0)
    expect(errors).toEqual([])
  })
}
