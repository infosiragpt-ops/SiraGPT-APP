import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.use({ locale: "es-PE", viewport: { width: 1440, height: 920 } })

const owner = "workspace-owner", peer = "workspace-peer"
const a = { id: "solar-a", title: "Registro del Sur" }
const b = { id: "solar-b", title: "Apuntes del Oeste" }
const c = { id: "solar-c", title: "Cuaderno del Este" }
const partial = "Avance privado del cálculo solar"
const draft = "Borrador sin enviar de la primera cuenta"
const file = "balance-oeste.txt"
const prompt = "Resume las variaciones del trimestre en una frase."

// Only the generation transport is held open. The real parser must receive
// an acceptance, write its own receipt and render one unfinished answer.
type StreamWindow = typeof window & { sessionTest: { posts: string[]; key: string; cancelled: number } }
async function holdAnswer(page: Page) {
  await page.addInitScript(text => {
    if (window !== top || !["localhost", "127.0.0.1"].includes(location.hostname)) return
    const ledger = { posts: [] as string[], key: "", cancelled: 0 }
    ;(window as StreamWindow).sessionTest = ledger
    const transport = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      const method = init?.method ?? (input instanceof Request ? input.method : "GET")
      if (url.pathname !== "/api/ai/generate" || method !== "POST") return transport(input, init)
      const body = typeof init?.body === "string" ? JSON.parse(init.body)
        : input instanceof Request ? await input.clone().json() : {}
      ledger.posts.push(body.chatId)
      if (ledger.posts.length > 1) return Response.json({ error: "unexpected_second_turn" }, { status: 409 })
      ledger.key = body.idempotencyKey
      const stream = "sr1.c3RyZWFtLWE." + "a".repeat(43)
      let ping: number
      const codec = new TextEncoder()
      const sse = new ReadableStream<Uint8Array>({
        start(writer) {
          const frame = "id: " + stream + ":1\ndata: " + JSON.stringify({ content: text }) + "\n\n"
          writer.enqueue(codec.encode(frame))
          // Match the normal SSE heartbeat while the file picker is open.
          ping = window.setInterval(() => writer.enqueue(codec.encode(": ping\n\n")), 5000)
        },
        cancel() { window.clearInterval(ping); ledger.cancelled++ },
      })
      return new Response(sse, { headers: {
        "Content-Type": "text/event-stream", "X-Stream-Replay": "get",
        "X-Stream-Id": stream, "X-Stream-Cursor": stream + ":0",
      } })
    }
  }, partial)
}

