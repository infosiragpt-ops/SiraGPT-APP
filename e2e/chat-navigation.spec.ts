import { expect, test, type Page, type Route } from "@playwright/test"

test.describe.configure({ timeout: 240_000 })
test.use({ locale: "es-PE" })

const at = (second: number) => new Date(Date.UTC(2026, 11, 20, 10, 0, second)).toISOString()
const user = { id: "nav-user", name: "Valeria Castro", email: "valeria@example.com", plan: "PRO", isAdmin: false, isSuperAdmin: false,
  apiUsage: 0, monthlyLimit: 100_000, createdAt: at(0), updatedAt: at(0) }
const model = { id: "nav-model", name: "deepseek/deepseek-v4-pro", displayName: "DeepSeek V4 Pro", provider: "DeepSeek", type: "TEXT" }
const questions = ["¿Cuánto vendimos en julio?", "¿Y en agosto?", "Compara los dos meses", "Resume todo en una tabla"]
const table = "| Mes | Ventas | Costo | Margen |\n| --- | --- | --- | --- |\n| Julio | 10 | 4 | 6 |"
const messages = questions.flatMap((content, index) => [
  { id: `nav-u${index}`, chatId: "nav-chat", role: "USER", content, timestamp: at(index * 2) },
  { id: `nav-a${index}`, chatId: "nav-chat", role: "ASSISTANT", timestamp: at(index * 2 + 1),
    content: index === 3 ? `Aquí está.\n\n${table}` : Array.from({ length: 14 }, (_, line) => `Detalle ${index + 1}.${line + 1} de la respuesta.`).join("\n\n") },
])
const chat = { userId: user.id, id: "nav-chat", title: "Ventas del trimestre", model: model.name, createdAt: at(0), updatedAt: at(9), messages }

// Past forty messages only the ones near the screen are mounted.
const longMessages = Array.from({ length: 30 }, (_, index) => [
  { id: `long-u${index}`, chatId: "nav-chat", role: "USER", content: `Pregunta número ${index + 1}`, timestamp: at(index * 2) },
  { id: `long-a${index}`, chatId: "nav-chat", role: "ASSISTANT", timestamp: at(index * 2 + 1),
    content: index === 29 ? "Aquí está." : Array.from({ length: 3 + index % 7 }, (_, line) => `Detalle ${index + 1}.${line + 1}.`).join("\n\n") },
]).flat()

async function open(page: Page, rows = messages) {
  await page.addInitScript(() => localStorage.setItem("auth-token", "nav-token"))
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
  const handle = (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (path === "/auth/me") return json(route, { user })
    if (path === "/health") return json(route, { status: "healthy" })
    if (path === "/ai/models") return json(route, { models: [model] })
    if (path === "/payments/subscription") return json(route, { plan: "PRO", status: "active", subscription: null, apiUsage: 0, monthlyLimit: 100_000 })
    if (path === "/chats") return json(route, { chats: [{ ...chat, messages: [] }], pagination: { page: 1, limit: 20, total: 1, pages: 1 } })
    if (path === "/chats/nav-chat") return json(route, { chat: { ...chat, messages: rows } })
    return json(route, {})
  }
  await page.route("**/api/**", handle)
  await page.goto("/agentes?id=nav-chat", { waitUntil: "domcontentloaded", timeout: 120_000 })
  await expect(page.locator(".chat-message-scroll-content")).toContainText("Aquí está.", { timeout: 120_000 })
}

test("the index of the conversation takes the reader to a question", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const index = page.getByTestId("conversation-index")
  await expect(index.locator(".conversation-index-marks span")).toHaveCount(4)
  await expect(index.locator(".conversation-index-marks span").last()).toHaveAttribute("data-current", "true")

  const marks = (await index.locator(".conversation-index-marks").boundingBox())!
  const column = (await page.locator('[data-testid="chat-composer-surface"]:visible').boundingBox())!
  expect(marks.x).toBeGreaterThanOrEqual(column.x + column.width)

  await index.hover()
  await index.getByRole("button", { name: questions[1], exact: true }).click()
  await expect(index.locator("ol")).toHaveCount(0)
  // The way there is animated: it ends with the question under the header, and stays.
  const place = async () => (await page.locator('[data-message-id="nav-u1"]').boundingBox())!.y
  await expect.poll(async () => { const y = await place(); return y > 40 && y < 120 }).toBe(true)
  await page.waitForTimeout(600)
  expect(await place()).toBeGreaterThan(40)
  expect(await place()).toBeLessThan(120)
  await expect(index.locator(".conversation-index-marks span").nth(1)).toHaveAttribute("data-current", "true")

  // A phone has no margin for it.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(index).toBeHidden()
})

test("the index reaches a question that is not mounted", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, longMessages)
  const index = page.getByTestId("conversation-index")
  await expect(index.locator(".conversation-index-marks span")).toHaveCount(30)
  const target = page.locator('[data-message-id="long-u4"]')
  await expect(target).toHaveCount(0)
  await index.hover()
  await index.getByRole("button", { name: "Pregunta número 5", exact: true }).click()
  await expect(target).toBeVisible()
  await expect.poll(async () => (await target.boundingBox())?.y ?? 0).toBeLessThan(200)
  await expect.poll(async () => (await target.boundingBox())?.y ?? 0).toBeGreaterThan(40)
})

test("the tools of a table leave its header in sight", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const header = page.locator(".chat-assistant-message th", { hasText: "Margen" })
  await header.hover()
  const tool = page.getByRole("button", { name: "Copiar tabla" })
  await expect(tool).toBeVisible()
  const box = (await tool.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual((await header.boundingBox())!.y + 1)
})

test("Ctrl K also runs actions", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  await page.keyboard.press("Control+k")
  const search = page.locator('[data-chat-search-dialog="1"]')
  await expect(search.getByTestId("search-quick-actions")).toBeVisible()
  await search.getByRole("textbox").fill("tema")
  await expect(search.locator('[data-search-action="theme"]')).toBeVisible()
  const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"))
  await page.keyboard.press("Enter")
  await expect(search).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(!dark)
})
