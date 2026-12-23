import { expect, test as base } from "@playwright/test"
import { fork } from "node:child_process"
import { mkdir } from "node:fs/promises"
import { resolve } from "node:path"
import { setup } from "./helpers/coding-ide"

type Action = "project" | "read" | "submit" | "edit" | "stats"
type Input = { title?: string; confirm?: boolean; revision?: string; approval?: string }
type Reply = { status: number; body: { revision?: string; plan?: Input & { branch?: string }; error?: string } }
type Stats = { attempts: number; effects: string[]; commits: number; branches: string[] }
type Call = <T = unknown>(action: Action, input?: Input) => Promise<T>

// Keep the browser attached to Next. Send only fixture commands and the PR
// form over IPC to a test-only Express + Supertest process, never auth headers.
const test = base.extend<{ review: Call }>({
  review: async ({}, use, info) => {
    const dir = info.outputPath("local-review")
    await mkdir(dir, { recursive: true })
    const child = fork(resolve("e2e/helpers/coding-review.cjs"), [], {
      cwd: dir, env: { NODE_ENV: "test", CODEX_AGENT_V2: "1" },
      execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
    })
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
    let sequence = 0
    child.on("message", (data: { id: number; failed?: boolean; result?: unknown }) => {
      const entry = pending.get(data.id)
      pending.delete(data.id)
      if (data.failed) entry?.reject(new Error("El adaptador de revisión rechazó la operación"))
      else entry?.resolve(data.result)
    })
    const closed = new Promise<void>(done => {
      const finish = () => {
        for (const task of pending.values()) task.reject(new Error("Terminó el adaptador de revisión"))
        pending.clear()
        done()
      }
      child.once("error", finish)
      child.once("exit", finish)
    })
    const call: Call = <T,>(action: Action, input?: Input) => new Promise<T>((resolve, reject) => {
      const id = ++sequence
      if (!child.connected) return reject(new Error("Adaptador desconectado"))
      pending.set(id, { resolve: value => resolve(value as T), reject })
      child.send({ id, action, input })
    })
    try { await use(call) }
    finally {
      if (child.connected) child.disconnect()
      await closed
    }
  },
})

test.describe.configure({ timeout: 110_000 })
test.use({ locale: "es-PE", viewport: { width: 1490, height: 968 }, serviceWorkers: "block" })

