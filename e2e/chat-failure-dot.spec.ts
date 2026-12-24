import { expect, test, type Route } from "@playwright/test"

/**
 * The red dot of a chat says that its last task failed. It used to stay for
 * good; now opening the chat, where the failure is explained, takes it away.
 * Real /agentes page over simulated APIs.
 */
test.describe.configure({ timeout: 180_000 })
test.use({ locale: "es-PE", viewport: { width: 1280, height: 800 } })

const user = { id: "owner", name: "Usuario de prueba", email: "qa@example.test", plan: "PRO", isAdmin: false, apiUsage: 0, monthlyLimit: 100_000 }
const at = (minute: number) => `2026-12-24T12:0${minute}:00.000Z`
const chat = (id: string, title: string, minute: number, answer: string, run?: object) => ({
  id, userId: user.id, title, model: "deepseek-v4-flash", createdAt: at(minute), updatedAt: at(minute),
  messages: [
    { id: `${id}-question`, chatId: id, role: "USER", content: "Busca el precio del cobre", timestamp: at(minute) },
    { id: `${id}-answer`, chatId: id, role: "ASSISTANT", content: answer, timestamp: at(minute + 1),
      ...(run ? { agentMetadata: { version: 1, toolCalls: 1, steps: [{ stepIndex: 0, type: "tool_call", toolName: "web_search", status: "completed" }], ...run } } : {}) },
  ],
})
const chats = [
  chat("failed", "Precio del cobre", 1, "No pude terminar la búsqueda.", { status: "failed", stoppedReason: "runtime_budget_exhausted" }),
  chat("handoff", "Transcribe la clase", 2, "Te aviso aquí cuando termine.", { status: "failed", stoppedReason: "media_delivery_handoff" }),
  chat("fine", "Saludos", 3, "Hola, ¿en qué te ayudo?", { status: "completed", stoppedReason: "finalized" }),
]

test("the red dot marks only a real failure, and goes away when the chat is opened", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("auth-token", "simulated-session")
    localStorage.setItem("siragpt.locale", "es")
    document.cookie = "NEXT_LOCALE=es; path=/; samesite=lax"
  })
  await page.route(/\/api\//, async (route: Route) => {
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
    const path = new URL(route.request().url()).pathname.replace(/^\/api(?=\/|$)/, "")
    const opened = chats.find(({ id }) => path === `/chats/${id}`)
    if (opened) return json({ chat: opened })
    if (path === "/chats") return json({ chats: chats.map(row => ({ ...row, messages: row.messages.slice(-1) })), pagination: { page: 1, total: chats.length, pages: 1 } })
    if (path === "/auth/me") return json({ user })
    if (path === "/ai/models") return json({ models: [{ id: "m", name: "deepseek-v4-flash", displayName: "DeepSeek V4 Flash", provider: "DeepSeek", type: "TEXT", isActive: true }] })
    if (path === "/payments/subscription") return json({ plan: "PRO", status: "active", apiUsage: 0, monthlyLimit: 100_000 })
    return json({})
  })
  await page.goto("/agentes", { waitUntil: "domcontentloaded", timeout: 120_000 })

  const row = (title: string) => page.locator(".chat-history-item").filter({ hasText: title })
  const failure = page.getByLabel("Tarea con error")
  await expect(row("Precio del cobre").getByLabel("Tarea con error")).toBeVisible({ timeout: 90_000 })
  await expect(failure).toHaveCount(1)

  await row("Precio del cobre").getByText("Precio del cobre").click()
  await expect(page.getByText("No pude terminar la búsqueda.")).toBeVisible({ timeout: 30_000 })
  await expect(failure).toHaveCount(0)
  await row("Saludos").getByText("Saludos").click()
  await expect(page.getByText("Hola, ¿en qué te ayudo?")).toBeVisible({ timeout: 30_000 })
  await expect(failure).toHaveCount(0)
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(row("Precio del cobre")).toBeVisible({ timeout: 90_000 })
  await expect(failure).toHaveCount(0)
})
