import { test, expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import JSZip from "jszip"
import { prepareWorkspace } from "./helpers/workspace-app"

const answer = [
  "# Radiación solar", "",
  "Resultados preliminares en dos regiones [2].", "",
  "Ciudad | MWh", "---|---", "Lima | 28", "Cusco | 36", "",
  "## Control", "", "| Estación | Revisión |", "|---|---|", "| 0014 | =1+2 |", "",
  ":::notes", "Visible para todos",
].join("\n")
const url = "https://atlas.example.org/informe"

async function openAnswer(page: Page) {
  const userId = "workspace-owner"
  const start = await prepareWorkspace(page, "PRO", userId)
  const now = new Date().toISOString()
  const chatId = "workspace-chat"
  const chat = { id: chatId, userId, title: "Informe", model: "deepseek-v4-flash", createdAt: now, updatedAt: now, messages: [
    { id: "q1", chatId, role: "USER", content: "Compara las dos regiones", createdAt: now },
    { id: "r1", chatId, role: "ASSISTANT", content: answer, createdAt: now, metadata: JSON.stringify({
      webSources: [
        { title: "Atlas del sol", url, readerIndex: 2, truncated: true, snippet: "PasajePrivado" },
        { title: "Local", url: "http://127.0.0.1/private" },
      ],
      memories: [{ text: "RecuerdoPrivado" }],
    }) },
  ] }
  await page.route(/\/api\/chats(?:\/workspace-chat)?(?:\?.*)?$/, route =>
    route.fulfill({ json: new URL(route.request().url()).pathname.endsWith(chatId) ? { chat } : { chats: [chat] } }))
  // Start once with the conversation fixture installed. Wait for hydration before timing its menu.
  const state = await start("/agentes?id=" + chatId)
  const menu = page.getByRole("toolbar", { name: "Acciones del mensaje" }).getByRole("button", { name: "Más acciones" })
  await expect(menu).toHaveCount(1)
  await state.editor.fill("Otra consulta pendiente")
  await state.editor.blur()
  await menu.click()
  await page.getByRole("menuitem", { name: "Crear documento" }).click()
  const dialog = page.getByTestId("document-studio")
  await expect(dialog).toBeVisible()
  const source = dialog.getByTestId("studio-source")
  await expect(source).toHaveValue(answer)
  return { ...state, dialog, source, format: dialog.getByTestId("studio-format") }
}

async function download(page: Page, extension: string) {
  const next = page.waitForEvent("download", { timeout: 20_000 })
  await page.getByTestId("studio-download").click()
  const file = await next
  expect(file.suggestedFilename()).toBe("Respuesta." + extension)
  expect(await file.failure()).toBeNull()
  return JSZip.loadAsync(await readFile(await file.path()))
}

for (const width of [1440, 390, 320]) test("reuse one settled answer locally in Word, Excel and slides at " + width, async ({ page }, info) => {
  test.setTimeout(100_000)
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 })
  const { sent, errors, editor, dialog, source, format, uploads } = await openAnswer(page)
  await expect(format).toHaveValue("docx")
  const options = dialog.locator(".studio-answer")
  expect(await options.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)
  await page.screenshot({ animations: "disabled", path: info.outputPath("answer-" + width + ".png") })
  await dialog.getByTestId("answer-links").click()
  const appendix = await source.inputValue()
  expect(appendix).toContain("[2] " + url + " (lectura parcial)")
  expect(appendix).not.toMatch(/Privado|127\.0\.0\.1/)
  const word = await download(page, "docx")
  const xml = await word.file("word/document.xml")!.async("string")
  expect(xml).toContain(url)
  expect(xml.match(/<w:tbl>/g)).toHaveLength(2)
  expect(xml.match(/<w:tc>/g)).toHaveLength(10)
  expect(xml).not.toMatch(/Privado|127\.0\.0\.1/)

  await format.selectOption("xlsx")
  await expect(dialog.getByTestId("answer-table-1")).toHaveAttribute("aria-pressed", "true")
  await expect(source).toHaveValue("Ciudad\tMWh\nLima\t28\nCusco\t36")
  await source.fill("Mi revisión\t28")
  page.once("dialog", prompt => prompt.dismiss())
  await dialog.getByTestId("answer-table-2").click()
  await expect(source).toHaveValue("Mi revisión\t28")
  page.once("dialog", prompt => prompt.accept())
  await dialog.getByTestId("answer-table-2").click()
  await expect(source).toHaveValue("Estación\tRevisión\n0014\t=1+2")
  await expect(dialog.getByRole("checkbox")).not.toBeChecked()
  await dialog.getByTestId("studio-refine").click()
  await expect(dialog.getByTestId("studio-revision")).toHaveValue("Estación")
  await page.screenshot({ path: info.outputPath("answer-sheet-" + width + ".png") })
  const sheet = await download(page, "xlsx")
  const cells = await sheet.file("xl/worksheets/sheet1.xml")!.async("string")
  const shared = await sheet.file("xl/sharedStrings.xml")!.async("string")
  expect(cells).not.toMatch(/<f[ >]/)
  // Resolve cell references. A shared string somewhere in the archive
  // alone doesn't prove the correct value is visible in the right cell.
  const row = await page.evaluate(({ cells, shared }) => {
    const parser = new DOMParser()
    const table = parser.parseFromString(shared, "application/xml").querySelectorAll("si")
    const sheet = parser.parseFromString(cells, "application/xml")
    return ["A2", "B2"].map(address => {
      const cell = sheet.querySelector('c[r="' + address + '"]')!
      const value = cell.querySelector("v")?.textContent
      return cell.getAttribute("t") === "s" && value ? table[Number(value)]?.textContent : null
    })
  }, { cells, shared })
  expect(row).toEqual(["0014", "=1+2"])
  expect(shared).not.toContain("MWh")
  await dialog.getByTestId("studio-return").click()

  await dialog.getByTestId("answer-deck").click()
  await expect(format).toHaveValue("pptx")
  expect(await source.inputValue()).toContain("- :::notes")
  await dialog.getByRole("button", { name: "Ver contenido" }).click()
  const grids = dialog.getByTestId("slide-table")
  await expect(grids).toHaveCount(2)
  await expect(grids.first().locator("td")).toHaveText(["Lima", "28", "Cusco", "36"])
  await expect(grids.last().locator("td")).toHaveText(["0014", "=1+2"])
  await page.screenshot({ path: info.outputPath("answer-deck-" + width + ".png") })
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const deck = await download(page, "pptx")
  const slide = await deck.file("ppt/slides/slide2.xml")!.async("string")
  for (const part of [await deck.file("ppt/slides/slide1.xml")!.async("string"), slide]) {
    expect(part.match(/<a:tbl>/g)).toHaveLength(1)
    expect(part).not.toContain(" | ")
  }
  expect(slide).toContain("Visible para todos")
  expect(slide).toContain("0014")
  expect(slide).not.toContain("Privado")
  await dialog.getByTestId("answer-word").click()
  await expect(source).toHaveValue(answer)
  await dialog.getByRole("button", { name: "Cerrar editor" }).click()
  await expect(dialog).toHaveCount(0)
  await expect(editor).toHaveValue("Otra consulta pendiente")
  for (const path of ["/ai/generate", "/agent/task", "/memory", "/files/upload", "/chats", "/agent-computer/sessions"])
    expect(sent(path)).toHaveLength(0)
  expect(uploads).toEqual([])
  expect(errors).toEqual([])
})

