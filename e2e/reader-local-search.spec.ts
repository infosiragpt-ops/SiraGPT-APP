import { expect, type Locator, type Page } from "@playwright/test"
import { test, workspace } from "./helpers/workspace-http"

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 90_000 })
const first = "https://atlas.example.org/sol"
const second = "https://datos.example.org/costa"

async function start(page: Page, api: string) {
  const state = await workspace(page, api)
  const posts: string[] = [], leaks: string[] = []
  page.on("request", r => {
    const path = new URL(r.url()).pathname
    if (r.method() !== "GET" && r.method() !== "OPTIONS" && /\/api\/(search|memory|ai\/generate|agent)/.test(path)) posts.push(path)
    if ((r.url() + r.postData()).includes("ConsultaPrivada")) leaks.push(path)
  })
  await state.editor.fill("Consulta sin enviar")
  await state.editor.blur()
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox", { name: "Busca o pega una dirección web" })
  const panel = page.getByTestId("reader-local")
  const button = (name: string) => reader.getByRole("button", { name, exact: true })
  await expect(address).toBeFocused()
  return {
    ...state, reader, button, address, panel, posts, leaks,
    tabs: reader.locator("[data-reader-tab]"), trigger: reader.getByTestId("reader-find-tabs"),
    find: reader.getByTestId("reader-find"), article: reader.locator(".reader-page"),
    query: panel.getByRole("textbox"), hits: panel.locator("[data-reader-match]"),
    open: async (value: string, separate = false) => {
      await address.fill(value)
      await address.press(separate ? "Control+Enter" : "Enter")
    },
  }
}
async function visibleSelection(article: Locator) {
  return article.evaluate(el => {
    const hit = CSS.highlights.get("sira-reader-current")
    const range = hit && Array.from(hit)[0] as Range | undefined
    if (!range || !el.contains(range.startContainer)) return null
    const prefix = document.createRange()
    prefix.selectNodeContents(el)
    prefix.setEnd(range.startContainer, range.startOffset)
    const parent = el.closest(".reader-content")!.getBoundingClientRect()
    const area = range.getBoundingClientRect()
    return {
      text: range.toString(), start: prefix.toString().length,
      visible: parent.top <= area.top && parent.bottom >= area.bottom,
    }
  })
}
async function fits(panel: Locator) {
  // The opening transform briefly scales all controls below their CSS
  // dimensions. Measure the final hit area after the dialog settles.
  await panel.evaluate(async el => { await Promise.allSettled(el.getAnimations().map(a => a.finished)) })
  expect(await panel.evaluate(el => Array.from(el.querySelectorAll("button, input, header, .reader-local-list"))
    .filter(item => item.scrollWidth > item.clientWidth + 1 || item.getBoundingClientRect().height < 44)
    .map(item => ({ tag: item.tagName, label: item.className, extra: item.scrollWidth - item.clientWidth, height: item.getBoundingClientRect().height })))).toEqual([])
}

test("find from chat keeps the draft, searches the current article and never starts a public turn", async ({ page, local }, info) => {
  await page.setViewportSize({ width: 1366, height: 936 })
  const { editor, article, address, open, tabs, find, reader, posts, leaks, sent, errors } = await start(page, local.api)
  const submit = async (text: string) => {
    await editor.fill(text)
    await editor.press("Enter")
    await expect(editor).toHaveValue(text)
  }
  const localOnly = "Busca en esta página el precio de hoy"
  await submit(localOnly)
  await expect(page.getByText("Abre una página en el lector y elige «Buscar en esta página». Tu borrador sigue aquí.", { exact: true })).toBeVisible()
  await expect(find).toHaveCount(0)
  await expect(editor).toHaveValue(localOnly)
  expect(posts).toEqual([])

  await open(first)
  await expect(article).toContainText("La energía aumentó")
  await address.fill("ConsultaPrivada")
  const command = "Localiza la palabra «energía» en esta página"
  await submit(command)
  const box = find.getByRole("textbox")
  await expect(box).toBeFocused()
  await expect(box).toHaveValue("energía")
  await expect(find.getByRole("status")).toHaveText("1 de 2")
  await box.press("Enter")
  await expect(find.getByRole("status")).toHaveText("2 de 2")
  await expect.poll(() => visibleSelection(article)).toMatchObject({ text: "energía", visible: true })
  await expect(editor).toHaveValue(command)
  await expect(address).toHaveValue("ConsultaPrivada")
  await page.screenshot({ path: info.outputPath("chat-find-page.png"), animations: "disabled" })
  await box.press("Escape")
  await reader.getByTestId("reader-new-tab").click()
  await open(second)
  await expect(article).toContainText("a mediodía")
  await submit("Encuentra en esta pestaña la frase «a mediodía»")
  await expect(tabs.last()).toHaveAttribute("aria-selected", "true")
  await expect(find.getByRole("status")).toHaveText("1 de 1")
  await expect.poll(() => visibleSelection(article)).toMatchObject({ text: "a mediodía", visible: true })
  await submit(localOnly)
  await expect(box).toHaveValue("el precio de hoy")
  await expect(find.getByRole("status")).toHaveText("Sin resultados")
  await expect(editor).toHaveValue(localOnly)
  await box.press("Escape")
  await expect(find).toHaveCount(0)
  expect(sent("/chats")).toEqual([])
  expect(posts).toEqual(["/api/search/reader", "/api/search/reader"])
  expect(local.events.filter(e => e.read).map(e => e.read)).toEqual([first, second])
  expect(leaks).toEqual([])

  // Analysis is a normal model turn, not a text search on the displayed page.
  const prompts: string[] = []
  await page.route("**/api/ai/generate", route => {
    prompts.push(route.request().postDataJSON().prompt)
    return route.fulfill({ contentType: "text/event-stream", body: 'data: {"content":"Resumen de prueba."}\n\ndata: [DONE]\n\n' })
  })
  const prompt = "Resume el informe y explica cómo se usa «Buscar en esta página»."
  await editor.fill(prompt)
  await editor.press("Enter")
  await expect.poll(() => prompts, { timeout: 15_000 }).toEqual([prompt])
  await expect(editor).toHaveValue("")
  await expect(find).toHaveCount(0)
  expect(errors).toEqual([])
})

