import { expect, type Page, type Locator } from "@playwright/test"
import { test, workspace } from "./helpers/workspace-http"

const query = "mapas solares"
const site = "atlas.example.org"
const source = "Energía solar en la costa"

async function start(page: Page, api: string) {
  const state = await workspace(page, api)
  const requests: Record<string, string>[] = []
  page.on("request", request => {
    if (new URL(request.url()).pathname.endsWith("/search/reader")) requests.push(request.postDataJSON())
  })
  await state.editor.fill("Borrador sin enviar")
  await state.editor.blur()
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox", { name: "Busca o pega una dirección web" })
  await expect(address).toBeFocused()
  return {
    state, requests, reader, address, toggle: reader.getByTestId("reader-filters"),
    host: reader.getByLabel("Sitio y subdominios"),
    date: reader.getByLabel("Preferir resultados de"),
    hits: reader.locator(".reader-hit"),
    applied: reader.getByTestId("reader-applied"),
    action: (name: string) => reader.getByRole("button", { name, exact: true }),
  }
}

async function contained(reader: Locator) {
  expect(await reader.evaluate(root => {
    const box = root.getBoundingClientRect()
    return [root, ...root.querySelectorAll("form,input,select,button,.reader-filters,.reader-applied,.reader-content")].filter(el => {
      const r = el.getBoundingClientRect()
      if (!r.width) return false
      return r.right > box.right + 1 || r.left < box.left - 1 ||
        (!el.matches("input, select") && el.scrollWidth > el.clientWidth + 2)
    }).map(el => [el.className, el.getAttribute("aria-label"), el.clientWidth, el.scrollWidth])
  })).toEqual([])
}

for (const width of [1518, 390, 320]) {
  test("filter search, open a page and restore exact scopes from history at " + width, async ({ page, local }, info) => {
    await page.setViewportSize({ width, height: width > 960 ? 1036 : 844 })
    const { state, requests, reader, address, toggle, host, date, hits, applied, action } = await start(page, local.api)
    await address.fill(query)
    await toggle.click()
    await host.fill("Docs.Example.org/report?token=fixture")
    await date.selectOption("week")
    await host.press("Enter")
    await expect(reader.getByRole("alert")).toContainText("dominio público")
    expect(requests).toHaveLength(0)
    await host.fill("ATLAS.example.org")
    await expect(reader.getByRole("alert")).toHaveCount(0)
    await contained(reader)
    await page.screenshot({ path: info.outputPath("filter-" + width + ".png"), animations: "disabled" })
    await action("Buscar").click()
    await expect(hits).toHaveCount(1)
    await expect(hits.first()).toContainText("hace 5 días")
    await expect(applied).toContainText(site)
    await expect(applied).toContainText("Última semana")
    expect(requests).toEqual([{ kind: "search", value: query, site, freshness: "week" }])
    await expect.poll(() => local.events.filter(e => e.searched).length).toBe(1)
    expect(local.events.find(e => e.searched)).toEqual({ searched: query, domains: [site], freshness: "week" })
    await expect(reader).not.toContainText(/Dominio parecido|Enlace privado|Duplicado|Mediciones de campo/)
    await contained(reader)
    await page.screenshot({ path: info.outputPath("scoped-" + width + ".png"), animations: "disabled" })

    await action(source).click()
    await expect(reader.locator(".reader-page")).toContainText("treinta días")
    expect(requests.at(-1)).toEqual({ kind: "page", value: "https://atlas.example.org/sol" })
    await action("Buscar en este sitio").click()
    await expect(address).toBeFocused()
    await expect(address).toHaveValue("")
    await expect(host).toHaveValue(site)
    await expect(date).toHaveValue("")
    expect(requests).toHaveLength(2)
    await address.fill(query)
    await address.press("Enter")
    await expect(hits).toHaveCount(1)
    await expect(applied).not.toContainText("Preferencia")
    expect(requests.at(-1)).toEqual({ kind: "search", value: query, site })

    await toggle.click()
    await date.selectOption("month")
    await host.press("Enter")
    await expect(applied).toContainText("Último mes")
    expect(requests).toHaveLength(4)
    await action("Atrás").click()
    await expect(applied).not.toContainText("Preferencia")
    await action("Atrás").click()
    await expect(reader.locator(".reader-page")).toBeVisible()
    await action("Atrás").click()
    await expect(applied).toContainText("Última semana")
    await action("Adelante").click()
    await expect(reader.locator(".reader-page")).toBeVisible()
    await action("Atrás").click()
    expect(requests).toHaveLength(4)
    await action("Actualizar").click()
    await expect.poll(() => requests.length).toBe(5)
    await expect(hits).toHaveCount(1)
    expect(requests[4]).toEqual(requests[0])
    // Back / Forward never contact a provider. An explicit reload does,
    // even though the last result is still warm in the search cache.
    await expect.poll(() => local.events.filter(e => e.searched).length).toBe(4)
    expect(local.events.filter(e => e.searched).at(-1)).toEqual({ searched: query, domains: [site], freshness: "week" })
    await action("Repetir sin filtros").click()
    await expect(applied).toHaveCount(0)
    await expect(hits).toHaveCount(3)
    expect(requests[5]).toEqual({ kind: "search", value: query })
    await expect(reader.locator(".reader-forward")).toBeDisabled()
    await expect(reader).not.toContainText("Enlace privado")
    await contained(reader)
    await action("Atrás").click()
    await expect(applied).toContainText("Última semana")
    await toggle.click()
    await action("Limpiar filtros").click()
    await expect(host).toBeFocused()
    await expect(host).toHaveValue("")
    await expect(date).toHaveValue("")
    await page.keyboard.press("Escape")
    await expect(host).toHaveCount(0)
    await expect(address).toBeFocused()
    await expect(address).toHaveAccessibleDescription(/buscar sin filtros/)
    await expect(applied).toContainText("Última semana")
    await expect(state.editor).toHaveValue("Borrador sin enviar")
    expect(state.messages).toEqual([])
    expect(requests).toHaveLength(6)
    await action("Ir").click()
    await expect(applied).toHaveCount(0)
    await expect(hits).toHaveCount(3)
    expect(requests).toHaveLength(7)
    expect(requests[6]).toEqual({ kind: "search", value: query })
    await expect(state.editor).toHaveValue("Borrador sin enviar")
    expect(state.messages).toEqual([])
    expect(state.errors).toEqual([])
  })
}

