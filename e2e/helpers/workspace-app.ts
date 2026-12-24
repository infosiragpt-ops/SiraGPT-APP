import { expect, type Page, type Route } from "@playwright/test"

const model = { id: "sira-test", name: "deepseek-v4-flash", displayName: "DeepSeek V4 Flash", provider: "DeepSeek", type: "TEXT", isActive: true }
export const source = { url: "https://docs.example.org/atlas", title: "Atlas solar del sur", domain: "docs.example.org", snippet: "Resumen de prueba." }
type Entry = { id: string; text: string; category: string }
type WorkspaceCall = { path: string; method: string; body: Record<string, unknown> }

/** The browser has one button. Reading and the live page are two of its views. */
export function browserView(page: Page, name: "Proyecto" | "Lectura" | "Interactivo") {
  return page.getByRole("group", { name: "Vistas del navegador" }).getByRole("button", { name, exact: true })
}

/** Reading, from the home action or from the browser of the conversation. */
export async function openReader(page: Page) {
  const action = page.getByTestId("workspace-search")
  if (await action.isVisible()) return action.click()
  await page.getByTestId("chat-browser-button").click()
  await browserView(page, "Lectura").click()
}

/** Memory is kept in Ajustes → Capacidades. */
export async function openMemory(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("sira:open-settings", { detail: { section: "capabilities" } })))
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  return dialog
}

export async function fixture(page: Page, plan = "PRO", owner = "workspace-owner",
  visible?: readonly { id: string; title: string }[]) {
  const start = await prepareWorkspace(page, plan, owner, visible)
  return start("/agentes")
}

// Install the common API doubles first, then let a scenario mount its
// loopback routes before the first request to the chosen conversation.
export async function prepareWorkspace(page: Page, plan: string, owner: string,
  visible?: readonly { id: string; title: string }[]) {
  const now = new Date().toISOString()
  const user = { id: owner, name: "Marina López", email: "marina@example.test", plan, isAdmin: false }
  const chat = { id: "workspace-chat", userId: owner, title: "Energía solar", model: model.name, messages: [], createdAt: now, updatedAt: now }
  const chats = visible ? visible.map(row => ({ ...chat, ...row })) : [chat]
  const calls: WorkspaceCall[] = []
  const messages: Entry[] = []
  const uploads: string[] = []
  const errors: string[] = []
  let memoryUnavailable = false
  let slowRelease!: () => void
  const slow = new Promise<void>(resolve => { slowRelease = resolve })
  await page.addInitScript(name => {
    // addInitScript also runs on child navigations. Never write the test
    // session into an embedded app, which may have an opaque origin.
    if (window !== window.top || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return
    localStorage.setItem("auth-token", "workspace-fixture")
    localStorage.setItem("selectedModel", name)
    localStorage.setItem("theme", "light")
  }, model.name)
  page.on("pageerror", e => errors.push(e.message))
  await page.route("**/*", async (route: Route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) return route.abort()
    if (!url.pathname.startsWith("/api/")) return route.continue()
    const path = url.pathname.slice(4)
    const method = request.method()
    const body = request.postData()?.startsWith("{") ? request.postDataJSON() : {}
    const json = (data: unknown, status = 200) => route.fulfill({ status, json: data })
    calls.push({ path, method, body })
    if (path === "/auth/me") return json({ user })
    if (path === "/health") return json({ status: "healthy" })
    if (path === "/ai/models") return json({ models: [model] })
    if (path === "/payments/subscription") return json({ plan, status: "active", apiUsage: 0, monthlyLimit: 100000 })
    if (path === "/chats") return json(method === "POST" ? { chat } : { chats, pagination: { page: 1, total: chats.length, pages: 1 } })
    if (visible) {
      const detail = chats.find(row => path === "/chats/" + row.id)
      if (detail) return json({ chat: detail })
    }
    if (path === "/chats/" + chat.id) return json({ chat })
    if (path === "/codex/access") return json({ enabled: true, canRun: true })
    if (path === "/codex/projects") return json({ projects: [] })
    if (path === "/files/upload") {
      const multipart = request.postDataBuffer()?.toString() || ""
      uploads.push(multipart)
      const name = multipart.match(/filename="([^"]+)"/)?.[1]
      return json({ files: [{ id: "file-fixture", success: true, name, originalName: name,
        size: 120, type: "text/plain", processingStage: "ready", url: "/api/files/file-fixture" }] }, 202)
    }
    if (path === "/memory/consolidation") return json({ enabled: false, reports: [] })
    if (path === "/memory/status") return json({ stats: { total: messages.length } })
    if (path === "/memory") {
      if (memoryUnavailable) return json({ error: "memory_unavailable" }, 503)
      if (method === "POST") {
        const entry = { id: "m" + messages.length, text: body.text, category: body.category }
        messages.push(entry)
        return json({ entry, created: true }, 201)
      }
      return json({ entries: messages, stats: { total: messages.length } })
    }
    if (path === "/memory/m0" && method === "PATCH") {
      messages[0].text = body.text
      return json({ entry: messages[0] })
    }
    if (path === "/memory/m0" && method === "DELETE") {
      messages.shift()
      return json({ ok: true })
    }
    if (path === "/search/reader") {
      if (body.value === "espera") await slow
      if (body.value === "cuota") return json({ error: "E_QUOTA" }, 429)
      if (body.kind === "search") return json({ kind: "search", query: body.value, results: [source] })
      if (body.value === "https://docs.example.org/detalle") return json({
        ...source, kind: "page", url: body.value, truncated: false,
        text: "Energía **solar** y eólica.\n\n" + "Párrafo del informe local.\n\n".repeat(44) +
          "Más [energía solar](/segunda) en el sur.",
      })
      return json({ ...source, kind: "page", url: body.value, truncated: true,
        text: "## Datos de prueba\nTexto del atlas. [Relacionado](/otra)\n![Seguimiento](https://example.org/tracker)\n<script>malicious()</script>" })
    }
    if (path === "/ai/intent/semantic") return json({ ok: true, intent: "text", confidence: 1 })
    if (path === "/ai/generate") {
      return route.fulfill({ contentType: "text/event-stream", body: 'data: {"content":"Leí la fuente de prueba."}\n\ndata: [DONE]\n\n' })
    }
    return json({})
  })
  return async (path: string) => {
    await page.goto(path, { waitUntil: "domcontentloaded" })
    const editor = page.getByTestId("chat-composer-surface").locator("textarea")
    await expect(editor).toBeVisible({ timeout: 90_000 })
    const sent = (route: string) => calls.filter(c => c.method === "POST" && c.path === route)
    return { calls, sent, editor, messages, errors, uploads, slowRelease, failMemory: (v: boolean) => { memoryUnavailable = v } }
  }
}
