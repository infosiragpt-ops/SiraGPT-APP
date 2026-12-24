import { expect, type APIRequestContext, type Page, type TestInfo } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { fork } from "node:child_process"
import { once } from "node:events"
import { resolve } from "node:path"
import { prepareWorkspace } from "./workspace-app"

export const prompt = "Cambia la fecha del párrafo de 15 a 20 de mayo de 2027, cambia solo la celda Estado de Diagnóstico de Pendiente a Completado y añade una nota bajo la tabla: “Validar los hitos”. Conserva todo lo demás."
export const filename = "Plan.docx"
export const endpoint = "/api/ai/document-edit"
export const receipt = "/api/chats/workspace-chat/document-edit/receipt"
export const halt = "/api/ai/stop-stream"
export const mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
type Event = { port?: number; source?: string; editing?: boolean; path?: string; status?: number; snapshot?: boolean
  localFormula?: boolean; localSlideText?: boolean; modelClient?: boolean; creating?: boolean; aborted?: boolean
  counts?: Record<string, number>; rows?: Record<string, unknown>[]; fileIds?: string[] }
type Call = { path: string; method: string; key?: string; body?: Record<string, unknown> }

export const pdf = require("../../backend/tests/helpers/synthetic-pdf.cjs") as { prompt: string; assertMarked: (bytes: Buffer) => Promise<void> }

export async function connect(page: Page, info: TestInfo, format: "docx" | "pdf" | "xlsx" | "pptx" | "repeated-word" | "create" = "docx", instruction = prompt) {
  const uploadName = format === "pptx" ? "Ciudades.pptx" : format === "xlsx" ? "Ventas.xlsx" : format === "pdf" ? "Ventas.pdf" : filename
  const uploadType = format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : format === "pptx" ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    : format === "pdf" ? "application/pdf" : mimeType
  const start = await prepareWorkspace(page, "ENTERPRISE", "owner")
  const child = fork(resolve("backend/tests/helpers/word-edit-browser.cjs"), [format], {
    execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")], env: { NODE_ENV: "test", PATH: process.env.PATH, LANG: "C.UTF-8", HOME: info.outputPath("home") },
  })
  const events: Event[] = []
  child.on("message", (data: Event) => events.push(data))
  const calls: Call[] = []
  const close = async () => {
    if (child.exitCode != null || child.signalCode) return
    const done = once(child, "exit")
    if (child.connected) child.disconnect()
    await done
  }
  try {
    // The worker reports its listener only after loading the actual
    // Express routes and constructing the fixture. Observe that event
    // directly, and surface a premature exit instead of polling a port.
    const [ready] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(45_000) }),
      once(child, "exit").then(() => { throw new Error("The document worker exited before listening") }),
    ])
    expect(ready.port).toBeGreaterThan(1)
    const original = Buffer.from(ready.source, "base64")
    const host = "http://127.0.0.1:" + ready.port
    const local = /\/(?:api\/(?:files\/(?:upload|processing-status|[\w-]+\/(?:original|processing-status|render))|agent\/artifact\/[a-f0-9]{16}|ai\/(?:document-edit|stop-stream)|doc\/(?:generate|receipt)|chats\/workspace-chat(?:\/(?:pending-stream|document-edit\/receipt))?)|(?:api\/)?uploads\/owner\/[\w-]+\.(?:docx|pdf|xlsx|pptx))(?:\?.*)?$/
    // Delay only the progress responses. The real multipart upload, parser and
    // status handlers still run on loopback, including the batch fallback.
    let releaseStatus!: () => void
    const statusGate = new Promise<void>(resolve => { releaseStatus = resolve })
    await page.route(local, async route => {
      const req = route.request()
      const { hostname, pathname, search } = new URL(req.url())
      if (!["127.0.0.1","localhost"].includes(hostname)) return route.abort()
      const body = req.method() === "POST" && /^\/api\/(?:ai|doc)\//.test(pathname) ? req.postDataJSON() : undefined
      calls.push({ path: pathname, method: req.method(), key: req.headers()["idempotency-key"], body })
      if (format === "pdf" && pathname.endsWith("/processing-status")) await statusGate
      return route.continue({ url: host + pathname + search, headers: { ...req.headers(), "x-sira-fixture": "loopback" } })
    })
    const state = await start("/agentes?id=workspace-chat")
    const composer = page.getByTestId("chat-composer-surface")
    // A second document must hydrate and receive the saved conversation
    // before checking the exact number of cards, messages and traces.
    const reloadHistory = async () => {
      const [history] = await Promise.all([
        page.waitForResponse(res => res.request().method() === "GET" &&
          new URL(res.url()).pathname === "/api/chats/workspace-chat", { timeout: 90_000 }),
        page.reload({ waitUntil: "domcontentloaded" }),
      ])
      expect(history.status()).toBe(200)
      await expect(state.editor).toBeVisible({ timeout: 90_000 })
    }
    const attach = async () => {
      await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).first().click()
      await page.locator('input[data-accepts-any-format="true"]').first().setInputFiles({ name: uploadName, mimeType: uploadType, buffer: original })
      await page.keyboard.press("Escape")
      const row = page.getByTestId("composer-document-row")
      await expect(row.getByRole("button", { name: "Abrir " + uploadName, exact: true })).toBeEnabled({ timeout: 20000 })
    }
    const launch = async () => {
      await attach()
      await state.editor.fill(format === "pdf" ? pdf.prompt : instruction)
      const send = composer.locator("button.composer-send-button")
      if (format === "pdf") {
        try {
          await expect.poll(() => calls.some(c => c.path.endsWith("/processing-status"))).toBe(true)
          await expect(send).toBeDisabled()
          await expect(send).toHaveAttribute("aria-busy", "true")
          await expect(send).toHaveAccessibleName(/^Leyendo documentos/)
          await state.editor.press("Enter")
          await expect(page.getByText(/^Leyendo documentos\. Podrás enviar/).first()).toBeVisible()
          await expect(state.editor).toHaveValue(pdf.prompt)
          expect(calls.filter(c => c.path === endpoint)).toHaveLength(0)
          expect(state.sent("/ai/generate")).toHaveLength(0)
        } finally { releaseStatus() }
        await expect(send).toBeEnabled({ timeout: 15000 })
        await expect(state.editor).toHaveValue(pdf.prompt)
        expect(calls.filter(c => c.path === endpoint)).toHaveLength(0)
      }
      await send.click()
      await expect.poll(() => [calls.find(c => c.path === endpoint), ...state.sent("/ai/generate")].filter(Boolean)[0]?.path,
        { timeout: 15000 }).toBe(endpoint)
      await expect.poll(() => events.find(e => e.editing), { timeout: 20000 }).toBeTruthy()
    }
    const stop = composer.locator("button.composer-stop-button")
    return { ...state, host, events, requests: calls, original, stop, child, close, launch, reloadHistory }
  } catch (error) { await close(); throw error }
}

