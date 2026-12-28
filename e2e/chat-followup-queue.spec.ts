import { fork } from "node:child_process"
import { resolve } from "node:path"
import { readFile } from "node:fs/promises"
import JSZip from "jszip"
import { fixture } from "./helpers/workspace-app"
import { fixturePort } from "./helpers/fixture-listener"
import { expect, test, type Page } from "@playwright/test"
import { setup, open, bubble, json, chatId, ownerId, otherId, queueKey, model, otherModel, audio, type Call, type StoredMessage } from "./helpers/followup-queue"

// Stateful API doubles keep the first operation pending while the browser
// accepts a second instruction. No account, provider call or stored user data
// is needed. Backend context loading is covered separately by its unit tests.
test.describe.configure({ timeout: 180_000 })
test.use({ locale: "es-PE", viewport: { width: 1440, height: 900 } })

for (const mode of ["agent", "text"] as const) {
  test(`a second ${mode} prompt is visible immediately, waits its turn and keeps the next draft`, async ({ page }, info) => {
    const state = await setup(page, mode)
    const composer = await open(page)
    const input = composer.locator("textarea")
    const first = mode === "agent" ? "analiza los audios" : "Explica brevemente qué significa presupuesto."
    const second = mode === "agent" ? "resume los audios en cinco puntos" : "Ahora explícalo con un ejemplo sencillo."
    const draft = "Este borrador todavía no se debe enviar."
    try {
      await input.fill(first)
      await input.press("Enter")
      await expect.poll(() => state.calls.length, { timeout: 30000 }).toBe(1)
      expect(state.calls[0].path).toBe(mode === "agent" ? "/agent/task" : "/ai/generate")
      await expect(input).toHaveValue("")
      await input.fill(second)
      if (mode === "agent") await input.press("Enter")
      else await composer.locator("button.composer-send-button").click()
      await expect(input).toHaveValue("")
      await expect(bubble(page, second)).toHaveCount(1)
      await expect(bubble(page, second)).toBeVisible()
      const queued = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "[]"), queueKey)
      expect(queued).toHaveLength(1)
      expect(queued[0]).toMatchObject({ chatId, msg: second, ownerId })
      expect(state.calls).toHaveLength(1)
      expect(state.calls[0].history).not.toContain(second)
      await input.fill(draft)
      await page.screenshot({ path: info.outputPath(`${mode}-followup-queued.png`) })
      state.releaseFirst()
      await expect.poll(() => state.calls.length, { timeout: 30000 }).toBe(2)
      expect(state.calls[1].body).toMatchObject({ chatId, model: model.name })
      expect(state.calls[1].body.goal || state.calls[1].body.prompt).toBe(second)
      expect(state.calls[1].body.idempotencyKey).toBe(queued[0].idempotencyKey)
      expect(state.calls[0].body.idempotencyKey).toBeTruthy()
      expect(state.calls[1].body.idempotencyKey).not.toBe(state.calls[0].body.idempotencyKey)
      if (mode === "agent") expect(state.calls[1].body.files).toEqual([audio.id])
      expect(state.calls[1].history).toContain("Primer resultado: la reunión trata sobre el presupuesto.")
      await expect(page.getByText("Seguimiento 2 completado con el contexto anterior.", { exact: false }).first()).toBeVisible({ timeout: 30000 })
      await expect(input).toHaveValue(draft)
      await expect(bubble(page, second)).toHaveCount(1)
      await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "[]").length, queueKey)).toBe(0)
      expect(state.calls).toHaveLength(2)
    } finally {
      state.releaseFirst()
    }
  })
}

test("a restored queue drains once without sending or erasing the independent saved draft", async ({ page }) => {
  const state = await setup(page, "text")
  const prompt = "Amplía la explicación anterior con un ejemplo."
  const draft = "Otro borrador que sigo preparando."
  await page.addInitScript(({ queueKey, ownerId, chatId, prompt, draft }) => {
    if (localStorage.getItem("followup-queue-seeded")) return
    localStorage.setItem("followup-queue-seeded", "1")
    localStorage.setItem(queueKey, JSON.stringify([{ id: "queued-restored", ownerId, chatId, msg: prompt, files: [], idempotencyKey: "restored-followup-key", createdAt: "2026-10-24T16:01:00.000Z" }]))
    localStorage.setItem(`sira:chat-draft:${ownerId}:${chatId}`, draft)
  }, { queueKey, ownerId, chatId, prompt, draft })
  try {
    const composer = await open(page)
    await expect.poll(() => state.calls.length, { timeout: 30000 }).toBe(1)
    expect(state.calls[0].body).toMatchObject({ chatId, prompt, idempotencyKey: "restored-followup-key" })
    await expect(composer.locator("textarea")).toHaveValue(draft)
    state.releaseFirst()
    await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "[]").length, queueKey)).toBe(0)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(page.locator('[data-testid="chat-composer-surface"]:visible').last().locator("textarea")).toHaveValue(draft, { timeout: 30000 })
    expect(state.calls).toHaveLength(1)
  } finally {
    state.releaseFirst()
  }
})

for (const mode of ["agent", "text"] as const) {
  test("queued " + mode + " sends the captured skill and leaves a later selection untouched", async ({ page }) => {
    const state = await setup(page, mode)
    const input = (await open(page)).locator("textarea")
    const prompt = mode === "agent" ? "resume los audios en cinco puntos" : "Ahora explícalo con un ejemplo sencillo."
    const draft = "Borrador aparte"
    try {
      await input.fill(mode === "agent" ? "analiza los audios" : "Explica brevemente qué significa presupuesto.")
      await input.press("Enter")
      await expect.poll(() => state.calls.length, { timeout: 30_000 }).toBe(1)
      await expect(input).toHaveValue("")
      await input.fill("/")
      await page.getByTestId("slash-skill-xlsx").click()
      await expect(page.getByTestId("chat-skill-chip-xlsx")).toBeVisible()
      await input.fill(prompt)
      await input.press("Enter")
      await expect(input).toHaveValue("")
      await expect(page.getByTestId("chat-skill-chip-xlsx")).toHaveCount(0)
      await input.fill("/docx " + draft)
      await expect(page.getByTestId("chat-skill-chip-docx")).toBeVisible()
      await expect(input).toHaveValue(draft)
      const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "[]"), queueKey)
      expect(stored).toHaveLength(1)
      expect(stored[0]).toMatchObject({ ownerId, chatId, msg: prompt, choices: { skills: ["xlsx"] } })
      expect(state.calls).toHaveLength(1)
      state.releaseFirst()
      await expect.poll(() => state.calls.length, { timeout: 30_000 }).toBe(2)
      expect(state.calls[1].path).toBe(mode === "agent" ? "/agent/task" : "/ai/generate")
      expect(state.calls[1].body).toMatchObject({ chatId, skills: ["xlsx"] })
      await expect(page.getByText("Seguimiento 2 completado con el contexto anterior.", { exact: true }).last()).toBeVisible()
      await expect(page.getByTestId("chat-skill-chip-docx")).toBeVisible()
      await expect(input).toHaveValue(draft)
      expect(state.calls).toHaveLength(2)
    } finally {
      state.releaseFirst()
    }
  })
}

for (const changed of ["permission", "fast mode"] as const) {
  test("stale " + changed + " requires review even after restoring the previous selection", async ({ page }) => {
    const state = await setup(page, "text")
    const composer = await open(page)
    const input = composer.locator("textarea")
    const change = async (id: string) => {
      await page.getByTestId("composer-permission-chip").click()
      await page.locator('[data-permission-level="' + id + '"]').click()
      await expect(page.getByTestId("composer-permission-chip")).toHaveAttribute("data-level", id)
    }
    const next = "Resume los cambios del segundo trimestre."
    const queued = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), queueKey)
    try {
      await change("read")
      await input.fill("Explícame en una frase qué es una tendencia.")
      await input.press("Enter")
      await expect.poll(() => state.calls.length).toBe(1)
      expect(state.calls[0].body).toMatchObject({ permission: "read", disableAgentic: true })
      await input.fill(next)
      await composer.locator("button.composer-send-button").click()
      await expect(bubble(page, next)).toBeVisible()
      await expect.poll(async () => (await queued()).length).toBe(1)
      if (changed === "permission") {
        await change("full")
        await change("read")
      } else {
        await composer.locator(".chat-model-trigger").click()
        await page.getByTestId("composer-fast-toggle").click()
        await page.getByTestId("composer-fast-toggle").click()
        await page.keyboard.press("Escape")
      }
      state.releaseFirst()
      await expect.poll(async () => {
        const pending = await queued()
        return state.calls.length > 1 ? "dispatched" : pending[0]?.paused ? "paused" : "pending"
      }).toBe("paused")
      await expect(page.getByText("1 tarea en pausa")).toBeVisible()
      await page.getByRole("button", { name: "Revisar pendiente" }).click()
      await expect(input).toHaveValue(next)
      expect(state.calls).toHaveLength(1)
      await expect.poll(async () => (await queued()).length).toBe(0)
    } finally {
      state.releaseFirst()
    }
  })
}

