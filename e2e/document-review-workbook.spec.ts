import { test, expect, type Locator, type Page } from "@playwright/test"
import { Document, Packer, Paragraph, TextRun } from "docx"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { download, launch } from "./helpers/document-studio"

const repeated = "Región Norte"
const change = "Región Pacífico"
const sha = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex")
const mimeType = "application/octet-stream"
type Kind = "docx" | "xlsx" | "pptx"

async function original(format: Kind) {
  if (format === "docx") return Packer.toBuffer(new Document({
    sections: [{ children: [
      new Paragraph(repeated),
      new Paragraph({ children: [new TextRun({ text: repeated, bold: true })] }),
      new Paragraph("Estado del contrato"),
    ] }],
  }))
  if (format === "xlsx") {
    const x = new ExcelJS.Workbook()
    const sheet = x.addWorksheet("Sedes")
    sheet.addRow([repeated, repeated, "00023", 0.25, { formula: "D1*2", result: 0.5 }])
    sheet.getCell("D1").numFmt = "0.0%"
    return Buffer.from(await x.xlsx.writeBuffer())
  }
  const { default: Presentation } = await import("pptxgenjs")
  const ppt = new Presentation()
  for (const id of [1, 2]) {
    const slide = ppt.addSlide()
    slide.addText(repeated, { x: 1, y: 1, w: 6, h: 1, bold: id === 2 })
    slide.addNotes("Datos locales " + id)
  }
  return Buffer.from(await ppt.write({ outputType: "arraybuffer", compression: true }) as ArrayBuffer)
}

async function fits(dialog: Locator) {
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate(root => {
    const overflows = [root, ...root.querySelectorAll(".studio-head, .book-scroll, .book-rows, .studio-file, .studio-bottom")]
      .filter(el => el.scrollWidth > el.clientWidth + 1)
    const { right, left, top, bottom } = root.getBoundingClientRect()
    return !overflows.length && left >= -1 && top >= -1 && right <= innerWidth + 1 && bottom <= innerHeight + 1
  })).toBe(true)
}

async function verify(page: Page, format: Kind, bytes: Buffer) {
  if (format === "xlsx") {
    const x = new ExcelJS.Workbook()
    await x.xlsx.load(Uint8Array.from(bytes).buffer)
    const sheet = x.worksheets[0]
    expect(["A1", "B1", "C1", "D1"].map(ref => sheet.getCell(ref).value)).toEqual([repeated, change, "00008", 0.75])
    expect(sheet.getCell("D1").numFmt).toBe("0.0%")
    expect(sheet.getCell("E1").formula).toBe("D1*2")
    return
  }
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
  const files = format === "docx" ? ["word/document.xml"] : ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml"]
  const xml = await Promise.all(files.map(path => zip.file(path)!.async("string")))
  const texts = await page.evaluate(parts => parts.flatMap(text => {
    const document = new DOMParser().parseFromString(text, "application/xml")
    return Array.from(document.getElementsByTagNameNS("*", "t"), t => t.textContent)
  }), xml)
  expect(texts).toEqual(format === "docx" ? [repeated, change, "Estado del contrato"] : [repeated, change])
}

