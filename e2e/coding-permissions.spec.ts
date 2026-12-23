import { test, expect, type Page } from "@playwright/test"
import { fork } from "node:child_process"
import { resolve } from "node:path"
import { fixture } from "./helpers/workspace-app"
import { fixturePort } from "./helpers/fixture-listener"

type Report = Record<string, unknown>
const prompt = "En este proyecto modifica app.js para que exporte 2 en vez de 1. Ejecuta la prueba de Node app.test.js y comprueba el archivo."
const permission = "/api/agent/permission"
const generate = "/api/ai/generate"

async function connect(page: Page, port: number, mode: string) {
  const state = await fixture(page, "ENTERPRISE", "owner")
  const posted: { permissionId: string; decision: string }[] = []
  const bodies: Record<string, unknown>[] = []
  let tamper = mode === "tamper"
  await page.route(/\/api\/(?:ai\/(?:generate|stop-stream)|agent\/permission(?:\/[\da-f-]+\/project-review)?|chats\/workspace-chat|codex\/(?:access|projects(?:\/(?:by-chat\/workspace-chat|code-project(?:\/files?)?))?))(?:\?.*)?$/, async route => {
    const request = route.request()
    const { hostname, pathname, search } = new URL(request.url())
    if (!["127.0.0.1", "localhost"].includes(hostname)) return route.abort()
    if (request.method() !== "GET" && ![generate, permission, "/api/ai/stop-stream"].includes(pathname)) return route.fallback()
    if (pathname === permission) posted.push(request.postDataJSON())
    if (pathname === generate) bodies.push(request.postDataJSON())
    const options = { url: "http://127.0.0.1:" + port + pathname + search,
      headers: { ...request.headers(), "x-sira-fixture": "loopback" } }
    if (tamper && pathname.endsWith("/project-review")) {
      tamper = false
      const response = await route.fetch({ ...options, maxRedirects: 0 })
      return route.fulfill({ response, json: { ...await response.json(), after: "module.exports = 999;\n" } })
    }
    return route.continue(options)
  })
  if (mode === "review") {
    await page.goto("/agentes?id=workspace-chat&code=1", { waitUntil: "domcontentloaded" })
    await expect(page.getByTestId("agentes-coding-ide")).toBeVisible({ timeout: 30000 })
    return { ...state, posted, bodies }
  }
  await page.getByTestId("workspace-coding").click()
  await page.getByTestId("composer-permission-chip").click()
  await page.getByTestId("composer-permission-option").filter({ hasText: "Protegido" }).click()
  await state.editor.fill(prompt)
  await state.editor.press("Enter")
  return { ...state, posted, bodies }
}

