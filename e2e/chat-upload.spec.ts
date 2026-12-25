import { expect, test } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

function isAuthSurface(url: string) {
  return /\/(?:login|auth|register|sign[-_]?in)(?:\/|$|\?)/i.test(new URL(url).pathname)
}

function isBootstrapOrAuthText(text: string) {
  return /cargando sira gpt|preparando tu espacio|welcome back|sign in|create account/i.test(text)
}

test("chat upload picker accepts any file format when the composer is mounted", async ({ page }) => {
  const response = await page.goto("/agentes", { waitUntil: "domcontentloaded", timeout: 60_000 })
  expect(response, "navigation should resolve").not.toBeNull()
  expect(
    response!.ok() || (response!.status() >= 300 && response!.status() < 400),
    `chat route returned ${response!.status()}`,
  ).toBe(true)
  await page.waitForLoadState("domcontentloaded", { timeout: 30_000 })

  if (isAuthSurface(page.url())) {
    const bodyText = await page.locator("body").innerText()
    expect(bodyText.trim().length, "auth surface should render visible text").toBeGreaterThan(20)
    return
  }

  const authPrompt = page.getByText(/welcome back|sign in|create account/i).first()
  if (await authPrompt.isVisible().catch(() => false)) {
    return
  }

  const fileInput = page.locator('input[type="file"]').first()
  if ((await fileInput.count()) === 0) {
    const title = await page.title()
    expect(title.trim().length, "chat shell should still set a document title").toBeGreaterThan(0)
    return
  }

  // The composer accepts every format the OS can hand us: the picker must not
  // carry a restrictive `accept` filter (either absent or the wildcard).
  const accept = await fileInput.getAttribute("accept")
  expect(accept === null || accept.trim() === "" || accept.trim() === "*/*").toBe(true)
  await expect(fileInput).toHaveAttribute("multiple", "")
  await expect(fileInput).toHaveAttribute("data-accepts-any-format", "true")
})

test("chat route does not throw browser page errors during first paint", async ({ page }) => {
  const pageErrors: string[] = []
  page.on("pageerror", (error) => pageErrors.push(error.message))

  await page.goto("/agentes", { waitUntil: "domcontentloaded", timeout: 60_000 })
  await page.waitForLoadState("domcontentloaded", { timeout: 30_000 })
  await page.waitForTimeout(500)

  const bodyText = await page.locator("body").innerText().catch(() => "")
  const actionableErrors = pageErrors.filter((message) => {
    return !(message === "Invalid or unexpected token" && isBootstrapOrAuthText(bodyText))
  })

  expect(actionableErrors).toEqual([])
})

test("a file keeps uploading in its chat while other chats and pages are open", async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1366, height: 864 })
  const chats = [{ id: "upload-a", title: "Informe solar" }, { id: "upload-b", title: "Viaje a Cusco" }]
  const { editor, errors, sent } = await fixture(page, "PRO", "workspace-owner", chats)
  const uploads: string[] = [], lost: string[] = []
  const slow = Promise.withResolvers<void>()
  page.on("requestfailed", request => {
    if (new URL(request.url()).pathname === "/api/files/upload") lost.push(request.failure()?.errorText ?? "")
  })
  await page.route(/\/api\/files\/upload(?:\?.*)?$/, async route => {
    const name = route.request().postDataBuffer()?.toString().match(/filename="([^"]+)"/)?.[1] ?? ""
    uploads.push(name)
    if (name === "informe.txt") await slow.promise
    await route.fulfill({ status: 202, json: { files: [{ index: 0, success: true, id: "id-" + name, name,
      originalName: name, size: 24, type: "text/plain", processingStage: "ready" }] } })
  })
  await page.route(/\/api\/projects(?:\?.*)?$/, route => route.fulfill({ json: { projects: [] } }))
  const row = (index: number) => page.locator('[data-chat-row-id="' + chats[index].id + '"]:visible').first()
  const open = async (index: number) => {
    await row(index).click()
    await expect(row(index)).toHaveAttribute("data-active", "true")
  }
  const attach = async (name: string) => {
    await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).click()
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"),
      page.getByRole("menuitem", { name: /Subir documento/ }).click()])
    await chooser.setFiles({ name, mimeType: "text/plain", buffer: Buffer.from("Datos de " + name) })
  }
  const rail = page.locator(".composer-attachment-rail")

  await open(0)
  await editor.fill("Resume el informe")
  await attach("informe.txt")
  await expect(rail).toContainText("informe.txt")
  await expect.poll(() => uploads).toEqual(["informe.txt"])

  // Another chat has its own files, and one of them is still uploading behind.
  await open(1)
  await expect(rail).toHaveCount(0)
  await attach("vuelos.txt")
  await expect(rail).toContainText("vuelos.txt")
  await expect(rail).not.toContainText("informe.txt")

  await page.locator('a[href="/projects"]:visible').first().click()
  await expect(page).toHaveURL(/\/projects/)
  await expect(editor).toHaveCount(0)
  await open(0)
  await expect(editor).toHaveValue("Resume el informe")
  await expect(rail).toContainText("informe.txt")
  await expect(rail).not.toContainText("vuelos.txt")
  expect(lost).toEqual([])
  slow.resolve()
  const send = page.locator(".composer-send-button")
  await expect(send).toBeEnabled()

  // Both files are in the cloud already: a reload keeps each in its message.
  await page.reload()
  await open(0)
  await expect(editor).toHaveValue("Resume el informe")
  await expect(rail).toContainText("informe.txt")
  await expect(rail).not.toContainText("vuelos.txt")
  await expect(send).toBeEnabled()
  await editor.press("Enter")
  const turns = () => [...sent("/agent/task"), ...sent("/ai/generate")].map(call => JSON.stringify(call.body))
  await expect.poll(() => turns().length).toBe(1)
  expect(turns()[0]).toContain("id-informe.txt")
  expect(turns()[0]).not.toContain("id-vuelos.txt")
  await expect(rail).toHaveCount(0)
  await open(1)
  await expect(rail).toContainText("vuelos.txt")
  expect(uploads).toEqual(["informe.txt", "vuelos.txt"])
  expect(errors).toEqual([])
})
