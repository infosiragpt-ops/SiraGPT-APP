import { fixturePort } from "./helpers/fixture-listener"
import { fork } from "node:child_process"
import { once } from "node:events"
import { resolve } from "node:path"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { Document, Packer, Paragraph } from "docx"
import JSZip from "jszip"
import { test, expect, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

const filename = "Registro de junio.docx"
const mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
const hash = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex")
async function packageBytes() {
  return Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph("Dos estaciones"), new Paragraph("Sur"), new Paragraph("Sur"), new Paragraph("Final"),
  ] }] }))
}

async function choose(page: Page, buffer: Buffer, name = filename, type = mimeType) {
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).first().click()
  await page.locator('input[data-accepts-any-format="true"]').first().setInputFiles({ name, mimeType: type, buffer })
  await page.keyboard.press("Escape")
  const opener = page.getByTestId("composer-document-row").getByRole("button", { name: "Abrir " + name, exact: true })
  await expect(opener).toBeEnabled({ timeout: 20000 })
  return opener
}

test.describe.configure({ timeout: 100000 })
test.use({ locale: "es-PE", serviceWorkers: "block" })

const useOffice = process.env.SIRA_TEST_LIBREOFFICE === "1"
type Report = { url?: string; method?: string; status?: number; port?: number; engine?: string }
for (const width of [1440, 390]) test("local Express upload, viewer and copy keep the actual original at " + width, async ({ page, baseURL, request }, info) => {
  if (!baseURL || !["localhost","127.0.0.1"].includes(new URL(baseURL).hostname)) throw Error("Local app only")
  const child = fork(resolve("backend/tests/helpers/copy-source-http.cjs"), [], {
    env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputPath("private-home"),
      SIRA_TEST_LIBREOFFICE: useOffice ? "1" : "0" },
    execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
  })
  const events: Report[] = []
  child.on("message", (message: Report) => {
    if (!("port" in message)) events.push(message)
  })
  try {
    const port = await fixturePort(child)
    await page.setViewportSize({ width, height: width > 500 ? 950 : 844 })
    const state = await fixture(page)
    const host = "http://127.0.0.1:" + port
    await page.route(/\/api\/files\/(?:upload|[\w-]+\/(?:original|processing-status|render\?target=pdf))$/, route => {
      const url = new URL(route.request().url())
      if (!["127.0.0.1", "localhost"].includes(url.hostname)) return route.abort()
      return route.continue({ url: host + url.pathname + url.search, headers: { ...route.request().headers(), "x-copy-test": "loopback" } })
    })
    const source = await packageBytes()
    const original = hash(source)
    await state.editor.fill("Sigo preparando la consulta")
    await state.editor.blur()
    const opener = await choose(page, source)
    await opener.click()
    const header = page.getByTestId("unified-viewer-header")
    await expect(header).toBeVisible()
    const action = header.getByTestId("preview-edit-copy")
    await expect(action).toBeInViewport()
    const shell = page.getByTestId("unified-document-viewer-dialog")
    if (useOffice) {
      const canvas = shell.locator('[data-page-num="1"] canvas')
      await expect(canvas).toBeVisible({ timeout: 65_000 })
      await expect.poll(() => canvas.evaluate(element => {
        const view = element as HTMLCanvasElement
        const pixels = view.getContext("2d")?.getImageData(0, 0, view.width, view.height).data
        if (!pixels) return 0
        let dark = 0
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] === 255 && pixels[i] < 175) dark++
        return dark
      })).toBeGreaterThan(20)
      const render = events.find(event => event.url?.endsWith("/render?target=pdf"))
      expect(render?.status).toBe(200)
      expect(["cache", "libreoffice"]).toContain(render?.engine)
    } else {
      const frame = shell.frameLocator("iframe")
      await expect(frame.getByText("Dos estaciones", { exact: true })).toBeVisible({ timeout: 20000 })
      const paper = frame.locator("section.docx-preview-doc").first()
      const paperWidth = () => paper.evaluate(el => el.getBoundingClientRect().width)
      await expect.poll(() => paper.evaluate(el => {
        const { left, right } = el.getBoundingClientRect()
        return left >= -1 && right <= el.ownerDocument.documentElement.clientWidth + 1
      })).toBe(true)
      const fitted = await paperWidth()
      expect(fitted).toBeGreaterThan(250)
      await shell.getByRole("button", { name: "Aumentar zoom" }).click()
      await expect.poll(paperWidth).toBeGreaterThan(fitted * 1.05)
      await shell.getByRole("button", { name: "Restablecer zoom" }).click()
      await expect.poll(paperWidth).toBeCloseTo(fitted, 0)
    }
    if (width < 700) {
      await expect(shell).toHaveAttribute("aria-modal", "true")
      expect(await shell.evaluate(el => el.getBoundingClientRect().width)).toBe(width)
      await expect(shell).toHaveAccessibleName(filename)
      if (useOffice) await page.keyboard.press("Escape")
      else await shell.frameLocator("iframe").getByText("Dos estaciones", { exact: true }).press("Escape")
      await expect(shell).toHaveCount(0)
      await expect(opener).toBeFocused()
      await opener.click()
      await expect(action).toBeInViewport()
      if (useOffice) await expect(shell.locator("canvas").first()).toBeVisible()
      else await expect(shell.frameLocator("iframe").getByText("Dos estaciones", { exact: true })).toBeVisible()
    }
    await page.screenshot({ path: info.outputPath("attachment-" + width + ".png") })
    expect(await header.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    const [uploadDownload] = await Promise.all([
      page.waitForEvent("download", { timeout: 12000 }),
      header.getByRole("button", { name: "Descargar", exact: true }).click(),
    ])
    expect(uploadDownload.suggestedFilename()).toBe(filename)
    expect(hash(await readFile(await uploadDownload.path()))).toBe(original)
    expect(events.filter(item => item.url?.endsWith("/original"))).toHaveLength(0)
    await action.click()
    const studio = page.getByTestId("document-studio")
    await expect(studio).toBeVisible()
    await expect(header).toHaveCount(0)
    const cells = studio.locator("[data-block-index] strong")
    await expect(cells).toHaveText(["Dos estaciones", "Sur", "Sur", "Final"])
    await cells.filter({ hasText: "Sur" }).last().click()
    await studio.getByTestId("studio-revision").fill("Centro")
    const pending = page.waitForEvent("download")
    await studio.getByTestId("studio-download").click()
    const copy = await pending
    const zip = await JSZip.loadAsync(await readFile(await copy.path()))
    const xml = await zip.file("word/document.xml")!.async("string")
    expect(xml.match(/>Sur</g)).toHaveLength(1)
    expect(xml).toMatch(/>Sur<[\s\S]*>Centro<[\s\S]*>Final</)
    expect(copy.suggestedFilename()).toContain("-v2.docx")
    await studio.getByRole("button", { name: "Cerrar editor" }).click()
    await expect(state.editor).toHaveValue("Sigo preparando la consulta")
    await expect(opener).toHaveCount(1)
    const reads = events.filter(item => item.url?.endsWith("/original"))
    expect(reads).toHaveLength(1)
    expect(reads[0]).toMatchObject({ method: "GET", status: 200 })
    expect(events.filter(item => item.method === "POST")).toHaveLength(1)
    const stored = await request.get(host + reads[0].url, { headers: { "x-copy-test": "loopback" } })
    expect(stored.status(), "Reading back " + reads[0].url).toBe(200)
    expect(hash(await stored.body())).toBe(original)
    expect(state.sent("/ai/generate")).toEqual([])
    expect(state.sent("/agent/task")).toEqual([])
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

test("failed private read retries only on request and cannot finish in another chat", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 920 })
  const state = await fixture(page)
  const bytes = await packageBytes()
  const reads: string[] = []
  const finished: boolean[] = []
  let respond!: () => void
  const wait = new Promise<void>(release => { respond = release })
  // Separate from the Express test. Deliberately hold a browser route so
  // the second response races the change of the active chat.
  await page.route(/\/api\/files\/file-fixture\/original$/, async route => {
    reads.push(route.request().method())
    if (reads.length === 1) return route.fulfill({ status: 404, json: { error: "unavailable" } })
    await wait
    try { await route.fulfill({ status: 200, contentType: mimeType, body: bytes }) }
    finally { finished.push(true) }
  })
  const opener = await choose(page, bytes)
  await opener.click()
  await page.getByTestId("preview-edit-copy").click()
  const pending = page.getByTestId("studio-opening")
  const studio = page.getByTestId("document-studio")
  await expect(pending.getByRole("alert")).toBeVisible()
  await expect(pending).toContainText(filename)
  await expect(studio).toHaveCount(0)
  expect(reads).toEqual(["GET"])
  await pending.getByRole("button", { name: "Reintentar", exact: true }).click()
  await expect(pending.getByRole("status")).toBeVisible()
  await expect.poll(() => reads.length).toBe(2)
  try {
    await page.keyboard.press("Control+k")
    const search = page.locator('[data-chat-search-dialog="1"]')
    await search.getByText("Energía solar", { exact: true }).click()
    await expect(search).toBeHidden()
    await expect.poll(() => page.evaluate(() => localStorage.getItem("currentChatId"))).toBe("workspace-chat")
    await expect(pending).toHaveCount(0)
  } finally { respond() }
  await expect.poll(() => finished.length).toBe(1)
  await expect(studio).toHaveCount(0)
  await expect(page.getByTestId("unified-viewer-header")).toHaveCount(0)
  await expect(opener).toHaveCount(0)
  expect(reads).toEqual(["GET", "GET"])
  expect(state.uploads).toHaveLength(1)
  expect(state.sent("/ai/generate")).toEqual([])
  expect(state.sent("/agent/task")).toEqual([])
  expect(state.errors).toEqual([])
})