test("the final host seeds a scoped search, direct URLs open as pages and filters stay out of saved links", async ({ page, local }) => {
  const { requests, reader, toggle, address, host, date, action, hits, applied, state } = await start(page, local.api)
  await toggle.click()
  await host.fill(site)
  await date.selectOption("year")
  await action("Escribir consulta").click()
  await expect(address).toBeFocused()
  expect(requests).toHaveLength(0)
  await address.fill("datos.example.org/costa")
  await address.press("Enter")
  await expect(reader.locator(".reader-page")).toBeVisible()
  expect(requests[0]).toEqual({ kind: "page", value: "https://datos.example.org/costa" })
  await action("Buscar en este sitio").click()
  await expect(host).toHaveValue("campo.example.org")
  await expect(address).toHaveValue("")
  await address.fill(query)
  await address.press("Enter")
  await expect(applied).toContainText("campo.example.org")
  await expect(hits).toHaveCount(0)
  expect(requests[1]).toEqual({ kind: "search", value: query, site: "campo.example.org" })
  await toggle.click()
  await host.fill("draft.example.org")
  await reader.getByTestId("reader-saved").click()
  await expect(host).toHaveCount(0)
  await reader.getByRole("searchbox").fill("filtrar")
  await reader.getByRole("searchbox").press("Enter")
  await reader.getByTestId("reader-saved").click()
  await expect(applied).toContainText("campo.example.org")
  await expect(reader.getByTestId("reader-scope-notice")).toBeVisible()
  await expect(action("Interactivo")).toHaveAccessibleDescription(/sin enviar esta búsqueda/)
  await toggle.click()
  await expect(host).toHaveValue("draft.example.org")
  await expect(applied).toContainText("campo.example.org")
  expect(requests).toHaveLength(2)
  await action("Buscar").click()
  await expect(applied).toContainText("draft.example.org")
  expect(requests).toHaveLength(3)
  expect(requests[2]).toEqual({ kind: "search", value: query, site: "draft.example.org" })
  expect(state.errors).toEqual([])
})

test("an incompatible response is never shown under a narrower scope, retry retains the original filters", async ({ page, local }) => {
  const { toggle, host, date, address, action, requests, reader, state } = await start(page, local.api)
  let attempt = 0
  await page.route("**/api/search/reader", route => {
    if (++attempt > 1) return route.fallback()
    return route.fulfill({ json: { kind: "search", query, results: [
      { title: "Resultado fuera de ámbito", url: "https://outside.example.org/", snippet: "Simulación" },
    ] } })
  })
  await toggle.click()
  await host.fill(site)
  await date.selectOption("day")
  await address.fill(query)
  await address.press("Enter")
  await expect(reader.getByRole("alert")).toContainText("No pude consultar la web")
  await expect(reader).not.toContainText("Resultado fuera de ámbito")
  expect(attempt).toBe(1)
  await reader.getByRole("alert").getByRole("button").click()
  await expect(action(source)).toBeVisible()
  expect(attempt).toBe(2)
  expect(requests).toEqual(Array(2).fill({ kind: "search", value: query, site, freshness: "day" }))
  expect(state.errors).toEqual([])
})