test("a dropped socket before the first task frame recovers the disk result without another POST", async ({ page }) => {
  const child = fork(resolve("backend/tests/helpers/workspace-launch.cjs"), [], { env: { NODE_ENV: "test" }, execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")] })
  const reports: { method?: string; path?: string; executed?: string; dropped?: boolean; keyed?: boolean }[] = []
  child.on("message", (data: Record<string, unknown>) => {
    if (!("port" in data)) reports.push(data)
  })
  try {
    const port = await fixturePort(child)
    await setup(page, "agent")
    await page.route(/\/api\/agent\/task(?:-launch|\/[0-9a-f-]+\/events)?(?:\?.*)?$/, route => {
      const u = new URL(route.request().url())
      if (!["127.0.0.1", "localhost"].includes(u.hostname)) return route.abort()
      return route.continue({ url: "http://127.0.0.1:" + port + u.pathname + u.search })
    })
    const composer = await open(page)
    await composer.locator("textarea").fill("analiza los audios")
    await composer.locator("textarea").press("Enter")
    await expect.poll(() => reports.filter(e => e.dropped).length).toBe(1)
    await expect.poll(() => reports.filter(e => e.executed).length).toBe(1)
    const taskId = reports.find(e => e.executed)!.executed
    await expect.poll(() => reports.filter(e => e.method === "GET").map(e => e.path), { timeout: 12000 })
      .toEqual(["/api/agent/task-launch", "/api/agent/task/" + taskId + "/events"])
    await expect(page.getByText("Tarea ficticia completada.", { exact: false }).first()).toBeVisible({ timeout: 15000 })
    expect(reports.filter(e => e.method === "POST")).toEqual([{ method: "POST", path: "/api/agent/task", keyed: true }])
    expect(reports.filter(e => e.executed)).toHaveLength(1)
  } finally {
    if (child.connected) child.disconnect()
    await expect.poll(() => child.exitCode, { timeout: 6000 }).toBe(0).catch(() => child.kill())
  }
})

test("switching chats while a queued task finishes keeps the other chat's own paused count, text and draft", async ({ page }, info) => {
  const state = await setup(page, "text", true)
  const own = "Revisar el presupuesto de junio."
  const waiting = "Pendiente privado de energía."
  const foreign = "Actividad de otro usuario."
  const draft = "Borrador de energía sin enviar."
  const foreignKey = "sira:chat-composer-queue:v1:another-owner"
  await page.addInitScript(({ chatId, otherId, queueKey, ownerId, waiting, foreign, foreignKey }) => {
    const seed = (id: string, owner: string, target: string, msg: string) => ({
      ownerId: owner, id, chatId: target, msg, files: [], paused: true,
      idempotencyKey: id + "-key", createdAt: "2026-12-01T10:00:00.000Z",
    })
    const other = seed("foreign", "another-owner", chatId, foreign)
    localStorage.setItem(queueKey, JSON.stringify([seed("energy", ownerId, otherId, waiting), other]))
    localStorage.setItem(foreignKey, JSON.stringify([other]))
  }, { chatId, otherId, queueKey, ownerId, waiting, foreign, foreignKey })
  const queue = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), queueKey)
  const editor = (await open(page)).locator("textarea")
  const paused = page.getByText("1 tarea en pausa", { exact: true })
  const busy = page.getByText("1 tarea en cola", { exact: true })
  try {
    await expect(bubble(page, foreign)).toHaveCount(0)
    await expect(bubble(page, waiting)).toHaveCount(0)
    await expect(paused).toHaveCount(0)
    await editor.fill("Describe el presupuesto de este mes.")
    await editor.press("Enter")
    await expect.poll(() => state.calls.length).toBe(1)
    await expect(editor).toHaveValue("")
    await editor.fill(own)
    await editor.press("Enter")
    await expect(busy).toBeVisible()
    await expect(bubble(page, own)).toHaveCount(1)
    const pending = await queue()
    expect(pending).toHaveLength(2)
    const key = pending.find((item: { chatId: string }) => item.chatId === chatId).idempotencyKey
    await page.getByText("Análisis de energía", { exact: true }).first().click()
    await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
    await expect(paused).toBeVisible()
    await expect(bubble(page, waiting)).toHaveCount(1)
    await expect(bubble(page, own)).toHaveCount(0)
    await expect(bubble(page, foreign)).toHaveCount(0)
    await expect(busy).toHaveCount(0)
    await editor.fill(draft)
    state.releaseFirst()
    await expect.poll(() => state.calls.length, { timeout: 30000 }).toBe(2)
    // With the model it was written with, not the one of the chat on screen.
    expect(state.calls[1].body).toMatchObject({ chatId, prompt: own, idempotencyKey: key, provider: model.provider, model: model.name })
    await expect(page.locator(".chat-model-trigger").first()).toContainText(otherModel.displayName)
    await expect.poll(async () => (await queue()).length, { timeout: 30000 }).toBe(1)
    await expect(paused).toBeVisible()
    await expect(editor).toHaveValue(draft)
    await expect(bubble(page, waiting)).toHaveCount(1)
    await expect(bubble(page, own)).toHaveCount(0)
    await expect(bubble(page, foreign)).toHaveCount(0)
    expect((await queue())[0]).toMatchObject({ ownerId, chatId: otherId, msg: waiting, paused: true })
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]")[0]?.msg, foreignKey)).toBe(foreign)
    await page.screenshot({ path: info.outputPath("queue-after-switch.png") })
    await page.getByRole("button", { name: "Quitar la tarea en pausa" }).click()
    await expect(paused).toHaveCount(0)
    await expect(bubble(page, waiting)).toHaveCount(0)
    await expect(editor).toHaveValue(draft)
    // Saved a moment after it leaves the screen.
    await expect.poll(queue).toEqual([])
    expect(state.calls).toHaveLength(2)
  } finally { state.releaseFirst() }
})

for (const deleteActive of [false, true]) {
  test("deleting the visible " + (deleteActive ? "active" : "idle") + " chat only stops its own work", async ({ page }) => {
    const state = await setup(page, "text", true)
    const deleted = deleteActive ? chatId : otherId
    const stops: Record<string, string>[] = []
    const deletions: string[] = []
    await page.addInitScript(() => {
      // Observe the actual application signal, even when interception means
      // Chromium doesn't immediately surface requestfailed to Playwright.
      const original = window.fetch.bind(window)
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
        if (url.pathname.endsWith("/ai/generate")) {
          const signal = init?.signal || (input instanceof Request ? input.signal : null)
          if (signal) {
            document.documentElement.dataset.generation = "pending"
            signal.addEventListener("abort", () => { document.documentElement.dataset.generation = "aborted" }, { once: true })
          }
        }
        return original(input, init)
      }
    })
    page.on("request", request => {
      const path = new URL(request.url()).pathname
      if (path.endsWith("/ai/stop-stream")) stops.push(request.postDataJSON())
      if (request.method() === "DELETE") deletions.push(path)
    })
    const composer = await open(page)
    const input = composer.locator("textarea")
    try {
      await input.fill("Explica brevemente qué significa presupuesto.")
      await input.press("Enter")
      await expect.poll(() => state.calls.length).toBe(1)
      expect(state.calls[0].path).toBe("/ai/generate")
      await expect(page.locator("html")).toHaveAttribute("data-generation", "pending")
      const row = page.locator('[data-chat-row-id="' + deleted + '"]:visible').first()
      if (!deleteActive) {
        await row.click()
        await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
      }
      await row.hover()
      await row.locator("..").getByRole("button", { name: "Acciones del chat" }).click()
      await page.getByRole("menuitem", { name: "Eliminar", exact: true }).click()
      await page.getByRole("alertdialog").getByRole("button", { name: "Eliminar", exact: true }).click()
      await expect.poll(() => deletions.some(path => path.endsWith("/chats/" + deleted))).toBe(true)
      await expect(row).toHaveCount(0)
      if (deleteActive) {
        await expect(page.locator("html")).toHaveAttribute("data-generation", "aborted")
        await expect.poll(() => stops.length).toBe(1)
        expect(stops[0]).toEqual({ scope: "chat", chatId, streamId: state.calls[0].body.streamId, idempotencyKey: state.calls[0].body.idempotencyKey })
      } else {
        await expect(page.locator("html")).toHaveAttribute("data-generation", "pending", { timeout: 1000 })
        expect(stops).toEqual([])
        await page.locator('[data-chat-row-id="' + chatId + '"]:visible').first().click()
        state.releaseFirst()
        await expect(page.getByText("Primer resultado: la reunión trata sobre el presupuesto.", { exact: true })).toBeVisible()
        expect(stops).toEqual([])
      }
      expect(state.calls).toHaveLength(1)
    } finally {
      state.releaseFirst()
    }
  })
}

