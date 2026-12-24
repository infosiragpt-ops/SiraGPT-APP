import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

const prompt = "Explica la energía del sol en dos párrafos"
const partial = "Un panel transforma la radiación en electricidad."
const chatId = "workspace-chat"
const stopped = "Generación detenida."

async function history(page: Page, content: string, metadata: unknown) {
  const now = new Date().toISOString()
  const chat = { id: chatId, title: "Energía solar", model: "deepseek-v4-flash", createdAt: now, updatedAt: now, messages: [
    { id: "q1", chatId, role: "USER", content: prompt, createdAt: now, metadata: { stoppedByUser: true } },
    { id: "r1", chatId, role: "ASSISTANT", content, createdAt: now, metadata },
  ] }
  await page.route(/\/api\/chats(?:\/workspace-chat)?(?:\?.*)?$/, route =>
    route.fulfill({ json: new URL(route.request().url()).pathname.endsWith(chatId) ? { chat } : { chats: [chat] } }))
  await page.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded" })
  await expect(page.getByText(prompt, { exact: true })).toBeVisible({ timeout: 35_000 })
}

for (const width of [1366, 390, 320]) test("Stop survives EOF and reload without contaminating an editable copy at " + width, async ({ page }, info) => {
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 })
  const { editor, errors, uploads } = await fixture(page)
  let calls = 0
  await page.route("**/api/ai/generate*", async route => {
    calls++
    // The terminal Stop event arrived. The connection closed before [DONE].
    await route.fulfill({ contentType: "text/event-stream", body:
      'data: ' + JSON.stringify({ content: partial }) + '\n\ndata: {"type":"turn_stopped","stoppedByUser":true}\n\n' })
  })
  await editor.fill(prompt)
  await editor.press("Enter")
  const status = page.getByTestId("turn-stopped")
  await expect(status).toHaveText(stopped)
  await expect(page.getByText(partial, { exact: true })).toBeVisible()
  await expect(editor).toBeEditable()
  expect(calls).toBe(1)

  await history(page, partial, JSON.stringify({ stoppedByUser: true }))
  await expect(status).toHaveText(stopped)
  await expect(page.getByText(partial, { exact: true })).toBeVisible()
  await expect(page.getByText(stopped, { exact: true })).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await page.screenshot({ path: info.outputPath("stopped-" + width + ".png"), animations: "disabled" })

  const menu = page.getByRole("toolbar", { name: "Acciones del mensaje" }).getByRole("button", { name: "Más acciones" })
  await menu.click()
  await page.getByRole("menuitem", { name: "Crear documento" }).click()
  await expect(page.getByTestId("studio-source")).toHaveValue(partial)
  expect(calls).toBe(1)
  expect(uploads).toEqual([])
  expect(errors).toEqual([])
})

test("legacy empty Stop appears once, translated, without a phantom document", async ({ page }) => {
  const { errors, sent } = await fixture(page)
  await history(page, "(Generation stopped by user)", { stoppedByUser: true })
  await expect(page.getByTestId("turn-stopped")).toHaveText(stopped)
  await expect(page.getByText("Generation stopped by user", { exact: false })).toHaveCount(0)
  const menu = page.getByRole("toolbar", { name: "Acciones del mensaje" }).getByRole("button", { name: "Más acciones" })
  if (await menu.count()) await menu.click()
  await expect(page.getByRole("menuitem", { name: "Crear documento" })).toHaveCount(0)
  expect(sent("/ai/generate")).toHaveLength(0)
  expect(errors).toEqual([])
})

test("a literal sentence in history and a marked user prompt cannot forge a status", async ({ page }) => {
  const { errors, sent } = await fixture(page)
  await history(page, stopped, { stoppedByUser: "true" })
  await expect(page.getByText(stopped, { exact: true })).toBeVisible()
  await expect(page.getByTestId("turn-stopped")).toHaveCount(0)
  expect(sent("/ai/generate")).toHaveLength(0)
  expect(errors).toEqual([])
})

