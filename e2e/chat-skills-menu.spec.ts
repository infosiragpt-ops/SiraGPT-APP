import { expect, test, type Page, type Route } from "@playwright/test"

/**
 * «+ → Skills» (claude.ai style) on /agentes: the item sits right under
 * «Agregar carpeta», after «Subir documento», «Modo de voz» is gone, a picked skill shows as a
 * composer chip and travels as `skills: [name]` on /api/ai/generate.
 * APIs are stubbed so CI never bills.
 */
test.describe.configure({ timeout: 240_000 })

const user = {
  id: "skills-user",
  name: "Valeria Castro",
  email: "valeria@example.com",
  plan: "PRO",
  isAdmin: false,
  isSuperAdmin: false,
  apiUsage: 0,
  monthlyLimit: 100_000,
  createdAt: "2026-09-29T00:00:00.000Z",
  updatedAt: "2026-09-29T00:00:00.000Z",
}

const textModel = {
  id: "skills-text",
  name: "deepseek-v4-flash",
  displayName: "DeepSeek V4 Flash",
  provider: "DeepSeek",
  type: "TEXT",
  isActive: true,
}

const chat = {
  id: "skills-chat",
  title: "Skills QA",
  model: textModel.name,
  createdAt: "2026-09-29T00:00:00.000Z",
  updatedAt: "2026-09-29T00:00:00.000Z",
  messages: [] as unknown[],
}

const catalog = [
  { name: "docx", title: "Word", description: "Crear y editar documentos Word (.docx).", source: "builtin" },
  { name: "pptx", title: "PowerPoint", description: "Presentaciones .pptx con diseño profesional.", source: "builtin" },
  { name: "xlsx", title: "Excel", description: "Hojas de cálculo .xlsx.", source: "builtin" },
  { name: "pdf", title: "PDF", description: "Leer, crear y editar PDF.", source: "builtin" },
  { name: "csv", title: "CSV", description: "Datos en CSV.", source: "builtin" },
  { name: "informe-ucv", title: "informe-ucv", description: "Formato UCV para informes de investigación.", source: "biblioteca" },
]

const discoverCard = (name: string, title: string, category: string) => ({
  name, title, description: `${title} para tu trabajo.`, category, added: "2026-09-30", featured: false, author: "SiraGPT", installed: false,
})

const discover = {
  ok: true,
  featured: { ...discoverCard("analisis-datos", "Análisis de datos", "Datos y análisis"), featured: true },
  forYou: [discoverCard("citas-apa", "Citas y referencias APA 7", "Investigación")],
  latest: [discoverCard("sql-avanzado", "SQL avanzado", "Datos y análisis")],
  categories: [{ name: "Datos y análisis", count: 2 }, { name: "Investigación", count: 1 }],
  items: [],
  total: 3,
  memoryUsed: true,
}

async function fulfillJson(route: Route, payload: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) })
}

