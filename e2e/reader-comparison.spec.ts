import { expect, type Page, type Locator, type TestInfo } from "@playwright/test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import JSZip from "jszip"
import ExcelJS from "exceljs"
import { test, workspace } from "./helpers/workspace-http"
import { download } from "./helpers/document-studio"

const run = promisify(execFile)
const urlA = "https://atlas.example.org/sol"
const urlB = "https://datos.example.org/costa"
const urlC = "https://revista.example.org/junio"
const target = "https://campo.example.org/informe?mes=6&zona=sur"
const repeated = "La energía aumentó un 12 %."

async function begin(page: Page, api: string) {
  const state = await workspace(page, api)
  await state.editor.fill("Consulta sin enviar")
  await state.editor.blur()
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox")
  await address.fill("energía comparada")
  await address.press("Enter")
  const pins = reader.getByTestId("reader-pin")
  await expect(pins).toHaveCount(3)
  await pins.first().click()
  await reader.getByRole("button", { name: "Energía solar en la costa" }).click()
  await expect(reader.locator(".reader-page")).toContainText(repeated)
  await reader.getByRole("button", { name: "Atrás" }).click()
  await pins.nth(1).click()
  await pins.nth(2).click()
  await reader.getByRole("button", { name: "Revisar fuentes" }).click()
  return { ...state, reader, compare: page.getByTestId("reader-comparison") }
}

async function getReport(page: Page, panel: Locator, type: string) {
  await panel.getByRole("combobox").selectOption(type)
  const received = page.waitForEvent("download", { timeout: 15000 })
  await panel.getByTestId("reader-download-report").click()
  const file = await received
  expect(file.suggestedFilename()).toBe("Balance de junio." + type)
  return readFile(await file.path())
}

async function verifyPrint(bytes: Buffer, deck: Buffer, info: TestInfo) {
  const path = info.outputPath("converted")
  await mkdir(path, { recursive: true })
  await writeFile(join(path, "report.docx"), bytes)
  await writeFile(join(path, "reading.pptx"), deck)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH, HOME: path, TMPDIR: path, LANG: "C.UTF-8" }
  const profile = pathToFileURL(join(path, "profile")).href
  await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore", "--convert-to", "pdf",
    "--outdir", path, join(path, "report.docx"), join(path, "reading.pptx")], { env, timeout: 45_000 })
  const checked = await run("python3", ["-IB", resolve("scripts/workspace-qa/check-reading-slides.py"), path],
    { env, timeout: 30_000 })
  expect(checked.stdout.trim()).toBe("OK")
  const { stdout } = await run("pdftotext", [join(path, "report.pdf"), "-"], { env, timeout: 10_000 })
  const result = stdout.replace(/\s+/g, " ")
  for (const text of [repeated, "Lectura parcial", "Mismo destino", "Fuente [1]", "Pasaje 4", "=SUM(50,2)"]) {
    expect(result).toContain(text)
  }
}

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 120_000 })

