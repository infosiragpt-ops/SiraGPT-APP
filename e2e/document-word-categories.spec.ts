import { expect, test, type Locator, type Page } from "@playwright/test"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { Document, Header, Packer, Paragraph, TextRun } from "docx"
import ExcelJS from "exceljs"
import { launch } from "./helpers/document-studio"

test.use({ locale: "es-PE", hasTouch: true })
test.describe.configure({ timeout: 105_000 })

async function interview() {
  const doc = new Document({ creator: "QA", sections: [{
    headers: { default: new Header({ children: [new Paragraph("La espera.")] }) },
    children: [new Paragraph("Entrevista"), new Paragraph(""), new Paragraph({ children: [
      new TextRun("🪻 La espera. Pasó. "), new TextRun({ text: "La es", bold: true }),
      new TextRun({ text: "pera.", italics: true }), new TextRun(" No seleccionado."),
    ] }), new Paragraph("La espera. =1+1")],
  }] })
  return { name: "Entrevista.docx", buffer: await Packer.toBuffer(doc), mimeType: "application/octet-stream" }
}

async function file(page: Page, button: Locator) {
  const capture = page.waitForEvent("download", { timeout: 20_000 })
  await button.click()
  const download = await capture
  const path = await download.path()
  return { path, input: { name: download.suggestedFilename(), mimeType: "application/octet-stream", buffer: await readFile(path) } }
}

async function highlight(panel: Locator, start: number, end: number, phrase: string) {
  await panel.getByTestId("codes-text").evaluate((node: HTMLTextAreaElement, [a, b]) => {
    node.focus()
    node.setSelectionRange(a, b)
    node.dispatchEvent(new Event("select", { bubbles: true }))
  }, [start, end])
  await expect(panel.getByTestId("codes-range")).toContainText("del " + start + " al " + end)
  await expect(panel.getByTestId("codes-range").locator("p")).toHaveText(phrase)
}