async function mockApi(page: Page, generateBodies: unknown[]) {
  await page.addInitScript(() => {
    localStorage.setItem("auth-token", "skills-token")
    localStorage.removeItem("currentChatId")
  })
  const handle = async (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (path === "/auth/me") return fulfillJson(route, { user })
    if (path === "/health" && request.method() === "HEAD") return route.fulfill({ status: 204 })
    if (path === "/health") return fulfillJson(route, { status: "healthy" })
    if (path === "/ai/models") return fulfillJson(route, { models: [textModel] })
    if (path === "/skills") return fulfillJson(route, { ok: true, skills: catalog })
    if (path === "/skills/library") {
      return fulfillJson(route, {
        ok: true,
        mine: [{ ...catalog[5], author: "por ti", enabled: true, updatedAt: "2026-09-29T10:00:00.000Z", editable: true, removable: true }],
        partners: catalog.slice(0, 5).map((s) => ({ ...s, author: "SiraGPT", enabled: true, updatedAt: null, editable: false, removable: false })),
      })
    }
    if (path === "/skills/discover") return fulfillJson(route, discover)
    if (path === "/payments/subscription") {
      return fulfillJson(route, { plan: "PRO", status: "active", subscription: null, apiUsage: 0, monthlyLimit: 100_000 })
    }
    if (path === "/chats" && request.method() === "GET") {
      return fulfillJson(route, { chats: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } })
    }
    if (path === "/chats" && request.method() === "POST") return fulfillJson(route, { chat: { ...chat, messages: [] } })
    if (path === `/chats/${chat.id}`) return fulfillJson(route, { chat: { ...chat, messages: [] } })
    if (path.endsWith("/messages") && request.method() === "POST") {
      const sent = (() => { try { return request.postDataJSON() } catch { return {} } })()
      return fulfillJson(route, { message: { ...sent, id: `msg-${Date.now()}`, chatId: chat.id, timestamp: new Date().toISOString() } })
    }
    if (path === "/doc/generate") {
      try { generateBodies.push(request.postDataJSON()) } catch { generateBodies.push(null) }
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: 'data: {"type":"final","content":"Listo."}\n\n' })
    }
    if (path === "/agent/task" || path === "/agent/task/stream") {
      try { generateBodies.push(request.postDataJSON()) } catch { generateBodies.push(null) }
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: 'data: {"type":"done"}\n\n' })
    }
    if (path === "/ai/generate") {
      try { generateBodies.push(request.postDataJSON()) } catch { generateBodies.push(null) }
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: 'data: {"content":"Listo."}\n\ndata: [DONE]\n\n',
      })
    }
    return fulfillJson(route, {})
  }
  await page.route("**/api/**", handle)
  await page.route("http://localhost:5000/**", handle)
}

async function openComposer(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/agentes", { waitUntil: "domcontentloaded", timeout: 120_000 })
  const composer = page.locator('[data-testid="chat-composer-surface"]:visible').last()
  await expect(composer).toBeVisible({ timeout: 120_000 })
  return composer
}

test("the + menu offers document and folder uploads before Skills and no «Modo de voz»", async ({ page }) => {
  await mockApi(page, [])
  await openComposer(page)
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas" }).click()

  const items = page.locator(".chat-tools-menu [role='menuitem']:visible")
  const labels = (await items.allInnerTexts()).map((text) => text.split("\n")[0].trim())
  const upload = labels.indexOf("Subir documento")
  expect(upload, labels.join(" | ")).toBeGreaterThanOrEqual(0)
  expect(labels[upload + 1], labels.join(" | ")).toBe("Agregar carpeta")
  expect(labels[upload + 2], labels.join(" | ")).toBe("Skills")
  expect(labels.join(" | ")).not.toMatch(/Modo de voz/)

  await page.getByTestId("chat-skills-trigger").hover()
  await expect(page.getByTestId("chat-skill-option-docx")).toBeVisible()
  await expect(page.getByTestId("chat-skill-option-informe-ucv")).toBeVisible()
  await page.screenshot({ path: "test-results/skills-menu.png" })
})

for (const scenario of [
  { name: "chat turn (/api/ai/generate)", skill: "xlsx", prompt: "explica en tres frases qué es una tabla dinámica" },
  { name: "document request (/api/doc/generate)", skill: "pptx", prompt: "haz una presentación de 5 diapositivas sobre energía solar" },
]) {
  test(`a picked skill becomes a chip and rides the ${scenario.name}`, async ({ page }) => {
    const bodies: unknown[] = []
    await mockApi(page, bodies)
    const composer = await openComposer(page)
    await page.getByRole("button", { name: "Adjuntar archivos y herramientas" }).click()
    await page.getByTestId("chat-skills-trigger").hover()
    await page.getByTestId(`chat-skill-option-${scenario.skill}`).click()
    await page.keyboard.press("Escape")
    await page.keyboard.press("Escape")

    const chip = page.getByTestId(`chat-skill-chip-${scenario.skill}`)
    await expect(chip).toBeVisible()
    await page.screenshot({ path: `test-results/skills-chip-${scenario.skill}.png` })

    const textarea = composer.locator("textarea").first()
    await textarea.fill(scenario.prompt)
    await textarea.press("Enter")

    await expect.poll(() => bodies.length, { timeout: 60_000 }).toBeGreaterThan(0)
    const body = bodies.find((b) => b && typeof b === "object" && ("prompt" in (b as Record<string, unknown>) || "goal" in (b as Record<string, unknown>))) as Record<string, unknown> | undefined
    expect(body?.skills).toEqual([scenario.skill])
    await expect(page.getByTestId(`chat-skill-chip-${scenario.skill}`)).toHaveCount(0)
  })
}