for (const [format, width] of [
  ["docx", 1366], ["docx", 320], ["xlsx", 390], ["xlsx", 1366], ["pptx", 1366], ["pptx", 320],
] as const) {
  test("review an external workbook against " + format + " at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 660 : 884 })
    const { dialog, sent, errors } = await launch(page, true)
    if (width === 390) await page.evaluate(() => document.documentElement.classList.add("dark"))
    const input = await original(format)
    const digest = sha(input)
    const picker = dialog.getByTestId("studio-picker")
    const open = dialog.getByTestId("review-book-open")
    await picker.setInputFiles({ name: "Informe." + format, buffer: input, mimeType })
    await expect(open).toBeEnabled()
    await fits(dialog)
    if (width === 1366 && format === "docx") {
      for (const size of [560, 621, 700, 768, 820, 960, 1366]) {
        await page.setViewportSize({ width: size, height: 884 })
        await fits(dialog)
        const name = dialog.locator(".studio-file span").first()
        expect(await name.evaluate(el => el.clientWidth), "visible filename at " + size).toBeGreaterThan(45)
      }
    }
    await open.click()
    const book = page.getByTestId("review-workbook")
    const start = book.getByTestId("review-book-export")
    const choose = book.getByTestId("review-book-file")
    const apply = book.getByTestId("review-book-apply")
    await expect(start).toBeEnabled()
    await fits(book)
    await page.screenshot({ path: info.outputPath("workbook-template-" + width + ".png"), animations: "disabled" })
    const file = page.waitForEvent("download")
    await start.click()
    const xlsx = await file
    expect(await xlsx.failure()).toBeNull()
    const template = await readFile(await xlsx.path())
    const x = new ExcelJS.Workbook()
    await x.xlsx.load(Uint8Array.from(template).buffer)
    const [sheet, metadata] = x.worksheets
    expect(metadata.getCell("B2").value).toBe(digest)
    expect(sheet.getCell("C2").value).toBe(repeated)
    expect(sheet.getCell("C3").value).toBe(repeated)
    sheet.getCell("D2").value = "Descartar"
    sheet.getCell("D3").value = change
    if (format === "xlsx") {
      expect(sheet.rowCount).toBe(5) // the formula is never an input
      sheet.getCell("D4").value = "00008"
      sheet.getCell("D5").value = "0.75"
    }
    const send = async () => {
      const buffer = Buffer.from(await x.xlsx.writeBuffer())
      await choose.setInputFiles({ name: "Propuestas.xlsx", buffer, mimeType })
      return buffer
    }
    if (width === 1366) {
      metadata.getCell("B2").value = "a".repeat(64)
      await send()
      await expect(book.getByRole("alert")).toContainText("otro archivo")
      await expect(apply).toHaveCount(0)
      await expect(dialog.getByTestId("studio-download")).toBeDisabled()
      metadata.getCell("B2").value = digest
    }
    const reviewed = await send()
    await expect(apply).toBeDisabled()
    await expect(book.getByText(change, { exact: true })).toBeVisible()
    await book.getByTestId("review-book-all").click()
    const rows = book.getByRole("checkbox")
    await expect(rows).toHaveCount(format === "xlsx" ? 4 : 2)
    await rows.nth(0).uncheck()
    await expect(rows.nth(1)).toBeChecked()
    await expect(apply).toHaveText(format === "xlsx" ? "Aplicar (3)" : "Aplicar (1)")
    await fits(book)
    // A worksheet tab rule once made this primary action appear disabled.
    await expect(apply).toBeEnabled()
    const primary = await apply.evaluate(el => {
      const { backgroundColor, color } = getComputedStyle(el)
      function luminance(rgb: string) {
        const channels = (rgb.match(/\d+/g) || []).map(v => Number(v) / 255)
          .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
      }
      const values = [color, backgroundColor].map(luminance)
      const header = el.closest('[role="dialog"]')!.querySelector(".studio-head")!
      return {
        contrast: (Math.max(...values) + .05) / (Math.min(...values) + .05),
        opaque: backgroundColor.startsWith("rgb("), inset: header.parentElement!.clientWidth - header.clientWidth,
      }
    })
    expect(primary.opaque).toBe(true)
    expect(primary.contrast).toBeGreaterThanOrEqual(4.5)
    expect(primary.inset).toBeLessThanOrEqual(2)
    await page.screenshot({ path: info.outputPath("workbook-selected-" + width + ".png"), animations: "disabled" })
    await apply.click()
    await expect(book).toHaveCount(0)
    const save = dialog.getByTestId("studio-download")
    await expect(save).toBeEnabled()
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(save).toBeDisabled()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    await expect(save).toBeEnabled()
    await open.click()
    await send()
    await expect(book.getByText("Ya aplicado", { exact: true })).toHaveCount(format === "xlsx" ? 3 : 1)
    await expect(apply).toBeDisabled()
    await book.getByRole("button", { name: "Cerrar revisión" }).click()
    const output = await download(page)
    await verify(page, format, output.buffer)
    await picker.setInputFiles(output)
    await expect(save).toBeDisabled()
    await expect(open).toBeEnabled()
    expect(sha(input)).toBe(digest)
    for (const [name, data] of [
      ["Original." + format, input], ["Plantilla.xlsx", template], ["Propuestas.xlsx", reviewed], ["Copia." + format, output.buffer],
    ] as const) await writeFile(info.outputPath(name), data)
    expect(sent("/files/upload")).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(sent("/agent/task")).toEqual([])
    expect(errors).toEqual([])
  })
}

async function revisedFile(name: Kind, input: Buffer) {
  if (name === "docx") {
    // Returned text is plain. Keeping the base formatting is intentional.
    return Packer.toBuffer(new Document({ sections: [{ children: [
      new Paragraph("No incorporar"), new Paragraph(change), new Paragraph("Estado del contrato"),
    ] }] }))
  }
  if (name === "xlsx") {
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(Uint8Array.from(input).buffer)
    const sheet = book.worksheets[0]
    sheet.getCell("A1").value = "No incorporar"
    sheet.getCell("B1").value = change
    sheet.getCell("C1").value = "00008"
    sheet.getCell("D1").value = 0.75
    sheet.getCell("D1").numFmt = "0.000%"
    return Buffer.from(await book.xlsx.writeBuffer())
  }
  const ppt = await JSZip.loadAsync(input, { checkCRC32: true })
  for (const slide of [1, 2]) {
    const path = "ppt/slides/slide" + slide + ".xml"
    const xml = await ppt.file(path)!.async("string")
    expect(xml).toContain(repeated)
    ppt.file(path, xml.replace(repeated, slide === 1 ? "No incorporar" : change))
  }
  return ppt.generateAsync({ type: "nodebuffer" })
}