for (const width of [1440, 390, 320]) {
  test("compares reviewed sources, exports literal evidence and preserves the draft at " + width, async ({ page, local }, info) => {
    const mobile = width <= 960
    await page.setViewportSize({ width, height: mobile ? 844 : 960 })
    const { editor, sent, errors, reader, compare } = await begin(page, local.api)
    const reads = () => local.events.filter(e => e.read).map(e => e.read)
    expect(reads()).toEqual([urlA])
    const start = reader.getByTestId("reader-compare")
    await start.click()
    const panels = compare.getByTestId("comparison-page")
    const coverage = compare.getByTestId("compare-coverage")
    await expect(coverage).toHaveText("2 páginas leídas · 1 parcial · 1 sin leer")
    expect([...reads()].sort()).toEqual([urlA, urlB, urlC].sort())
    const show = async (index: number) => {
      if (mobile) await compare.locator(".read-tabs button").nth(index).click()
      return panels.nth(index)
    }
    const failed = await show(2)
    await expect(failed.getByRole("alert")).toBeVisible()
    await failed.getByRole("button", { name: "Reintentar" }).click()
    await expect(coverage).toHaveText("2 páginas leídas · 1 parcial")
    await expect(failed).toContainText("Mismo destino que la fuente 1")
    expect(reads().filter(url => url === urlA)).toHaveLength(1)
    expect(reads().filter(url => url === urlB)).toHaveLength(1)
    expect(reads().filter(url => url === urlC)).toHaveLength(2)
    const first = await show(0)
    await expect(first).toBeVisible()
    await expect(compare).toBeInViewport()
    const filter = compare.getByTestId("filter-passages")
    await filter.focus()
    await filter.press("Control+f")
    await expect(filter).toBeFocused()
    await filter.fill("energia")
    await expect(first.locator("[data-passage]")).toHaveCount(2)
    await first.getByRole("button", { name: "Citar pasaje 4" }).click()
    await filter.fill("")
    const second = await show(1)
    await expect(second).toContainText("Lectura parcial")
    await second.locator("summary").click()
    await expect(second).toContainText(target)
    await second.locator("summary").click()
    await second.getByRole("button", { name: "Citar pasaje 3" }).click()
    const fits = async () => expect(await compare.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await fits()
    await page.screenshot({ path: info.outputPath("compare-" + width + ".png"), animations: "disabled" })
    await compare.getByTestId("open-reading-notes").click()
    const notes = compare.getByTestId("reader-notes")
    await expect(notes.locator("blockquote")).toHaveText([repeated, "=SUM(50,2)"])
    const picker = notes.locator('input[type="file"]')
    await expect(picker).toHaveCount(1)
    await expect(picker).toBeHidden()
    const column = notes.locator(".read-list")
    await expect(column.getByRole("heading")).toBeInViewport()
    const bounds = await column.evaluate(el => ({
      fraction: el.clientWidth / el.parentElement!.clientWidth,
      overflow: el.scrollWidth - el.clientWidth,
    }))
    expect(bounds.fraction).toBeGreaterThan(mobile ? 0.9 : 0.5)
    expect(bounds.overflow).toBeLessThanOrEqual(1)
    await notes.getByLabel("Nota de la cita 1").fill("Registro repetido en la cuarta línea.")
    await notes.getByLabel("Nota de la cita 2").fill("+20%")
    if (mobile) {
      await notes.getByRole("button", { name: "Preparar informe" }).click()
      await expect(notes.getByLabel("Título del informe")).toBeFocused()
      await expect(notes.getByLabel("Título del informe")).toBeInViewport()
    }
    await notes.getByLabel("Título del informe").fill("Balance de junio")
    await notes.getByLabel("Síntesis").fill("Contrastar los datos del litoral.")
    await notes.getByRole("button", { name: "Ver cita 1 en el texto" }).click()
    await expect(first.locator('[data-passage="4"] p')).toBeFocused()
    await expect(first.locator('[data-passage="4"]')).toBeInViewport()
    await compare.getByRole("button", { name: "Ver notas · 2" }).click()
    await expect(notes.getByLabel("Síntesis")).toHaveValue("Contrastar los datos del litoral.")
    await notes.getByLabel("Nota de la cita 1").scrollIntoViewIfNeeded()
    await fits()
    await page.screenshot({ path: info.outputPath("notes-" + width + ".png"), animations: "disabled" })

    const word = await getReport(page, compare, "docx")
    await expect(notes.getByTestId("reader-download-report")).toBeInViewport()
    if (mobile) await page.screenshot({ path: info.outputPath("report-" + width + ".png"), animations: "disabled" })
    const zip = await JSZip.loadAsync(word, { checkCRC32: true })
    const text = await zip.file("word/document.xml")!.async("string")
    expect(text).toContain("Pasaje 4")
    expect(text).toContain("Registro repetido en la cuarta línea.")
    expect(text).toContain("=SUM(50,2)")
    expect(text.match(/La energía aumentó un 12 %/g)).toHaveLength(1)
    expect(text).not.toContain("Índice de radiación")
    const footnotes = await zip.file("word/footnotes.xml")!.async("string")
    expect(footnotes).toContain("Pasaje 4")
    expect(footnotes).toContain("Lectura parcial")
    expect(footnotes).toContain(target.replace("&", "&amp;"))
    expect(text.match(/<w:footnoteReference\b/g)).toHaveLength(2)

    const deck = await getReport(page, compare, "pptx")
    const slides = await JSZip.loadAsync(deck, { checkCRC32: true })
    expect(slides.file(/^ppt\/slides\/slide\d+\.xml$/)).toHaveLength(5)
    expect(await slides.file("ppt/slides/slide3.xml")!.async("string")).toContain(repeated)
    const talk = await slides.file("ppt/notesSlides/notesSlide3.xml")!.async("string")
    expect(talk).toContain("Registro repetido en la cuarta línea.")
    expect(talk).toContain("Pasaje 4")
    await expect(compare.getByText(/Los enlaces completos y tus notas personales/)).toBeVisible()
    await page.screenshot({ path: info.outputPath("reading-export-" + width + ".png"), animations: "disabled" })
    const workbook = new ExcelJS.Workbook()
    const excel = await getReport(page, compare, "xlsx")
    await workbook.xlsx.load(Uint8Array.from(excel).buffer)
    const [quotes, sources] = workbook.worksheets
    expect(quotes.getCell("E2").value).toBe(4)
    expect(quotes.getCell("B3").value).toBe("=SUM(50,2)")
    expect(quotes.getCell("B3").formula).toBeUndefined()
    expect(quotes.getCell("C3").value).toBe("+20%")
    expect(sources.getCell("D3").value).toBe(target)
    expect(sources.getCell("G4").value).toBe(1)
    const references = (await getReport(page, compare, "ris")).toString("utf8")
    expect(references.match(/^TY  - ELEC/gm)).toHaveLength(2)
    expect(references).not.toContain("Registro repetido")
    expect(references).toContain("UR  - " + target)
    await expect(compare.getByTestId("reader-edit-report")).toHaveCount(0)
    await compare.getByRole("combobox").selectOption("docx")
    await compare.getByTestId("reader-edit-report").click()
    const studio = page.getByTestId("document-studio")
    await expect(studio).toBeVisible()
    await studio.getByTestId("open-footnotes").click()
    const footnoteIndex = page.getByTestId("footnote-index")
    await expect(footnoteIndex.locator("li")).toHaveCount(2)
    await footnoteIndex.getByRole("button", { name: /Pasaje 4/ }).click()
    await expect(footnoteIndex).toHaveCount(0)
    await expect(studio.getByTestId("studio-revision")).toBeFocused()
    await expect(studio.getByTestId("studio-revision")).toHaveValue(repeated)
    const find = studio.getByLabel("Buscar texto o posición")
    await find.fill("Contrastar los datos")
    await expect(studio.locator("[data-block-index]")).toHaveCount(1)
    await studio.locator("[data-block-index]").click()
    const edit = studio.getByTestId("studio-revision")
    await expect(edit).toHaveValue("Contrastar los datos del litoral.")
    await find.fill("")
    await edit.fill("Síntesis revisada.")
    const copy = await JSZip.loadAsync((await download(page)).buffer)
    expect(await copy.file("word/document.xml")!.async("string")).toContain("Síntesis revisada.")
    await studio.getByRole("button", { name: "Cerrar editor" }).click()
    await expect(start).toBeVisible()
    await start.click()
    await compare.getByTestId("open-reading-notes").click()
    await expect(notes.getByLabel("Síntesis")).toHaveValue("Contrastar los datos del litoral.")
    await compare.getByRole("combobox").selectOption("pptx")
    await compare.getByTestId("reader-edit-report").click()
    await expect(studio).toBeVisible()
    await find.fill(repeated)
    await expect(studio.locator("[data-block-index]")).toHaveCount(1)
    await studio.locator("[data-block-index]").click()
    await expect(edit).toHaveValue(repeated)
    await studio.getByTestId("speaker-toggle").click()
    const presenter = studio.getByTestId("speaker-text")
    await expect(presenter).toHaveValue(/Registro repetido en la cuarta línea/)
    const script = await presenter.inputValue()
    expect(script).toContain("Pasaje 4")
    await presenter.fill(script.replace("Registro repetido en la cuarta línea.", "Registro revisado manualmente."))
    await presenter.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath("reading-slide-" + width + ".png"), animations: "disabled" })
    const editable = await JSZip.loadAsync((await download(page)).buffer, { checkCRC32: true })
    const updated = await editable.file("ppt/notesSlides/notesSlide3.xml")!.async("string")
    expect(updated).toContain("Registro revisado manualmente.")
    expect(updated).toContain(urlA)
    expect(updated).not.toContain("Registro repetido")
    expect(await editable.file("ppt/slides/slide3.xml")!.async("string")).toContain(repeated)
    await studio.getByRole("button", { name: "Cerrar editor" }).click()
    await start.click()
    await compare.getByTestId("open-reading-notes").click()
    await expect(notes.getByLabel("Nota de la cita 1")).toHaveValue("Registro repetido en la cuarta línea.")
    expect(reads()).toHaveLength(4)
    await compare.getByRole("button", { name: "Cerrar comparación" }).click()
    await reader.getByRole("button", { name: "Cerrar navegador" }).click()
    await expect(editor).toHaveValue("Consulta sin enviar")
    expect(local.events.filter(e => e.memory || e.submitted || e.target || e.request === "/api/ai/generate")).toEqual([])
    expect(sent("/files/upload")).toEqual([])
    expect(errors).toEqual([])
    if (!mobile) await verifyPrint(word, deck, info)
  })
}

