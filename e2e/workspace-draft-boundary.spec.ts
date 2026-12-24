import { expect, test } from "@playwright/test"
import { fixture, source } from "./helpers/workspace-app"

test.use({ locale: "es-PE", viewport: { width: 1440, height: 900 } })

test("pending recovery cancels an old history read across A → B → A and sends only after a fresh read",
  async ({ page, context }) => {
    test.setTimeout(110_000)
    const a = "workspace-owner", b = "workspace-peer"
    const chatId = "qa-pending-history", key = "chat-send-qa-pending"
    const prompt = "Resume los datos ficticios del paisaje."
    const draftA = "Texto sin enviar de la primera cuenta"
    const draftB = "Texto sin enviar de la segunda cuenta"
    const state = await fixture(page, "PRO", a, [])
    const sibling = await context.newPage()
    let actor = a
    const history: string[] = []
    let releaseOld!: () => void, releaseFresh!: () => void
    const old = new Promise<void>(resolve => { releaseOld = resolve })
    const fresh = new Promise<void>(resolve => { releaseFresh = resolve })
    let deliveredLate = false, cancelled = false

    // The sibling changes only the shared session. Authentication, the
    // chat service and SSE responses come from local fixtures throughout.
    await sibling.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<p>Prueba local</p>" }))
    await sibling.goto("/switch-account")
    const switchTo = async (id: string, draft: string) => {
      actor = id
      await sibling.evaluate(id => localStorage.setItem("auth-token", "synthetic-" + id), id)
      await expect(state.editor).toHaveValue(draft, { timeout: 20_000 })
    }
    await page.route("**/api/auth/me", route => route.fulfill({ json: { user: {
      id: actor, name: "Prueba local", email: "example@example.test", plan: "PRO", isAdmin: false,
    } } }))
    await page.route("**/api/chats/" + chatId, async route => {
      if (route.request().method() !== "GET" || state.sent("/ai/generate").length) return route.fallback()
      const userId = actor
      const first = history.push(userId) === 1
      await (first ? old : fresh)
      try {
        await route.fulfill({ json: { chat: {
          id: chatId, userId, title: "Paisaje", model: "deepseek-v4-flash", messages: [],
        } } })
      } catch (error) {
        // Chromium may have closed the intercepted request on cancellation.
        if (!first || !cancelled) throw error
      } finally {
        if (first) deliveredLate = true
      }
    })
    const pendingKey = (owner: string) =>
      "sira:pending-turn:v2:" + JSON.stringify(owner) + ":" + JSON.stringify([chatId, key])
    const slotA = pendingKey(a), slotB = pendingKey(b)
    const load = (slot: string) => page.evaluate(k => localStorage.getItem(k), slot)
    try {
      await state.editor.fill(draftA)
      await expect.poll(() => load("sira:chat-draft:" + a + ":__new__")).toBe(draftA)
      await page.evaluate(({ a, b, chatId, key, prompt, draftB, slotA, slotB }) => {
        // Observe the live signal without replacing the transport or
        // releasing either response. Interception can delay requestfailed.
        const fetch = window.fetch.bind(window)
        window.fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input), location.href)
          if (url.pathname === "/api/chats/" + chatId) {
            const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
            signal?.addEventListener("abort", () => { document.documentElement.dataset.historyAborted = "1" }, { once: true })
          }
          return fetch(input, init)
        }
        const common = {
          chatId, idempotencyKey: key, createdAt: new Date().toISOString(), attempts: 0, maxAttempts: 5,
          intentOverride: "text", requestEnvelope: { provider: "DeepSeek", model: "deepseek-v4-flash", permission: "default" },
        }
        localStorage.setItem("sira:chat-draft:" + b + ":__new__", draftB)
        localStorage.setItem(slotB, JSON.stringify({
          ...common, id: "pending-b", ownerId: b, content: "Otra solicitud privada", retryPolicy: "manual",
        }))
        localStorage.setItem(slotA, JSON.stringify({
          ...common, id: "pending-a", ownerId: a, streamId: "qa-restore-a", content: prompt, retryPolicy: "automatic",
        }))
        window.dispatchEvent(new Event("online"))
      }, { a, b, chatId, key, prompt, draftB, slotA, slotB })
      const originalA = await load(slotA), originalB = await load(slotB)
      expect(originalA).toBeTruthy()
      expect(originalB).toBeTruthy()
      await expect.poll(() => history, { timeout: 20_000 }).toEqual([a])
      await switchTo(b, draftB)
      await expect(page.locator("html")).toHaveAttribute("data-history-aborted", "1")
      cancelled = true
      expect(await load(slotA)).toBe(originalA)
      expect(await load(slotB)).toBe(originalB)
      await expect(page.getByText(prompt, { exact: true })).toHaveCount(0)
      await switchTo(a, draftA)
      releaseOld()
      await expect.poll(() => deliveredLate).toBe(true)
      await expect.poll(() => history, { timeout: 20_000 }).toEqual([a, a])
      expect(state.sent("/ai/generate")).toHaveLength(0)
      expect(await load(slotA)).toBe(originalA)
      releaseFresh()
      await expect.poll(() => load(slotA), { timeout: 20_000 }).toBeNull()
      expect(state.sent("/ai/generate").map(call => call.body)).toEqual([expect.objectContaining({
        prompt, chatId, idempotencyKey: key, streamId: "qa-restore-a",
      })])
      expect(await load(slotB)).toBe(originalB)
      await expect(state.editor).toHaveValue(draftA)
      for (const path of ["/agent/task", "/files/upload", "/chats"]) expect(state.sent(path)).toEqual([])
      expect(state.errors).toEqual([])
    } finally {
      releaseOld()
      releaseFresh()
      await sibling.close()
    }
  })

