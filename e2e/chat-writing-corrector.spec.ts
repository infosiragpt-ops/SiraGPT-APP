import { expect, test, type Page, type Route } from "@playwright/test"

test.describe.configure({ timeout: 120_000 })
test.use({ locale: "es-PE" })

const at = (minute: number) => `2026-12-25T10:${String(minute).padStart(2, "0")}:00.000Z`
const user = { id: "writer", name: "Valeria Castro", email: "valeria@example.com", plan: "PRO", isAdmin: false, isSuperAdmin: false, apiUsage: 0, monthlyLimit: 100_000, createdAt: at(0), updatedAt: at(0) }
const model = { id: "luna", name: "gpt-6-luna", displayName: "GPT 6 Luna", provider: "OpenAI", type: "TEXT", contextLength: 500_000 }
const chat = {
  id: "writing-chat", userId: user.id, title: "Logo de la tienda", model: model.name, createdAt: at(1), updatedAt: at(2),
  messages: [
    { id: "ask", chatId: "writing-chat", role: "USER", content: "¿Cómo se llama la tienda?", timestamp: at(1) },
    { id: "answer", chatId: "writing-chat", role: "ASSISTANT", content: "La tienda se llama Zapatelia y vende zapatillas.", timestamp: at(2) },
  ],
}

async function open(page: Page, { conversation = true, settings = {} }: { conversation?: boolean; settings?: object } = {}) {
  const sent: string[] = []
  await page.addInitScript(() => localStorage.setItem("auth-token", "writer-token"))
  const answer = async (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    const json = (payload: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) })
    if (path === "/auth/me") return json({ user })
    if (path === "/ai/models") return json({ models: [model] })
    if (path === "/users/settings") return json({ settings })
    if (path === "/chats" && request.method() === "GET") return json({ chats: conversation ? [{ ...chat, messages: [] }] : [], pagination: { page: 1, limit: 20, total: 1, pages: 1 } })
    if (path === `/chats/${chat.id}`) return json({ chat })
    if (path === "/ai/generate") sent.push(String((request.postDataJSON() as { prompt?: string }).prompt))
    return json({})
  }
  await page.route("**/api/**", answer)
  await page.route("http://localhost:5000/**", answer)
  const words = page.waitForResponse(/lexicon.*\.bin/).catch(() => null)
  await page.goto(conversation ? `/agentes?id=${chat.id}` : "/agentes")
  const box = page.locator('[data-testid="chat-composer-surface"]:visible textarea').last()
  await box.click()
  return { box, sent, words, notice: page.getByTestId("writing-notice") }
}

/** Once the words are in the page a slip is corrected; until then nothing waits for them. */
async function ready(page: Page, box: ReturnType<Page["locator"]>) {
  await expect(async () => {
    await box.fill("")
    await page.keyboard.type("cuabdo ")
    await expect(box).toHaveValue("cuando ", { timeout: 400 })
  }).toPass({ timeout: 30_000 })
  await box.fill("")
}

test("a slip is corrected while it is written, and Backspace, Undo or Deshacer bring it back", async ({ page }) => {
  const { box, notice } = await open(page)
  await ready(page, box)
  const line = page.locator(".chat-composer-disclaimer")
  const before = await line.boundingBox()

  await page.keyboard.type("peor agregale una Pepsi parada, porfabor ", { delay: 12 })
  await expect(box).toHaveValue("pero agrégale una Pepsi parada, por favor ")
  await expect(notice).toHaveText("Corregí «porfabor» → «por favor» · Deshacer")
  expect(await line.boundingBox()).toEqual(before) // nothing moves

  // The caret stays where the person writes.
  await page.keyboard.type("ya")
  await expect(box).toHaveValue("pero agrégale una Pepsi parada, por favor ya")

  // Backspace right after brings back the word as it was written, and it stays.
  await box.fill("")
  await page.keyboard.type("la nuve ")
  await expect(box).toHaveValue("la nube ")
  await page.keyboard.press("Backspace")
  await expect(box).toHaveValue("la nuve ")
  await page.keyboard.type("y otra nuve ")
  await expect(box).toHaveValue("la nuve y otra nuve ")

  // So does the browser's own undo.
  await box.fill("")
  await page.keyboard.type("quiero editar el docuemto ")
  await expect(box).toHaveValue("quiero editar el documento ")
  await page.keyboard.press("ControlOrMeta+z")
  await expect(box).toHaveValue("quiero editar el docuemto ")
  await page.keyboard.type("ya ")
  await expect(box).toHaveValue("quiero editar el docuemto ya ")

  await box.fill("")
  await page.keyboard.type("una imajen ")
  await expect(box).toHaveValue("una imagen ")
  await notice.getByRole("button", { name: "Deshacer" }).click()
  await expect(box).toHaveValue("una imajen ")
  await expect(box).toBeFocused()
  await expect(notice).toBeHidden()
})

test("names, links, code and pasted text stay; the last word is corrected as the message leaves", async ({ page }) => {
  const { box, sent } = await open(page)
  await ready(page, box)
  await page.keyboard.type("el logo de zapatelia en https://zapatelia.pe/nuve y `cuabdo` ")
  await expect(box).toHaveValue("el logo de zapatelia en https://zapatelia.pe/nuve y `cuabdo` ")

  await box.fill("")
  await box.evaluate((area: HTMLTextAreaElement) => document.execCommand("insertText", false, "Texto pegado con cuabdo y nuve al final y mas palabras sin acento"))
  await page.keyboard.type(" cambialo porfavor", { delay: 12 })
  await page.keyboard.press("Enter")
  await expect.poll(() => sent.at(-1)).toBe("Texto pegado con cuabdo y nuve al final y mas palabras sin acento cámbialo por favor")
})

test("it is off when the person turns it off in Ajustes", async ({ page }) => {
  let asked = false
  page.on("request", (request) => { if (/lexicon.*\.bin/.test(request.url())) asked = true })
  const { box, notice } = await open(page, { settings: { autocorrect: false } })
  await page.waitForTimeout(1500)
  await box.fill("")
  await page.keyboard.type("cuabdo mande la nuve ")
  await expect(box).toHaveValue("cuabdo mande la nuve ")
  await expect(notice).toHaveCount(0)
  expect(asked).toBe(false)
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test("the notice of a new chat fits above the box and moves nothing", async ({ page }) => {
    const { box, notice } = await open(page, { conversation: false })
    await ready(page, box)
    const place = await box.boundingBox()
    await page.keyboard.type("nesecito un logo para mi cafeteria ")
    await expect(box).toHaveValue("necesito un logo para mi cafetería ")
    await expect(notice).toHaveText("Corregí «cafeteria» → «cafetería» · Deshacer")
    expect((await box.boundingBox())?.y).toBe(place?.y)
    const line = await notice.boundingBox()
    expect(line!.x).toBeGreaterThanOrEqual(0)
    expect(line!.x + line!.width).toBeLessThanOrEqual(390)
    expect(line!.y + line!.height).toBeLessThanOrEqual(place!.y)
  })
})