for (const [format, width] of [["docx", 1366], ["xlsx", 390], ["pptx", 320]] as const) {
  test("compare a second local " + format + " and keep only selected positions at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 660 : 884 })
    const { dialog, sent, errors } = await launch(page, true)
    if (width === 390) await page.evaluate(() => document.documentElement.classList.add("dark"))
    const input = await original(format)
    const other = await revisedFile(format, input)
    const hashes = [sha(input), sha(other)]
    const picker = dialog.getByTestId("studio-picker")
    const save = dialog.getByTestId("studio-download")
    const open = dialog.getByTestId("review-book-open")
    await picker.setInputFiles({ name: "Sedes." + format, buffer: input, mimeType })
    await open.click()
    const book = page.getByTestId("review-workbook")
    const apply = book.getByTestId("review-book-apply")
    const setFile = (buffer: Buffer) => book.getByTestId("review-version-file").setInputFiles({
      name: "Revisión del comité local " + "largo".repeat(12) + "." + format, buffer, mimeType,
    })
    await book.getByTestId("review-version-open").click()
    await fits(book)
    await setFile(input)
    await expect(book.getByTestId("comparison-results")).toContainText("exactamente el mismo contenido")
    await expect(apply).toHaveCount(0)
    const back = book.getByRole("button", { name: "Volver", exact: true })
    await back.click()
    if (format === "docx") {
      const extra = await Packer.toBuffer(new Document({ sections: [{ children: [
        new Paragraph(repeated), new Paragraph("Nuevo párrafo"), new Paragraph(repeated), new Paragraph("Estado del contrato"),
      ] }] }))
      await setFile(extra)
      await expect(book.getByTestId("comparison-results")).toContainText("Nuevo párrafo")
      await expect(apply).toHaveCount(0)
      await expect(book.getByRole("checkbox")).toHaveCount(0)
      await fits(book)
      await page.screenshot({ path: info.outputPath("version-insert.png"), animations: "disabled" })
      await back.click()
    }
    if (format === "xlsx") {
      const invalid = new ExcelJS.Workbook()
      await invalid.xlsx.load(Uint8Array.from(other).buffer)
      invalid.worksheets[0].getCell("D1").numFmt = "0.000"
      await setFile(Buffer.from(await invalid.xlsx.writeBuffer()))
      await expect(book.getByTestId("review-version-numbers")).toContainText("No se aplicarán cambios")
      await expect(apply).toHaveCount(0)
      await expect(book.getByRole("checkbox")).toHaveCount(0)
      await expect(save).toBeDisabled()
      await fits(book)
      await page.screenshot({ path: info.outputPath("version-units.png"), animations: "disabled" })
      await back.click()
    }
    await setFile(other)
    const choices = book.getByRole("checkbox")
    await expect(choices).toHaveCount(format === "xlsx" ? 4 : 2)
    if (format === "xlsx") {
      await expect(book.getByText("25.0%", { exact: true })).toBeVisible()
      await expect(book.getByText("75.0%", { exact: true })).toBeVisible()
    }
    await expect(apply).toBeDisabled()
    for (const hash of hashes) await expect(book.locator("code").filter({ hasText: hash.slice(0, 12) })).toHaveCount(1)
    await book.getByTestId("review-book-all").click()
    await choices.first().uncheck()
    await expect(choices.nth(1)).toBeChecked()
    await expect(apply).toHaveText(format === "xlsx" ? "Aplicar (3)" : "Aplicar (1)")
    await fits(book)
    await choices.nth(1).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath("version-" + width + ".png"), animations: "disabled" })
    await apply.click()
    await expect(book).toHaveCount(0)
    await expect(save).toBeEnabled()
    await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
    await expect(save).toBeDisabled()
    await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
    const result = await download(page)
    await verify(page, format, result.buffer)
    const zip = await JSZip.loadAsync(result.buffer, { checkCRC32: true })
    if (format === "docx") {
      const text = await zip.file("word/document.xml")!.async("string")
      expect(text).toMatch(/<w:b(?:\s[^>]*)?\/>[^<]*(?:<w:bCs\s*\/>)?<\/w:rPr><w:t[^>]*>Región Pacífico<\/w:t>/)
    }
    if (format === "pptx") {
      const base = await JSZip.loadAsync(input)
      for (const part of ["ppt/notesSlides/notesSlide1.xml", "ppt/notesSlides/notesSlide2.xml", "ppt/slides/slide1.xml"]) {
        expect(await zip.file(part)!.async("string")).toBe(await base.file(part)!.async("string"))
      }
    }
    await picker.setInputFiles(result)
    await expect(save).toBeDisabled()
    expect([sha(input), sha(other)]).toEqual(hashes)
    for (const [name, data] of [["Original", input], ["Propuesta", other], ["Seleccion", result.buffer]] as const) {
      await writeFile(info.outputPath(name + "." + format), data)
    }
    for (const route of ["/files/upload", "/ai/generate", "/agent/task", "/ai/document-edit", "/memory"]) {
      expect(sent(route)).toEqual([])
    }
    expect(errors).toEqual([])
  })
}