test("stopped and failed reads wait for explicit retry even when a late response arrives", async ({ page, local }) => {
  const { reader, compare, errors } = await begin(page, local.api)
  const start = reader.getByTestId("reader-compare")
  const panel = compare.getByTestId("comparison-page")
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let delayed = false
  let fulfilled = false
  await page.route(/\/api\/search\/reader$/, async route => {
    if (route.request().postDataJSON()?.value !== urlB || delayed) return route.fallback()
    const response = await route.fetch({ url: local.api + "/search/reader" })
    delayed = true
    await gate
    try { await route.fulfill({ response }) } finally { fulfilled = true }
  })
  try {
    await start.click()
    await expect.poll(() => delayed).toBe(true)
    await expect(panel.nth(2).getByRole("alert")).toBeVisible()
    await compare.getByRole("button", { name: "Detener" }).click()
    await expect(panel.nth(1)).toContainText("Lectura detenida")
    await page.keyboard.press("Escape")
    await expect(compare).toHaveCount(0)
    await expect(start).toBeFocused()
    await start.click()
    release()
    await expect.poll(() => fulfilled).toBe(true)
    await expect(panel.nth(1)).toContainText("Lectura detenida")
    await expect(panel.nth(2).getByRole("alert")).toBeVisible()
    expect(local.events.filter(e => e.read)).toHaveLength(3)
    await expect(compare.getByTestId("compare-coverage")).toHaveText("1 página leída · 2 sin leer")
    await panel.nth(1).getByRole("button", { name: "Reintentar" }).click()
    await expect(panel.nth(1)).toContainText("Mediciones del litoral sur")
    await expect(panel.nth(2).getByRole("alert")).toBeVisible()
    expect(local.events.filter(e => e.read)).toHaveLength(4)
    expect(errors).toEqual([])
  } finally {
    release()
  }
})