test("a saved skill trial from a different account is discarded before composing", async ({ page }) => {
  const sent: unknown[] = []
  await mockApi(page, sent)
  await page.addInitScript(() => {
    const previous = {
      skill: { name: "solar", title: "Privada", description: "Plantilla personal", source: "biblioteca" },
      ownerId: "another-owner", at: Date.now(),
    }
    sessionStorage.setItem("sira:try-skill", JSON.stringify(previous))
    sessionStorage.setItem("sira:try-skill:owner", previous.ownerId)
    sessionStorage.setItem("sira:try-skill:v2", JSON.stringify(previous))
  })
  const composer = await openComposer(page)
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith("sira:try-skill")))).toEqual([])
  await expect(page.getByTestId("chat-skill-chip-solar")).toHaveCount(0)
  await expect(composer.locator("textarea").first()).toHaveValue("")
  expect(sent).toHaveLength(0)
})

test("«Explorar habilidades» opens Ajustes → Skills · Descubrir and «Probar» puts the skill in a new chat", async ({ page }) => {
  await mockApi(page, [])
  await openComposer(page)
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas" }).click()
  await page.getByTestId("chat-skills-trigger").hover()
  await expect(page.getByTestId("chat-skills-manage")).toBeVisible()
  await page.getByTestId("chat-skills-explore").click()

  await expect(page.getByTestId("skills-featured")).toContainText("Análisis de datos")
  await expect(page.getByTestId("skills-tab-discover")).toHaveAttribute("aria-selected", "true")
  await page.screenshot({ path: "test-results/skills-discover.png" })
  await page.getByTestId("skills-tab-mine").click()
  await expect(page.getByTestId("skill-row-informe-ucv")).toContainText("por ti")
  await expect(page.getByTestId("skill-row-docx")).toContainText("de SiraGPT")
  await page.screenshot({ path: "test-results/skills-mine.png" })

  await page.getByTestId("skills-tab-discover").click()
  await page.getByTestId("skill-card-citas-apa").getByRole("button", { name: /Probar/ }).click()
  await expect(page.getByTestId("skills-settings")).toHaveCount(0)
  await expect(page.getByTestId("chat-skill-chip-citas-apa")).toBeVisible()
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith("sira:try-skill")))).toEqual([])
})

test("on a phone, with its menu closed, «Gestionar habilidades» opens Ajustes too", async ({ page }) => {
  await mockApi(page, [])
  await openComposer(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas" }).press("Enter")
  await page.getByTestId("chat-skills-mobile-trigger").click()
  await page.getByTestId("chat-skills-manage").click()
  await expect(page.getByTestId("skill-row-informe-ucv")).toBeVisible()
})

test("«/» lists skills and «/xlsx » turns into a chip", async ({ page }) => {
  await mockApi(page, [])
  const composer = await openComposer(page)
  const textarea = composer.locator("textarea").first()
  await textarea.fill("/")
  await expect(page.getByTestId("slash-skill-docx")).toBeVisible()
  await page.screenshot({ path: "test-results/skills-slash.png" })
  await page.getByTestId("slash-skill-pptx").click()
  await expect(page.getByTestId("chat-skill-chip-pptx")).toBeVisible()
  await expect(textarea).toHaveValue("")

  await textarea.fill("/xlsx resume esta tabla")
  await expect(page.getByTestId("chat-skill-chip-xlsx")).toBeVisible()
  await expect(textarea).toHaveValue("resume esta tabla")
})
