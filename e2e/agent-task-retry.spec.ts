import { expect, test, type Page } from "@playwright/test"

// Real /agentes UI, simulated history, queue and events. No worker or provider.
test.describe.configure({ timeout: 100_000 })
test.use({ locale: "es-PE", serviceWorkers: "block" })

const chatId = "qa-retry-chat"
const taskId = "qa-retry-task"
const userId = "qa-retry-original"
const assistantId = "qa-retry-answer"
const prompt = "Compara los dos informes de la biblioteca ficticia."
const stopped = "La tarea se detuvo antes de entregar el informe."
const finalText = "Comparación terminada. La biblioteca Norte tuvo cinco visitas más."
const eventsPath = "/api/agent/task/" + taskId + "/events"
const retryPath = "/api/agent/task/" + taskId + "/retry"
const local = (hostname: string) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
type Scenario = "resume" | "denied" | "lost" | "unconfirmed-stop" | "stale"

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function install(page: Page, baseURL: string, scenario: Scenario) {
  const origin = new URL(baseURL)
  expect(local(origin.hostname), "Run only against the local Next app").toBe(true)
  const timestamp = new Date().toISOString()
  const user = { id: "qa-retry-owner", name: "QA", email: "retry@example.test", plan: "PRO", isAdmin: false }
  const model = { id: "qa-retry", name: "qa-retry", displayName: "Sira QA", provider: "QA", type: "TEXT", isActive: true }
  const step = { id: "compare", label: "Comparando los informes", toolCalls: [] }
  const running = {
    meta: { taskId, assistantMessageId: assistantId, goal: prompt, model: model.name, tools: [] },
    steps: [{ ...step, status: "running" }], artifacts: [], approvals: [], qualityGates: [], repairs: [],
    checkpoints: [{ id: "qa-ready", label: "Informes leídos", status: "saved" }],
    documentAnalysisIds: [], evidenceRefs: [], done: false, finalText: "", lastEventAt: Date.now(),
  }
  const failed = { ...running, steps: [{ ...step, status: "error" }], done: true, error: "Tarea interrumpida.",
    stoppedReason: "error", finalText: scenario === "denied" ? stopped : "" }
  const completed = { ...running, steps: [{ ...step, status: "done" }], done: true, finalText, stoppedReason: "completed" }
  const retry = scenario === "denied" ? { allowed: false, reason: "tool_outcome_unknown" }
    : { allowed: true, mode: "resume", reason: "checkpoint", attemptId: "attempt1" }
  const snapshots = { failed, running, completed }
  let status: keyof typeof snapshots = "failed"
  function chat() {
    const state = snapshots[status]
    const content = "```agent-task-state\n" + JSON.stringify(state) + "\n```" + (state.finalText ? "\n\n" + state.finalText : "")
    return {
      id: chatId, userId: user.id, title: "Comparación de informes", model: model.name, createdAt: timestamp, updatedAt: timestamp,
      messages: [
        { id: userId, chatId, role: "USER", content: prompt, timestamp,
          metadata: JSON.stringify({ source: "agent-task-user", taskId }) },
        { id: assistantId, chatId, role: "ASSISTANT", content, timestamp,
          metadata: JSON.stringify({ source: "agent-task", taskId, status }) },
      ],
    }
  }

  const consult = gate(), submit = gate(), stopResponse = gate()
  let allowCompletion = false
  const errors: string[] = []
  const retries: unknown[] = []
  const stops: string[] = []
  const reads: Array<{ status: string; after: string | null }> = []
  page.on("pageerror", error => errors.push(error.message))
  await page.addInitScript(id => {
    localStorage.setItem("auth-token", "offline-task-retry-fixture")
    localStorage.setItem("currentChatId", id)
    localStorage.setItem("theme", "light")
  }, chatId)
  await page.context().route("**/*", async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const json = (body: unknown, code = 200) => route.fulfill({ status: code, json: body })
    if (url.hostname === "fonts.googleapis.com") return route.fulfill({ contentType: "text/css", body: "" })
    if (!local(url.hostname) && !(url.origin === "https://siragpt.com" && path.startsWith("/api/"))) {
      errors.push("Unexpected network request " + url.origin)
      return route.abort("blockedbyclient")
    }
    if (url.origin === origin.origin && !path.startsWith("/api/") && ["GET", "HEAD"].includes(method)) return route.continue()
    if (path === "/api/agent/task/" + taskId + "/cancel" && method === "POST" && scenario === "unconfirmed-stop") {
      stops.push(path)
      await stopResponse.wait
      return json({ ok: false, taskId, status: "running" }, 503)
    }
    if (path === retryPath && method === "POST") {
      retries.push(request.postDataJSON())
      if (scenario === "denied" || retries.length > 1) return json({ ok: false }, 409)
      await submit.wait
      status = "running"
      // The queue accepted the request even when the response never arrived.
      if (scenario === "lost") return route.abort("failed")
      return json({ ok: true, status: "queued", taskId, jobId: "new1", after: 4, queue: "agent" })
    }
    if (path === eventsPath && method === "GET") {
      const after = url.searchParams.get("after")
      if (status === "failed") {
        reads.push({ status, after })
        await consult.wait
        return json({ ok: true, taskId, chatId, status: "failed", jobId: "old1", events: [], streamState: failed, retry })
      }
      // On a lost POST response a reconciliation read may precede the live
      // poller. Both must see a running task until the original bubble updates.
      if (scenario === "stale" && reads.length === 1) {
        reads.push({ status: "stale", after })
        // The old failed job must never close this new attempt.
        return json({ ok: true, taskId, chatId, status: "failed", jobId: "old1", events: [], streamState: failed, retry })
      }
      if (allowCompletion) status = "completed"
      reads.push({ status, after })
      const events = status === "running" ? [{ type: "step_start", id: step.id, label: step.label, seq: 5 }]
        : [{ type: "final_text", markdown: finalText, seq: 6 }, { type: "done", stoppedReason: "completed", seq: 7 }]
      return json({ ok: true, taskId, chatId, status, jobId: "new1", events, streamState: snapshots[status] })
    }
    if (path.startsWith("/api/agent/task") || (!["GET", "HEAD", "OPTIONS"].includes(method) &&
        /^\/api\/(agent|chats|messages|generate|ai\/generate|files)(\/|$)/.test(path))) {
      errors.push(method + " " + path)
      return json({ ok: false }, 409)
    }
    if (path === "/api/auth/me") return json({ user })
    if (path.startsWith("/api/health")) return method === "HEAD" ? route.fulfill({ status: 204 }) : json({ status: "healthy" })
    if (path === "/api/ai/models") return json({ models: [model] })
    if (path === "/api/payments/subscription") return json({ plan: "PRO", status: "active", apiUsage: 0, monthlyLimit: 100_000 })
    if (path === "/api/cowork/approvals") return json({ approvals: [] })
    if (path === "/api/users/me/notifications") return json({ items: [], unreadCount: 0 })
    if (path === "/api/chats") return json({ chats: [{ ...chat(), messages: [] }], pagination: { page: 1, limit: 20, total: 1, pages: 1 } })
    if (path === "/api/chats/" + chatId) return json({ chat: chat() })
    if (path === "/api/chats/" + chatId + "/pending-stream") {
      const pointer = { taskId, status, displayGoal: prompt, updatedAt: timestamp }
      return json({ ok: true, pending: null, activeTasks: status === "running" ? [pointer] : [], latestTask: pointer })
    }
    return json({ ok: true })
  })
  return { reads, retries, stops, errors, consult, submit, stopResponse, finish: () => { allowCompletion = true } }
}