for (const width of [1366, 320]) test("build a single workbook from both answer tables at " + width, async ({ page }, info) => {
  test.setTimeout(100_000)
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 })
  const { sent, errors, editor, dialog, source, format, uploads } = await openAnswer(page)
  await dialog.getByTestId("answer-workbook").click()
  await expect(format).toHaveValue("xlsx")
  const selector = dialog.getByRole("combobox", { name: "Hoja activa" })
  const name = dialog.getByRole("textbox", { name: "Nombre de la hoja" })
  await expect(selector.locator("option")).toHaveCount(2)
  await expect(source).toHaveValue("Ciudad\tMWh\nLima\t28\nCusco\t36")
  await name.fill("Ciudades Ñ")
  await selector.selectOption("1")
  await expect(source).toHaveValue("Estación\tRevisión\n0014\t=1+2")
  await expect(dialog.getByRole("checkbox")).not.toBeChecked()
  await name.fill("Serie piloto")
  await selector.scrollIntoViewIfNeeded()
  await page.screenshot({ animations: "disabled", path: info.outputPath("answer-book-" + width + ".png") })
  expect(await dialog.locator(".studio-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  let warning = ""
  page.once("dialog", async prompt => { warning = prompt.message(); await prompt.dismiss() })
  await dialog.getByTestId("studio-attach").click()
  expect(warning).toContain("2 hojas")
  expect(uploads).toHaveLength(0)
  const workbook = await download(page, "xlsx")
  const book = await workbook.file("xl/workbook.xml")!.async("string")
  expect(book).toContain('name="Ciudades Ñ"')
  expect(book).toContain('name="Serie piloto"')
  const second = await workbook.file("xl/worksheets/sheet2.xml")!.async("string")
  expect(second).not.toContain("<f>")
  const strings = await workbook.file("xl/sharedStrings.xml")!.async("string")
  expect(strings).toContain("=1+2")
  expect(strings).toContain("0014")
  expect(strings).not.toMatch(/PasajePrivado|RecuerdoPrivado|localhost|127\.0\.0\.1/)
  await dialog.getByTestId("studio-refine").click()
  const grid = dialog.getByTestId("studio-sheet")
  const tabs = grid.getByRole("combobox", { name: "Hoja de cálculo" })
  await tabs.selectOption("Serie piloto")
  await expect(grid.locator('[data-cell="B2"]')).toHaveText("=1+2")
  await tabs.selectOption("Ciudades Ñ")
  await expect(grid.locator('[data-cell="B2"]')).toHaveText("28")
  await dialog.getByTestId("studio-return").click()
  await expect(selector).toHaveValue("1")
  await expect(name).toHaveValue("Serie piloto")
  await expect(editor).toHaveValue("Otra consulta pendiente")
  expect(sent("/ai/generate")).toHaveLength(0)
  expect(uploads).toHaveLength(0)
  expect(errors).toEqual([])
})
