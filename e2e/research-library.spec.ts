import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

const groups = [{ id: "sur", name: "Taller del Sur" }, { id: "norte", name: "Mesa del Norte" }]
const draft = "Incluir la lámina de resultados."
const another = "Comprobar el intervalo en la segunda tabla."

async function library(page: Page) {
  const { errors } = await fixture(page)
  const media: string[] = []
  await page.route(/\/api\/library\/media-library(?:\?.*)?$/, route => {
    media.push(route.request().method())
    return route.fulfill({ json: {} })
  })
  const late = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const comments: { id: string; body: string; organizationId: string; collectionId: string; mentionedUserIds: string[] }[] = []
  const writes: unknown[] = []
  await page.route(/\/api\/(?:research-library|orgs)(?:[/?].*)?$/, async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const json = (data: unknown) => route.fulfill({ json: data })
    if (pathname === "/api/orgs/me") return json({ items: groups })
    const member = pathname.match(/^\/api\/orgs\/(sur|norte)\/members$/)
    if (member) return json({ items: [{ user: { id: "lectora-" + member[1], name: "Lectora " + member[1] }, role: "MEMBER" }] })
    const organizationId = searchParams.get("organizationId") || null
    if (pathname === "/api/research-library") {
      const scope = organizationId ? "organization" : "personal"
      if (searchParams.get("search") === "pendiente") {
        late.resolve()
        await release.promise
      }
      const title = organizationId === "sur" ? "Mediciones del Sur" : organizationId === "norte" ? "Balance del Norte" : "Apuntes privados"
      return json({
        scope, organizationId, total: 1,
        collections: ["Campo", "Taller"].map(label => ({
          id: organizationId + "-" + label, organizationId, scope, name: label, _count: { items: 1, comments: 0 },
        })),
        references: [{ id: "r-" + title, title, authors: [{ name: "S. Paz" }], year: 2025, tags: [], isOwned: false }],
      })
    }
    const path = pathname.match(/^\/api\/research-library\/collections\/([\w-]+)\/comments$/)
    if (path && request.method() === "POST") {
      const body = request.postDataJSON()
      writes.push({ collection: path[1], ...body })
      const sent = { id: "test-" + writes.length, collectionId: path[1], createdAt: "2025-05-01T00:00:00Z", ...body }
      comments.push(sent)
      return json(sent)
    }
    if (path && request.method() === "GET") {
      return json({ canComment: true, canEdit: false, items: comments.filter(row =>
        row.organizationId === organizationId && row.collectionId === path[1]) })
    }
    return route.fallback()
  })
  return { errors, late, release, writes, media }
}

for (const width of [1366, 320]) test("a late private result cannot replace a team library or move drafts at " + width, async ({ page }, info) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width, height: width < 500 ? 740 : 908 })
  const { errors, late, release, writes, media } = await library(page)
  await page.goto("/library?tab=research", { waitUntil: "domcontentloaded" })
  const pane = page.locator(".research-library")
  const scope = pane.getByLabel("Espacio de biblioteca")
  const search = pane.getByPlaceholder("Buscar título, revista o nota")
  const area = pane.getByPlaceholder(/Añade una decisión/)
  const mention = pane.getByLabel("Mencionar a un miembro")
  const collection = (name: string) => pane.getByRole("button", { name: new RegExp("^" + name) })
  await expect(pane.getByText("Apuntes privados").first()).toBeVisible({ timeout: 35_000 })
  const pending = page.waitForResponse(r => new URL(r.url()).searchParams.get("search") === "pendiente", { timeout: 30_000 })
  await search.fill("pendiente")
  try {
    await late.promise
    await scope.selectOption("sur")
    await expect(pane.getByText("Mediciones del Sur").first()).toBeVisible()
    await expect(search).toHaveValue("")
    await collection("Campo").click()
    await area.fill(draft)
    await mention.selectOption("lectora-sur")
  } finally {
    release.resolve()
  }
  expect((await pending).status()).toBe(200)
  await expect(pane.getByText("Apuntes privados")).toHaveCount(0)
  await expect(area).toHaveValue(draft)
  await collection("Taller").click()
  await expect(area).toHaveValue("")
  await expect(mention).toHaveValue("")
  await scope.selectOption("norte")
  await expect(pane.getByText("Balance del Norte").first()).toBeVisible()
  await collection("Campo").click()
  await expect(area).toHaveValue("")
  await expect(mention).toHaveValue("")
  await area.fill(another)
  await scope.selectOption("sur")
  await collection("Campo").click()
  await expect(area).toHaveValue(draft)
  await expect(mention).toHaveValue("lectora-sur")
  expect(writes).toHaveLength(0)
  const send = pane.getByRole("button", { name: "Publicar comentario" })
  await send.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath("library-" + width + ".png"), animations: "disabled" })
  await send.click()
  await expect(pane.getByText(draft, { exact: true })).toBeVisible()
  await expect(area).toHaveValue("")
  await scope.selectOption("norte")
  await collection("Campo").click()
  await expect(area).toHaveValue(another)
  await expect(pane.getByText(draft, { exact: true })).toHaveCount(0)
  expect(writes).toEqual([{ collection: "sur-Campo", organizationId: "sur", body: draft, mentionedUserIds: ["lectora-sur"] }])
  expect(errors).toEqual([])
  expect(media).toEqual([])
  expect(await pane.evaluate(root => [...root.querySelectorAll("input,select,textarea,button")].filter(el => {
    const box = el.getBoundingClientRect()
    return box.width && (box.left < -1 || box.right > window.innerWidth + 1)
  }).map(el => (el.getAttribute("aria-label") || el.textContent || el.tagName).slice(0, 50)))).toEqual([])
})