for (const scenario of ["resume", "denied", "lost", "unconfirmed-stop", "stale"] as const) {
  test("failed task recovery in the original assistant bubble — " + scenario, async ({ page, baseURL }) => {
    const api = await install(page, baseURL!, scenario)
    const user = page.locator('article.msg--user[data-message-id="' + userId + '"]')
    const answer = page.locator('article.msg--assistant[data-message-id="' + assistantId + '"]')
    const consult = answer.getByRole("button", { name: "Consultar estado", exact: true })
    const resume = answer.getByRole("button", { name: "Reanudar tarea", exact: true })
    const active = answer.getByRole("status", { name: "Agente trabajando", exact: true })
    const composer = page.getByTestId("chat-composer-surface").locator("textarea")
    const draft = "Este borrador no debe enviarse."
    try {
      await page.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded", timeout: 60_000 })
      await expect(user.getByTestId("user-message")).toHaveText(prompt, { timeout: 30_000 })
      await expect(consult).toBeVisible({ timeout: 30_000 })
      await composer.fill(draft)
      if (scenario === "denied") await expect(answer).toContainText(stopped)
      await expect(resume).toHaveCount(0)
      expect(api.reads).toEqual([])
      await consult.click()
      await expect.poll(() => api.reads.length).toBe(1)
      await expect(resume).toHaveCount(0)
      expect(api.retries).toEqual([])
      api.consult.release()
      if (scenario === "denied") {
        await expect(answer).toContainText(/Revisa el resultado antes de volver a intentarlo/i)
        await expect(answer).toContainText(stopped)
        expect(api.retries).toEqual([])
        expect(api.reads).toHaveLength(1)
      } else {
        await expect(resume).toBeVisible()
        await expect(answer).toContainText(/punto guardado/i)
        expect(api.reads).toHaveLength(1)
        expect(api.retries).toEqual([])
        await resume.dblclick()
        await expect.poll(() => api.retries.length).toBe(1)
        expect(api.retries).toEqual([{ attemptId: "attempt1", chatId, permission: "default" }])
        api.submit.release()
        await expect(active).toBeVisible({ timeout: 15_000 })
        await expect(resume).toHaveCount(0)
        await expect.poll(() => api.reads[scenario === "stale" ? 2 : 1]?.status).toBe("running")
        if (scenario === "unconfirmed-stop") {
          const stop = page.getByTestId("chat-composer-surface").locator("button.composer-stop-button")
          await expect(stop).toBeVisible()
          await stop.dblclick()
          await expect.poll(() => api.stops.length).toBeGreaterThan(0)
          api.stopResponse.release()
          const count = api.reads.length
          await expect.poll(() => api.reads.length).toBeGreaterThan(count)
          await expect(active).toBeVisible()
          await expect(stop).toBeVisible()
          expect(api.stops).toEqual(["/api/agent/task/" + taskId + "/cancel"])
        }
        if (scenario === "resume") expect(api.reads[1].after).toBe("4")
        api.finish()
        await expect(answer).toContainText(finalText, { timeout: 15_000 })
        if (scenario === "stale") expect(api.reads[1]).toEqual({ status: "stale", after: "4" })
        expect(api.reads.map(read => read.status).join(",")).toMatch(/^failed,(stale,)?(running,)+completed$/)
        expect(api.retries).toEqual([{ attemptId: "attempt1", chatId, permission: "default" }])
      }
      await expect(resume).toHaveCount(0)
      await expect(active).toHaveCount(0)
      await expect(page.locator("article.msg--user")).toHaveCount(1)
      await expect(page.locator("article.msg--assistant")).toHaveCount(1)
      await expect(user.getByTestId("user-message")).toHaveText(prompt)
      await expect(composer).toHaveValue(draft)
      expect(api.errors).toEqual([])
    } finally {
      api.consult.release()
      api.submit.release()
      api.stopResponse.release()
    }
  })
}
