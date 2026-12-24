import { test, expect } from "@playwright/test"
import { fixture, prepareWorkspace } from "./helpers/workspace-app"

const owner = "workspace-owner"
const now = Date.UTC(2026, 11, 1, 10)
const date = new Date(now).toISOString()
const chats = Array.from({ length: 101 }, (_, n) => ({
  id: "atlas-" + String(101 - n).padStart(3, "0"), userId: owner, title: "Cuaderno " + (n + 1),
  createdAt: date, updatedAt: date, messages: [], model: "deepseek-v4-flash",
}))
const list = [...chats, chats[99], { ...chats[98], id: "hidden", title: "Ajeno", userId: "other" }]

for (const width of [1366, 390]) test("retrying the initial chat history reads once and leaves the draft intact at " + width,
  async ({ page }, info) => {
    test.setTimeout(110_000)
    const mobile = width < 600
    await page.setViewportSize({ width, height: mobile ? 844 : 886 })
    const start = await prepareWorkspace(page, "PRO", owner)
    const requests: string[] = []
    let resolve!: () => void
    const waiting = new Promise<void>(done => { resolve = done })
    const row = { ...chats[0], title: "Cuaderno recuperado", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    await page.route(/\/api\/chats(?:\?.*)?$/, async route => {
      const request = route.request()
      const url = new URL(request.url())
      requests.push(request.method() + " " + url.search)
      if (request.method() !== "GET") return route.fulfill({ status: 405 })
      const pagination = { page: 1, limit: 20, pages: 1, total: 1 }
      if (requests.length === 1) return route.fulfill({ json: { pagination } })
      if (requests.length === 2) return route.fulfill({ json: { pagination: { ...pagination, page: 3 }, chats: [row] } })
      await waiting
      return route.fulfill({ json: { chats: [row], pagination } })
    })
    const one = "GET ?page=1&limit=20"
    const draft = "Consulta pendiente de revisión"
    const { editor, errors, sent } = await start("/agentes")
    await editor.fill(draft)
    if (mobile) {
      await editor.blur()
      await page.getByRole("button", { name: "Abrir el menú lateral" }).first().click()
    }
    const retry = page.getByRole("button", { name: "Volver a cargar chats", exact: true })
    const trigger = page.getByTestId("workspace-search-chats").filter({ visible: true }).first()
    try {
      await expect(retry).toBeVisible()
      await expect(page.getByText("No se pudo cargar el historial.").filter({ visible: true })).toBeVisible()
      await expect(page.getByText(/Aún no hay chats/)).not.toBeVisible()
      await expect(page.locator('[data-chat-row-id="atlas-101"]')).toHaveCount(0)
      expect(requests).toEqual([one])
      await retry.press("Enter")
      await expect.poll(() => requests).toEqual([one, one])
      await expect(retry).toBeVisible()
      await expect(page.locator('[data-chat-row-id="atlas-101"]')).toHaveCount(0)
      await page.screenshot({ path: info.outputPath("retry-history-" + width + ".png"), animations: "disabled" })
      await trigger.click()
      const search = page.locator('[data-chat-search-dialog="1"]')
      await expect(search.getByText("No se pudo cargar el historial.")).toBeVisible()
      await expect(search.getByText("Aún no tienes chats ni proyectos")).toHaveCount(0)
      const read = search.getByRole("button", { name: "Volver a cargar chats", exact: true })
      await read.click()
      await expect.poll(() => requests).toEqual([one, one, one])
      await expect(read).toHaveCount(0)
      await expect(search.getByText("Aún no tienes chats ni proyectos")).toHaveCount(0)
      await expect(search.getByRole("textbox")).toBeFocused()
      resolve()
      await expect(search.getByText(row.title, { exact: true })).toBeVisible()
      await search.getByRole("textbox").press("Escape")
      await expect(search).toHaveCount(0)
    } finally {
      resolve()
    }
    if (mobile && !await trigger.isVisible()) await page.getByRole("button", { name: "Abrir el menú lateral" }).first().click()
    await expect(page.locator('[data-chat-row-id="atlas-101"]:visible').first()).toContainText(row.title)
    await expect(retry).toHaveCount(0)
    if (mobile) await page.keyboard.press("Escape")
    await expect(editor).toHaveValue(draft)
    expect(requests).toEqual([one, one, one])
    for (const route of ["/ai/generate", "/agent/task", "/files/upload", "/memory"]) expect(sent(route)).toHaveLength(0)
    expect(errors).toEqual([])
  })

for (const width of [1366, 320]) test("older task pages keep the draft and phase, up to chat 101 at " + width,
  async ({ page }, info) => {
    test.setTimeout(135_000)
    const mobile = width < 600
    await page.setViewportSize({ width, height: mobile ? 710 : 886 })
    const { editor, errors, sent } = await fixture(page)
    const pages: number[] = []
    const reads: string[][] = []
    const summaryQueries: string[] = []
    const writes: string[] = []
    // An unexpected page is not a successful continuation, even on HTTP 200.
    await page.route(/\/api\/chats(?:\?.*)?$/, async route => {
      if (route.request().method() !== "GET") {
        writes.push(route.request().method())
        return route.fulfill({ status: 405 })
      }
      const query = new URL(route.request().url()).searchParams
      const n = Number(query.get("page"))
      const limit = Number(query.get("limit"))
      pages.push(n)
      if (limit !== 20) return route.fulfill({ status: 400 })
      const cursor = n === 2 && pages.filter(p => p === 2).length === 1 ? 5 : n
      const pagination = { page: cursor, limit, pages: Math.ceil(list.length / limit), total: list.length }
      return route.fulfill({ json: { pagination, chats: list.slice((cursor - 1) * limit, cursor * limit) } })
    })
    await page.route(/\/api\/chats\/work\/summary(?:\?.*)?$/, route => {
      if (route.request().method() !== "GET") writes.push(route.request().method())
      const query = new URL(route.request().url()).searchParams
      summaryQueries.push(...query.keys())
      const ids = query.get("ids")?.split(",") ?? []
      reads.push(ids)
      const items = [...new Set([ids[0], ids.at(-1)])].map(chatId => ({
        chatId, phase: chatId === ids.at(-1) ? "queued" : "running", kind: "agent", updatedAt: now,
      }))
      return route.fulfill({ json: { now, items } })
    })
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(editor).toBeVisible({ timeout: 45_000 })
    const draft = "Cruzar las cifras con el cuaderno"
    await editor.fill(draft)
    if (mobile) {
      await editor.blur()
      await page.getByRole("button", { name: "Abrir el menú lateral" }).first().click()
    }
    const opener = page.getByTestId("chat-work-open").filter({ visible: true }).first()
    await expect(page.locator('[data-chat-row-id="atlas-101"]:visible').first()).toBeVisible()
    await opener.click()
    const panel = page.getByTestId("chat-work")
    const waiting = panel.getByTestId("work-filter-waiting")
    const older = panel.getByTestId("work-older")
    const next = panel.getByRole("button", { name: "Siguiente" })
    const shows = async (n: number) => {
      await expect(panel.getByText("Cuaderno " + n, { exact: true })).toBeVisible()
      await expect(waiting).toHaveAttribute("aria-pressed", "true")
      await expect(panel.locator("li")).toHaveCount(1)
      await expect(panel.getByText("Ajeno")).toHaveCount(0)
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0)).toBe(true)
    }
    await waiting.click()
    await shows(20)
    await older.click()
    await expect(panel.getByRole("alert")).toContainText("No se pudieron cargar")
    await shows(20)
    for (const n of [40, 60, 80, 100, 101]) {
      await older.click()
      if (n === 60 || n === 100) await next.click()
      await shows(n)
    }
    await expect(older).toHaveCount(0)
    await expect(panel.getByRole("alert")).toHaveCount(0)
    await expect(panel.getByText(/81 a 101 de 101/)).toBeVisible()
    await page.screenshot({ path: info.outputPath("tasks-101-" + width + ".png"), animations: "disabled" })
    await panel.getByRole("button", { name: "Anterior" }).click()
    await shows(80)
    await next.click()
    await shows(101)
    const field = panel.getByRole("searchbox", { name: "Buscar por título en los chats cargados" })
    const beforeSearch = reads.length
    await field.fill("Cuaderno 40")
    await field.press("Enter")
    await shows(40)
    await expect(panel.getByText(/de 1 con títulos coincidentes/)).toBeVisible()
    expect(reads.at(-1)).toEqual([chats[39].id])
    await expect(next).toHaveCount(0)
    await page.screenshot({ path: info.outputPath("tasks-title-" + width + ".png"), animations: "disabled" })
    await field.fill("Ajeno")
    await panel.getByRole("button", { name: "Buscar tareas" }).click()
    await expect(panel.getByText("Ningún título coincide en los chats cargados.")).toBeVisible()
    await expect(panel.locator("li")).toHaveCount(0)
    await panel.getByRole("button", { name: "Quitar búsqueda" }).click()
    await expect(field).toHaveValue("")
    await shows(101)
    await expect(panel.getByText(/81 a 101 de 101/)).toBeVisible()
    const fresh = reads.slice(beforeSearch)
    expect(fresh.some(batch => batch.length === 1)).toBe(true)
    expect(fresh.every(batch => batch.length === 1 && batch[0] === chats[39].id || batch.length === 21)).toBe(true)
    expect([...new Set(summaryQueries)]).toEqual(["ids"])
    await panel.getByRole("button", { name: "Cerrar" }).click()
    await expect(panel).toHaveCount(0)
    await expect(editor).toHaveValue(draft)
    expect(pages).toEqual([1, 2, 2, 3, 4, 5, 6])
    expect([...new Set(reads.flat())].sort()).toEqual(chats.map(chat => chat.id).sort())
    expect(reads.every(ids => ids.length > 0 && ids.length <= 40 && new Set(ids).size === ids.length)).toBe(true)
    expect(writes).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(sent("/agent/task")).toEqual([])
    expect(errors).toEqual([])
  })
