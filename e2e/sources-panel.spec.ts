import { expect, test } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.use({ locale: "es-PE", viewport: { width: 1520, height: 930 } })

for (const width of [390, 1440]) test("resume an exact public query as an unsent local draft at " + width, async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width, height: width === 390 ? 844 : 940 })
  const query = "Busca en la web el clima de hoy en Trujillo site:datos.example.org"
  const id = "search-history"
  const createdAt = new Date().toISOString()
  const metadata = JSON.stringify({
    idempotencyKey: "fixture-saved-search",
    webSearchMeta: { query, provider: "free:aggregate:1" },
    webSources: [{ title: "Estación Norte", url: "https://datos.example.org/trujillo", contextIncluded: true }],
    memory: [{ id: "memory-1", fact: "Nota privada del atlas" }],
  })
  const chats = [
    { id, title: "Consulta meteorológica", messages: [
      { id: "saved-q", chatId: id, role: "USER", content: query, metadata, createdAt },
      { id: "saved-a", chatId: id, role: "ASSISTANT", content: "Pronóstico sintético [1].", metadata, createdAt },
    ] },
    { id: "other-search", title: "Otros datos", messages: [] },
  ]
  const { editor, calls, errors } = await fixture(page, "PRO", "workspace-owner", chats)
  await page.goto("/agentes?id=" + id, { waitUntil: "domcontentloaded" })
  const chip = page.getByRole("button", { name: "Ver 1 fuente y 1 recuerdo", exact: true })
  await expect(chip).toBeVisible({ timeout: 30_000 })
  const panel = page.locator("[data-sources-panel]")
  const resume = panel.getByRole("button", { name: "Retomar búsqueda" })
  const source = panel.getByRole("link", { name: /Estación Norte/ })
  const draftKey = "sira:chat-draft:workspace-owner:" + id
  const first = calls.length
  await editor.fill("Conservar este borrador")
  await chip.click()
  await resume.click()
  await expect(panel).toBeVisible()
  await expect(source).toHaveAttribute("href", "https://datos.example.org/trujillo")
  await expect(editor).toHaveValue("Conservar este borrador")
  await panel.getByRole("button", { name: "Cerrar", exact: true }).click()
  await editor.fill("")
  await chip.click()
  await resume.press("Enter")
  await expect(editor).toHaveValue(query)
  await expect(editor).toBeFocused()
  await expect(page.locator('[aria-label^="Búsqueda web activa"]')).toHaveCount(0)
  if (width === 390) await expect(panel).toHaveCount(0)
  else await expect(source).toBeVisible()
  const updated = query.replace("hoy en Trujillo", "mañana en Cusco")
  await editor.fill(updated)
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), draftKey)).toBe(updated)
  expect(calls.slice(first).filter(c => c.method !== "GET" ||
    /^\/(?:ai\/(?:generate|intent)|search|agent-task|skills|computer)\b/.test(c.path))).toEqual([])
  await page.goto("/agentes?id=other-search", { waitUntil: "domcontentloaded" })
  await expect(editor).toBeVisible()
  await expect(editor).toHaveValue("")
  await expect(resume).toHaveCount(0)
  await page.goto("/agentes?id=" + id, { waitUntil: "domcontentloaded" })
  await expect(chip).toBeVisible()
  await expect(editor).toHaveValue(updated)
  expect(calls.filter(c => c.method === "POST" && /^(?:\/ai\/|\/search\/|\/chats$|\/agent-task)/.test(c.path))).toEqual([])
  expect(errors).toEqual([])
})