test("switching profiles detaches an accepted turn while normal chat navigation keeps it alive",
  async ({ page, context }, info) => {
    test.setTimeout(125_000)
    await holdAnswer(page)
    const { editor, errors, uploads, sent, calls } = await fixture(page, "PRO", owner, [a, b])
    const sibling = await context.newPage()
    await sibling.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<p>Sesión de prueba</p>" }))
    await sibling.goto("/switch-account")
    let actor = owner
    let identifying = false
    const verify = Promise.withResolvers<void>()
    await page.route("**/api/auth/me", async route => {
      const id = actor
      if (id === peer) {
        identifying = true
        await verify.promise
      }
      return route.fulfill({ json: { user: {
        id, name: "Perfil de prueba", email: "local@example.test", plan: "PRO", isAdmin: false,
      } } })
    })
    await page.route(/\/api\/chats(?:\/[\w-]+)?(?:\?.*)?$/, async route => {
      if (route.request().method() !== "GET") return route.fallback()
      const path = new URL(route.request().url()).pathname
      const chats = (actor === peer ? [c] : [a, b]).map(chat => ({
        ...chat, userId: actor, model: "deepseek-v4-flash", createdAt: new Date().toISOString(), messages: [],
      }))
      if (path === "/api/chats") return route.fulfill({ json: { chats, pagination: { page: 1, pages: 1, total: chats.length } } })
      const chat = chats.find(item => path === "/api/chats/" + item.id)
      if (!chat) return route.fulfill({ status: 404, json: { error: "not_found" } })
      return route.fulfill({ json: { chat } })
    })
    const row = (chat: typeof a) => page.locator('[data-chat-row-id="' + chat.id + '"]:visible').first()
    const select = async (chat: typeof a) => {
      // Switching a profile mounts a new workspace. Wait for its own list
      // before timing interaction with the button, then verify activation.
      await expect(row(chat)).toBeVisible({ timeout: 25_000 })
      await row(chat).click()
      await expect(row(chat)).toHaveAttribute("data-active", "true", { timeout: 25_000 })
    }
    const answer = page.locator("[data-message-id]").filter({ hasText: partial }).first()
    const attachment = page.locator(".composer-attachment-rail").filter({ hasText: file })
    const draftKey = "sira:chat-draft:" + owner + ":" + b.id
    const savedDraft = () => page.evaluate(key => localStorage.getItem(key), draftKey)
    const flight = () => page.evaluate(({ owner, id }) => {
      const { posts, key, cancelled } = (window as StreamWindow).sessionTest
      const slot = "sira:pending-turn:v2:" + JSON.stringify(owner) + ":" + JSON.stringify([id, key])
      const turn = JSON.parse(localStorage.getItem(slot) ?? "null")
      return { posts, cancelled, policy: turn?.retryPolicy, kind: turn?.terminalKind,
        matching: !!key && turn?.ownerId === owner && turn?.chatId === id && turn?.idempotencyKey === key }
    }, { owner, id: a.id })
    const accepted = { posts: [a.id], cancelled: 0, kind: "turn_accepted", policy: "manual", matching: true }
    const blank = async () => {
      for (const text of [prompt, partial, a.title, b.title]) await expect(page.locator("body")).not.toContainText(text)
      await expect(attachment).toHaveCount(0)
      await expect.poll(() => page.locator("textarea").evaluateAll((nodes, draft) =>
        nodes.some(node => (node as HTMLTextAreaElement).value === draft), draft)).toBe(false)
    }
    try {
      await select(a)
      await editor.fill(prompt)
      await editor.press("Enter")
      await expect(answer).toBeVisible({ timeout: 25_000 })
      await expect.poll(flight).toEqual(accepted)
      await select(b)
      await expect(answer).toHaveCount(0)
      await editor.fill(draft)
      await expect.poll(savedDraft).toBe(draft)
      await select(a)
      await expect(answer).toBeVisible()
      await expect(editor).toHaveValue("")
      expect(await flight()).toEqual(accepted)

      await select(b)
      await expect(editor).toHaveValue(draft)
      await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).click()
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("menuitem", { name: /Subir documento/ }).click(),
      ])
      await chooser.setFiles({ name: file, mimeType: "text/plain", buffer: Buffer.from("Tabla ficticia") })
      await expect(attachment).toBeVisible()
      await expect.poll(() => uploads.length).toBe(1)
      await expect(editor).toHaveValue(draft)

      // A real storage event in this tab, held before the next identity is confirmed.
      actor = peer
      await sibling.evaluate(() => localStorage.setItem("auth-token", "synthetic-peer"))
      await expect.poll(() => identifying).toBe(true)
      await blank()
      await expect.poll(flight).toEqual({ ...accepted, cancelled: 1 })
      verify.resolve()
      await select(c)
      await expect(editor).toHaveValue("")
      await blank()
      await page.screenshot({ path: info.outputPath("peer-workspace.png"), animations: "disabled" })

      actor = owner
      await sibling.evaluate(() => localStorage.setItem("auth-token", "synthetic-owner-return"))
      await select(b)
      await expect(editor).toHaveValue(draft)
      await expect(attachment).toHaveCount(0)
      await page.evaluate(() => window.dispatchEvent(new Event("online")))
      expect(await flight()).toEqual({ ...accepted, cancelled: 1 })
      expect(uploads).toHaveLength(1)
      expect(calls.filter(call => call.path === "/ai/generate/replay")).toEqual([])
      for (const path of ["/ai/generate", "/ai/stop-stream", "/agent/task", "/chats"]) expect(sent(path)).toEqual([])
      expect(errors).toEqual([])
    } finally {
      verify.resolve()
      await sibling.close()
    }
  })