test("a Stop before any text settles a live answer without a second launch", async ({ page }) => {
  const { editor, errors } = await fixture(page)
  let calls = 0
  await page.route("**/api/ai/generate*", async route => {
    calls++
    await route.fulfill({ contentType: "text/event-stream", body:
      'data: {"type":"turn_stopped","stoppedByUser":true}\n\ndata: [DONE]\n\n' })
  })
  await editor.fill(prompt)
  await editor.press("Enter")
  await expect(page.getByTestId("turn-stopped")).toHaveText(stopped)
  await expect(page.getByText(stopped, { exact: true })).toHaveCount(1)
  await expect(editor).toBeEditable()
  expect(calls).toBe(1)
  expect(errors).toEqual([])
})

test("an actual stopped answer can contain exactly the same words as a status", async ({ page }) => {
  const { errors, sent } = await fixture(page)
  await history(page, stopped, { stoppedByUser: true, stoppedEmpty: false })
  await expect(page.getByTestId("turn-stopped")).toHaveText(stopped)
  const menu = page.getByRole("toolbar", { name: "Acciones del mensaje" }).getByRole("button", { name: "Más acciones" })
  await menu.click()
  await page.getByRole("menuitem", { name: "Crear documento" }).click({ timeout: 4_000 })
  await expect(page.getByTestId("studio-source")).toHaveValue(stopped)
  expect(sent("/ai/generate")).toHaveLength(0)
  expect(errors).toEqual([])
})

for (const width of [1366, 390, 320]) test("retry after context unavailable keeps the unsaved question at " + width, async ({ page }, info) => {
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 })
  const { editor, errors, calls } = await fixture(page)
  const unavailable = "No pude cargar los datos de esta conversación. Vuelve a intentarlo."
  const requests: Record<string, unknown>[] = []
  await page.route("**/api/ai/generate*", async route => {
    requests.push(route.request().postDataJSON())
    const frame = requests.length === 1
      ? { type: "error", code: "E_CONTEXT_UNAVAILABLE", error: unavailable, message: unavailable, recovered: false }
      : { content: partial }
    await route.fulfill({ contentType: "text/event-stream", body: 'data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n' })
  })
  await editor.fill(prompt)
  await editor.press("Enter")
  await expect(page.getByRole("alert").filter({ hasText: unavailable })).toBeVisible()
  await expect(page.getByText(prompt, { exact: true })).toHaveCount(1)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  expect(requests).toHaveLength(1)
  await page.screenshot({ path: info.outputPath("context-error-" + width + ".png"), animations: "disabled" })
  await page.getByRole("button", { name: "Reintentar generación" }).click()
  await expect(page.getByText(partial, { exact: true })).toBeVisible()
  expect(calls.filter(c => c.method === "DELETE")).toEqual([])
  expect(requests).toHaveLength(2)
  expect(requests[0].idempotencyKey).toBeTruthy()
  expect(requests[1]).toEqual(requests[0])
  await expect(page.getByText(prompt, { exact: true })).toHaveCount(1)
  await expect(page.getByRole("alert").filter({ hasText: unavailable })).toHaveCount(0)
  expect(errors).toEqual([])
})

for (const changed of ["permissions", "later turn"] as const) test("an obsolete context retry cannot replace history after " + changed, async ({ page }) => {
  const { editor, calls, errors } = await fixture(page)
  let generations = 0
  await page.route("**/api/ai/generate*", route => {
    const frame = ++generations === 1
      ? { type: "error", code: "E_CONTEXT_UNAVAILABLE", error: "No pude cargar los datos de esta conversación. Vuelve a intentarlo." }
      : { content: partial }
    return route.fulfill({ contentType: "text/event-stream", body: 'data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n' })
  })
  await editor.fill(prompt)
  await editor.press("Enter")
  const retry = page.getByRole("button", { name: "Reintentar generación" })
  await expect(retry).toBeVisible()
  if (changed === "permissions") {
    await page.getByTestId("composer-permission-chip").click()
    await page.locator('[data-permission-level="read"]').click()
  } else {
    await editor.fill("Resume otra idea sobre la luz")
    await editor.press("Enter")
    await expect(page.getByText(partial, { exact: true })).toBeVisible()
  }
  await retry.click()
  await expect(page.getByText(/El pedido cambió o dejó de ser el último/).first()).toBeVisible()
  expect(generations).toBe(changed === "permissions" ? 1 : 2)
  await expect(page.getByText(prompt, { exact: true })).toHaveCount(1)
  if (changed === "later turn") await expect(page.getByText(partial, { exact: true })).toBeVisible()
  expect(calls.filter(c => c.method === "DELETE")).toEqual([])
  expect(errors).toEqual([])
})