for (const width of [1366, 390, 320]) {
  test("searches only the open article bodies, jumps to a repeat, then restores offline at " + width, async ({ page, local }, info) => {
    await page.setViewportSize({ width, height: width > 960 ? 936 : 844 })
    const { editor, reader, article, address, tabs, open, trigger, button, find, panel, query, hits, posts, leaks, errors } = await start(page, local.api)
    await open("energía comparada")
    await expect(reader.locator(".reader-hit")).toHaveCount(3)
    await open(first, true)
    await expect(article).toContainText("La energía aumentó")
    await address.fill("Borrador apartado")
    await reader.getByTestId("reader-new-tab").click()
    await open(second)
    await expect(article).toContainText("a mediodía")
    await expect(tabs).toHaveCount(3)
    await address.press("Control+Shift+f")
    await expect(query).toBeFocused()
    await expect(panel.getByRole("status")).toHaveText("2 lecturas disponibles")
    await expect(panel).toContainText("Parcial")
    await expect(panel).not.toContainText("Borrador apartado")
    for (const token of ["ConsultaPrivada", "Energía comparada", "Borrador apartado", "campo.example.org"]) {
      await query.fill(token)
      await expect(panel.getByRole("status")).toHaveText("Sin resultados")
    }
    await query.fill("energia")
    await expect(panel.getByRole("status")).toHaveText("3 coincidencias en 2 lecturas")
    await expect(hits).toHaveCount(3)
    await expect(panel.locator("mark")).toHaveText(["energía", "energía", "energía"])
    await fits(panel)
    await page.screenshot({ path: info.outputPath("local-search-" + width + ".png"), animations: "disabled" })
    await query.press("ArrowDown")
    await expect(hits.first()).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(hits.nth(1)).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(panel).toHaveCount(0)
    await expect(find.getByRole("textbox")).toBeFocused()
    await expect(find.getByRole("status")).toHaveText("2 de 2")
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true")
    await expect(address).toHaveValue("Borrador apartado")
    const last = (await article.textContent())!.lastIndexOf("energía")
    await expect.poll(() => visibleSelection(article)).toEqual({ text: "energía", start: last, visible: true })
    await page.screenshot({ path: info.outputPath("local-match-" + width + ".png"), animations: "disabled" })
    await trigger.click()
    await expect(query).toHaveValue("energia")
    await query.press("Escape")
    await expect(trigger).toBeFocused()
    await expect(find.getByRole("status")).toHaveText("2 de 2")
    await find.getByRole("textbox").press("Escape")
    await expect(find).toHaveCount(0)
    expect(await visibleSelection(article)).toBeNull()
    await expect(editor).toHaveValue("Consulta sin enviar")
    expect(posts).toEqual(Array(3).fill("/api/search/reader"))
    expect(leaks).toEqual([])
    expect(errors).toEqual([])

    await reader.getByTestId("reader-saved").click()
    page.once("dialog", d => d.accept())
    await button("Guardar lectura").click()
    await expect(reader.getByTestId("reader-copy")).toContainText("Copia guardada")
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(editor).toBeVisible()
    await page.getByTestId("workspace-search").click()
    await reader.getByTestId("reader-saved").click()
    await expect(button("Retomar lectura")).toBeEnabled()
    await page.context().setOffline(true)
    try {
      await button("Retomar lectura").click()
      await expect(tabs).toHaveCount(3)
      await expect(find).toHaveCount(0)
      await trigger.click()
      await expect(query).toHaveValue("")
      await query.fill("a mediodia")
      await expect(hits).toHaveCount(1)
      await query.press("Enter")
      await expect(tabs.last()).toHaveAttribute("aria-selected", "true")
      await expect(find.getByRole("status")).toHaveText("1 de 1")
      await expect.poll(() => visibleSelection(article)).toMatchObject({ text: "a mediodía", visible: true })
      await reader.locator("[data-reader-close]").last().click()
      await expect(tabs).toHaveCount(2)
      await trigger.click()
      await query.fill("a mediodia")
      await expect(panel.getByRole("status")).toHaveText("Sin resultados")
      await panel.getByRole("button", { name: "Cerrar búsqueda en pestañas" }).click()
      await expect(trigger).toBeFocused()
    } finally { await page.context().setOffline(false) }
    expect(posts).toEqual(Array(3).fill("/api/search/reader"))
    expect(local.events.filter(e => e.read).map(e => e.read)).toEqual([first, second])
    expect(local.events.filter(e => e.lookup).map(e => e.lookup)).toEqual(["energía comparada"])
    expect(local.events.filter(e => e.searched)).toHaveLength(0)
    expect(leaks).toEqual([])
    expect(errors).toEqual([])
  })
}