for (const width of [1366, 390]) {
  test("locates equal excerpts within one long paragraph from the keyboard and in Word at " + width, async ({ page, local }) => {
    await page.setViewportSize({ width, height: width > 960 ? 910 : 800 })
    const { errors } = await workspace(page, local.api)
    const line = "🌊 Se publicó 42 en enero. " + "Datos del trimestre. ".repeat(28) + "Se publicó 42 en junio."
    const text = "Balance\n  " + line
    let calls = 0
    await page.route("**/search/reader", route => {
      calls++
      return route.fulfill({ json: { kind: "page", domain: "atlas.example.org", title: "Balance",
        url: urlA, text, truncated: false } })
    })
    await page.getByTestId("workspace-search").click()
    const reader = page.getByTestId("workspace-reader")
    const address = reader.getByRole("textbox")
    await address.fill(urlA)
    await address.press("Enter")
    await reader.getByTestId("reader-pin").click()
    await reader.getByRole("button", { name: "Revisar fuentes" }).click()
    await reader.getByTestId("reader-compare").click()
    const compare = page.getByTestId("reader-comparison")
    const row = compare.locator('[data-passage="2"] p')
    await expect(row).toHaveText(line)
    const offsets = [line.lastIndexOf("42"), line.indexOf("42")]
    // Set up two precise native ranges in reverse order. Real pointer
    // hit-testing is exercised separately in the following test.
    for (const start of offsets) {
      await row.evaluate((node, offset) => {
        const text = node.firstChild!
        window.getSelection()!.setBaseAndExtent(text, offset, text, offset + 2)
        node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }))
      }, start)
      await compare.getByRole("button", { name: /Citar selección/ }).click()
    }
    const show = compare.getByTestId("open-reading-notes")
    const notes = compare.getByTestId("reader-notes")
    await show.click()
    await expect(notes.locator("blockquote")).toHaveText(["42", "42"])
    for (const [i, from] of offsets.entries()) {
      const locate = notes.getByRole("button", { name: "Ver cita " + (i + 1) + " en el texto" })
      await locate.press("Enter")
      await expect(row).toBeFocused()
      // Exercise browsers that deliver the key release to the newly
      // focused paragraph after the notes panel has unmounted.
      await row.dispatchEvent("keyup", { key: "Enter" })
      await expect(compare.getByRole("button", { name: /Citar selección/ })).toHaveCount(0)
      await expect.poll(() => row.evaluate(node => {
        const selection = window.getSelection()
        if (!selection?.rangeCount || selection.anchorNode !== node.firstChild) return null
        const rect = selection.getRangeAt(0).getBoundingClientRect()
        const view = node.closest(".read-passages")!.getBoundingClientRect()
        return [selection.toString(), selection.anchorOffset, selection.focusOffset, rect.top >= view.top && rect.bottom <= view.bottom]
      })).toEqual(["42", from, from + 2, true])
      await show.press("Enter")
    }
    await notes.getByLabel("Título del informe").fill("Balance de junio")
    const zip = await JSZip.loadAsync(await getReport(page, notes, "docx"), { checkCRC32: true })
    const annotations = await zip.file("word/footnotes.xml")!.async("string")
    for (const start of [text.indexOf("42"), text.lastIndexOf("42")]) {
      expect(annotations).toContain("Posiciones [" + start + ", " + (start + 2) + ")")
    }
    expect(annotations).not.toContain("Datos del trimestre")
    expect(calls).toBe(1)
    expect(errors).toEqual([])
  })
}