test("legacy copy requires consent, waits for a user retry and discards a late result after cancellation", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const state = await fixture(page)
  const bytes = await packageBytes()
  const calls: string[] = []
  const wait = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  await page.route(/\/api\/files\/file-fixture\/editable-copy$/, async route => {
    calls.push(route.request().method())
    if (calls.length === 1) return route.fulfill({ status: 503, json: { error: "private-worker-message" } })
    await wait.promise
    try { await route.fulfill({ status: 200, contentType: mimeType, body: bytes }) }
    finally { finished.resolve() }
  })
  const ole = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(504)])
  const opener = await choose(page, ole, "Resumen.doc", "application/msword")
  await opener.click()
  await page.getByTestId("preview-edit-copy").click()
  const prompt = page.getByTestId("studio-opening")
  await expect(prompt).toContainText("DOCX")
  expect(calls).toEqual([])
  await prompt.getByTestId("studio-start-read").click()
  await expect(prompt.getByRole("alert")).toContainText("No se pudo completar la conversión")
  await expect(prompt).not.toContainText("private-worker-message")
  await page.screenshot({ path: info.outputPath("conversion-unavailable.png"), animations: "disabled" })
  expect(calls).toEqual(["POST"])
  await prompt.getByRole("button", { name: "Reintentar" }).click()
  await expect.poll(() => calls.length).toBe(2)
  await prompt.getByRole("button", { name: "Cancelar conversión" }).click()
  await expect(prompt).toHaveCount(0)
  wait.resolve()
  await finished.promise
  await expect(opener).toBeVisible()
  await expect(page.getByTestId("document-studio")).toHaveCount(0)
  expect(calls).toEqual(["POST", "POST"])
  expect(state.uploads).toHaveLength(1)
  expect(state.errors).toEqual([])
})