test("matches inline link text across emphasis and scrolls to a paginated ordinal, ignoring hidden markup", async ({ page, local }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { reader, article, open, trigger, panel, query, hits, find, posts, leaks, errors } = await start(page, local.api)
  const hidden = "ConsultaPrivada"
  const endpoint = "https://lecturas.example.org/"
  await page.route("**/search/reader", route => route.fulfill({ json: {
    kind: "page", url: first, domain: "atlas.example.org", title: "Cuaderno de campo", truncated: false,
    text: [
      "# Cuaderno de campo",
      "![imagen](" + endpoint + hidden + ")",
      ...Array.from({ length: 14 }, (_, i) => "Estación " + (i + 1) + ". Energía **so**[lar](" + endpoint + hidden + ") durante la temporada de invierno. " + "Registro de temperaturas en el litoral norte. ".repeat(6)),
      "costa", "sur", "luz ".repeat(501),
    ].join("\n\n"),
  } }))
  await open(first)
  await expect(article.locator("button")).toHaveCount(14)
  await reader.getByTestId("reader-new-tab").click()
  await trigger.click()
  await query.fill(hidden)
  await expect(panel.getByRole("status")).toHaveText("Sin resultados")
  await query.fill("costa sur")
  await expect(hits).toHaveCount(0)
  await query.fill("luz")
  await expect(panel.getByRole("status")).toContainText("hasta 500 resultados")
  await query.fill("energia solar")
  await expect(hits).toHaveCount(8)
  await page.evaluate(() => { document.documentElement.classList.add("dark") })
  await page.screenshot({ path: info.outputPath("local-dark-390.png"), animations: "disabled" })
  await panel.getByRole("button", { name: "Ver más de esta lectura" }).click()
  await expect(hits).toHaveCount(14)
  await expect(hits.nth(8)).toBeFocused()
  await hits.last().click()
  await expect(find.getByRole("status")).toHaveText("14 de 14")
  const last = (await article.textContent())!.lastIndexOf("Energía solar")
  await expect.poll(() => visibleSelection(article)).toEqual({ text: "Energía solar", start: last, visible: true })
  await expect(article.locator("button").last()).toBeInViewport()
  await page.screenshot({ path: info.outputPath("local-jump-long.png"), animations: "disabled" })
  await trigger.click()
  await expect(hits).toHaveCount(8)
  await hits.first().click()
  await expect(find.getByRole("status")).toHaveText("1 de 14")
  await expect(article.locator("button").first()).toBeInViewport()
  expect(posts).toEqual(["/api/search/reader"])
  expect(leaks).toEqual([])
  expect(errors).toEqual([])
})

test("a background response cannot reorder a search in progress or reset an existing highlight", async ({ page, local }) => {
  const { reader, article, address, open, trigger, panel, tabs, query, hits, find, posts, errors } = await start(page, local.api)
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let pending = false
  await page.route("**/search/reader", async route => {
    if (route.request().postDataJSON().value !== second) return route.fallback()
    pending = true
    await delayed
    await route.fallback()
  })
  try {
    await open(first)
    await expect(article).toContainText("La energía aumentó")
    await open(second, true)
    await expect.poll(() => pending).toBe(true)
    await tabs.first().click()
    await trigger.click()
    await query.fill("energia")
    await expect(hits).toHaveCount(2)
    release()
    await expect.poll(() => local.events.filter(e => e.read).length).toBe(2)
    await expect(tabs.last()).toContainText("campo.example.org")
    await expect(panel.getByRole("status")).toContainText("2 coincidencias en 1 lectura")
    await hits.last().click()
    await expect(find.getByRole("status")).toHaveText("2 de 2")
    await address.fill("Borrador")
    await expect(find.getByRole("status")).toHaveText("2 de 2")
    await trigger.click()
    await expect(hits).toHaveCount(3)
    await query.press("Escape")
    await expect(reader).toBeVisible()
    expect(posts).toHaveLength(2)
    expect(errors).toEqual([])
  } finally { release() }
})