for (const width of [390, 1440]) test("search history distinguishes prepared results from extra links at " + width, async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width, height: width === 390 ? 844 : 940 })
  const state = await fixture(page)
  const now = new Date().toISOString()
  const chatId = "workspace-chat"
  const webSources = ["Región A", "Región B", "Región C"].map((title, i) => ({
    title, url: "https://atlas.example.org/serie/" + i, contextIncluded: i < 2,
  }))
  const chat = { id: chatId, userId: "workspace-owner", title: "Atlas", model: "deepseek-v4-flash",
    createdAt: now, updatedAt: now, messages: [
      { id: "q1", chatId, role: "USER", content: "Consulta el atlas", createdAt: now },
      { id: "r1", chatId, role: "ASSISTANT", content: "Dos registros [1] [2].", createdAt: now,
        metadata: JSON.stringify({ webSources, webSearchMeta: { query: "Atlas" } }) },
    ] }
  await page.route(/\/api\/chats(?:\/workspace-chat)?(?:\?.*)?$/, route =>
    route.fulfill({ json: new URL(route.request().url()).pathname.endsWith(chatId) ? { chat } : { chats: [chat] } }))
  await page.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded" })
  const chip = page.getByRole("button", { name: "Ver 3 fuentes" })
  await expect(chip).toBeVisible({ timeout: 30_000 })
  await chip.click()
  await expect(page.getByRole("button", { name: "Retomar búsqueda" })).toHaveCount(0)
  await expect(page.getByText("Se prepararon 2 de 3 resultados para el contexto de la respuesta.")).toBeVisible()
  const extra = page.getByRole("link").filter({ hasText: "Región C" })
  await expect(extra).toHaveAttribute("href", webSources[2].url)
  await expect(extra).toContainText("Fuente 3 · Solo en resultados")
  await expect(page.getByRole("link").filter({ hasText: "Región A" })).toContainText("Fuente 1 · En el contexto")
  expect(await extra.evaluate(link => link.scrollWidth - link.clientWidth)).toBeLessThanOrEqual(1)
  await page.keyboard.press("Escape")
  await expect(extra).toHaveCount(0)
  await page.getByRole("toolbar", { name: "Acciones del mensaje" }).getByRole("button", { name: "Más acciones" }).click()
  await page.getByTestId("answer-create-document").click()
  const dialog = page.getByTestId("document-studio")
  await dialog.getByTestId("answer-links").click()
  await expect(dialog.getByTestId("studio-source")).toHaveValue(
    "Dos registros [1] [2].\n\n## Fuentes\n\n[1] " + webSources[0].url + "\n\n[2] " + webSources[1].url)
  expect(state.sent("/ai/generate")).toEqual([])
  expect(state.errors).toEqual([])
})

test("switching /agentes chats closes sources and a late forget cannot update the next panel", async ({ page }) => {
  test.setTimeout(90_000)
  const state = await fixture(page)
  const now = new Date().toISOString()
  const chats = ["atlas", "nube"].map(label => {
    const id = "source-" + label
    return {
      id, userId: "workspace-owner", title: "Estudio " + label, model: "deepseek-v4-flash",
      createdAt: now, updatedAt: now, messages: [
        { id: "ask-" + label, chatId: id, role: "USER", content: "Busca " + label, createdAt: now },
        { id: "reply-" + label, chatId: id, role: "ASSISTANT", content: "Resultado " + label, createdAt: now,
          metadata: JSON.stringify({
            webSearchMeta: { query: "Consulta " + label },
            webSources: [{ title: "Referencia " + label, url: "https://example.org/" + label }],
            memory: [{ id: "same-note", fact: "Recuerdo " + label }],
          }) },
      ],
    }
  })
  await page.route(/\/api\/chats(?:\/source-(?:atlas|nube))?(?:\?.*)?$/, route => {
    if (route.request().method() !== "GET") return route.fallback()
    const pathname = new URL(route.request().url()).pathname
    const chat = chats.find(item => pathname.endsWith("/" + item.id))
    return route.fulfill({ json: chat ? { chat } : { chats, pagination: { page: 1, total: 2, pages: 1 } } })
  })
  const pause = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  let deletes = 0
  await page.route(/\/api\/cowork\/memory\/same-note$/, async route => {
    if (route.request().method() !== "DELETE") return route.fallback()
    deletes++
    await pause.promise
    // A browser abort can close this intercepted request before the reply.
    await route.fulfill({ json: { ok: true, removed: true } }).catch(() => {})
    done.resolve()
  })
  await page.goto("/agentes?id=source-atlas", { waitUntil: "domcontentloaded" })
  await expect(page.getByText("Resultado atlas", { exact: true })).toBeVisible({ timeout: 35_000 })
  const chip = page.getByRole("button", { name: "Ver 1 fuente y 1 recuerdo", exact: true })
  const forget = page.getByRole("button", { name: "Olvidar este dato" })
  await chip.click()
  await expect(page.getByText("Referencia atlas", { exact: true })).toBeVisible()
  await expect(page.getByText("Recuerdo atlas", { exact: true })).toBeVisible()
  try {
    await forget.click()
    await expect.poll(() => deletes).toBe(1)
    await expect(forget).toBeDisabled()
    await page.locator('[data-chat-row-id="source-nube"]:visible').first().click()
    await expect(page.getByText("Resultado nube", { exact: true })).toBeVisible()
    await expect(forget).toHaveCount(0)
    await expect(page.locator("body")).not.toContainText(/Referencia atlas|Recuerdo atlas|Consulta atlas/)
    await chip.click()
    await expect(page.getByText("Referencia nube", { exact: true })).toBeVisible()
  } finally {
    pause.resolve()
  }
  await done.promise
  await expect(page.getByText("Recuerdo nube", { exact: true })).toBeVisible()
  await expect(forget).toBeEnabled()
  expect(deletes).toBe(1)
  expect(state.errors).toEqual([])
})
