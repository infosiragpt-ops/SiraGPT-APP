import { fixturePort } from "./helpers/fixture-listener"
import { fork } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { expect, test, type Locator, type Page } from "@playwright/test"
import ExcelJS from "exceljs"
import { fixture } from "./helpers/workspace-app"

const filename = "Pedidos.xlsx"
const mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const local = (url: string) => ["127.0.0.1", "localhost"].includes(new URL(url).hostname)

async function source() {
  const book = new ExcelJS.Workbook()
  book.creator = "QA"
  const sheet = book.addWorksheet("Ventas")
  sheet.mergeCells("A1:B2")
  sheet.getCell("A1").value = "Pedidos"
  sheet.getCell("C1").value = 11
  sheet.getCell("C2").value = 12
  sheet.getCell("A3").value = "Centro"
  sheet.getCell("F3").value = "Fin"
  sheet.mergeCells("B99:C102")
  sheet.getCell("B99").value = "Dos páginas"
  // Deliberately different from 11 + 12. Display only the supplied result.
  sheet.getCell("C103").value = { formula: "SUM(C1:C2)", result: 1729 }
  sheet.getCell("B103").value = "Sur"
  sheet.getCell("F127").value = "Cierre"
  const summary = book.addWorksheet("Resumen")
  summary.getCell("A1").value = "Segundo informe"
  summary.getCell("B1").value = 0
  book.addWorksheet("Interna", { state: "hidden" }).getCell("A1").value = "Oculta"
  return Buffer.from(await book.xlsx.writeBuffer())
}

async function choose(page: Page, name: string, type: string, buffer: Buffer) {
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).first().click()
  const response = page.waitForResponse(res =>
    new URL(res.url()).pathname === "/api/files/upload" && res.request().method() === "POST")
  await page.locator('input[data-accepts-any-format="true"]').first().setInputFiles({ name, mimeType: type, buffer })
  await page.keyboard.press("Escape")
  const loaded = await response
  expect(loaded.ok()).toBe(true)
  const { files } = await loaded.json()
  expect(files).toHaveLength(1)
  expect(files[0].success).toBe(true)
  expect(files[0].id).toMatch(/^[\w-]+$/)
  const opener = page.getByTestId("composer-document-row").getByRole("button", { name: "Abrir " + name, exact: true })
  await expect(opener).toBeEnabled({ timeout: 20000 })
  return { id: files[0].id as string, opener }
}

function keyboard(page: Page, grid: Locator) {
  const active = grid.locator('td[tabindex="0"]')
  const bar = grid.getByLabel("Contenido de la celda")
  async function check(address: string, text: string, formula = text, focus = true) {
    await expect(active).toHaveCount(1)
    await expect(active).toHaveAttribute("aria-label", address + ": " + text)
    await expect(active).toHaveText(text)
    await expect(bar.locator("span").first()).toHaveText(address)
    await expect(bar.locator("[title]")).toHaveAttribute("title", formula)
    await expect(bar.locator("[title]")).toHaveText(formula)
    if (focus) {
      await expect(active).toBeFocused()
      await expect(active).toBeInViewport({ ratio: 0.85 })
    }
  }
  async function move(key: string, address: string, text: string, formula = text) {
    // Press on the current focus. A locator.press would refocus the cell and
    // could mask loss of keyboard focus when the table changes page.
    await page.keyboard.press(key)
    await check(address, text, formula)
  }
  return { active, check, move }
}

