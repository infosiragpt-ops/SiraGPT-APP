import { test, expect } from "@playwright/test"
import { fork, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { resolve } from "node:path"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { fixture } from "./helpers/workspace-app"
import { fixturePort } from "./helpers/fixture-listener"
import { download } from "./helpers/document-studio"

type Report = { url?: string; status?: number; method?: string; port?: number; fixtures?: Record<string, string> }

test.describe("private Office conversions with local LibreOffice and simulated worker transport", () => {
  test.skip(process.env.SIRA_TEST_LIBREOFFICE !== "1", "requires installed LibreOffice")
  test.describe.configure({ timeout: 180_000 })
  test.use({ locale: "es-PE", serviceWorkers: "block" })
  let child: ChildProcess
  let host = ""
  const files = new Map<string, Buffer>()
  const events: Report[] = []
  test.beforeAll(async ({ baseURL }, info) => {
    if (!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname)) throw Error("Local app only")
    child = fork(resolve("backend/tests/helpers/copy-source-http.cjs"), [], {
      env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputPath("private-home"),
        SIRA_TEST_LIBREOFFICE: "1", SIRA_TEST_LEGACY: "1" },
      execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
    })
    child.on("message", (message: Report) => {
      if (!message.port) { events.push(message); return }
      for (const [ext, data] of Object.entries(message.fixtures ?? {})) files.set(ext, Buffer.from(data, "base64"))
    })
    host = "http://127.0.0.1:" + await fixturePort(child, 90_000)
    expect(files.size).toBe(3)
  })

  test.afterAll(async () => {
    if (child?.connected) {
      const ended = once(child, "exit")
      child.disconnect()
      const timer = setTimeout(() => child.kill(), 6000)
      try { await ended } finally { clearTimeout(timer) }
    } else if (child?.exitCode === null) child.kill()
  })

  for (const [ext, mimeType, width, text, replacement] of [
    ["doc", "application/msword", 390, "Río azul", "Río verde"],
    ["xls", "application/vnd.ms-excel", 1440, "Tarde", "Noche"],
    ["ppt", "application/vnd.ms-powerpoint", 320, "Luna", "Marte"],
  ] as const) {
    test("confirms, edits and downloads an independent " + ext + "x copy", async ({ page, request }, info) => {
      events.length = 0
      await page.setViewportSize({ width, height: width > 500 ? 950 : 844 })
      const state = await fixture(page)
      await page.route(/\/api\/files\/(?:upload|[\w-]+\/(?:original|editable-copy|processing-status|render\?target=pdf))$/, route => {
        const url = new URL(route.request().url())
        if (!["127.0.0.1", "localhost"].includes(url.hostname)) return route.abort()
        return route.continue({ url: host + url.pathname + url.search, headers: { ...route.request().headers(), "x-copy-test": "loopback" } })
      })
      const source = files.get(ext)!
      const name = "Inventario." + ext
      await state.editor.fill("Borrador pendiente")
      await state.editor.blur()
      await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).first().click()
      await page.locator('input[data-accepts-any-format="true"]').first().setInputFiles({ name, mimeType, buffer: source })
      await page.keyboard.press("Escape")
      const opener = page.getByTestId("composer-document-row").getByRole("button", { name: "Abrir " + name, exact: true })
      await expect(opener).toBeEnabled({ timeout: 65000 })
      const open = async () => {
        await opener.click()
        const action = page.getByTestId("unified-viewer-header").getByTestId("preview-edit-copy")
        await expect(action).toBeVisible({ timeout: 45_000 })
        await action.click()
      }
      const prompt = page.getByTestId("studio-opening")
      const conversions = () => events.filter(msg => msg.url?.endsWith("/editable-copy"))
      await open()
      await expect(prompt).toContainText(ext.toUpperCase() + "X")
      await expect(prompt.getByTestId("studio-start-read")).toBeInViewport()
      await page.screenshot({ path: info.outputPath("confirm-" + ext + ".png") })
      if (ext === "doc") {
        await prompt.getByRole("button", { name: "Cerrar editor" }).last().click()
        await expect(prompt).toHaveCount(0)
        await open()
      }
      expect(conversions()).toHaveLength(0)
      await prompt.getByTestId("studio-start-read").click()
      const studio = page.getByTestId("document-studio")
      await expect(studio.or(prompt.getByRole("alert"))).toBeVisible({ timeout: 95_000 })
      expect(await prompt.getByRole("alert").allTextContents(), JSON.stringify(conversions())).toEqual([])
      await expect(studio.locator(".studio-file")).toContainText(name + "x")
      if (ext === "xls") await expect(studio).toContainText("Se ha omitido 1 elemento protegido o complejo.")
      const filter = studio.getByLabel("Buscar texto o posición")
      await filter.fill(text)
      const blocks = studio.locator("[data-block-index]")
      await expect(blocks).toHaveCount(ext === "doc" ? 2 : 1)
      await blocks.last().click()
      const revision = studio.getByTestId("studio-revision")
      await expect(revision).toHaveValue(text)
      await revision.fill(replacement)
      await filter.fill("")
      await page.screenshot({ path: info.outputPath("legacy-edit-" + ext + ".png") })
      const result = await download(page)
      expect(result.name).toBe("Inventario-v2." + ext + "x")
      const zip = await JSZip.loadAsync(result.buffer, { checkCRC32: true })
      if (ext === "doc") {
        const body = await zip.file("word/document.xml")!.async("string")
        expect(body.match(/Río azul/g)).toHaveLength(1)
        expect(body).toMatch(/Río azul[\s\S]*Río verde/)
      } else if (ext === "ppt") {
        expect(await zip.file("ppt/slides/slide1.xml")!.async("string")).toContain("Sol")
        expect(await zip.file("ppt/slides/slide2.xml")!.async("string")).toContain("Marte")
      } else {
        const workbook = new ExcelJS.Workbook()
        await workbook.xlsx.load(Uint8Array.from(result.buffer).buffer)
        expect(workbook.getWorksheet("Llegadas")?.getCell("B3").value).toBe(0)
        expect(workbook.getWorksheet("Salidas")?.getCell("A2").value).toBe("Noche")
        expect(workbook.getWorksheet("Reservado")?.state).toBe("hidden")
      }
      expect(conversions()).toHaveLength(1)
      expect(conversions()[0]).toMatchObject({ method: "POST", status: 200 })
      expect(events.filter(msg => msg.method === "POST")).toHaveLength(2)
      const url = conversions()[0].url!.replace("/editable-copy", "/original")
      const original = await request.get(host + url, { headers: { "x-copy-test": "loopback" } })
      expect(original.status()).toBe(200)
      expect((await original.body()).equals(source)).toBe(true)
      await studio.getByRole("button", { name: "Cerrar editor" }).click()
      await expect(state.editor).toHaveValue("Borrador pendiente")
      expect(state.sent("/ai/generate")).toEqual([])
      expect(state.sent("/agent/task")).toEqual([])
      expect(state.errors).toEqual([])
    })
  }
})
