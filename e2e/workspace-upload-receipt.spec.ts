import { test, expect, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

const one = "Estimaciones.txt", two = "Series.txt"
const chats = [
  { id: "receipt-home", title: "Precios de referencia" },
  { id: "receipt-other", title: "Comparar escenarios" },
]
const rows = [one, two].map((name, index) => ({
  index, success: true, id: "received-" + index, type: "text/plain",
  name, originalName: name, size: 24, processingStage: "ready", status: "ready",
}))

async function attach(page: Page) {
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).click()
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"),
    page.getByRole("menuitem", { name: /Subir documento/ }).click()])
  await chooser.setFiles(rows.map(({ name }) => ({ name, mimeType: "text/plain", buffer: Buffer.from("Datos de " + name) })))
}

for (const mode of ["confirm", "remove", "navigate", "malformed", "partial"] as const) {
  test("multipart receipt recovery never resends a batch · " + mode, async ({ page }, info) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1366, height: 864 })
    const { editor, errors, sent } = await fixture(page, "PRO", "workspace-owner", chats)
    const row = (index: number) => page.locator('[data-chat-row-id="' + chats[index].id + '"]:visible').first()
    await row(0).click()
    await expect(row(0)).toHaveAttribute("data-active", "true")

    const uploads: Array<{ key?: string; body: string }> = []
    const checks: Array<{ key?: string; chatId: string | null; method: string }> = []
    const release = Promise.withResolvers<void>()
    const read = "/api/files/upload/receipt"
    await page.route(/\/api\/files\/upload(?:\/receipt)?(?:\?.*)?$/, async route => {
      const request = route.request(), url = new URL(request.url())
      const key = request.headers()["idempotency-key"]
      if (url.pathname !== read) {
        uploads.push({ key, body: request.postDataBuffer()?.toString() ?? "" })
        return route.abort("connectionreset")
      }
      checks.push({ key, chatId: url.searchParams.get("chatId"), method: request.method() })
      if (checks.length === 1) return route.fulfill({ status: 404, json: { receiptStatus: "missing" } })
      if (mode === "malformed" && checks.length === 2) return route.fulfill({
        json: { receiptStatus: "ready", files: [rows[1], rows[0]] },
      })
      await release.promise
      const files = mode === "partial" ? [
        { index: 0, success: false, code: "db_create_failed", error: "No se pudo registrar." }, rows[1],
      ] : rows
      return route.fulfill({ json: { receiptStatus: "ready", files } }).catch(() => {})
    })
    const draft = "Revisar ambas fuentes"
    await editor.fill(draft)
    await attach(page)
    const rail = page.locator(".composer-attachment-rail")
    const check = (name: string) => rail.getByRole("button", { name: "Comprobar subida de " + name })
    const open = (name: string) => rail.getByRole("button", { name: "Abrir " + name })
    await expect(rail).toContainText(one)
    await expect.poll(() => uploads.length).toBe(1)
    await expect(check(one)).toBeEnabled()
    expect(checks).toHaveLength(1)
    await expect(check(two)).toBeEnabled()
    await expect(editor).toHaveValue(draft)
    expect(uploads[0].body).toContain('name="uploadReceipt"\r\n\r\n1')
    expect(uploads[0].body).toContain('name="chatId"\r\n\r\n' + chats[0].id)
    const key = uploads[0].key
    expect(key).toMatch(/^upload-[0-9a-f-]{36}-1$/)
    if (mode === "malformed") {
      await check(two).click()
      await expect.poll(() => checks.length).toBe(2)
      await expect(check(one)).toBeEnabled()
      await expect(check(two)).toBeEnabled()
    }
    await check(one).click()
    const expected = mode === "malformed" ? 3 : 2
    await expect.poll(() => checks.length).toBe(expected)
    try {
      await expect(check(two)).toBeDisabled()
      if (mode === "remove") await rail.getByRole("button", { name: "Quitar " + one }).click()
      if (mode === "navigate") {
        await row(1).click()
        await expect(row(1)).toHaveAttribute("data-active", "true")
        await editor.fill("Otra consulta")
      }
    } finally { release.resolve() }

    await expect(rail.getByRole("button", { name: /Comprobar subida/ })).toHaveCount(0)
    if (mode === "navigate") {
      await expect(rail).toHaveCount(0)
      await expect(editor).toHaveValue("Otra consulta")
      // The answer reached the chat that was waiting for it.
      await row(0).click()
      await expect(open(one)).toBeVisible()
      await expect(open(two)).toBeVisible()
      await expect(editor).toHaveValue(draft)
    } else {
      await expect(open(two)).toBeVisible()
      if (mode === "remove") await expect(open(one)).toHaveCount(0)
      else if (mode === "partial") {
        await expect(rail.getByRole("button", { name: "Reintentar " + one, exact: true })).toBeEnabled()
        await expect(rail.getByRole("button", { name: "Reintentar " + two, exact: true })).toHaveCount(0)
        await editor.press("Enter")
      } else await expect(open(one)).toBeVisible()
      await expect(editor).toHaveValue(draft)
    }
    await page.screenshot({ path: info.outputPath("recovered-" + mode + ".png"), animations: "disabled" })
    expect(uploads).toHaveLength(1)
    expect(checks).toEqual(Array.from({ length: expected }, () => ({ key, chatId: chats[0].id, method: "GET" })))
    expect(sent("/ai/generate")).toEqual([])
    expect(sent("/agent/task")).toEqual([])
    expect(errors).toEqual([])
  })
}