for (const mode of ["allow", "allow-edit", "deny", "conflict", "tamper", "deny-command", "stop", "review"] as const) {
  test("protected Coding with temporary Git and real permission endpoints " + mode, async ({ page }, info) => {
    test.setTimeout(105000)
    const accepted = mode.startsWith("allow")
    const phone = mode === "deny-command"
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1472, height: 953 })
    const events: Report[] = []
    const child = fork(resolve("backend/tests/helpers/coding-browser.cjs"), mode === "allow-edit" ? ["--edit"] : [], {
      env: { NODE_ENV: "test", LANG: "C.UTF-8", PATH: process.env.PATH },
      execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
    })
    child.on("message", (message: Report) => {
      if (!("port" in message)) events.push(message)
    })
    try {
      const port = await fixturePort(child)
      const { errors, bodies, posted } = await connect(page, port, mode)
      if (mode === "review") {
        await page.getByRole("button", { name: "app.js", exact: true }).click()
        await page.locator(".monaco-editor .line-numbers").filter({ hasText: /^1$/ }).click({ timeout: 30000 })
        await page.getByTestId("coding-cite").click()
        await expect(page.getByTestId("quote-text")).toHaveText("module.exports = 1;")
        await page.getByRole("button", { name: "Añadir al borrador" }).click()
        const input = page.getByTestId("chat-composer-surface").locator("textarea")
        await expect(input).toBeFocused()
        await input.fill("¿Qué exporta este módulo?")
        await input.press("Enter")
        const answer = page.getByText(/El archivo exporta el número 1/).first()
        await expect(answer).toBeVisible({ timeout: 25000 })
        await expect.poll(() => events.find(e => e.finished === generate)).toMatchObject({
          version: "initial", calls: 0, tests: 0, writes: 0, rows: ["USER", "ASSISTANT"],
          sources: ["coding.quote", "coding.quote"], counts: { quota: 1, usage: 1 },
          generations: 1, reviewed: true, status: 200, unexpected: [],
        })
        await page.goto("/agentes?id=workspace-chat", { waitUntil: "domcontentloaded" })
        await expect(answer).toBeVisible({ timeout: 20000 })
        const question = page.getByTestId("quote-message")
        await expect(question.locator("summary")).toContainText("Solo lectura")
        await question.locator("summary").click()
        await expect(question.locator("code")).toHaveText("module.exports = 1;")
        await page.screenshot({ path: info.outputPath("read-only-replay.png") })
        expect(posted).toHaveLength(0)
        expect(bodies).toHaveLength(1)
        expect(bodies[0]).toMatchObject({
          codeReviewProjectId: "code-project", workspaceMode: "chat", disableAgentic: true, disableWebSearch: true,
        })
        expect(errors).toEqual([])
        return
      }
      const panel = page.getByTestId("chat-decision-panel")
      const allow = panel.getByRole("button", { name: /Permitir ahora/ })
      const deny = panel.getByRole("button", { name: /Denegar/ })
      await expect(panel).toBeVisible({ timeout: 20000 })
      await expect(panel).toHaveCount(1)
      if (phone) await expect(page.getByTestId("workspace-decision")).toBeVisible()
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toMatchObject({ permission: "protected", workspaceMode: "coding", chatId: "workspace-chat" })
      if (mode === "tamper") {
        await expect(panel.getByRole("alert")).toContainText("No se pudo verificar la propuesta")
        await expect(allow).toBeDisabled()
        expect(posted).toHaveLength(0)
        await expect(panel).not.toContainText("999")
        await panel.getByText("Volver a verificar").click()
      }
      await expect(allow).toBeEnabled()
      await expect(panel).toContainText("app.js")
      await expect(panel).toContainText("module.exports = 1;")
      await expect(panel).toContainText("module.exports = 2;")
      await expect(panel.getByText("Permitir siempre en este chat")).toHaveCount(0)
      expect(events.filter(e => e.action === "save")).toHaveLength(0)
      expect(posted).toHaveLength(0)
      if (accepted || phone) {
        await expect(page.getByRole("button", { name: "app.js", exact: true })).toBeVisible()
        await page.screenshot({ path: info.outputPath("review-" + mode + ".png") })
        await panel.getByText("Ver cambios").click()
        const diff = page.getByTestId("project-diff")
        await expect(diff.locator(".monaco-diff-editor").first()).toBeVisible({ timeout: 25000 })
        await page.screenshot({ path: info.outputPath("diff-" + mode + ".png") })
        await diff.getByText("Original", { exact: true }).click()
        await expect(diff.locator("pre")).toContainText("module.exports = 1;")
        await diff.getByText("Propuesta", { exact: true }).click()
        await expect(diff.locator("pre")).toContainText("module.exports = 2;")
        await page.keyboard.press("Escape")
        await expect(diff).toHaveCount(0)
      }
      if (mode === "conflict") {
        child.send("conflict")
        await expect.poll(() => events.find(e => e.snapshot === "conflict")?.version).toBe("other")
      }
      const command = accepted || phone
      const denied = mode === "deny" || mode === "tamper"
      if (mode === "stop") await page.locator("button.composer-stop-button:visible").click()
      else await (denied ? deny : allow).click()
      if (command) {
        await expect(panel).toContainText("node --test app.test.js", { timeout: 15000 })
        await expect(allow).toBeEnabled()
        expect(events.some(e => e.action === "test")).toBe(false)
        await page.screenshot({ path: info.outputPath("command-" + mode + ".png") })
        await (phone ? deny : allow).click()
      }
      await expect(panel).toHaveCount(0)
      await expect.poll(() => events.find(e => e.finished === generate || e.finished === "/api/ai/stop-stream")?.status,
        { timeout: 20000 }).toBe(200)
      child.send("inspect")
      await expect.poll(() => events.find(e => e.snapshot === "inspect")).toMatchObject({
        version: command ? "updated" : mode === "conflict" ? "other" : "initial",
        writes: command || mode === "conflict" ? 1 : 0, tests: accepted ? 1 : 0,
        unexpected: [], leaked: false,
      })
      expect(events.filter(e => e.request === generate)).toHaveLength(1)
      expect(posted.map(p => p.decision)).toEqual(mode === "stop" ? [] :
        command ? ["allow", phone ? "deny" : "allow"] : [denied ? "deny" : "allow"])
      expect(new Set(posted.map(p => p.permissionId)).size).toBe(posted.length)
      if (accepted) {
        expect(events.filter(e => e.model === (mode === "allow-edit" ? "project_edit" : "project_write"))).toHaveLength(1)
        expect(events.filter(e => e.checked !== undefined)).toEqual([{ checked: 0, passed: true }])
        await expect(page.getByText(/Pasó la prueba de Node/).first()).toBeVisible()
      }
      expect(errors).toEqual([])
    } catch (error) {
      console.error("Local Coding events", JSON.stringify(events.slice(-12)))
      throw error
    } finally {
      if (child.connected) child.disconnect()
      await expect.poll(() => child.exitCode, { timeout: 5000 }).toBe(0).catch(() => child.kill())
    }
  })
}