// Real composer, local multipart upload, native XLSX preview and download.
// The isolated upload helper supplies synthetic auth, storage metadata and indexing.
test.use({ locale: "es-PE", serviceWorkers: "block" })
for (const width of [1366, 390]) test("XLSX attachment navigates by keyboard without changing its bytes at " + width,
  async ({ page, baseURL, request }, info) => {
    if (!baseURL || !local(baseURL)) throw Error("Local app only")
    const child = fork(resolve("backend/tests/helpers/copy-source-http.cjs"), [], {
      env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputPath("private-home") },
      execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
    })
    type Report = { url: string; method: string; status: number }
    const events: Report[] = []
    child.on("message", (event: Report | { port: number }) => {
      if (!("port" in event)) events.push(event)
    })
    try {
      const port = await fixturePort(child)
      const host = "http://127.0.0.1:" + port
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      const state = await fixture(page, "ENTERPRISE", "owner")
      await page.route(/\/api\/files\/(?:upload|[\w-]+\/(?:original|processing-status|render\?target=pdf))$/, route => {
        const req = route.request()
        if (!local(req.url())) return route.abort()
        const url = new URL(req.url())
        return route.continue({ url: host + url.pathname + url.search, headers: { ...req.headers(), "x-copy-test": "loopback" } })
      })
      const data = await source()
      const original = hash(data)
      await state.editor.fill("Consulta pendiente")
      await state.editor.blur()
      const { id, opener } = await choose(page, filename, mimeType, data)
      // On desktop an ArrowRight that escapes the table or tablist would
      // navigate to a sibling attachment instead of changing cell or sheet.
      if (width > 500) await choose(page, "Referencia.txt", "text/plain", Buffer.from("Nota de prueba"))
      await opener.click()
      const shell = page.getByTestId("unified-document-viewer-dialog")
      const header = shell.getByTestId("unified-viewer-header")
      await expect(header).toContainText(filename)
      if (width > 500) await expect(header.getByRole("button", { name: "Siguiente", exact: true })).toBeEnabled()
      else await expect(shell).toHaveAttribute("aria-modal", "true")
      const grid = shell.getByTestId("spreadsheet-preview")
      await expect(grid.getByRole("table", { name: "Hoja Ventas" })).toBeVisible()
      await expect(grid.getByRole("tab")).toHaveCount(2)
      const { active, check, move } = keyboard(page, grid)
      await check("A1", "Pedidos", "Pedidos", false)
      await expect(active).toHaveAttribute("colspan", "2")
      await expect(active).toHaveAttribute("rowspan", "2")
      await active.focus()
      await move("ArrowRight", "C1", "11")
      await move("ArrowDown", "C2", "12")
      await move("ArrowLeft", "A1", "Pedidos")
      await move("ArrowDown", "A3", "Centro")
      await move("End", "F3", "Fin")
      await move("Home", "A3", "Centro")
      await move("ArrowRight", "B3", "")
      await move("ArrowRight", "C3", "")
      await move("PageDown", "C103", "1729", "=SUM(C1:C2)")
      await expect(grid.getByText("101–127", { exact: true })).toBeVisible()
      await page.screenshot({ path: info.outputPath("formula-" + width + ".png") })
      await move("ArrowUp", "B101", "Dos páginas")
      await expect(active).toHaveAttribute("rowspan", "2")
      await move("ArrowUp", "B99", "Dos páginas")
      await expect(grid.getByText("1–100", { exact: true })).toBeVisible()
      await move("ArrowDown", "B101", "Dos páginas")
      await move("ArrowDown", "B103", "Sur")
      await move("PageUp", "B3", "")
      await move("Control+End", "F127", "Cierre")
      await move("Control+Home", "A1", "Pedidos")

      const first = grid.getByRole("tab", { name: "Ventas" })
      const second = grid.getByRole("tab", { name: "Resumen" })
      await page.keyboard.press("Tab")
      await expect(first).toBeFocused()
      await page.keyboard.press("ArrowRight")
      await expect(second).toBeFocused()
      await expect(second).toHaveAttribute("aria-selected", "true")
      await expect(first).toHaveAttribute("tabindex", "-1")
      await expect(grid.getByRole("tabpanel", { name: "Resumen" })).toBeVisible()
      await check("A1", "Segundo informe", "Segundo informe", false)
      await page.keyboard.press("Shift+Tab")
      await check("A1", "Segundo informe")
      await move("ArrowRight", "B1", "0")
      await page.keyboard.press("Tab")
      await expect(second).toBeFocused()
      await page.keyboard.press("ArrowLeft")
      await expect(first).toBeFocused()
      await check("A1", "Pedidos", "Pedidos", false)
      await expect(header).toContainText(filename)
      await expect(grid.getByRole("link")).toHaveCount(0)
      await expect(shell.locator("canvas")).toHaveCount(0)
      await expect(page.getByTestId("document-studio")).toHaveCount(0)
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        header.getByRole("button", { name: "Descargar", exact: true }).click(),
      ])
      expect(download.suggestedFilename()).toBe(filename)
      expect(hash(await readFile(await download.path()))).toBe(original)
      const stored = await request.get(host + "/api/files/" + id + "/original", { headers: { "x-copy-test": "loopback" } })
      expect(stored.status()).toBe(200)
      expect(hash(await stored.body())).toBe(original)
      expect(events.filter(event => event.method === "POST")).toHaveLength(width > 500 ? 2 : 1)
      expect(events.filter(event => event.url.includes("/render"))).toEqual([])
      for (const path of ["/ai/generate", "/ai/document-edit", "/agent/task"]) expect(state.sent(path)).toEqual([])
      await expect(state.editor).toHaveValue("Consulta pendiente")
      expect(state.errors).toEqual([])
    } finally {
      if (child.connected) {
        const ended = once(child, "exit")
        child.disconnect()
        const timer = setTimeout(() => child.kill(), 4000)
        try { await ended } finally { clearTimeout(timer) }
      } else if (child.exitCode === null) child.kill()
    }
  })