export async function checkSlideChat(page: Page, request: APIRequestContext, info: TestInfo, width: number, scenario: {
  instruction: string
  userText: string
  confirmation: RegExp
  activity: string
  privateText: RegExp
  screenshot: string
  verify: (source: Buffer, copy: Buffer, info: TestInfo) => Promise<void>
}) {
  const mobile = width === 390
  const { instruction } = scenario
  await page.setViewportSize({ width, height: mobile ? 844 : 946 })
  const s = await connect(page, info, "pptx", instruction)
  try {
    await s.launch()
    const edits = () => s.requests.filter(c => c.path === endpoint)
    const reserved = s.events.find(e => e.editing)!
    const id = reserved.fileIds![0]
    expect(reserved).toMatchObject({ localSlideText: true, modelClient: false, counts: { engine: 1, quota: 1, usage: 0 } })
    expect(reserved.rows).toMatchObject([{ role: "USER", state: "active", files: 1 }])
    expect(s.requests.filter(c => c.path === "/api/files/upload" && c.method === "POST")).toHaveLength(1)
    expect(edits()).toHaveLength(1)
    const body = edits()[0].body!
    expect(edits()[0].method).toBe("POST")
    expect(body).toMatchObject({ prompt: instruction, fileIds: [id], chatId: "workspace-chat", idempotencyKey: expect.any(String) })
    if (mobile) {
      s.child.send("cut")
      await expect.poll(() => s.events.find(e => e.path === receipt)?.status, { timeout: 20000 }).toBe(202)
      await expect(s.stop).toBeVisible()
    }
    s.child.send("release")
    if (mobile) await expect.poll(() => s.events.some(e => e.path === receipt && e.status === 200), { timeout: 35000 }).toBe(true)
    const card = page.getByTestId("generated-document-card")
    const user = page.getByTestId("user-message").filter({ hasText: scenario.userText })
    await expect(card).toHaveCount(1, { timeout: 35000 })
    await expect(user).toHaveCount(1)
    await expect(s.stop).toHaveCount(0)
    await expect(page.getByText(scenario.confirmation).first()).toBeVisible()
    await page.screenshot({ path: info.outputPath(scenario.screenshot + width + ".png"), animations: "disabled" })
    const pending = page.waitForEvent("download", { timeout: 15000 })
    await card.getByRole("button", { name: /Descargar documento/ }).click()
    const download = await pending
    expect(download.suggestedFilename()).toMatch(/editado.*\.pptx$/i)
    await scenario.verify(s.original, await readFile(await download.path()), info)
    const src = await request.get(s.host + "/api/files/" + id + "/original", { headers: { "x-sira-fixture": "loopback" } })
    expect(src.status()).toBe(200)
    expect((await src.body()).equals(s.original)).toBe(true)
    await s.reloadHistory()
    await expect(user).toHaveCount(1)
    await expect(card).toHaveCount(1)
    await expect(s.stop).toHaveCount(0)
    const progress = page.locator("[data-activity-rail]")
    await expect(progress).toContainText(scenario.activity)
    await expect(progress).toContainText("Verificando la copia")
    await expect(progress).not.toContainText(scenario.privateText)
    s.child.send("snapshot")
    await expect.poll(() => s.events.some(e => e.snapshot)).toBe(true)
    const final = s.events.find(e => e.snapshot)!
    expect(final.counts).toEqual({ engine: 1, quota: 1, usage: 1 })
    expect(final.rows).toMatchObject([{ role: "USER" }, { role: "ASSISTANT", ok: true, files: 1 }])
    expect(edits()).toHaveLength(1)
    const receipts = s.requests.filter(c => c.path === receipt)
    if (mobile) expect(receipts.length).toBeGreaterThanOrEqual(2)
    expect(receipts.every(c => c.method === "GET" && c.key === body.idempotencyKey)).toBe(true)
    expect(s.sent("/ai/generate")).toEqual([])
    expect(s.sent("/doc/generate")).toEqual([])
    expect(s.errors).toEqual([])
  } finally { await s.close() }
}