test("Stop freezes an open reasoning trace before the next browser batch", async ({ page }) => {
  const state = await setup(page, "text")
  const stops: Record<string, string>[] = []
  await page.route("**/ai/stop-stream", async route => {
    stops.push(route.request().postDataJSON())
    await json(route, { stopped: true })
  })
  // Playwright's route.fulfill closes the response immediately. Keep this
  // one local stream open, exercising the normal fetch/SSE reader and UI.
  await page.clock.install()
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window)
    const fixture = { sends: 0, pulls: 0, connectionAborts: 0, readerCancels: 0 }
    Object.assign(window, { traceFixture: fixture })
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : undefined
      const url = new URL(request?.url || String(input), location.href)
      if (!url.pathname.endsWith("/ai/generate") || (init?.method || request?.method) !== "POST") {
        return nativeFetch(input, init)
      }
      fixture.sends++
      const signal = init?.signal || request?.signal
      const body = new ReadableStream({
        start(controller) {
          const emit = (reasoning: string) => controller.enqueue(new TextEncoder().encode(
            "data: " + JSON.stringify({ type: "reasoning_delta", reasoning }) + "\n\n",
          ))
          signal?.addEventListener("abort", () => {
            fixture.connectionAborts++
            controller.error(new DOMException("Stopped", "AbortError"))
          }, { once: true })
          window.addEventListener("trace-fixture-next", () => emit(" Segundo paso pendiente."), { once: true })
          emit("Primer paso visible.")
        },
        // Zero lookahead makes each pull acknowledge a processed frame.
        pull() { fixture.pulls++ },
        // The connect signal only covers headers. Once the body is open,
        // stopping releases the active reader rather than a past handshake.
        cancel() { fixture.readerCancels++ },
      }, { highWaterMark: 0 })
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } })
    }
  })
  const composer = await open(page)
  const input = composer.locator("textarea")
  const stop = composer.locator("button.composer-stop-button")
  const metrics = () => page.evaluate(() => (window as any).traceFixture)
  try {
    await input.fill("Explica brevemente qué significa presupuesto.")
    await input.press("Enter")
    await expect(stop).toBeEnabled()
    const trace = page.locator("[data-claude-thinking]").filter({ hasText: "Primer paso visible." })
    await expect(trace.locator("[data-step-current]")).toContainText("Primer paso visible.")
    await expect(trace.getByRole("button", { name: "Ver razonamiento" })).toBeVisible()
    await expect.poll(async () => (await metrics()).pulls).toBe(1)
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 5000)))
    try {
      await page.evaluate(() => window.dispatchEvent(new Event("trace-fixture-next")))
      await expect.poll(async () => (await metrics()).pulls).toBe(2)
      await stop.press("Enter")
      await page.clock.runFor(250)
    } finally {
      await page.clock.resume()
    }
    await expect(page.getByText("Generación detenida.", { exact: true })).toBeVisible()
    await expect(page.locator('[data-claude-thinking][data-thinking-collapsed="done"]')).toBeVisible()
    await expect(stop).toHaveCount(0)
    await expect.poll(() => stops.length).toBe(1)
    expect(stops[0]).toMatchObject({ scope: "chat", chatId })
    await expect.poll(metrics).toMatchObject({ sends: 1, readerCancels: 1, connectionAborts: 0 })
    const settled = page.locator('[data-claude-thinking][data-thinking-collapsed="done"]')
    await settled.getByRole("button").first().click()
    await expect(settled).toContainText("Primer paso visible.")
    await expect(settled).not.toContainText("Segundo paso pendiente.")
    expect(state.calls).toHaveLength(0)
  } finally {
    state.releaseFirst()
  }
})

test("a late Stop acknowledgement and cancelled response cannot settle the next send in the same chat", async ({ page }) => {
  const state = await setup(page, "text")
  const stops: Record<string, string>[] = []
  const next: Record<string, string>[] = []
  let confirm = () => {}
  let deliver = () => {}
  const lateStop = new Promise<void>(resolve => { confirm = resolve })
  const hold = new Promise<void>(resolve => { deliver = resolve })
  await page.route("**/ai/stop-stream", async route => {
    stops.push(route.request().postDataJSON())
    await lateStop
    await json(route, { stopped: true })
  })
  await page.route("**/ai/generate", async route => {
    if (state.calls.length) {
      next.push(route.request().postDataJSON())
      await hold
    }
    await route.fallback()
  })
  const composer = await open(page)
  const input = composer.locator("textarea")
  const stop = composer.locator("button.composer-stop-button")
  try {
    await input.fill("Explica brevemente qué significa presupuesto.")
    await input.press("Enter")
    await expect.poll(() => state.calls.length).toBe(1)
    await expect(input).toHaveValue("")
    await stop.click()
    await expect.poll(() => stops.length).toBe(1)
    expect(stops[0]).toEqual({ scope: "chat", streamId: state.calls[0].body.streamId, chatId, idempotencyKey: state.calls[0].body.idempotencyKey })
    await expect(page.getByText("Generación detenida.", { exact: true })).toBeVisible()
    await input.fill("Explica brevemente qué significa ingreso.")
    await input.press("Enter")
    await expect.poll(() => next.length).toBe(1)
    expect(next[0].chatId).toBe(chatId)
    expect(next[0].streamId).not.toBe(stops[0].streamId)
    await expect(stop).toBeEnabled()
    const confirmed = page.waitForResponse(response => response.url().endsWith("/ai/stop-stream"))
    confirm()
    await confirmed
    state.releaseFirst()
    await expect.poll(() => state.messages.length).toBe(4)
    await expect(stop).toBeEnabled()
    await expect(page.getByText("Primer resultado: la reunión trata sobre el presupuesto.", { exact: true })).toHaveCount(0)
    deliver()
    await expect(page.getByText("Seguimiento 2 completado con el contexto anterior.", { exact: true })).toBeVisible()
    await expect(stop).toHaveCount(0)
    expect(stops).toHaveLength(1)
    expect(next).toHaveLength(1)
    expect(state.calls).toHaveLength(2)
  } finally {
    confirm()
    state.releaseFirst()
    deliver()
  }
})

const academicPrompt = "Busca dos artículos científicos sobre energía solar"
const secondAcademic = "Busca tres artículos científicos sobre energía eólica"

async function academicSession(page: Page, args: string[], fresh = false) {
  const initial = fresh ? await fixture(page, "ENTERPRISE", "owner") : null
  const state = initial ? { calls: [] as Call[], messages: [] as StoredMessage[], releaseFirst: () => {}, other: null } :
    await setup(page, "text", true)
  const chats: Record<string, StoredMessage[]> = { [initial ? "workspace-chat" : chatId]: state.messages,
    ...(state.other ? { [otherId]: state.other.messages } : {}) }
  const child = fork(resolve("backend/tests/helpers/academic-browser.cjs"), args, {
    env: { NODE_ENV: "test", LANG: "C.UTF-8", PATH: process.env.PATH }, execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
  })
  const events: Record<string, any>[] = []
  const requests: Record<string, any>[] = []
  const errors: string[] = []
  const committed = new Set<string>()
  let offline = false
  page.on("pageerror", error => errors.push(error.message))
  child.on("message", (event: Record<string, any>) => {
    if (!("port" in event)) events.push(event)
    if (!event.committed) return
    for (const [id, messages] of Object.entries(chats)) {
      const rows: StoredMessage[] = event.committed.filter((row: StoredMessage) => row.chatId === id)
      // A question that is asked again drops what came after it.
      const kept = messages.filter(m => !committed.has(m.id) || rows.some(row => row.id === m.id))
      messages.splice(0, messages.length, ...kept)
      for (const row of rows) {
        committed.add(row.id)
        // The question and its card are saved first, and the card becomes the reply.
        const saved = { ...row, metadata: JSON.stringify(row.metadata) }
        const at = messages.findIndex(m => m.id === row.id)
        if (at < 0) messages.push(saved)
        else messages[at] = saved
      }
    }
  })
  function close() {
    state.releaseFirst()
    if (child.connected) child.disconnect()
  }
  try {
    const port = await fixturePort(child)
    await page.route("**/api/search/agentic", route => {
      const request = route.request()
      if (request.method() !== "POST") return route.fallback()
      requests.push(request.postDataJSON())
      return route.continue({
        url: "http://127.0.0.1:" + port + "/api/search/agentic",
        headers: { ...request.headers(), "x-sira-fixture": "loopback" },
      })
    })
    // Its task: how it goes, its Stop, where the chat finds it again, and its question edited.
    await page.route(/\/api\/(agent\/task\/[\w-]+\/(events|cancel)|chats\/([\w-]+\/pending-stream|messages\/[\w-]+))(\?.*)?$/, route => {
      if (offline) return route.abort()
      const { pathname, search } = new URL(route.request().url())
      return route.continue({ url: "http://127.0.0.1:" + port + pathname + search,
        headers: { ...route.request().headers(), "x-sira-fixture": "loopback" } })
    })
    if (initial) await page.route("**/api/chats/workspace-chat", route => json(route, { chat: {
      id: "workspace-chat", userId: "owner", title: "Energía solar", model: model.name, messages: state.messages,
    } }))
    const documents: { path: string; method: string; body?: Record<string, any>; key?: string }[] = []
    if (args.includes("--documents")) {
      await page.route(/\/api\/(doc\/(generate|receipt)|agent\/artifact\/[a-f0-9]{16})(\?.*)?$/, route => {
        const req = route.request()
        const url = new URL(req.url())
        const path = url.pathname + url.search
        if (!["POST", "GET"].includes(req.method())) return route.fallback()
        const headers = req.headers()
        documents.push({ path, method: req.method(), key: headers["idempotency-key"],
          body: req.method() === "POST" ? req.postDataJSON() : undefined })
        delete headers.authorization
        delete headers.cookie
        return route.continue({ url: "http://127.0.0.1:" + port + path, headers: { ...headers, "x-sira-fixture": "loopback" } })
      })
    }
    const composer = initial ? page.getByTestId("chat-composer-surface") : await open(page)
    const input = composer.locator("textarea")
    const stop = composer.locator("button.composer-stop-button")
    async function send(prompt = academicPrompt) {
      await input.fill(prompt)
      await input.press("Enter")
      await expect.poll(() => events.some(e => e.run === prompt), { timeout: 15_000 }).toBe(true)
      await expect(bubble(page, prompt)).toHaveCount(1)
      await expect(stop).toBeVisible()
    }
    const enqueue = composer.getByRole("button", { name: /Enviar mensaje · se procesa en orden/ })
    return { ...state, initial, events, requests, documents, child, input, stop, send, enqueue, close, errors,
      disconnect: (value: boolean) => { offline = value },
      reply: () => state.messages.at(-1)?.content }
  } catch (error) { close(); throw error }
}

