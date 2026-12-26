import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

/**
 * What a message that speaks of articles does on the real screen, in a chat
 * that already talked about something. Only the server is simulated: the
 * reading of the picked model, the search and the answer of the chat.
 */
test.describe.configure({ timeout: 120_000 })
test.use({ viewport: { width: 1280, height: 900 }, actionTimeout: 15_000 })

const CHAT = "plants-chat"
const row = (id: string, role: string, content: string) => ({ id, role, content, chatId: CHAT, timestamp: new Date().toISOString(), files: "[]" })

async function open(page: Page, said: { search: string | null; others?: boolean }, chat = true) {
  const messages = [row("q1", "USER", "explícame la fotosíntesis"), row("a1", "ASSISTANT", "La fotosíntesis convierte la luz en energía química.")]
  const state = await fixture(page, "PRO", "workspace-owner", [{ id: CHAT, title: "La fotosíntesis", messages } as { id: string; title: string }])
  let hold: Promise<void> | undefined
  await page.route("**/api/ai/intent/articles", async route => {
    state.calls.push({ path: "/ai/intent/articles", method: "POST", body: route.request().postDataJSON() })
    await hold
    await route.fulfill({ json: said }).catch(() => {}) // the page may have stopped it
  })
  await page.route("**/api/search/agentic", route => {
    const body = route.request().postDataJSON()
    state.calls.push({ path: "/search/agentic", method: "POST", body })
    const metadata = { source: "agent-task", kind: "research", taskId: "search-1", displayGoal: body.query }
    return route.fulfill({ status: 202, json: { ok: true, taskId: "search-1", chatId: CHAT, userMessageId: "q2", assistantMessageId: "a2", content: "", metadata } })
  })
  if (chat) {
    await page.locator(`[data-chat-row-id="${CHAT}"]:visible`).first().click()
    await expect(page.getByText("La fotosíntesis convierte la luz")).toBeVisible({ timeout: 30_000 })
  }
  return {
    ...state,
    wait() { let go!: () => void; hold = new Promise(resolve => { go = resolve }); return go },
    async send(text: string) { await state.editor.fill(text); await state.editor.press("Enter") },
    /** Where the message went, in order. */
    went: () => state.calls.filter(({ path, method }) => method === "POST" && ["/ai/intent/articles", "/search/agentic", "/ai/generate"].includes(path)).map(({ path }) => path),
  }
}

test("«sobre eso» is searched with what the chat says", async ({ page }) => {
  const { send, sent, went, errors } = await open(page, { search: "10 artículos científicos sobre la fotosíntesis" })
  await send("busca 10 artículos científicos sobre eso")
  await expect.poll(went, { timeout: 20_000 }).toEqual(["/ai/intent/articles", "/search/agentic"])
  expect(sent("/ai/intent/articles")[0].body).toMatchObject({ prompt: "busca 10 artículos científicos sobre eso", chatId: CHAT })
  // The chat keeps the words of the person.
  expect(sent("/search/agentic")[0].body).toMatchObject({ query: "busca 10 artículos científicos sobre eso", topic: "10 artículos científicos sobre la fotosíntesis", topK: 10, chatId: CHAT })
  await expect(page.locator(".chat-user-bubble-inner").last()).toHaveText("busca 10 artículos científicos sobre eso")
  expect(errors).toEqual([])
})

test("one that says its topic is searched at once", async ({ page }) => {
  const { send, sent, went } = await open(page, { search: "" })
  await send("busca 5 artículos científicos sobre gestión administrativa")
  await expect.poll(went, { timeout: 20_000 }).toEqual(["/search/agentic"])
  expect(sent("/search/agentic")[0].body).not.toHaveProperty("topic")
})

for (const [name, text, asked] of [
  ["about the articles of the chat", "dame los artículos en formato APA 7", true],
  ["about their own thesis", "quiero hacer mi tesis", false],
  ["long, with a link", `necesito un resumen de este artículo científico https://ejemplo.org/articulo ${"La planta absorbe la luz del sol. ".repeat(20)}`.trim(), false],
] as const) {
  test(`a message ${name} is answered in the chat`, async ({ page }) => {
    const { send, sent, went, errors } = await open(page, { search: "" })
    await send(text)
    await expect.poll(went, { timeout: 20_000 }).toEqual([...(asked ? ["/ai/intent/articles"] : []), "/ai/generate"])
    expect(sent("/ai/generate")[0].body).toMatchObject({ prompt: text, chatId: CHAT })
    expect(errors).toEqual([])
  })
}

test("the first message of a chat that says no topic is answered there, with a question", async ({ page }) => {
  const { send, sent, went } = await open(page, { search: "" }, false)
  await send("busca artículos en scielo")
  await expect.poll(went, { timeout: 20_000 }).toEqual(["/ai/intent/articles", "/ai/generate"])
  expect(sent("/ai/intent/articles")[0].body).not.toHaveProperty("chatId")
})

test("Stop while it is read gives the message back, and nothing is searched", async ({ page }) => {
  const { send, went, wait, editor } = await open(page, { search: "fotosíntesis" })
  const go = wait()
  await send("busca 10 artículos científicos sobre eso")
  await expect.poll(went, { timeout: 20_000 }).toEqual(["/ai/intent/articles"])
  await page.getByRole("button", { name: /^Detener/ }).click()
  await expect(editor).toHaveValue("busca 10 artículos científicos sobre eso")
  go()
  await page.waitForTimeout(500)
  expect(went()).toEqual(["/ai/intent/articles"])
})
