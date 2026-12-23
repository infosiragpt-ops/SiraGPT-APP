import { expect } from "@playwright/test"
import { test, workspace } from "./helpers/workspace-http"

test.use({ locale: "es-PE", readerTransport: true })
test.describe.configure({ timeout: 60_000 })
const query = "atlas solar en espera"

for (const width of [1366, 390]) {
  test("one tab closes while the other keeps the full reader search and can open its article at " + width, async ({ page, local }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 868 })
    const { editor, errors } = await workspace(page, local.api)
    await editor.fill("Dejar en borrador")
    await editor.blur()
    await page.getByTestId("workspace-search").click()
    const reader = page.getByTestId("workspace-reader")
    const address = reader.getByRole("textbox", { name: "Busca o pega una dirección web" })
    const tabs = reader.locator("[data-reader-tab]")
    const close = reader.locator("[data-reader-close]")
    const hits = reader.locator(".reader-hit")
    const submit = async () => {
      await address.fill(query)
      await address.press("Enter")
    }
    const count = (key: string) => local.events.filter(e => e[key] === query).length
    await submit()
    await expect.poll(() => count("waiting")).toBe(1)
    await reader.getByTestId("reader-new-tab").click()
    await submit()
    await expect.poll(() => count("lookup")).toBe(2)
    await expect(tabs).toHaveCount(2)
    // Close the first waiter on desktop and the joining waiter on touch layouts.
    await close.nth(width === 390 ? 1 : 0).click()
    await expect.poll(() => count("left")).toBe(1)
    expect(count("dropped")).toBe(0)
    local.releaseReader()
    await expect(hits).toHaveCount(1)
    await hits.first().getByText("Atlas solar del sur", { exact: true }).click()
    await expect(reader.getByText("Lectura integrada del atlas.")).toBeVisible()
    expect(local.events.filter(e => e.provider === "api.duckduckgo.com")).toHaveLength(1)
    expect(local.events.filter(e => e.read)).toEqual([{ read: "https://docs.example.org/atlas" }])
    expect(local.events.filter(e => e.method === "POST" && e.request !== "/api/search/reader")).toEqual([])
    expect(count("dropped")).toBe(0)
    await expect(editor).toHaveValue("Dejar en borrador")
    expect(errors).toEqual([])
  })
}