test("a pointer selection on the second identical passage keeps exact offsets and is cleared with the browser", async ({ page, local }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  const { reader, compare, errors } = await begin(page, local.api)
  const start = reader.getByTestId("reader-compare")
  await start.click()
  await expect(compare.getByTestId("compare-coverage")).toBeVisible()
  const panel = compare.getByTestId("comparison-page").first()
  const passage = panel.locator('[data-passage="4"] p')
  await expect(passage).toHaveText(repeated)
  await page.evaluate(async () => { await document.fonts.ready })
  await compare.evaluate(async node => { await Promise.allSettled(node.getAnimations().map(a => a.finished)) })
  await passage.click({ trial: true })
  const phrase = "energía aumentó"
  const points = await passage.evaluate((p, text) => {
    const start = p.textContent!.indexOf(text)
    const range = document.createRange()
    range.setStart(p.firstChild!, start)
    range.setEnd(p.firstChild!, start + text.length)
    const rect = range.getBoundingClientRect()
    const y = Math.round(rect.top + rect.height / 2)
    // Work with physical pointer positions, after the modal scale transition
    // and font loading. Avoid rounding into an adjacent glyph or whitespace.
    const caret = (x: number, offset: number) => {
      const positions: number[] = []
      for (let i = Math.round(x) - 8; i <= Math.round(x) + 8; i++) {
        const hit = document.caretRangeFromPoint(i, y)
        if (hit?.startContainer === p.firstChild && hit.startOffset === offset) positions.push(i)
      }
      if (!positions.length) throw new Error("No pointer position for offset " + offset)
      return positions[Math.floor(positions.length / 2)]
    }
    return { left: caret(rect.left, start), right: caret(rect.right, start + text.length), y }
  }, phrase)
  await page.mouse.move(points.right, points.y)
  await page.mouse.down()
  await page.mouse.move(points.left, points.y, { steps: 12 })
  await page.mouse.up()
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(phrase)
  const clip = panel.getByRole("button", { name: /Citar selección/ })
  await expect(clip.locator("span")).toHaveText(phrase)
  await clip.click()
  await compare.getByTestId("open-reading-notes").click()
  const notes = compare.getByTestId("reader-notes")
  await expect(notes.locator("blockquote")).toHaveText([phrase])
  await notes.getByLabel("Título del informe").fill("Balance de junio")
  const bytes = await getReport(page, notes, "xlsx")
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(Uint8Array.from(bytes).buffer)
  const [quotes] = workbook.worksheets
  const source = (await panelTextFromReader(notes, panel)).join("\n")
  const offset = source.lastIndexOf(phrase)
  expect(offset).toBeGreaterThan(source.indexOf(phrase))
  expect(quotes.getCell("E2").value).toBe(4)
  expect(quotes.getCell("B2").value).toBe(phrase)
  expect(quotes.getCell("I2").value).toBe(offset)
  expect(quotes.getCell("J2").value).toBe(offset + phrase.length)
  await compare.getByRole("button", { name: "Cerrar comparación" }).click()
  await reader.getByRole("button", { name: "Cerrar navegador" }).click()
  await page.getByTestId("workspace-search").click()
  await expect(reader).toBeVisible()
  await expect(reader.getByRole("textbox")).toHaveValue("")
  await expect(reader.getByTestId("reader-use-list")).toHaveCount(0)
  expect(local.events.filter(e => e.memory || e.submitted || e.target)).toEqual([])
  expect(errors).toEqual([])
})

async function panelTextFromReader(notes: Locator, panel: Locator) {
  await notes.getByRole("button", { name: "Ver cita 1 en el texto" }).click()
  await expect(panel.locator('[data-passage="4"] p')).toBeFocused()
  return panel.locator("[data-passage] p").allTextContents()
}