test("deleting from the sidebar cancels a recovery GET even when removing the pending turn initially fails",
  async ({ page }, info) => {
    test.setTimeout(110_000)
    const state = await fixture(page)
    const owner = "workspace-owner", peer = "workspace-peer", target = "workspace-chat"
    const control = "qa-answered-elsewhere", key = "chat-send-qa-delete"
    const slot = (account: string, chat: string) =>
      "sira:pending-turn:v2:" + JSON.stringify(account) + ":" + JSON.stringify([chat, key])
    const pending = (account: string, chatId: string, content: string) => JSON.stringify({
      id: "pending-" + account + "-" + chatId, chatId, content, ownerId: account, idempotencyKey: key,
      streamId: "stream-" + chatId, createdAt: new Date().toISOString(), attempts: 0, maxAttempts: 5,
      retryPolicy: "automatic", intentOverride: "text",
      requestEnvelope: { provider: "DeepSeek", model: "deepseek-v4-flash", permission: "default" },
    })
    const load = (name: string) => page.evaluate(k => localStorage.getItem(k), name)
    const own = slot(owner, target), other = slot(peer, target)
    const draft = pending(owner, target, "Turno cancelado sobre energía")
    const foreign = pending(peer, target, "Borrador privado de otra cuenta")
    const row = page.locator('[data-chat-row-id="' + target + '"]:visible').first()
    await expect(row).toBeVisible()
    const history = Promise.withResolvers<void>()
    const deletion = Promise.withResolvers<void>()
    const calls: string[] = []
    let attemptedLateResponse = false
    await page.route("**/api/chats/" + target, async route => {
      const method = route.request().method()
      calls.push(method)
      if (method === "DELETE") {
        await deletion.promise
        return route.fulfill({ json: { success: true, ok: true } })
      }
      if (method !== "GET") return route.fallback()
      await history.promise
      try {
        await route.fulfill({ json: { chat: { id: target, userId: owner, title: "Energía solar", messages: [] } } })
      } catch (error) {
        // Chromium may have already closed the intercepted request.
        if (await page.locator("html").getAttribute("data-history-aborted") !== "1") throw error
      } finally { attemptedLateResponse = true }
    })
    const question = "Petición ya respondida"
    await page.route("**/api/chats/" + control, route => {
      calls.push(route.request().method() + " control")
      const shared = { chatId: control, metadata: { idempotencyKey: key } }
      return route.fulfill({ json: { chat: { id: control, userId: owner, title: "Control", messages: [
        { ...shared, id: "q", role: "USER", content: question },
        { ...shared, id: "a", role: "ASSISTANT", content: "Respuesta previa." },
      ] } } })
    })
    try {
      await page.evaluate(({ target, own, other, draft, foreign }) => {
        const fetch = window.fetch.bind(window)
        window.fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input), location.href)
          const method = init?.method ?? (input instanceof Request ? input.method : "GET")
          if (method === "GET" && url.pathname === "/api/chats/" + target) {
            const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
            signal?.addEventListener("abort", () => { document.documentElement.dataset.historyAborted = "1" }, { once: true })
          }
          return fetch(input, init)
        }
        const remove = Storage.prototype.removeItem
        Storage.prototype.removeItem = function (key) {
          if (this === localStorage && key === own) {
            Storage.prototype.removeItem = remove
            document.documentElement.dataset.blockedRemoval = "1"
            throw new DOMException("Almacenamiento temporalmente bloqueado", "SecurityError")
          }
          return remove.call(this, key)
        }
        localStorage.setItem(other, foreign)
        localStorage.setItem(own, draft)
        window.dispatchEvent(new Event("online"))
      }, { target, own, other, draft, foreign })
      await expect.poll(() => calls, { timeout: 20_000 }).toEqual(["GET"])
      await row.hover()
      await row.locator("..").getByRole("button", { name: "Acciones del chat" }).click()
      await page.getByRole("menuitem", { name: "Eliminar", exact: true }).click()
      const dialog = page.getByRole("alertdialog")
      await expect(dialog).toContainText("Energía solar")
      await dialog.getByRole("button", { name: "Eliminar", exact: true }).click()
      await expect.poll(() => calls).toEqual(["GET", "DELETE"])
      await expect(page.locator("html")).toHaveAttribute("data-blocked-removal", "1")
      await expect(page.locator("html")).toHaveAttribute("data-history-aborted", "1")
      expect(await load(own)).toBe(draft)
      expect(await load(other)).toBe(foreign)
      deletion.resolve()
      await expect(row).toHaveCount(0)
      await expect.poll(() => load(own)).toBeNull()
      history.resolve()
      await expect.poll(() => attemptedLateResponse).toBe(true)
      // A separate, already answered turn proves another recovery pass ran.
      const receipt = slot(owner, control)
      await page.evaluate(({ receipt, answered }) => {
        localStorage.setItem(receipt, answered)
        window.dispatchEvent(new Event("online"))
      }, { receipt, answered: pending(owner, control, question) })
      await expect.poll(() => load(receipt), { timeout: 20_000 }).toBeNull()
      expect(calls).toEqual(["GET", "DELETE", "GET control"])
      expect(await load(own)).toBeNull()
      expect(await load(other)).toBe(foreign)
      await expect(row).toHaveCount(0)
      await expect(state.editor).toHaveValue("")
      await expect(page.getByText("Turno cancelado sobre energía", { exact: true })).toHaveCount(0)
      for (const path of ["/ai/generate", "/ai/stop-stream", "/agent/task", "/chats"]) expect(state.sent(path)).toEqual([])
      expect(state.errors).toEqual([])
      await page.screenshot({ path: info.outputPath("deleted-during-recovery.png") })
    } finally {
      history.resolve()
      deletion.resolve()
    }
  })