test("academic search keeps a second chat selected and stopping it ends only its own task", async ({ page }) => {
  const s = await academicSession(page, [])
  try {
    await s.send()
    await page.getByText("Análisis de energía", { exact: true }).first().click()
    await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
    await s.send(secondAcademic)
    await s.input.fill("Mi borrador eólico")
    s.child.send(academicPrompt)
    await expect.poll(s.reply).toBe("Resultado solar de prueba.")
    await expect(s.input).toHaveValue("Mi borrador eólico")
    await expect(s.stop).toBeVisible()
    await s.stop.click()
    await expect.poll(() => s.events.filter(e => e.stopped).map(e => e.stopped)).toEqual([secondAcademic])
    await expect(s.stop).toHaveCount(0)
    await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
    await expect(s.input).toHaveValue("Mi borrador eólico")
    await expect(page.getByText("Resultado solar de prueba.", { exact: false })).toHaveCount(0)
    await page.locator('[data-chat-row-id="' + chatId + '"]:visible').first().click()
    await expect(page.getByText("Resultado solar de prueba.", { exact: true })).toBeVisible()
    await expect(bubble(page, academicPrompt)).toHaveCount(1)
    expect(s.messages).toHaveLength(4)
    expect(s.requests.map(r => r.chatId)).toEqual([chatId, otherId])
    expect(s.requests.map(r => r.topK)).toEqual([2, 3])
    expect(s.requests.every(r => typeof r.idempotencyKey === "string" && r.idempotencyKey.length > 5)).toBe(true)
    expect(s.calls).toEqual([])
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

for (const scenario of ["rollback", "hold-commit", "lost-connection"] as const) {
  test("academic search settles the visible turn on " + scenario, async ({ page }, info) => {
    const s = await academicSession(page, ["--" + scenario])
    const report = page.getByText("Resultado solar de prueba.", { exact: true })
    try {
      await s.send()
      const badge = page.locator("[data-search-activity-id]").last()
      await expect(badge).toContainText("Recopilando")
      s.disconnect(scenario === "lost-connection")
      s.child.send(academicPrompt)
      if (scenario === "lost-connection") {
        // The search went on, and the page reads it when it is back.
        await expect.poll(s.reply).toBe("Resultado solar de prueba.")
        await expect(badge).toContainText("Recopilando")
        await expect(s.stop).toBeVisible()
        s.disconnect(false)
      }
      if (scenario === "hold-commit") {
        await expect.poll(() => s.events.some(e => e.saving)).toBe(true)
        await expect(badge).toContainText("Guardando el informe")
        await expect(s.stop).toBeVisible()
        await expect(report).toHaveCount(0)
        s.child.send("persist")
      }
      if (scenario === "rollback") {
        await expect(page.getByText(/No se pudo confirmar el guardado/).first()).toBeVisible()
        await expect(page.getByRole("button", { name: "Intentar de nuevo" })).toBeVisible()
        await expect(report).toHaveCount(0)
      } else await expect(report).toBeVisible({ timeout: 15_000 })
      await expect(s.stop).toHaveCount(0)
      await expect(bubble(page, academicPrompt)).toHaveCount(1)
      await page.screenshot({ path: info.outputPath("academic-" + scenario + ".png") })
      expect(s.requests).toHaveLength(1)
      expect(s.messages).toHaveLength(4)
      expect(s.calls).toEqual([])
      expect(s.errors).toEqual([])
    } finally { s.close() }
  })
}

test("academic search goes on without its page: a reload finds how far it is and, later, its report", async ({ page }, info) => {
  const s = await academicSession(page, [])
  try {
    await s.send()
    const badge = page.locator("[data-search-activity-id]")
    await expect(badge).toContainText("Recopilando")
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(bubble(page, academicPrompt)).toHaveCount(1, { timeout: 30_000 })
    await expect(badge).toContainText("Recopilando")
    await expect(s.stop).toBeVisible()
    await badge.click()
    await expect(page.getByRole("link", { name: "Investigación solar de prueba" })).toBeVisible()
    await page.screenshot({ path: info.outputPath("academic-reloaded.png"), animations: "disabled" })

    // Nobody has the chat open while it ends.
    await page.goto("/icon.svg")
    s.child.send(academicPrompt)
    await expect.poll(s.reply).toBe("Resultado solar de prueba.")
    await open(page)
    await expect(page.getByText("Resultado solar de prueba.", { exact: true })).toBeVisible()
    await expect(badge).toContainText("Investigación guardada")
    await expect(s.stop).toHaveCount(0)
    expect(s.events.filter(e => e.stopped)).toEqual([])
    expect(s.requests).toHaveLength(1)
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

test("academic search that fails says so and is made again in its place, also with other words", async ({ page }, info) => {
  const s = await academicSession(page, [])
  try {
    await s.send()
    s.child.send({ fail: academicPrompt })
    await expect(page.getByText(/No se pudo completar la búsqueda académica/).first()).toBeVisible()
    await expect(s.stop).toHaveCount(0)
    await expect(page.locator("[data-search-activity-id]")).toHaveCount(0)
    await page.screenshot({ path: info.outputPath("academic-failed.png"), animations: "disabled" })
    await page.getByRole("button", { name: "Intentar de nuevo" }).click()
    await expect.poll(() => s.events.filter(e => e.run).length).toBe(2)
    await expect(page.locator("[data-search-activity-id]")).toContainText("Recopilando")
    s.child.send(academicPrompt)
    await expect(page.getByText("Resultado solar de prueba.", { exact: true })).toBeVisible()
    await expect(bubble(page, academicPrompt)).toHaveCount(1)
    expect(s.messages).toHaveLength(4)

    const row = page.getByRole("article", { name: "Mensaje del usuario" }).last()
    await row.hover()
    await row.getByRole("button", { name: "Editar", exact: true }).click()
    await row.getByRole("textbox", { name: "Editar instrucción" }).fill(secondAcademic)
    await row.getByRole("button", { name: "Enviar", exact: true }).click()
    await expect.poll(() => s.events.filter(e => e.run).at(-1)?.run).toBe(secondAcademic)
    await expect(page.locator("[data-search-activity-id]")).toContainText("Recopilando")
    await expect(page.getByText("Resultado solar de prueba.", { exact: true })).toHaveCount(0)
    s.child.send(secondAcademic)
    await expect(page.getByText("Resumen eólico de prueba.", { exact: true })).toBeVisible()
    await expect(bubble(page, academicPrompt)).toHaveCount(0)
    await expect(bubble(page, secondAcademic)).toHaveCount(1)
    expect(s.messages.map(m => m.content).slice(2)).toEqual([secondAcademic, "Resumen eólico de prueba."])
    expect(s.requests.map(r => [r.query, r.topK])).toEqual([[academicPrompt, 2], [academicPrompt, 2], [secondAcademic, 3]])
    expect(s.requests[0].userMessageId).toBeUndefined()
    expect(s.requests.slice(1).map(r => r.userMessageId)).toEqual([s.messages[2].id, s.messages[2].id])
    expect(s.calls).toEqual([])
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

test("academic search can be revisited while still collecting, with a single launch and a usable source panel", async ({ page }, info) => {
  const s = await academicSession(page, [])
  try {
    await s.send()
    await page.getByText("Análisis de energía", { exact: true }).first().click()
    await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
    await expect(page.locator("[data-search-activity-id]")).toHaveCount(0)
    await page.locator('[data-chat-row-id="' + chatId + '"]:visible').first().click()
    await expect(bubble(page, academicPrompt)).toHaveCount(1)
    const badge = page.locator("[data-search-activity-id]")
    await expect(badge).toContainText("Recopilando")
    await badge.click()
    const tab = page.getByRole("tab", { name: /Resultados/ })
    await expect(tab).toBeDisabled()
    await expect(page.getByRole("link", { name: "Investigación solar de prueba" })).toBeVisible()
    s.child.send(academicPrompt)
    await expect(tab).toBeEnabled()
    await tab.click()
    await expect(page.getByText("Investigación solar de prueba", { exact: true }).first()).toBeVisible()
    await page.screenshot({ path: info.outputPath("academic-panel.png"), animations: "disabled" })
    await page.getByRole("button", { name: "Cerrar actividad" }).click()
    await expect(badge).toContainText("Investigación completada")
    expect(s.requests).toHaveLength(1)
    expect(s.messages).toHaveLength(4)
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

test("academic search in a new chat creates one pair and the local report contains references without progress text", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 857 })
  const s = await academicSession(page, [], true)
  try {
    await s.send()
    await expect(page.locator("[data-search-activity-id]")).toContainText("Recopilando")
    s.child.send(academicPrompt)
    await expect(page.locator("[data-search-activity-id]")).toContainText("Investigación completada")
    await expect(s.stop).toHaveCount(0)
    await expect(bubble(page, academicPrompt)).toHaveCount(1)
    expect(s.initial!.sent("/chats")).toHaveLength(1)
    expect(s.initial!.sent("/ai/generate")).toHaveLength(0)
    expect(s.initial!.sent("/agent/task")).toHaveLength(0)
    expect(s.requests).toHaveLength(1)
    expect(s.requests[0]).toMatchObject({ query: academicPrompt, chatId: "workspace-chat", topK: 2 })
    expect(s.events.find(e => e.committed)?.committed.map((m: StoredMessage) => m.role)).toEqual(["USER", "ASSISTANT"])
    await page.screenshot({ path: info.outputPath("academic-mobile.png"), animations: "disabled" })
    await page.getByRole("toolbar", { name: "Acciones del mensaje" }).getByRole("button", { name: "Más acciones" }).click()
    await page.getByRole("menuitem", { name: "Crear documento" }).click()
    await expect(page.getByTestId("studio-source")).toHaveValue("Resultado solar de prueba.")
    await page.getByTestId("answer-links").click()
    const downloaded = page.waitForEvent("download")
    await page.getByTestId("studio-download").click()
    const result = await downloaded
    const zip = await JSZip.loadAsync(await readFile(await result.path()))
    const xml = await zip.file("word/document.xml")!.async("string")
    expect(xml.match(/Resultado solar de prueba\./g)).toHaveLength(1)
    expect(xml).toContain("https://papers.example.org/solar")
    expect(xml).not.toMatch(/Recopilando|Investigación completada|data-search-activity-id|Guardando el informe/)
    expect(s.errors).toEqual([])
    expect(s.initial!.errors).toEqual([])
  } finally { s.close() }
})

test("academic search with a pending draft offers distinct send and stop actions even at 320 px", async ({ page }, info) => {
  const s = await academicSession(page, [])
  try {
    await s.send()
    const draft = "Compara después los dos estudios"
    await s.input.fill(draft)
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 820 })
      await expect(s.input).toHaveValue(draft)
      await expect(s.stop).toBeEnabled()
      await expect(s.enqueue).toBeEnabled()
      for (const control of [s.stop, s.enqueue]) {
        await expect(control).toBeInViewport({ ratio: 0.99 })
        await control.click({ trial: true })
      }
      const [stop, send] = await Promise.all([s.stop.boundingBox(), s.enqueue.boundingBox()])
      expect(stop!.x + stop!.width).toBeLessThanOrEqual(send!.x + 0.5)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({ path: info.outputPath("academic-controls-" + width + ".png"), animations: "disabled" })
    }
    await s.stop.click()
    await expect.poll(() => s.events.filter(e => e.stopped).map(e => e.stopped)).toEqual([academicPrompt])
    await expect(s.stop).toHaveCount(0)
    await expect(s.input).toHaveValue(draft)
    await expect(bubble(page, draft)).toHaveCount(0)
    expect(s.requests).toHaveLength(1)
    expect(s.calls).toEqual([])
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

test("academic search opens archived results after reload without repeating the query or inventing live steps", async ({ page }, info) => {
  const s = await academicSession(page, [])
  try {
    await s.send()
    s.child.send(academicPrompt)
    await expect(page.locator("[data-search-activity-id]")).toContainText("Investigación completada")
    expect(s.messages).toHaveLength(4)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(page.getByText("Resultado solar de prueba.", { exact: true })).toBeVisible()
    const badge = page.locator("[data-search-activity-id]")
    await expect(badge).toContainText("Investigación guardada")
    await badge.click()
    await expect(page.getByRole("heading", { name: "Investigación solar de prueba" })).toBeVisible()
    await expect(page.getByRole("tab", { name: "Proceso" })).toHaveCount(0)
    await expect(page.getByRole("link", { name: "Fuente", exact: true })).toHaveAttribute("href", /papers\.example\.org\/solar/)
    await expect(s.stop).toHaveCount(0)
    await page.screenshot({ path: info.outputPath("academic-history.png"), animations: "disabled" })
    expect(s.requests).toHaveLength(1)
    expect(s.events.filter(e => e.run)).toHaveLength(1)
    expect(s.calls).toEqual([])
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

function watchCommandRequests(page: Page) {
  const posts: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (request.method() === "POST" && ([
      "/ai/generate", "/agent/task", "/search/agentic", "/scientific-search", "/research-agent/stream",
      "/ai/stop-stream", "/ai/image", "/ai/video",
    ].includes(path) || path.endsWith("/messages"))) posts.push(path)
  })
  return posts
}

for (const [command, route] of [
  ["/goal Comprueba los cálculos del presupuesto y explica las diferencias", "/agent/task"],
  ["/summarize", "/ai/generate"],
  ["/summarize El plan de hoy incluye tres visitas y dos llamadas.", "/ai/generate"],
] as const) {
  test("command turn uses the chat pipeline for " + command, async ({ page }) => {
    const state = await setup(page, "text")
    const posts = watchCommandRequests(page)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async () => { document.documentElement.dataset.clipboardWrite = "unexpected" },
      } })
    })
    try {
      const composer = await open(page)
      const input = composer.locator("textarea")
      await input.fill(command)
      // Enter can also select a command from the open menu.
      await composer.locator("button.composer-send-button").click()
      await expect.poll(() => posts[0], { timeout: 7500 }).toBe(route)
      await expect.poll(() => state.calls.length).toBe(1)
      await expect(input).toHaveValue("")
      const call = state.calls[0]
      expect(call.path).toBe(route)
      expect(call.body.chatId).toBe(chatId)
      if (route === "/agent/task") expect(call.body.goal).toBe(command)
      else {
        expect(call.body.disableAgentic).toBe(true)
        expect(call.body.prompt).toMatch(/^Resume /)
        expect(call.body.prompt).toContain(command.includes(" ") ? "tres visitas y dos llamadas." : "última respuesta")
      }
      await input.fill("Conservar este borrador")
      state.releaseFirst()
      await expect(page.getByText(/Primer resultado: la reunión trata/).first()).toBeVisible()
      await expect(input).toHaveValue("Conservar este borrador")
      expect(posts).toEqual([route])
      expect(await page.evaluate(() => document.documentElement.dataset.clipboardWrite)).toBeUndefined()
    } finally { state.releaseFirst() }
  })
}

test("command turn runs /research with only the public question, a stable receipt and no extra message writes", async ({ page }) => {
  const posts = watchCommandRequests(page)
  const s = await academicSession(page, [])
  try {
    const query = "Energía solar en entornos rurales"
    await s.input.fill("/research " + query)
    await s.input.press("Enter")
    await expect.poll(() => posts[0]).toBe("/search/agentic")
    await expect.poll(() => s.events.some(e => e.run === query)).toBe(true)
    await expect(s.stop).toBeVisible()
    expect(s.requests[0]).toMatchObject({ query, chatId, topK: 25 })
    expect(JSON.stringify(s.requests)).not.toContain("Responde en español")
    s.child.send(query)
    await expect(page.locator("[data-search-activity-id]")).toContainText("Investigación completada")
    await expect(bubble(page, query)).toHaveCount(1)
    expect(posts).toEqual(["/search/agentic"])
    expect(s.messages.map(row => row.content).slice(2)).toEqual([query, "Resultado solar de prueba."])
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

test("command turn validates permissions and a public research topic before clearing the draft", async ({ page }) => {
  const posts = watchCommandRequests(page)
  const state = await setup(page, "text")
  const composer = await open(page)
  const input = composer.locator("textarea")
  async function blocked(value: string, message: RegExp) {
    await input.fill(value)
    await composer.locator("button.composer-send-button").click()
    await expect(page.getByText(message).last()).toBeVisible()
    await expect(input).toHaveValue(value)
    expect(posts).toEqual([])
  }
  try {
    await blocked("/goal ", /Escribe una consulta después de \/goal/)
    await blocked("/research estudios contacto@prueba.example", /Revisa la consulta pública/)
    await page.getByTestId("composer-permission-chip").click()
    await page.locator('[data-permission-level="read"]').click()
    await expect(page.getByTestId("composer-permission-chip")).toHaveAttribute("data-level", "read")
    await blocked("/research Paneles solares", /no permite consultar índices externos/)
    await blocked("/goal Explica el plan", /no permiten iniciar una tarea/)
    await input.fill("/summarize Genera un vídeo sobre un árbol y abre un navegador.")
    await input.press("Enter")
    await expect.poll(() => state.calls.length).toBe(1)
    expect(state.calls[0].body).toMatchObject({ permission: "read", disableAgentic: true })
    expect(state.calls[0].body.prompt).toContain("vídeo sobre un árbol")
    expect(posts).toEqual(["/ai/generate"])
  } finally { state.releaseFirst() }
})

test("command turn stays in its own queue when another chat is opened and uses the same key on drain", async ({ page }) => {
  const posts = watchCommandRequests(page)
  const s = await academicSession(page, [])
  const queue = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), queueKey)
  const topic = "Tres estudios sobre agricultura solar"
  const value = "/research " + topic
  try {
    await s.input.fill("Explica brevemente qué significa presupuesto.")
    await s.input.press("Enter")
    await expect.poll(() => s.calls.length).toBe(1)
    await s.input.fill(value)
    await s.enqueue.click()
    await expect(bubble(page, value)).toBeVisible()
    await expect.poll(async () => (await queue()).length).toBe(1)
    const [turn] = await queue()
    expect(turn).toMatchObject({ chatId, ownerId, msg: value })
    expect(posts).toEqual(["/ai/generate"])
    await page.getByText("Análisis de energía", { exact: true }).first().click()
    await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
    await s.input.fill("Siguiente borrador privado")
    s.releaseFirst()
    await expect.poll(() => s.messages.length).toBe(4)
    await expect(s.input).toHaveValue("Siguiente borrador privado")
    await expect(bubble(page, topic)).toHaveCount(0)
    expect(await queue()).toHaveLength(1)
    await page.locator('[data-chat-row-id="' + chatId + '"]:visible').first().click()
    await expect.poll(() => s.events.some(e => e.run === topic), { timeout: 15_000 }).toBe(true)
    expect(s.requests[0]).toMatchObject({ chatId, query: topic, topK: 3, idempotencyKey: turn.idempotencyKey })
    await expect(bubble(page, topic)).toHaveCount(1)
    s.child.send(topic)
    await expect.poll(async () => (await queue()).length).toBe(0)
    await expect(page.locator("[data-search-activity-id]")).toContainText("Investigación completada")
    expect(posts).toEqual(["/ai/generate", "/search/agentic"])
    expect(s.messages).toHaveLength(6)
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

type AcademicSession = Awaited<ReturnType<typeof academicSession>>
const exportHeading = "Energía en la ciudad de Sauce"
const exportDraft = "Borrador de otra pregunta sobre transporte."

async function prepareExport(page: Page, s: AcademicSession, slides = false) {
  await s.send()
  s.child.send(academicPrompt)
  const badge = page.locator("[data-search-activity-id]")
  await expect(badge).toContainText("Investigación completada")
  await expect(s.stop).toHaveCount(0)
  await s.input.fill(exportDraft)
  await badge.click()
  await page.getByRole("tab", { name: /Resultados/ }).click()
  const selection = page.getByLabel("Seleccionar Investigación solar de prueba para comparar")
  await page.locator("label").filter({ has: selection }).click()
  await expect(selection).toBeChecked()
  await page.getByRole("button", { name: "Crear archivo" }).click()
  const sheet = page.getByRole("dialog", { name: "Crear desde la evidencia" })
  await expect(sheet).toBeVisible()
  await sheet.getByText("Ver fuentes incluidas").click()
  await expect(sheet).toContainText("Investigación solar de prueba")
  await sheet.getByLabel("Título", { exact: true }).fill(exportHeading)
  if (slides) {
    await sheet.getByRole("button", { name: "PowerPoint" }).click()
    await sheet.getByLabel("Diapositivas totales").fill("9")
    await expect(sheet.getByLabel(/^Sección \d+$/)).toHaveCount(6)
  }
  await sheet.getByLabel("Sección 1", { exact: true }).fill("Decisiones de diseño")
  return { sheet, submit: sheet.getByRole("button", { name: slides ? "Crear PowerPoint" : "Crear Word" }) }
}

async function inspectDownload(page: Page, format: "pptx" | "docx") {
  const card = page.getByTestId("generated-document-card")
  await expect(card).toHaveCount(1)
  await expect(card).toContainText(exportHeading)
  const taking = page.waitForEvent("download", { timeout: 15_000 })
  await card.getByRole("button", { name: /Descargar documento/ }).click()
  const download = await taking
  expect(download.suggestedFilename().endsWith("." + format)).toBe(true)
  const original = await readFile(await download.path())
  const zip = await JSZip.loadAsync(original, { checkCRC32: true })
  const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/)
  const xml = format === "docx" ? await zip.file("word/document.xml")!.async("string")
    : (await Promise.all(slides.map(part => part.async("string")))).join(" ")
  if (format === "pptx") expect(slides).toHaveLength(9)
  else expect(xml).toContain("<w:tbl>")
  expect(xml).toContain(exportHeading)
  expect(xml).toContain("Decisiones de diseño")
  expect(xml).toContain("Investigación solar de prueba")
  expect(xml).not.toContain(exportDraft)
  expect(xml).not.toContain("Listo para ayudarte.")
  return original
}

async function editResearchCopy(page: Page, format: "docx" | "pptx") {
  await page.getByTestId("generated-document-card").getByRole("button", { name: /Ver documento/ }).click()
  if (format === "pptx") await expect(page.locator("iframe[srcdoc]").last()).toHaveAttribute("sandbox", "")
  await page.getByTestId("preview-edit-copy").click()
  const editor = page.getByTestId("document-studio")
  await expect(editor).toBeVisible()
  const title = editor.locator("[data-block-index] strong").filter({ hasText: exportHeading }).first()
  await title.click()
  const input = editor.getByTestId("studio-revision")
  const before = await input.inputValue()
  expect(before).toContain(exportHeading)
  const revision = "Luz urbana en Sauce"
  await input.fill(before.replace(exportHeading, revision))
  const pending = page.waitForEvent("download", { timeout: 15_000 })
  await editor.getByTestId("studio-download").click()
  const copy = await pending
  expect(copy.suggestedFilename().endsWith("-v2." + format)).toBe(true)
  const zip = await JSZip.loadAsync(await readFile(await copy.path()), { checkCRC32: true })
  const files = format === "docx" ? zip.file(/^word\/document\.xml$/) : zip.file(/^ppt\/slides\/slide\d+\.xml$/)
  expect(files).toHaveLength(format === "docx" ? 1 : 9)
  const body = (await Promise.all(files.map(file => file.async("string")))).join(" ")
  expect(body.split(revision)).toHaveLength(2)
  expect(body).toContain("Investigación solar de prueba")
  expect(body).toContain("Decisiones de diseño")
}

function checkExport(s: AcademicSession, format: "docx" | "pptx", recover: boolean) {
  const creates = s.documents.filter(r => r.method === "POST")
  expect(creates).toHaveLength(1)
  const { path, body, key } = creates[0]
  expect(path).toBe("/api/doc/generate")
  expect(key).toBeTruthy()
  expect(body).toMatchObject({ format, chatId, idempotencyKey: key,
    researchExport: { title: exportHeading, query: academicPrompt, ...(format === "pptx" ? { slideCount: 9 } : {}) },
    researchSources: [{ title: "Investigación solar de prueba" }],
  })
  expect(body?.outline[0]).toBe("Decisiones de diseño")
  expect(JSON.stringify(body)).not.toContain(exportDraft)
  expect(body?.files).toBeUndefined()
  const lookups = s.documents.filter(r => r.path.includes("receipt"))
  expect(lookups).toEqual(recover ? [{ method: "GET", path: "/api/doc/receipt?chatId=" + chatId, key, body: undefined }] : [])
  const results = s.events.filter(e => e.terminalDoc)
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({ terminalDoc: "final", fileCount: 1, renders: 1, metered: 1, models: 0, meta: [], passed: true })
  expect(s.requests).toHaveLength(1)
  expect(s.calls).toEqual([])
  expect(s.errors).toEqual([])
}

for (const format of ["docx", "pptx"] as const) {
  test("research export downloads a verified " + format + " and keeps exactly one pair after reload", async ({ page }, info) => {
    const slides = format === "pptx"
    const s = await academicSession(page, ["--documents", "--hold-doc", ...(slides ? ["--drop-doc"] : [])])
    try {
      const editor = await prepareExport(page, s, slides)
      await page.screenshot({ path: info.outputPath("research-" + format + "-builder.png"), animations: "disabled" })
      await editor.submit.click()
      await expect.poll(() => s.events.some(e => e.verifying), { timeout: 15_000 }).toBe(true)
      const activity = page.locator('[data-activity-rail="1"], [data-claude-thinking="1"]').last()
      await expect(activity.locator("[data-step-current]")).toContainText("Verificando el esquema y las citas")
      await expect(activity.getByRole("status")).toContainText("Verificando el esquema y las citas", { timeout: 4_000 })
      await expect(s.stop).toBeVisible()
      await expect(s.input).toHaveValue(exportDraft)
      await page.screenshot({ path: info.outputPath("research-" + format + "-running.png"), animations: "disabled" })
      s.child.send("release-doc")
      await expect.poll(() => s.events.find(item => item.terminalDoc), { timeout: 25_000 }).toBeTruthy()
      expect(s.events.find(item => item.terminalDoc)).toMatchObject({ terminalDoc: "final", passed: true })
      const receipt = s.events.flatMap(item => item.committed || []).find(m => m.id.startsWith("dea"))
      expect(receipt?.agentMetadata?.activityTrace?.length).toBeGreaterThan(4)
      await expect(page.getByTestId("generated-document-card")).toBeVisible({ timeout: 25_000 })
      await expect(s.stop).toHaveCount(0)
      await expect(s.input).toHaveValue(exportDraft)
      const original = await inspectDownload(page, format)
      await expect(bubble(page, exportHeading)).toHaveCount(1)
      expect(s.events.filter(e => e.cutAfterCommit)).toHaveLength(slides ? 1 : 0)
      expect(s.messages.filter(m => /^de[ua]/.test(m.id)).map(m => m.role)).toEqual(["USER", "ASSISTANT"])
      await page.reload({ waitUntil: "domcontentloaded" })
      await expect(bubble(page, exportHeading)).toHaveCount(1)
      await expect(page.getByTestId("generated-document-card")).toBeVisible()
      await expect(activity).toHaveCount(1)
      await expect(page.locator('[data-claude-thinking="1"][data-thinking-collapsed="done"]')).toHaveCount(1)
      const summary = activity.locator('button[aria-expanded="false"]').first()
      if (await activity.getAttribute("data-thinking-collapsed") && await summary.isVisible()) await summary.click()
      await expect(activity).toContainText("Comprobaciones realizadas")
      expect((await inspectDownload(page, format)).equals(original)).toBe(true)
      await page.screenshot({ path: info.outputPath("research-" + format + "-delivered.png"), animations: "disabled" })
      await s.input.fill(exportDraft)
      await page.getByRole("button", { name: "Revisar instrucción", exact: true }).click()
      const request = page.getByRole("textbox", { name: "Editar instrucción" })
      await expect(request).toBeFocused()
      await request.fill("Crea un Word de recomendaciones para la instalación solar")
      await expect(page.getByText("Para conservar las citas", { exact: false })).toBeVisible()
      await expect(page.getByRole("button", { name: "Crear otro archivo" })).toHaveCount(0)
      await page.getByRole("button", { name: "Llevar al borrador" }).click()
      await expect(s.input).toHaveValue(exportDraft)
      await expect(request).toBeVisible()
      await request.press("Escape")
      await expect(request).toHaveCount(0)
      await editResearchCopy(page, format)
      await page.reload({ waitUntil: "domcontentloaded" })
      expect((await inspectDownload(page, format)).equals(original)).toBe(true)
      checkExport(s, format, slides)
    } finally { s.close() }
  })
}

test("research export leaves a usable temporary download after a rolled-back message write", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 720 })
  const s = await academicSession(page, ["--documents", "--rollback-doc"])
  try {
    const { sheet, submit } = await prepareExport(page, s)
    await expect(submit).toBeInViewport({ ratio: 0.95 })
    await expect(sheet.getByRole("heading")).toBeInViewport()
    await expect(sheet).toBeInViewport({ ratio: 0.98 })
    expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("research-320-builder.png"), animations: "disabled" })
    await submit.click()
    await expect(page.getByText(/no se confirmó el guardado en el historial/)).toBeVisible({ timeout: 30_000 })
    await expect(s.input).toHaveValue(exportDraft)
    await inspectDownload(page, "docx")
    await page.screenshot({ path: info.outputPath("research-320-unsaved.png"), animations: "disabled" })
    expect(s.events.find(e => e.terminalDoc)?.persistenceError).toBeTruthy()
    expect(s.messages.filter(m => /^de[ua]/.test(m.id)).map(m => m.role)).toEqual(["USER"])
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(page.getByText("Resultado solar de prueba.", { exact: true })).toBeVisible()
    await expect(page.getByTestId("generated-document-card")).toHaveCount(0)
    checkExport(s, "docx", false)
  } finally { s.close() }
})

test("research export stop asks the server to end the document, once, without a receipt or retry", async ({ page }) => {
  const s = await academicSession(page, ["--documents", "--hold-doc"])
  const stops: unknown[] = []
  await page.route("**/ai/stop-stream", route => {
    stops.push(route.request().postDataJSON())
    s.child.send("stop-doc")
    return json(route, { stopped: true })
  })
  try {
    await (await prepareExport(page, s)).submit.click()
    await expect.poll(() => s.events.some(e => e.verifying)).toBe(true)
    await s.stop.click()
    await expect(s.stop).toHaveCount(0)
    await expect.poll(() => s.events.some(e => e.renderAborted === chatId)).toBe(true)
    await expect(s.input).toHaveValue(exportDraft)
    await expect(page.getByText("Generación detenida.", { exact: true })).toBeVisible()
    await expect(page.getByTestId("generated-document-card")).toHaveCount(0)
    await expect.poll(() => s.messages.filter(m => /^de[ua]/.test(m.id)).map(m => m.content))
      .toEqual(["Crear Word científico · " + exportHeading, "Creación detenida. No se entregó ningún archivo."])
    expect(s.documents.map(item => item.method)).toEqual(["POST"])
    expect(stops).toEqual([{ scope: "document", chatId, streamId: s.documents[0].body?.streamId }])
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

test("research export recovers in the background and never navigates away from a different chat", async ({ page }, info) => {
  const s = await academicSession(page, ["--documents", "--hold-doc", "--drop-doc"])
  try {
    await (await prepareExport(page, s, true)).submit.click()
    await expect.poll(() => s.events.some(e => e.verifying)).toBe(true)
    await page.getByText("Análisis de energía", { exact: true }).first().click()
    await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
    await s.input.fill("Segundo borrador independiente")
    s.child.send("release-doc")
    await expect.poll(() => s.documents.some(r => r.path.includes("receipt"))).toBe(true)
    await expect.poll(() => s.messages.some(m => m.id.startsWith("dea"))).toBe(true)
    await expect(page.getByText("Chat de energía listo.", { exact: true })).toBeVisible()
    await expect(page.getByTestId("generated-document-card")).toHaveCount(0)
    await expect(s.input).toHaveValue("Segundo borrador independiente")
    await expect(page.getByText(exportHeading, { exact: true })).toHaveCount(0)
    await page.screenshot({ path: info.outputPath("research-other.png"), animations: "disabled" })
    await page.locator('[data-chat-row-id="' + chatId + '"]:visible').first().click()
    await expect(bubble(page, exportHeading)).toHaveCount(1)
    await expect(s.stop).toHaveCount(0)
    await inspectDownload(page, "pptx")
    await expect(s.input).toHaveValue(exportDraft)
    checkExport(s, "pptx", true)
  } finally { s.close() }
})

test("research export cannot be started through global events and source follow-up appends to a draft", async ({ page }) => {
  const s = await academicSession(page, ["--documents"])
  try {
    await s.send()
    s.child.send(academicPrompt)
    const badge = page.locator("[data-search-activity-id]")
    await expect(badge).toContainText("Investigación completada")
    await expect(s.stop).toHaveCount(0)
    await s.input.fill(exportDraft)
    await page.evaluate(() => {
      document.dispatchEvent(new CustomEvent("siragpt:research-follow-up", { detail: { prompt: "replace draft" } }))
      document.dispatchEvent(new CustomEvent("siragpt:research-artifact", { detail: {
        title: "Imaginary title", query: "Synthetic query", format: "docx",
        outline: ["Una sección"], sources: [{ title: "External synthetic study" }],
      } }))
    })
    await expect(s.input).toHaveValue(exportDraft)
    await badge.click()
    await page.getByRole("tab", { name: /Resultados/ }).click()
    const selection = page.getByLabel("Seleccionar Investigación solar de prueba para comparar")
    await selection.click()
    await expect(selection).toBeChecked()
    await page.getByRole("button", { name: "Preguntar", exact: true }).click()
    await expect(s.input).toHaveValue(/Pregunta de seguimiento/)
    const draft = await s.input.inputValue()
    expect(draft.startsWith(exportDraft)).toBe(true)
    expect(draft).toContain("Investigación solar de prueba")
    expect(s.documents).toEqual([])
    expect(s.requests).toHaveLength(1)
    expect(s.calls).toEqual([])
  } finally { s.close() }
})

test("chat workbook creates one Excel template, opens its source and edits only a verified copy", async ({ page }, info) => {
  const s = await academicSession(page, ["--documents", "--drop-doc"])
  try {
    const prompt = "Crea un Excel de ejemplo de ventas mensuales, costos y margen bruto."
    await s.input.fill(prompt)
    await s.input.press("Enter")
    await expect.poll(() => [...s.documents, ...s.calls].map(item => item.path)[0], { timeout: 18_000 })
      .toBe("/api/doc/generate")
    await expect.poll(() => s.events.find(item => item.terminalDoc)?.terminalDoc, { timeout: 30_000 }).toBe("final")
    const card = page.getByTestId("generated-document-card")
    await expect(card).toHaveCount(1)
    await expect(card).toContainText("XLSX")
    await expect(s.stop).toHaveCount(0)
    const posts = s.documents.filter(doc => doc.method === "POST")
    expect(posts).toHaveLength(1)
    expect(posts[0].body).toMatchObject({ prompt, chatId, format: "xlsx", idempotencyKey: posts[0].key })
    expect(posts[0].key).toBeTruthy()
    expect(s.documents.filter(doc => doc.method === "GET" && doc.path.includes("receipt"))).toEqual([
      { path: "/api/doc/receipt?chatId=" + chatId, method: "GET", key: posts[0].key, body: undefined },
    ])
    const download = async () => {
      const pending = page.waitForEvent("download", { timeout: 15_000 })
      await card.getByRole("button", { name: /Descargar documento/ }).click()
      return readFile(await (await pending).path())
    }
    const original = await download()
    const zip = await JSZip.loadAsync(original, { checkCRC32: true })
    const book = await zip.file("xl/workbook.xml")!.async("string")
    expect(book).toMatch(/name="Ventas"/)
    expect(book).toContain("Dashboard")
    const worksheet = "xl/worksheets/sheet1.xml"
    const rows = await zip.file(worksheet)!.async("string")
    expect(rows).toMatch(/<c [^>]*r="B2"[^>]*><v>12000<\/v>/)
    expect(rows).toContain("<f>B2-C2</f>")
    await expect(bubble(page, prompt)).toHaveCount(1)
    await page.screenshot({ path: info.outputPath("chat-workbook.png"), animations: "disabled" })
    await card.getByRole("button", { name: /Ver documento/ }).click()
    const copy = page.getByTestId("preview-edit-copy")
    await expect(copy).toBeVisible()
    await copy.click()
    const studio = page.getByTestId("document-studio")
    await expect(studio).toBeVisible()
    const sheet = studio.getByTestId("studio-sheet")
    await expect(sheet).toBeVisible()
    const selector = sheet.getByRole("combobox", { name: "Hoja de cálculo" })
    await selector.selectOption("Ventas")
    const cell = (id: string) => sheet.locator('[data-cell="' + id + '"]')
    await expect(cell("D2")).toHaveAttribute("data-kind", "formula")
    await cell("B2").click()
    await expect(studio.getByTestId("studio-revision")).toHaveValue("12000")
    await studio.getByTestId("studio-revision").fill("12500")
    await page.screenshot({ path: info.outputPath("chat-workbook-edit.png"), animations: "disabled" })
    const pending = page.waitForEvent("download", { timeout: 15_000 })
    await studio.getByTestId("studio-download").click()
    const revised = await pending
    expect(revised.suggestedFilename()).toMatch(/-v2\.xlsx$/)
    const result = await JSZip.loadAsync(await readFile(await revised.path()), { checkCRC32: true })
    const updated = await result.file(worksheet)!.async("string")
    expect(updated).toMatch(/<c [^>]*r="B2"[^>]*><v>12500<\/v>/)
    expect(updated).toContain("<f>B2-C2</f>")
    expect(updated).not.toMatch(/<f>B2-C2<\/f>\s*<v>5000<\/v>/)
    expect(result.file(/^xl\/charts\/chart\d+\.xml$/).length).toBeGreaterThan(0)
    await page.reload({ waitUntil: "domcontentloaded" })
    // DOMContentLoaded precedes hydration and the history request. Wait for
    // this turn, then check cardinality and compare the original bytes.
    await expect(bubble(page, prompt)).toHaveCount(1, { timeout: 30_000 })
    await expect(card).toHaveCount(1)
    expect((await download()).equals(original)).toBe(true)
    expect(s.documents.filter(doc => doc.method === "POST")).toHaveLength(1)
    expect(s.events.find(e => e.terminalDoc)).toMatchObject({ renders: 1, fileCount: 1, metered: 1, passed: true })
    expect(s.calls).toEqual([])
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

test("chat workbook revision makes an independent inventory file from the edited request", async ({ page }, info) => {
  const s = await academicSession(page, ["--documents"])
  const updates: string[] = []
  page.on("request", req => {
    if (["PUT", "DELETE"].includes(req.method()) && req.url().includes("/chats/messages/")) updates.push(req.method())
  })
  try {
    const prompt = "Crea un Excel de ejemplo de ventas mensuales, costos y margen bruto."
    const next = "Crea un Excel de inventario para una farmacia con stock y alertas."
    const draft = "Calcula esto después"
    const cards = page.getByTestId("generated-document-card")
    const requests = () => s.documents.filter(doc => doc.method === "POST")
    await s.input.fill(prompt)
    await s.input.press("Enter")
    await expect(cards).toHaveCount(1, { timeout: 30000 })
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(bubble(page, prompt)).toHaveCount(1, { timeout: 30_000 })
    const row = page.getByRole("article", { name: "Mensaje del usuario" }).last()
    await expect(row).toContainText(prompt)
    await s.input.fill(draft)
    await expect(page.getByRole("button", { name: /Reintentar respuesta/ })).toHaveCount(1)
    await expect(page.getByRole("article").filter({ has: cards }).getByRole("button", { name: /Reintentar respuesta/ })).toHaveCount(0)
    await page.getByRole("button", { name: "Revisar instrucción", exact: true }).click()
    await expect(row.locator("textarea")).toBeFocused()
    await expect(row.locator("textarea")).toHaveValue(prompt)
    expect(requests()).toHaveLength(1)
    await row.locator("textarea").fill(next)
    await expect(row).toContainText("conservará la conversación")
    await row.getByRole("button", { name: "Crear otro archivo" }).click()
    await expect(cards).toHaveCount(2, { timeout: 30000 })
    await expect(cards.last()).toContainText("Inventario de farmacia")
    await expect(s.input).toHaveValue(draft)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(bubble(page, prompt)).toHaveCount(1, { timeout: 30_000 })
    await expect(bubble(page, next)).toHaveCount(1)
    await expect(cards).toHaveCount(2)
    await page.screenshot({ path: info.outputPath("workbook-revision.png"), animations: "disabled" })
    for (const [index, name] of ["Ventas", "Inventario"].entries()) {
      const pending = page.waitForEvent("download")
      await cards.nth(index).getByRole("button", { name: /Descargar documento/ }).click()
      const zip = await JSZip.loadAsync(await readFile(await (await pending).path()), { checkCRC32: true })
      expect(await zip.file("xl/workbook.xml")!.async("string")).toContain('name="' + name + '"')
    }
    expect(updates).toEqual([])
    expect(requests()).toHaveLength(2)
    expect(requests()[1].key).not.toBe(requests()[0].key)
    expect(requests()[1].body).toMatchObject({ prompt: next, format: "xlsx", chatId, inputScope: "standalone" })
    expect(requests()[1].body?.files || []).toEqual([])
    expect(JSON.stringify(requests())).not.toContain(draft)
    expect(s.calls).toEqual([])
    expect(s.errors).toEqual([])
  } finally { s.close() }
})

for (const width of [1366, 390]) {
  test("recovers both downloadable cards once after a lost document set at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width < 700 ? 850 : 940 })
    const partial = width < 700
    const s = await academicSession(page, ["--documents", "--document-set", "--drop-doc", ...(partial ? ["--partial-set"] : [])])
    try {
      const prompt = "Crea un documento Word sobre los gastos de oficina con resumen y recomendaciones."
      const cards = page.getByTestId("generated-document-card")
      const summary = partial ? "Entrega parcial. Guardé 2 de 3 archivos." : "Informe y detalle disponibles para descargar."
      await s.input.fill(prompt)
      await s.input.press("Enter")
      await expect(cards).toHaveCount(2, { timeout: 30_000 })
      await expect(page.getByText(summary, { exact: true })).toHaveCount(1)
      expect(s.events.filter(e => e.cutAfterCommit)).toHaveLength(1)
      expect(s.events.filter(e => e.terminalDoc === "final")).toMatchObject([{ metered: 1, models: 1, fileCount: 2 }])
      expect(s.documents.filter(r => r.path.startsWith("/api/doc/")).map(r => r.method)).toEqual(["POST", "GET"])
      expect(s.documents[1].key).toBe(s.documents[0].key)
      await page.reload({ waitUntil: "domcontentloaded" })
      await expect(bubble(page, prompt)).toHaveCount(1)
      await expect(cards).toHaveCount(2)
      await expect(page.getByText(summary, { exact: true })).toHaveCount(1)
      await cards.last().scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath("document-set-" + width + ".png"), animations: "disabled" })
      for (const [i, filename] of ["Informe.docx", "Detalle.xlsx"].entries()) {
        const card = cards.nth(i)
        await expect(card).toContainText(filename)
        const event = page.waitForEvent("download")
        await card.getByRole("button", { name: /Descargar documento/ }).click()
        const download = await event
        expect(download.suggestedFilename()).toBe(filename)
        const zip = await JSZip.loadAsync(await readFile(await download.path()), { checkCRC32: true })
        if (i === 0) expect(await zip.file("word/document.xml")!.async("string")).toContain("Gasto verificado 418")
        else {
          expect(await zip.file("xl/workbook.xml")!.async("string")).toContain('name="Gastos"')
          expect(await zip.file("xl/worksheets/sheet1.xml")!.async("string")).toContain("<v>418</v>")
        }
      }
      expect(s.documents.filter(r => r.method === "POST")).toHaveLength(1)
      expect(s.calls).toEqual([])
      expect(s.errors).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    } finally { s.close() }
  })
}

for (const mode of ["timeout", "no-ack"] as const) test("an unconfirmed Stop is visible and sends the original identity only once, " + mode, async ({ page }) => {
  await page.setViewportSize({ width: mode === "timeout" ? 320 : 1366, height: 844 })
  const state = await setup(page, "text")
  const stops: unknown[] = []
  await page.route("**/ai/stop-stream", async route => {
    stops.push(route.request().postDataJSON())
    if (mode === "timeout") return route.abort("timedout")
    return json(route, { stopped: false, unconfirmed: true })
  })
  try {
    const composer = await open(page)
    const input = composer.locator("textarea")
    await input.fill("Explica brevemente qué significa presupuesto.")
    await input.press("Enter")
    await expect.poll(() => state.calls.length).toBe(1)
    await composer.locator("button.composer-stop-button").click()
    const warning = page.getByTestId("turn-stopped")
    await expect(warning).toContainText("El servidor no confirmó la cancelación")
    await expect(input).toBeEditable()
    expect(stops).toEqual([{ scope: "chat", chatId, streamId: state.calls[0].body.streamId,
      idempotencyKey: state.calls[0].body.idempotencyKey }])
    expect(stops[0]).toHaveProperty("idempotencyKey", expect.any(String))
    expect(state.calls).toHaveLength(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
  } finally { state.releaseFirst() }
})
