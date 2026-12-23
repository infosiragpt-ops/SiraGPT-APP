import { expect } from "@playwright/test"
import { test } from "./helpers/workspace-http"
import { fixture } from "./helpers/workspace-app"

test.use({ taskSummary: true, locale: "es-PE", serviceWorkers: "block" })
const names = [
  "Informe de energía", "Revisión de ventas", "Fuentes de la costa", "Comparativa trimestral",
  "Presupuesto de investigación y plan de entregas para el próximo semestre", "Otra cuenta",
]
const list = names.map((title, i) => ({ title, id: "sample-" + i }))

for (const width of [1440, 390, 320]) {
  test("read-only chat activity, local HTTP and task snapshots at " + width, async ({ local, page }, info) => {
    const mobile = width < 700
    await page.setViewportSize({ width, height: width === 320 ? 660 : 886 })
    const { errors, sent, editor } = await fixture(page, "PRO", "workspace-owner", list)
    await page.route(/\/api\/chats\/work\/summary(?:\?.*)?$/, route => {
      const u = new URL(route.request().url())
      if (!["127.0.0.1", "localhost"].includes(u.hostname)) return route.abort()
      return route.continue({ url: local.api + "/chats/work/summary" + u.search })
    })
    const reads = () => local.events.filter(e => e.request === "/api/chats/work/summary")
    await editor.fill("Borrador pendiente")
    if (mobile) {
      await editor.blur()
      await page.getByRole("button", { name: "Abrir el menú lateral" }).first().click()
    }
    if (width === 390) await page.evaluate(() => document.documentElement.classList.add("dark"))
    const open = page.getByTestId("chat-work-open").filter({ visible: true }).first()
    await expect(open).toBeVisible()
    expect(reads()).toHaveLength(0)
    const output = page.waitForResponse(r => r.url().includes("/chats/work/summary"))
    await open.click()
    const response = await output
    expect(response.status()).toBe(200)
    expect(response.headers()["cache-control"]).toBe("private, no-store")
    expect(await response.text()).not.toMatch(/private-job|sample-5|never display/)
    const panel = page.getByTestId("chat-work")
    await expect(panel.locator("li")).toHaveCount(5)
    await expect(panel.getByText(names[5])).toHaveCount(0)
    await expect(panel.getByText(names[2], { exact: true })).toBeVisible()
    expect(await panel.evaluate(el => {
      const box = el.getBoundingClientRect()
      return box.x >= -1 && box.right <= innerWidth + 1 && box.top >= -1 &&
        box.bottom <= innerHeight + 1 && el.scrollWidth <= el.clientWidth + 1
    })).toBe(true)
    await page.screenshot({ path: info.outputPath("tasks-" + width + ".png"), animations: "disabled" })
    await panel.getByTestId("work-filter-unconfirmed").click()
    await expect(panel.locator("li")).toHaveCount(1)
    await expect(panel.locator("li")).toContainText(names[2])
    await panel.getByTestId("work-filter-waiting").click()
    await expect(panel.locator("li")).toHaveCount(1)
    await expect(panel.locator("li")).toContainText(names[1])
    await panel.getByTestId("work-refresh").click()
    await expect.poll(() => reads().length).toBeGreaterThanOrEqual(2)
    await expect(panel.getByTestId("work-refresh")).toBeEnabled()
    await panel.getByRole("button", { name: "Cerrar", exact: true }).click()
    await expect(panel).toHaveCount(0)
    await expect(editor).toHaveValue("Borrador pendiente")
    await open.click()
    const selected = page.waitForResponse(r => new URL(r.url()).pathname === "/api/chats/sample-0")
    await panel.getByText(names[0], { exact: true }).click()
    expect((await selected).status()).toBe(200)
    await expect(panel).toHaveCount(0)
    expect(reads().every(e => e.method === "GET")).toBe(true)
    expect(sent("/ai/generate")).toEqual([])
    expect(sent("/agent/task")).toEqual([])
    expect(sent("/ai/document-edit")).toEqual([])
    expect(errors).toEqual([])
  })
}