const empty: Stats = { attempts: 0, effects: [], commits: 0, branches: [] }
for (const [stale, width] of [[false, 1490], [true, 1490], [true, 320], [false, 390]] as const) {
  const scenario = stale ? "PR obsoleto exige una nueva revisión antes de escribir" : "solo la confirmación explícita abre un PR para la revisión del chat"
  test(scenario + " a " + width, async ({ page, review }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : width === 390 ? 844 : 968 })
    const local = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    await page.route("**/*", route => local(new URL(route.request().url())) ? route.fallback() : route.abort())
    const binding = await review<{ chatId: string; project: { id: string } }>("project")
    const state = await setup(page, { open: false })
    const calls: { input: Input; response: Reply }[] = []
    const revisions: string[] = []
    const unexpected: string[] = []
    const root = "/api/codex/projects"
    const code = root + "/" + binding.project.id
    await page.route(url => url.pathname.startsWith(root), async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (!local(url)) return route.abort()
      const method = req.method()
      const path = url.pathname
      if (method === "GET" && path === root) return route.fulfill({ json: { projects: [binding.project] } })
      if (method === "GET" && path === root + "/by-chat/" + binding.chatId) return route.fulfill({ json: binding })
      if (method === "GET" && path === code + "/changes") {
        const response = await review<Reply>("read")
        revisions.push(response.body.revision || "")
        return route.fulfill({ status: response.status, json: response.body, headers: { "cache-control": "no-store" } })
      }
      if (method === "POST" && path === code + "/github/publish-workspace") {
        const input = req.postDataJSON() as Input
        const response = await review<Reply>("submit", input)
        calls.push({ input, response })
        return route.fulfill({ status: response.status, json: response.body })
      }
      if (!["OPTIONS", "GET"].includes(method)) {
        unexpected.push(method + " " + path)
        return route.fulfill({ status: 405, json: {} })
      }
      return route.fallback()
    })

    await page.getByTestId("chat-code-button").click()
    const ide = page.getByTestId("agentes-coding-ide")
    await expect(ide.getByTestId("agentes-coding-file-tree").getByText("app.js")).toBeVisible()
    await ide.getByTestId("agentes-coding-pane-changes").click()
    const control = (name: string) => ide.getByTestId("agentes-coding-changes-" + name)
    await expect(control("summary")).toContainText("2 archivos")
    await expect(control("diff")).toContainText("+revisado")
    if (width <= 390) {
      const tree = ide.getByTestId("agentes-coding-file-tree")
      await expect(tree).toBeHidden()
      await ide.getByRole("button", { name: "Mostrar explorador de archivos" }).click()
      await expect(tree).toBeVisible()
      await ide.getByRole("button", { name: "Ocultar explorador de archivos" }).click()
      await expect(tree).toBeHidden()
    }
    const revision = revisions.at(-1)
    expect(revision).toMatch(/^[a-f0-9]{64}$/)
    const title = "Revisión del informe"
    await control("pr-title").fill(title)
    await control("pr-create").click()
    await expect(control("pr-confirm")).toBeEnabled()
    expect(calls).toHaveLength(1)
    expect(calls[0].input).toEqual({ title, revision, confirm: false })
    expect(calls[0].response.status).toBe(428)
    const plan = calls[0].response.body.plan!
    await expect(control("plan")).toBeFocused()
    await expect(control("plan")).toContainText("acme/app")
    expect(plan.revision).toBe(revision)
    expect(plan.approval).toBeTruthy()
    expect(plan.branch).toMatch(/^run\/agentes-/)
    await expect(control("plan")).toContainText(plan.branch + " contra production-main")
    expect(await review<Stats>("stats")).toEqual(empty)
    await page.screenshot({ path: info.outputPath("revision-" + width + ".png"), animations: "disabled" })
    const panel = ide.getByTestId("agentes-coding-changes")
    for (const area of [panel, control("pr"), control("plan")]) {
      expect.soft(await area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    if (width <= 390) {
      const targets = panel.locator("input, button")
      expect.soft(await targets.evaluateAll(nodes => nodes.filter(el => {
        const rect = el.getBoundingClientRect()
        return rect.height < 44 || rect.width < 44
      }).map(el => el.getAttribute("data-testid")))).toEqual([])
      expect.soft(await control("diff").evaluate(el => el.clientWidth)).toBeGreaterThan(width - 16)
      await expect(control("plan")).toBeInViewport({ ratio: 0.99 })
      await expect(control("pr-confirm")).toBeInViewport({ ratio: 0.99 })
      await expect(panel.getByRole("button", { name: "Cancelar revisión" })).toBeInViewport({ ratio: 0.99 })
    }
    const previousReads = revisions.length
    if (stale) await review("edit") // same filenames, modes and line counts
    await control("pr-confirm").click()
    if (stale) {
      await expect(control("pr-error")).toContainText("Actualiza los cambios")
      expect(calls[1].response.status).toBe(409)
      expect(calls[1].response.body.error).toBe("workspace_revision_changed")
      await expect(control("pr-link")).toHaveCount(0)
      await expect(control("pr-confirm")).toHaveCount(0)
      await expect(control("pr-create")).toBeDisabled()
      await expect(control("pr-error")).toBeInViewport()
      await page.screenshot({ path: info.outputPath("actualizar-" + width + ".png"), animations: "disabled" })
      await control("refresh").click()
      await expect(control("diff")).toContainText("+sustituido")
      await expect(control("pr-create")).toBeEnabled()
      expect(revisions.at(-1)).not.toBe(revision)
      expect(await review<Stats>("stats")).toEqual(empty)
    } else {
      await expect(control("pr-link")).toHaveAttribute("href", "https://github.com/acme/app/pull/12")
      await expect(control("summary")).toContainText("2 archivos")
      expect(calls[1].response.status).toBe(201)
      expect(await review<Stats>("stats")).toEqual({ attempts: 1, effects: ["ref", "pr"], commits: 1, branches: [plan.branch] })
    }
    expect(revisions.length).toBeGreaterThan(previousReads)
    expect(calls[1].input).toEqual({ title, revision, approval: plan.approval, confirm: true })
    expect(calls).toHaveLength(2)
    expect(unexpected).toEqual([])
    expect(state.generated).toEqual([])
    expect(state.errors).toEqual([])
  })
}