test("a bookmarked page cited in a new chat stays out of a different conversation", async ({ page }) => {
  test.setTimeout(100_000)
  const { editor, sent, errors } = await fixture(page)
  const history = page.getByTestId("workspace-search-chats")
  const collapsed = page.locator('[data-sidebar-collapsed-search="1"]')
  await expect(history).toBeVisible()
  const prefix = "sira:chat-draft:workspace-owner:"
  const existing = "Mi borrador anterior"
  const initial = "Cita esta página"
  const note = initial + "\nFuente " + source.url
  await page.evaluate(({ prefix, existing }) =>
    localStorage.setItem(prefix + "workspace-chat", existing), { prefix, existing })
  let reads = 0
  await page.route(/\/api\/memory\/links\?confirmAccount=1$/, route => {
    reads++
    expect(route.request().headers()["x-memory-account"]).toBe("workspace-owner")
    return route.fulfill({ json: { account: "workspace-owner", links: [source.url], truncated: false } })
  })
  await editor.fill(initial)
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  await reader.getByTestId("reader-saved").click()
  await reader.getByRole("button", { name: "Usar en el chat" }).click()
  if (await reader.isVisible()) await reader.getByRole("button", { name: "Cerrar navegador" }).click()
  await expect(editor).toHaveValue(note)
  const web = page.getByLabel("Cerrar búsqueda web", { exact: true })
  await expect(web).toHaveCount(1)
  await expect(collapsed).toBeVisible()
  await page.getByRole("button", { name: /Expandir barra lateral/ }).click()
  await expect(history).toBeVisible()
  await page.getByTestId("workspace-coding").click()
  await expect(page.getByTestId("workspace-coding")).toHaveAttribute("aria-pressed", "true")
  await history.click()
  await page.locator('[data-chat-search-dialog="1"]').getByText("Energía solar", { exact: true }).click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem("currentChatId"))).toBe("workspace-chat")
  await expect.poll(async () => ({
    text: await editor.inputValue(),
    web: await web.count(),
    mode: await page.getByTestId("workspace-chat").getAttribute("aria-pressed"),
    ...await page.evaluate(key => ({
      original: localStorage.getItem(key + "__new__"), other: localStorage.getItem(key + "workspace-chat"),
    }), prefix),
  })).toEqual({ text: existing, web: 0, mode: "true", original: note, other: existing })
  await expect(history).toBeVisible()
  await editor.fill("Cambio propio")
  await page.locator('[data-sidebar-new-agent="true"]').click()
  await expect(editor).toHaveValue(note)
  await expect(page.getByTestId("workspace-coding")).toHaveAttribute("aria-pressed", "true")
  await expect(web).toHaveCount(1)
  await expect(history).toBeVisible()
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key + "workspace-chat"), prefix)).toBe("Cambio propio")
  expect(reads).toBe(1)
  for (const path of ["/ai/generate", "/agent/task", "/search/reader", "/memory", "/agent-computer/sessions", "/chats"]) {
    expect(sent(path)).toEqual([])
  }
  expect(errors).toEqual([])
})