test("library tabs ignore late media and retry a malformed page without losing the app preview", async ({ page }) => {
  test.setTimeout(105_000)
  await page.setViewportSize({ width: 1366, height: 900 })
  const { errors } = await fixture(page)
  const release = Promise.withResolvers<void>()
  const media = "/api/library/media-library"
  const calls: string[] = []
  const artifacts: string[] = []
  const title = "Mapa local <norte> & sur"
  const row = {
    id: "web-qa", messageId: "web-demo", chatId: "", type: "webapp",
    filename: title, download_url: "/api/agent/artifact/web-qa", timestamp: "2026-01-01T00:00:00Z",
  }
  await page.route(/\/api\/projects(?:\?.*)?$/, route => route.fulfill({ json: { projects: [] } }))
  await page.route(/\/api\/agent\/artifact\/.*/, route => {
    artifacts.push(new URL(route.request().url()).pathname)
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>Plano de la estación</h1>" })
  })
  await page.route(/\/api\/library\/media-library(?:\?.*)?$/, async route => {
    const category = new URL(route.request().url()).searchParams.get("type") || "all"
    calls.push(category)
    if (category === "all") await release.promise
    if (category === "webapp" && calls.filter(c => c === category).length === 1) {
      return route.fulfill({ json: { items: null, currentPage: 1 } })
    }
    return route.fulfill({ json: { currentPage: 1, totalPages: 1, items: [
      category === "all" ? { ...row, filename: "Respuesta anterior" } : row,
    ] } })
  })
  await page.goto("/library", { waitUntil: "domcontentloaded" })
  const root = page.locator(".library-page")
  await expect.poll(() => calls).toContain("all")
  const previous = page.waitForResponse(r => new URL(r.url()).pathname === media && !new URL(r.url()).searchParams.has("type"),
    { timeout: 30_000 })
  try {
    await root.getByRole("tab", { name: "Apps web" }).click()
    const alert = root.getByRole("alert")
    await expect(alert).toContainText("No se pudieron cargar")
    await alert.getByRole("button", { name: "Reintentar" }).click()
    await expect(root.getByText(title)).toBeVisible()
  } finally { release.resolve() }
  expect((await previous).status()).toBe(200)
  const card = root.getByRole("button", { name: title, exact: true })
  await card.press("Enter")
  await expect(root.getByText("Respuesta anterior")).toHaveCount(0)
  const preview = root.frameLocator("iframe")
  await expect(preview.getByRole("heading")).toHaveText("Plano de la estación")
  const [tab] = await Promise.all([
    page.context().waitForEvent("page"), root.getByRole("button", { name: "Abrir en nueva pestaña" }).click(),
  ])
  try {
    await expect(tab).toHaveTitle(title)
    const frame = tab.locator("iframe")
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-forms allow-popups allow-modals")
    await expect(tab.frameLocator("iframe").getByRole("heading")).toHaveText("Plano de la estación")
    expect(await tab.evaluate(() => window.opener === null)).toBe(true)
  } finally { await tab.close() }
  expect(artifacts).toEqual([row.download_url])
  expect(calls).toEqual(["all", "webapp", "webapp"])
  expect(errors).toEqual([])
})
