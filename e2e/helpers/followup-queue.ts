import { expect, type Page, type Route } from "@playwright/test"

export const chatId = "followup-queue-chat"
export const ownerId = "followup-queue-user"
export const queueKey = `sira:chat-composer-queue:v1:${ownerId}`
export const model = { id: "followup-text", name: "deepseek-v4-flash", displayName: "DeepSeek V4 Flash", provider: "DeepSeek", type: "TEXT", isActive: true }
/** The one the other chat uses. */
export const otherModel = { ...model, id: "followup-other", name: "gpt-6-luna", displayName: "GPT 6 Luna", provider: "OpenAI" }
export const audio = { id: "followup-audio", name: "reunion.wav", type: "audio/wav", mimeType: "audio/wav", url: "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=", processingStage: "ready" }

export type StoredMessage = { id: string; chatId: string; role: string; content: string; timestamp: string; files?: unknown[]; metadata?: string }
export type Call = { path: string; body: Record<string, any>; history: string[] }

export async function json(route: Route, value: unknown) {
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(value) })
}

export const otherId = "followup-other-chat"

export async function setup(page: Page, mode: "agent" | "text", includeOther = false, selected = chatId) {
  const messages: StoredMessage[] = [
    { id: "initial-user", chatId, role: "USER", content: mode === "agent" ? "Este es el audio de la reunión." : "Responde en español.", files: mode === "agent" ? [audio] : [], timestamp: "2026-10-24T16:00:00.000Z" },
    { id: "initial-assistant", chatId, role: "ASSISTANT", content: "Listo para ayudarte.", timestamp: "2026-10-24T16:00:01.000Z" },
  ]
  const chat = { id: chatId, userId: ownerId, title: "Seguimiento en el chat", model: model.name, messages, createdAt: "2026-10-24T16:00:00.000Z", updatedAt: "2026-10-24T16:00:01.000Z" }
  const other: typeof chat = { ...chat, id: otherId, title: "Análisis de energía", model: otherModel.name,
    messages: [{ ...messages[1], id: "other-answer", chatId: otherId, content: "Chat de energía listo." }] }
  const listing = includeOther ? [chat, other] : [chat]
  const calls: Call[] = []
  let releaseFirst = () => {}
  const firstFinished = new Promise<void>((resolve) => { releaseFirst = resolve })
  await page.addInitScript(({ chatId, modelName }) => {
    // The presentation preview intentionally runs in an opaque sandbox.
    if (window.top !== window) return
    localStorage.setItem("auth-token", "followup-queue-test-token")
    localStorage.setItem("currentChatId", chatId)
    localStorage.setItem("selectedModel", modelName)
  }, { chatId: selected, modelName: model.name })

  const handler = async (route: Route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (path === "/auth/me") return json(route, { user: { id: ownerId, name: "Prueba de seguimiento", email: "followup@example.com", plan: "PRO", isAdmin: false, isSuperAdmin: false, apiUsage: 0, monthlyLimit: 100000 } })
    if (path === "/health") return req.method() === "HEAD" ? route.fulfill({ status: 204 }) : json(route, { status: "healthy" })
    if (path === "/skills") return json(route, { ok: true, skills: [
      { name: "xlsx", title: "Excel", description: "Hojas de cálculo", source: "builtin" },
      { name: "docx", title: "Word", description: "Documentos de texto", source: "builtin" },
    ] })
    if (path === "/ai/models") return json(route, { models: includeOther ? [model, otherModel] : [model] })
    if (path === "/payments/subscription") return json(route, { plan: "PRO", status: "active", apiUsage: 0, monthlyLimit: 100000 })
    if (path === "/chats") return json(route, req.method() === "POST" ? { chat } : { chats: listing, pagination: { page: 1, total: listing.length, pages: 1 } })
    if (path === `/chats/${chatId}`) return json(route, { chat })
    if (includeOther && path === "/chats/" + otherId) return json(route, { chat: other })
    if (path === "/ai/intent/semantic") return json(route, { ok: true, intent: "text", confidence: 1 })
    if (path === "/agent/task" || path === "/ai/generate") {
      const body = req.postDataJSON()
      const number = calls.length + 1
      const target = includeOther && body.chatId === otherId ? other : chat
      calls.push({ path, body, history: target.messages.map((message) => message.content) })
      if (number === 1) await firstFinished
      const prompt = String(body.goal || body.prompt || "")
      const reply = number === 1 ? "Primer resultado: la reunión trata sobre el presupuesto." : `Seguimiento ${number} completado con el contexto anterior.`
      const key = body.idempotencyKey || req.headers()["idempotency-key"]
      const metadata = key ? JSON.stringify({ idempotencyKey: key }) : undefined
      target.messages.push(
        { id: `user-${number}`, chatId: target.id, role: "USER", content: prompt, timestamp: new Date().toISOString(), metadata },
        { id: `assistant-${number}`, chatId: target.id, role: "ASSISTANT", content: reply, timestamp: new Date().toISOString(), metadata },
      )
      const events = path === "/agent/task" ? [
        { type: "meta", taskId: `followup-task-${number}`, goal: prompt, model: model.name, tools: [] },
        { type: "final_text", markdown: reply },
        { type: "done" },
      ] : [{ content: reply }, "[DONE]"]
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: events.map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`).join("") })
    }
    // Unknown API traffic is also isolated from the real backend.
    return json(route, {})
  }
  await page.route("**/api/**", handler)
  await page.route("http://localhost:5000/**", handler)
  return { calls, messages, releaseFirst, chat, other }
}

export async function open(page: Page, selected = chatId) {
  await page.goto(`/agentes?id=${selected}`, { waitUntil: "domcontentloaded", timeout: 120_000 })
  const composer = page.locator('[data-testid="chat-composer-surface"]:visible').last()
  await expect(composer).toBeVisible({ timeout: 120_000 })
  await expect(page.getByText(selected === chatId ? "Listo para ayudarte." : "Chat de energía listo.", { exact: true })).toBeVisible({ timeout: 30_000 })
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" })
  return composer
}

export function bubble(page: Page, text: string) {
  return page.getByTestId("user-message").filter({ hasText: text })
}