async function locate(panel: Locator) {
  await panel.getByTestId("codes-link").first().getByRole("button").first().click()
  await expect(panel.getByTestId("codes-paragraph")).toHaveValue("3")
  const text = panel.getByTestId("codes-text")
  await expect(text).toBeFocused()
  expect(await text.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([20, 30])
}

const groupId = "6bc8756c-0200-464a-826f-444dad691101"
const waitId = "098ba0cc-54af-4471-9c11-5e60a9316368"
const sourceBook = '<?xml version="1.0" encoding="UTF-8"?><CodeBook xmlns="urn:QDA-XML:codebook:1.0"><Codes>' +
  '<Code name="Atención al público" guid="' + groupId + '" isCodable="false">' +
  '<Code name="Tiempo de espera" guid="' + waitId + '" isCodable="true" color="#157A62">' +
  '<Description>Demoras descritas en la entrevista.</Description></Code>' +
  '<Code name="Calidad del trato" guid="ec56cada-fb56-4613-961d-a83bccab7969" isCodable="true" color="#B2682C">' +
  '<Description>Relación con el personal.</Description></Code></Code></Codes></CodeBook>'

for (const width of [1366, 320]) {
  test("reuse an existing local codebook with groups and colors and resume the exact passage at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 854 })
    const { dialog, uploads, errors, calls, sent } = await launch(page, true)
    const original = await interview()
    const digest = createHash("sha256").update(original.buffer).digest("hex")
    await dialog.getByTestId("studio-picker").setInputFiles(original)
    await expect(dialog.getByTestId("studio-revision")).toHaveValue("Entrevista")
    const open = dialog.getByTestId("codes-open")
    await open.click()
    const panel = page.getByTestId("word-categories")
    const pick = panel.getByTestId("codes-book")
    const choose = async (xml = sourceBook) => pick.setInputFiles({
      name: "Categorías.qdc", mimeType: "application/xml", buffer: Buffer.from(xml, "utf8"),
    })
    const assign = panel.getByTestId("codes-assign")
    const active = panel.getByTestId("codes-active")
    const preview = panel.getByTestId("codes-preview")
    const close = panel.getByRole("button", { name: "Cerrar análisis" })
    const withinWindow = async () => {
      for (const box of [panel, panel.locator(".codes-scroll"), panel.locator(".studio-bottom")]) {
        expect(await box.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
        await expect(box).toBeInViewport()
      }
    }
    await panel.getByTestId("codes-paragraph").selectOption("3")
    await highlight(panel, 20, 30, "La espera.")
    await choose()
    await expect(preview).toContainText("3 nuevos · 0 existentes")
    await expect(preview.getByRole("heading", { name: "Revisar libro de códigos" })).toBeFocused()
    await withinWindow()
    await page.screenshot({ path: info.outputPath("libro-" + width + ".png"), animations: "disabled" })
    await page.keyboard.press("Escape")
    await expect(panel).toBeVisible()
    await expect(panel.getByRole("button", { name: "Importar .qdc" })).toBeFocused()
    await expect(active).toHaveCount(0)
    await choose()
    await panel.getByTestId("codes-import").click()
    await expect(panel).toContainText("Se han añadido los códigos")
    await expect(active).toHaveValue(waitId)
    await expect(assign).toBeEnabled()
    await active.selectOption(groupId)
    await expect(panel.getByTestId("codes-detail")).toContainText("Elige un código")
    await expect(assign).toBeDisabled()
    await expect(panel.getByRole("button", { name: "Eliminar código sin usar" })).toBeDisabled()
    await active.selectOption(waitId)
    await panel.getByTestId("codes-memo").fill("Solo la segunda mención.")
    await expect(panel.getByRole("button", { name: "Importar .qdc" })).toBeDisabled()
    await assign.click()
    await locate(panel)
    await choose()
    await expect(preview).toContainText("0 nuevos · 3 existentes")
    await expect(panel.getByTestId("codes-import")).toHaveCount(0)
    await panel.getByTestId("codes-cancel").click()
    await choose(sourceBook.replace("157A62", "772222"))
    await expect(panel.getByRole("alert")).toContainText("Se conservó tu análisis")
    await expect(panel.getByTestId("codes-link")).toHaveCount(1)
    await expect(panel.getByTestId("codes-link")).toContainText("Solo la segunda")
    const xlsx = await file(page, panel.getByTestId("codes-xlsx"))
    const output = await file(page, panel.getByTestId("codes-qdc"))
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(Uint8Array.from(xlsx.input.buffer).buffer)
    const labels = book.getWorksheet("Códigos")!.getRow(3)
    expect([1, 2, 3, 4, 5, 6, 7].map(col => labels.getCell(col).value)).toEqual([
      waitId, "Tiempo de espera", "Demoras descritas en la entrevista.", 1, groupId, "#157A62", "true",
    ])
    expect(book.getWorksheet("Evidencias")!.getCell("B2").value).toBe(20)
    expect(book.getWorksheet("Documento")!.getCell("A2").value).toBe(digest)
    const docPath = info.outputPath("Entrevista.docx")
    await writeFile(docPath, original.buffer)
    await writeFile(info.outputPath("Categorias.qdc"), sourceBook, "utf8")
    await writeFile(info.outputPath("Analisis.xlsx"), xlsx.input.buffer)
    await writeFile(info.outputPath("Reexportado.qdc"), output.input.buffer)
    if (process.env.SIRA_TEST_LIBREOFFICE === "1") {
      await promisify(execFile)("python3", ["-IB", "scripts/workspace-qa/check-word-categories.py", "--hierarchy", docPath, xlsx.path, output.path],
        { env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir }, timeout: 30_000 })
    }
    await close.click()
    await expect(panel).toHaveCount(0)
    await open.click()
    await panel.getByTestId("codes-file").setInputFiles(xlsx.input)
    await expect(panel).toContainText("Se ha recuperado el análisis")
    await expect(active).toHaveValue(waitId)
    await expect(panel.getByTestId("codes-detail")).toContainText("Atención al público")
    await expect(panel.getByTestId("codes-detail")).toContainText("#157A62")
    await locate(panel)
    await withinWindow()
    const again = await file(page, panel.getByTestId("codes-qdc"))
    expect(again.input.buffer.equals(output.input.buffer)).toBe(true)
    await close.click()
    await expect(panel).toHaveCount(0)
    await expect(dialog.getByTestId("studio-revision")).toHaveValue("Entrevista")
    expect(createHash("sha256").update(original.buffer).digest("hex")).toBe(digest)
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(JSON.stringify(calls)).not.toContain("Solo la segunda")
    expect(JSON.stringify(calls)).not.toContain(waitId)
    expect(errors).toEqual([])
  })

  test("compare true overlap and disjoint repeats before exporting a Word report at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 730 : 900 })
    const { dialog, errors, uploads, calls } = await launch(page, true)
    const original = await interview()
    const digest = createHash("sha256").update(original.buffer).digest("hex")
    await dialog.getByTestId("studio-picker").setInputFiles(original)
    await dialog.getByTestId("codes-open").click()
    const panel = page.getByTestId("word-categories")
    await panel.getByTestId("codes-paragraph").selectOption("3")
    const assign = panel.getByTestId("codes-assign")
    for (const [label, start] of [["Trato", 20], ["Duración", 3]] as const) {
      await highlight(panel, start, start + 10, "La espera.")
      await panel.getByTestId("codes-name").fill(label)
      await panel.getByLabel("Descripción opcional").fill("Material reservado")
      await panel.getByTestId("codes-create").click()
      await panel.getByTestId("codes-memo").fill("Nota privada del analista")
      await assign.click()
    }
    const compare = async () => {
      await panel.getByRole("button", { name: "Comparar pasajes" }).click()
      await panel.getByTestId("codes-second").selectOption({ label: "Duración" })
    }
    const rows = panel.getByTestId("codes-link")
    const summary = panel.getByTestId("codes-counts")
    const report = panel.getByTestId("codes-report")
    await compare()
    await expect(summary).toContainText("No hay pasajes")
    await expect(report).toBeDisabled()
    await expect(rows).toHaveCount(0)
    await panel.getByTestId("codes-relation").selectOption("paragraph")
    await expect(summary).toHaveText("1 párrafo · 2 pasajes · 2 asignaciones")
    await expect(rows).toHaveCount(2)
    await highlight(panel, 20, 30, "La espera.")
    await assign.click()
    await compare()
    await expect(summary).toHaveText("1 párrafo · 1 pasaje · 2 asignaciones")
    await expect(rows).toHaveCount(2)
    await locate(panel)
    await panel.getByTestId("codes-review").evaluate(el => el.scrollIntoView({ block: "start" }))
    expect(await panel.locator(".codes-scroll").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ animations: "disabled", path: info.outputPath("pasajes-" + width + ".png") })
    const copy = await file(page, report)
    expect(copy.input.name).toMatch(/^Pasajes-.*\.docx$/)
    expect(copy.input.buffer.equals(original.buffer)).toBe(false)
    expect(createHash("sha256").update(original.buffer).digest("hex")).toBe(digest)
    if (process.env.SIRA_TEST_LIBREOFFICE === "1") await promisify(execFile)("python3", ["-I", "-B", "-c", `
import docx,sys,zipfile
d=docx.Document(sys.argv[1])
p=[v.text for v in d.paragraphs]
assert p.count('La espera.') == 1, p
assert any('Trato' in v and 'Duración' in v and '[20, 30)' in v for v in p), p
with zipfile.ZipFile(sys.argv[1]) as z:
    raw=b''.join(z.read(name) for name in z.namelist())
for s in ['Nota privada','Material reservado','No seleccionado','Entrevista','Pasó.','[3, 13)']:
    assert s.encode('utf-8') not in raw, s
`, copy.path])
    // The filtered report is not a backup. Closing still requires a decision.
    const warning = page.waitForEvent("dialog").then(async event => {
      const message = event.message()
      await event.dismiss()
      return message
    })
    await panel.getByRole("button", { name: "Cerrar análisis" }).click()
    expect(await warning).toContain("trabajo sin guardar")
    await expect(panel).toBeVisible()
    await panel.getByRole("button", { name: "Ver todas las asignaciones" }).click()
    await expect(rows).toHaveCount(3)
    expect(uploads).toEqual([])
    expect(JSON.stringify(calls)).not.toContain("Nota privada")
    expect(errors).toEqual([])
  })

  test("code a repeated Word passage, check the dictionary and resume from the exact local copy at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 854 })
    const { dialog, uploads, errors, calls, sent } = await launch(page, true)
    const downloads: string[] = []
    page.on("download", item => downloads.push(item.suggestedFilename()))
    const original = await interview()
    const picker = dialog.getByTestId("studio-picker")
    const revision = dialog.getByTestId("studio-revision")
    await picker.setInputFiles(original)
    await expect(revision).toHaveValue("Entrevista")
    await revision.fill("Entrevista revisada")
    await revision.blur()
    const open = dialog.getByTestId("codes-open")
    await open.click()
    const panel = page.getByTestId("word-categories")
    const close = panel.getByRole("button", { name: "Cerrar análisis" })
    await expect(panel).toHaveAccessibleName("Análisis cualitativo")
    await expect(panel).toContainText("3 párrafos disponibles")
    await expect(panel).toContainText("Incluye los cambios")
    const paragraph = panel.getByTestId("codes-paragraph")
    await paragraph.selectOption("3")
    await highlight(panel, 20, 30, "La espera.")
    const name = panel.getByTestId("codes-name")
    const add = panel.getByTestId("codes-create")
    const assign = panel.getByTestId("codes-assign")
    const rows = panel.getByTestId("codes-link")
    const save = panel.getByTestId("codes-xlsx")
    await name.fill("Atención & respeto")
    await panel.getByLabel("Descripción opcional").fill("Caso <demora>")
    await add.click()
    await panel.getByTestId("codes-memo").fill("=2+2")
    await expect(save).toBeDisabled()
    await assign.click()
    await expect(rows).toHaveCount(1)
    await assign.click()
    await expect(panel.getByRole("alert")).toContainText("Ya asignaste")
    await expect(rows).toHaveCount(1)
    await name.fill("=1+1")
    await add.click()
    await assign.click()
    await highlight(panel, 23, 29, "espera")
    await assign.click()
    await paragraph.selectOption("4")
    await highlight(panel, 11, 15, "=1+1")
    await assign.click()
    await expect(rows).toHaveCount(4)
    await locate(panel)
    for (const box of [panel, panel.locator(".codes-scroll"), panel.locator(".codes-body")]) {
      expect(await box.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    await page.screenshot({ path: info.outputPath("codes-" + width + ".png"), animations: "disabled" })
    expect(downloads).toEqual([])
    const doc = await file(page, panel.getByTestId("codes-source"))
    const xlsx = await file(page, save)
    const qdc = await file(page, panel.getByTestId("codes-qdc"))
    const digest = createHash("sha256").update(doc.input.buffer).digest("hex")
    expect(downloads).toEqual(["docx", "xlsx", "qdc"].map(ext => "Studio-" + digest.slice(0, 12) + "." + ext))
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(Uint8Array.from(xlsx.input.buffer).buffer)
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(["Evidencias", "Códigos", "Documento"])
    expect(workbook.getWorksheet("Documento")!.getCell("A2").value).toEqual(digest)
    const evidence = workbook.getWorksheet("Evidencias")!
    expect(evidence.getCell("D5").value).toEqual("=1+1")
    expect(evidence.getCell("G2").value).toEqual("=2+2")
    const codes = await page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, "application/xml")
      return Array.from(doc.getElementsByTagNameNS("urn:QDA-XML:codebook:1.0", "Code"),
        node => [node.getAttribute("guid"), node.getAttribute("name")])
    }, qdc.input.buffer.toString("utf8"))
    expect(codes).toEqual([[evidence.getCell("E2").value, "Atención & respeto"], [evidence.getCell("E3").value, "=1+1"]])
    expect(qdc.input.buffer.toString("utf8")).not.toContain("La espera")
    if (process.env.SIRA_TEST_LIBREOFFICE === "1") {
      await promisify(execFile)("python3", ["-IB", "scripts/workspace-qa/check-word-categories.py", doc.path, xlsx.path, qdc.path],
        { env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputDir }, timeout: 30_000 })
    }

    // The earlier occurrence has exactly the same characters. A text-only match would accept it.
    const resume = panel.getByTestId("codes-file")
    evidence.getCell("B2").value = 3
    evidence.getCell("C2").value = 13
    await resume.setInputFiles({ ...xlsx.input, buffer: Buffer.from(await workbook.xlsx.writeBuffer()) })
    await expect(panel.getByRole("alert")).toContainText("Usa el Excel de evidencias original")
    await expect(rows).toHaveCount(4)
    await locate(panel)
    await close.click()
    await expect(panel).toHaveCount(0)
    await expect(revision).toHaveValue("Entrevista revisada")

    // The original has the same quotes. It lacks a change made to the title before the snapshot.
    page.once("dialog", item => item.accept())
    await picker.setInputFiles(original)
    await expect(revision).toHaveValue("Entrevista")
    await open.click()
    await resume.setInputFiles(xlsx.input)
    await expect(panel.getByRole("alert")).toContainText("El Excel corresponde a otra copia")
    await expect(rows).toHaveCount(0)
    await close.click()
    await expect(panel).toHaveCount(0)
    await picker.setInputFiles(doc.input)
    await expect(revision).toHaveValue("Entrevista revisada")
    await open.click()
    await resume.setInputFiles(xlsx.input)
    await expect(panel).toContainText("Se ha recuperado el análisis")
    await expect(rows).toHaveCount(4)
    await locate(panel)
    const again = await file(page, panel.getByTestId("codes-qdc"))
    expect(again.input.buffer.equals(qdc.input.buffer)).toBe(true)
    await close.click()
    await expect(panel).toHaveCount(0)
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(JSON.stringify(calls)).not.toContain("Atención & respeto")
    expect(JSON.stringify(calls)).not.toContain("No seleccionado")
    expect(errors).toEqual([])
  })
}
