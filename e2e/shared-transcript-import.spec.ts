import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.use({ locale: "es-PE" })

// Only synthetic grants and mocked API responses in Chromium. The companion
// PostgreSQL suite verifies commits, row locks and lost acknowledgements.
async function sharing(page: Page, type: "complete" | "message", hold?: "read" | "save") {
  const { errors } = await fixture(page)
  const path = type === "complete" ? "/share/demo" : "/share/message/demo"
  const now = new Date().toISOString()
  const userMessage = { id: "q", role: "USER", content: "Pregunta sobre la región", timestamp: now }
  const assistantMessage = { id: "r", role: "ASSISTANT", content: "Respuesta importada [2].", timestamp: now,
    metadata: { webSources: [{ url: "https://docs.example.org/mapa", title: "Mapa regional", readerIndex: 2, truncated: true }] } }
  const chatId = "shared-copy"
  const chat = { id: chatId, userId: "workspace-owner", title: "Regiones", model: "deepseek-v4-flash",
    createdAt: now, updatedAt: now, messages: [userMessage, assistantMessage].map(row => ({ ...row, chatId })) }
  const share = { type, copyIntentId: "demo-copy", ...(type === "message"
    ? { shareId: "demo", userMessage, assistantMessage, originalChatId: "source" }
    : { chat: { id: "source", title: chat.title, originalShareId: "demo", messages: [userMessage, assistantMessage] } }) }
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  const operations: string[] = []
  const posted: unknown[] = []
  await page.route(/\/api\/chats(?:\/shared-copy)?(?:\?.*)?$/, route =>
    route.fulfill({ json: new URL(route.request().url()).pathname.endsWith(chatId) ? { chat } : { chats: [chat] } }))
  await page.route(/\/api\/(?:public\/share\/(?:message\/)?demo|chats\/save-shared)$/, async route => {
    const request = route.request()
    const endpoint = new URL(request.url()).pathname
    operations.push(request.method() + " " + endpoint)
    const save = endpoint.endsWith("/save-shared")
    if (save) posted.push(request.postDataJSON())
    const delayed = hold === (save ? "save" : "read")
    if (delayed) { reached.resolve(); await release.promise }
    try {
      await route.fulfill({ json: save ? { success: true, chatId, reused: false } : share })
    } catch (error) {
      if (!delayed) throw error // an aborted fetch can close before fulfilment
    } finally {
      if (delayed) finished.resolve()
    }
  })
  await page.goto(path, { waitUntil: "domcontentloaded" })
  return { path, share, chatId, errors, operations, posted, reached, release, finished }
}

for (const type of ["complete", "message"] as const) {
  test(type + " imports once, opens the exact conversation and retains safe citations", async ({ page }) => {
    test.setTimeout(100_000)
    await page.setViewportSize(type === "message" ? { width: 390, height: 844 } : { width: 1440, height: 920 })
    const state = await sharing(page, type)
    await expect(page).toHaveURL(/\/agentes\/shared-copy$/, { timeout: 30_000 })
    await page.getByRole("button", { name: "Ver 1 fuente", exact: true }).click({ timeout: 30_000 })
    const item = page.getByRole("link").filter({ hasText: "Mapa regional" })
    await expect(item).toHaveAttribute("href", "https://docs.example.org/mapa")
    await expect(item).toContainText("Fuente 2 · Lectura parcial")
    expect(state.operations).toEqual(["GET /api/public" + state.path, "POST /api/chats/save-shared"])
    expect(state.posted).toEqual([{ shareType: type, shareData: state.share, recipientId: "workspace-owner" }])
    expect(state.errors).toEqual([])
  })
}

for (const hold of ["read", "save"] as const) {
  test("an account change during a pending " + hold + " cannot import into or redirect the new session", async ({ page }) => {
    test.setTimeout(95_000)
    const state = await sharing(page, hold === "read" ? "complete" : "message", hold)
    await state.reached.promise
    try {
      let owner = "new-owner"
      const me = /\/api\/auth\/me(?:\?.*)?$/
      await page.route(me, route => route.fulfill({ json: { user: { id: owner, name: "Usuario de prueba", plan: "PRO" } } }))
      // The original account can come back while the first response is still
      // in flight. Neither identity is a new visit to the shared link.
      for (const id of ["new-owner", "workspace-owner"]) {
        owner = id
        const identity = page.waitForResponse(me, { timeout: 15_000 })
        await page.evaluate(next => {
          localStorage.setItem("auth-token", next)
          window.dispatchEvent(new StorageEvent("storage", { key: "auth-token", newValue: next, storageArea: localStorage }))
        }, owner === "workspace-owner" ? "workspace-fixture" : "new-fixture")
        expect((await (await identity).json()).user.id).toBe(owner)
        await expect(page.getByRole("alert").filter({ hasText: "La sesión cambió" })).toBeVisible()
      }
    } finally {
      state.release.resolve()
    }
    await state.finished.promise
    await expect(page.getByRole("button", { name: "Ir al chat" })).toBeVisible()
    expect(new URL(page.url()).pathname).toBe(state.path)
    expect(await page.evaluate(() => localStorage.getItem("currentChatId"))).not.toBe(state.chatId)
    expect(state.operations).toEqual(["GET /api/public" + state.path, ...(hold === "save" ? ["POST /api/chats/save-shared"] : [])])
    expect(state.errors).toEqual([])
  })
}