for (const [code, width] of [["turn_unconfirmed", 1366], ["turn_lookup_unavailable", 390], ["turn_unconfirmed", 320]] as const) {
  test("check the exact turn without another launch after " + code + " at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 })
    const { editor, calls, errors } = await fixture(page)
    const requests: Record<string, unknown>[] = []
    const final = "El archivo quedó guardado en la carpeta del proyecto."
    const progress = "He revisado los archivos."
    await page.route("**/api/ai/generate*", async route => {
      requests.push(route.request().postDataJSON())
      const body = { type: "error", code, error: code, message: "Estado sin validar", retryable: false }
      if (width === 320) return route.fulfill({ contentType: "text/event-stream", body:
        'data: ' + JSON.stringify({ content: progress }) + '\n\ndata: ' + JSON.stringify(body) + '\n\ndata: [DONE]\n\n' })
      return route.fulfill({ status: code === "turn_unconfirmed" ? 409 : 503, json: body })
    })
    await editor.fill(prompt)
    await editor.press("Enter")
    const check = page.getByRole("button", { name: "Comprobar historial" })
    await expect(check).toBeVisible({ timeout: 4500 })
    await expect(page.getByRole("button", { name: "Reintentar generación" })).toHaveCount(0)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    if (width === 320) await expect(page.getByText(progress, { exact: true })).toBeVisible()
    expect(requests).toHaveLength(1)
    const metadata = { idempotencyKey: requests[0].idempotencyKey, streamId: requests[0].streamId }
    expect(metadata.idempotencyKey).toBeTruthy()
    const methods: string[] = []
    const now = new Date().toISOString()
    await page.route(/\/api\/chats\/workspace-chat(?:\?.*)?$/, route => {
      methods.push(route.request().method())
      const chat = { id: chatId, userId: "workspace-owner", title: "Energía", model: "deepseek-v4-flash", createdAt: now, updatedAt: now, messages: [
        { id: "q1", chatId, role: "USER", content: prompt, metadata, createdAt: now },
        { id: "a1", chatId, role: "ASSISTANT", content: final, createdAt: now,
          metadata: methods.length === 1 ? { ...metadata, idempotencyKey: "another-key" } : metadata },
      ] }
      return route.fulfill({ json: { chat } })
    })
    await page.screenshot({ path: info.outputPath("check-history-" + width + ".png"), animations: "disabled" })
    await check.click()
    await expect(page.getByText("Aún no hay una respuesta confirmada para este mensaje.", { exact: true }).first()).toBeVisible()
    expect(methods).toEqual(["GET"])
    await expect(page.getByText(final, { exact: true })).toHaveCount(0)
    await check.click()
    await expect(page.getByText(final, { exact: true })).toBeVisible()
    await expect(check).toHaveCount(0)
    await expect(page.getByText(prompt, { exact: true })).toHaveCount(1)
    await expect(page.getByText(progress, { exact: true })).toHaveCount(0)
    expect(methods).toEqual(["GET", "GET"])
    expect(calls.filter(call => call.method === "DELETE")).toEqual([])
    expect(requests).toHaveLength(1)
    expect(errors).toEqual([])
  })
}

test("a mismatched instruction blocks the destructive retry action", async ({ page }) => {
  const { editor, calls, errors } = await fixture(page)
  let attempts = 0
  await page.route("**/api/ai/generate*", route => {
    attempts++
    return route.fulfill({ status: 409, json: { code: "idempotency_conflict", retryable: false } })
  })
  await editor.fill(prompt)
  await editor.press("Enter")
  await expect(page.getByRole("alert").filter({ hasText: "otra instrucción" })).toBeVisible({ timeout: 4500 })
  await expect(page.getByRole("button", { name: /Reintentar generación|Comprobar historial/ })).toHaveCount(0)
  await expect(page.getByText(prompt, { exact: true })).toHaveCount(1)
  expect(attempts).toBe(1)
  expect(calls.filter(c => c.method === "DELETE")).toEqual([])
  expect(errors).toEqual([])
})
