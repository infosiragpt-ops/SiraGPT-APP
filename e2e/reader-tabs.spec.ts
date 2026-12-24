import { expect, type Page, type Locator } from "@playwright/test"
import { readFile } from "node:fs/promises"
import JSZip from "jszip"
import { test, workspace } from "./helpers/workspace-http"

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 90_000 })
const url = "https://atlas.example.org/sol"
const title = "Energía solar en la costa"

async function start(page: Page, api: string) {
  const state = await workspace(page, api)
  const writes: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (request.method() !== "GET" && /\/api\/(?:memory(?:\/|$)|ai\/generate$)/.test(path)) writes.push(path)
  })
  await state.editor.fill("Consulta sin enviar")
  await state.editor.blur()
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox", { name: "Busca o pega una dirección web" })
  await expect(address).toBeFocused()
  return {
    ...state, writes, reader, address, tabs: reader.locator("[data-reader-tab]"),
    create: reader.getByTestId("reader-new-tab"), open: reader.getByTestId("reader-open-tab"),
    close: reader.locator("[data-reader-close]"), content: reader.locator(".reader-content"),
    hits: reader.locator(".reader-hit"), action: (name: string) => reader.getByRole("button", { name, exact: true }),
  }
}
async function contained(reader: Locator) {
  expect(await reader.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    return Array.from(el.querySelectorAll("header,form,.reader-tabs,.reader-content,.reader-actions,.reader-hit")).filter(node => {
      const rect = node.getBoundingClientRect()
      return rect.width && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1 ||
        (!node.classList.contains("reader-tabs") && node.scrollWidth > node.clientWidth + 1))
    }).map(node => node.className)
  })).toEqual([])
}

async function savePrompt(page: Page, save: Locator, accept: boolean) {
  const prompt = page.waitForEvent("dialog", { timeout: 6000 })
  const click = save.click()
  const dialog = await prompt
  const message = dialog.message()
  if (accept) await dialog.accept()
  else await dialog.dismiss()
  await click
  return message
}

for (const width of [1518, 390, 320]) {
  test("switches reading tabs without repeating a request or sharing draft filters at " + width, async ({ page, local }, info) => {
    await page.setViewportSize({ width, height: width > 960 ? 1036 : 844 })
    const { reader, address, tabs, create, open, close, hits, action, content, editor, errors, writes } = await start(page, local.api)
    await expect(tabs).toHaveCount(0)
    await contained(reader)
    await address.fill("mapas solares")
    await reader.getByTestId("reader-filters").click()
    const host = reader.getByLabel("Sitio y subdominios")
    await host.fill("atlas.example.org")
    await reader.getByLabel("Preferir resultados de").selectOption("week")
    await action("Buscar").click()
    await expect(hits).toHaveCount(1)
    await expect(hits.first()).toContainText(title)
    await contained(reader)
    await hits.first().getByTestId("reader-pin").click()
    await open.first().click()
    await expect(tabs).toHaveCount(2)
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true")
    await expect(address).toHaveValue(url)
    await expect(content.locator(".reader-page")).toContainText("La energía aumentó un 12 %.")
    await expect(action("Atrás")).toBeDisabled()
    await expect(reader.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")
    await contained(reader)
    await page.screenshot({ path: info.outputPath("tabs-" + width + ".png"), animations: "disabled" })
    await tabs.first().click()
    await expect(address).toHaveValue("mapas solares")
    await expect(reader.getByTestId("reader-applied")).toContainText("Última semana")
    await expect(hits).toHaveCount(1)
    await contained(reader)
    await address.fill("borrador 1")
    await reader.getByTestId("reader-filters").click()
    await host.fill("prueba.example.org")
    await create.click()
    await expect(address).toBeFocused()
    await expect(address).toHaveValue("")
    await expect(reader.getByTestId("reader-filters")).toHaveAttribute("data-active", "false")
    await address.fill("borrador 3")
    await tabs.nth(2).press("Home")
    await expect(host).toHaveValue("prueba.example.org")
    await expect(address).toHaveValue("borrador 1")
    await tabs.first().press("ArrowLeft")
    await expect(address).toHaveValue("borrador 3")
    await close.nth(1).click()
    await expect(tabs).toHaveCount(2)
    await expect(address).toHaveValue("borrador 3")
    await tabs.nth(1).press("Delete")
    await expect(tabs).toHaveCount(0)
    await expect(address).toHaveValue("borrador 1")
    await expect(host).toHaveValue("prueba.example.org")
    await host.press("Escape")
    await expect(reader.getByTestId("reader-applied")).toContainText("Última semana")
    expect(local.events.filter(e => e.read)).toEqual([{ read: url }])
    expect(local.events.filter(e => e.searched)).toHaveLength(1)
    await expect(editor).toHaveValue("Consulta sin enviar")
    expect(writes).toEqual([])
    expect(errors).toEqual([])
  })
}

test("shares pinned readings across tabs and reuses the exact URL for comparison", async ({ page, local }) => {
  const { reader, address, tabs, action, errors, editor } = await start(page, local.api)
  await address.fill("energía comparada")
  await address.press("Enter")
  const pins = reader.getByTestId("reader-pin")
  await expect(pins).toHaveCount(3)
  await pins.first().click()
  await pins.nth(1).click()
  await action(title).click({ modifiers: ["Control"] })
  await expect(reader.locator(".reader-page")).toContainText("La energía aumentó un 12 %.")
  await expect(tabs).toHaveCount(2)
  await tabs.first().click()
  await action("Revisar fuentes").click()
  await reader.getByTestId("reader-compare").click()
  await expect(page.getByTestId("reader-comparison").getByTestId("compare-coverage")).toHaveText("2 páginas leídas · 1 parcial")
  expect(local.events.filter(e => e.read).map(e => e.read)).toEqual([url, "https://datos.example.org/costa"])
  await page.getByRole("button", { name: "Cerrar comparación" }).click()
  await tabs.last().click()
  await expect(reader.locator(".reader-page")).toBeVisible()
  await action("Revisar fuentes").click()
  await reader.getByTestId("reader-compare").click()
  await expect(page.getByTestId("reader-comparison").getByTestId("compare-coverage")).toHaveText("2 páginas leídas · 1 parcial")
  expect(local.events.filter(e => e.read)).toHaveLength(2)
  await expect(editor).toHaveValue("Consulta sin enviar")
  expect(errors).toEqual([])
})

for (const width of [1366, 390]) {
  test("checks repeated quotations against an updated tab locally at " + width, async ({ page, local }, info) => {
    await page.setViewportSize({ width, height: width > 960 ? 936 : 844 })
    const { reader, address, action, content, errors, editor, writes } = await start(page, local.api)
    const original = "Balance 2024\nLima\nSe generaron 42 MWh.\nFin"
    const current = "Balance 2025\nLima\nSe generaron 65 MWh.\nFin\nLima"
    let reads = 0
    await page.route("**/search/reader", async route => {
      expect(route.request().postDataJSON()).toMatchObject({ kind: "page", value: url })
      ++reads
      await route.fulfill({ json: {
        kind: "page", url, title, domain: "atlas.example.org", truncated: reads > 1,
        text: reads === 1 ? original : current,
      } })
    })
    await address.fill(url)
    await address.press("Enter")
    await expect(content.locator(".reader-page")).toContainText("Balance 2024")
    await reader.getByTestId("reader-pin").press("Enter")
    const changes = reader.getByTestId("reader-changes")
    await expect(changes).toHaveCount(0)
    await action("Revisar fuentes").click()
    await reader.getByTestId("reader-compare").click()
    const review = page.getByTestId("reader-comparison")
    for (const n of [2, 3]) await review.getByRole("button", { name: "Citar pasaje " + n }).click()
    await review.getByRole("button", { name: "Cerrar comparación" }).click()
    await action("Volver a la lectura").click()
    await action("Actualizar").click()
    await expect(content.locator(".reader-page")).toContainText("Balance 2025")
    await changes.locator("summary").press("Enter")
    await expect(changes).toContainText("Diferencia 1 de 3")
    await expect(changes).toContainText("Hay una lectura parcial.")
    await expect(changes).toContainText("Aparece 2 veces, la primera en el pasaje 2.")
    await expect(changes).toContainText("No aparece en los pasajes leídos.")
    await action("Diferencia siguiente").press("Enter")
    await expect(changes.locator("[data-side=before] mark")).toHaveText("42")
    await expect(changes.locator("[data-side=after] mark")).toHaveText("65")
    await contained(reader)
    await changes.evaluate(el => el.scrollIntoView({ block: "start" }))
    await page.screenshot({ path: info.outputPath("compare-reading-" + width + ".png"), animations: "disabled" })
    await action("Diferencia siguiente").press("Enter")
    await expect(action("Diferencia siguiente")).toBeDisabled()
    await expect(changes).toContainText("Sin pasaje correspondiente.")
    await action("Diferencia anterior").press("Enter")
    await expect(changes).toContainText("Diferencia 2 de 3")
    await action("Revisar fuentes").click()
    await reader.getByTestId("reader-compare").click()
    await review.getByTestId("open-reading-notes").click()
    await expect(review.locator("blockquote")).toHaveText(["Lima", "Se generaron 42 MWh."])
    expect(reads).toBe(2)
    await expect(editor).toHaveValue("Consulta sin enviar")
    expect(writes).toEqual([])
    expect(errors).toEqual([])
  })

  test("keeps the pinned reading through a new version, offline recovery and Word export at " + width, async ({ page, local }) => {
    await page.setViewportSize({ width, height: width > 960 ? 936 : 844 })
    const { reader, address, action, content, errors, editor, writes } = await start(page, local.api)
    const old = "El dato inicial era 42."
    const later = "El dato posterior es 999."
    let reads = 0
    await page.route("**/search/reader", async route => {
      expect(route.request().postDataJSON()).toMatchObject({ kind: "page", value: url })
      ++reads
      await route.fulfill({ json: {
        kind: "page", url, domain: "atlas.example.org", truncated: reads === 1,
        title: reads === 1 ? title : "Edición posterior", text: reads === 1 ? old : later,
      } })
    })
    await address.fill(url)
    await address.press("Enter")
    await expect(content.locator(".reader-page")).toContainText(old)
    await reader.getByTestId("reader-pin").press("Enter")
    await expect(reader.getByTestId("reader-held-version")).toContainText(title)
    await address.press("Control+Enter")
    await expect(content.locator(".reader-page")).toContainText(later)
    await expect(reader.getByTestId("reader-held-version")).toContainText(title)
    await reader.locator("[data-reader-close]").first().click()
    await expect(content.locator(".reader-page")).toContainText(later)
    await contained(reader)

    // Save explicitly before opening comparison. Closing the source tab
    // must not substitute a later capture of the same public URL.
    const saved = reader.getByTestId("reader-saved")
    await saved.click()
    const consent = await savePrompt(page, action("Guardar lectura"), true)
    expect(consent.split("\n").filter(line => line.startsWith("https://"))).toEqual([url])
    expect(consent).not.toContain(old)
    expect(consent).not.toContain(later)
    await expect(reader.getByTestId("reader-copy")).toContainText("Copia guardada en este dispositivo.")
    await action("Cerrar navegador").click()
    // Closing restores the draft focus. While typing on mobile, the
    // search action is in the header instead of the quick action tray.
    if (width < 768) await expect(editor).toBeFocused()
    await page.getByTestId(width < 768 ? "workspace-open-reader" : "workspace-search").click()
    await saved.click()
    await action("Retomar lectura").click()
    await expect(content.locator(".reader-page")).toContainText(later)
    const changes = reader.getByTestId("reader-changes")
    await changes.locator("summary").press("Enter")
    await expect(changes.locator("[data-side=before]")).toContainText(old)
    await expect(changes.locator("[data-side=after]")).toContainText(later)
    await expect(changes).toContainText("Hay una lectura parcial.")
    await action("Revisar fuentes").press("Enter")
    await reader.getByTestId("reader-compare").press("Enter")
    const compare = page.getByTestId("reader-comparison")
    await expect(compare.getByTestId("compare-coverage")).toHaveText("1 página leída · 1 parcial")
    await expect(compare.getByTestId("passages")).toContainText(old)
    await expect(compare).not.toContainText(later)
    await compare.getByRole("button", { name: "Citar pasaje 1" }).press("Enter")
    await compare.getByTestId("open-reading-notes").press("Enter")
    await expect(compare.locator("blockquote")).toHaveText(old)
    const downloaded = page.waitForEvent("download")
    await compare.getByTestId("reader-download-report").click()
    const zip = await JSZip.loadAsync(await readFile(await (await downloaded).path()), { checkCRC32: true })
    const report = await zip.file("word/document.xml")!.async("string")
    const notes = await zip.file("word/footnotes.xml")!.async("string")
    expect(report).toContain(old)
    expect(notes).toContain(title)
    expect(notes).toContain(url)
    expect(notes).toContain("Lectura parcial")
    expect(report + notes).not.toContain(later)
    expect(report + notes).not.toContain("Edición posterior")
    expect(reads).toBe(2)
    await expect(editor).toHaveValue("Consulta sin enviar")
    expect(writes).toEqual([])
    expect(errors).toEqual([])
  })
}

test("restores two redirected captures at one address and cites both offline without another read", async ({ page, local }, info) => {
  await page.setViewportSize({ width: 1518, height: 936 })
  const { reader, address, tabs, open, close, hits, action, errors, editor, writes } = await start(page, local.api)
  const origins = [url, "https://datos.example.org/costa"]
  const destination = "https://archivo.example.org/estacion"
  const passages = ["Enero registró 23 unidades.", "Febrero registró 37 unidades."]
  const requests: string[] = []
  let offline = false
  await page.route("**/search/reader", async route => {
    const { kind, value } = route.request().postDataJSON()
    requests.push(value)
    if (offline) return route.abort("internetdisconnected")
    if (kind === "search") return route.fallback()
    const i = origins.indexOf(value)
    if (i < 0) return route.abort()
    await route.fulfill({ json: {
      kind: "page", url: destination, domain: "archivo.example.org",
      title: "Estación costera", text: passages[i], truncated: false,
    } })
  })
  await address.fill("energía comparada")
  await address.press("Enter")
  await expect(hits).toHaveCount(3)
  for (const i of [0, 1]) await hits.nth(i).getByTestId("reader-pin").click()
  for (const i of [0, 1]) {
    if (i) await tabs.first().click()
    await open.nth(i).click()
    await expect(address).toHaveValue(destination)
    await expect(reader.locator(".reader-page")).toContainText(passages[i])
  }
  // Neither origin has been compared or quoted yet. Only the two
  // visible tab captures can supply the right attribution after reload.
  await close.first().click()
  await expect(tabs).toHaveCount(2)
  await reader.getByTestId("reader-saved").click()
  const question = await savePrompt(page, action("Guardar lectura"), true)
  expect(question.split("\n").filter(line => line.startsWith("https://"))).toEqual([destination, ...origins])
  for (const text of passages) expect(question).not.toContain(text)
  await expect(reader.getByTestId("reader-copy")).toContainText("Copia guardada en este dispositivo.")
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(editor).toBeVisible()
  await page.getByTestId("workspace-search").click()
  await reader.getByTestId("reader-saved").click()
  await expect(action("Retomar lectura")).toBeEnabled()
  offline = true
  await page.context().setOffline(true)
  try {
    await action("Retomar lectura").click()
    await expect(tabs).toHaveCount(2)
    for (const i of [0, 1]) {
      await tabs.nth(i).click()
      await expect(address).toHaveValue(destination)
      await expect(reader.getByTestId("reader-age")).toBeVisible()
      await expect(reader.locator(".reader-page")).toContainText(passages[i])
      await expect(reader.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")
    }
    await action("Revisar fuentes").press("Enter")
    await reader.getByTestId("reader-compare").press("Enter")
    const comparison = page.getByTestId("reader-comparison")
    const pages = comparison.getByTestId("comparison-page")
    await expect(pages).toHaveCount(2)
    await expect(pages.last()).toContainText("Mismo destino que la fuente 1")
    for (const i of [0, 1]) {
      const column = pages.nth(i)
      await column.locator("summary").click()
      await expect(column).toContainText(origins[i])
      await expect(column).toContainText(destination)
      await expect(column.getByTestId("passages")).toContainText(passages[i])
      await expect(column).not.toContainText(passages[1 - i])
      await column.getByRole("button", { name: "Citar pasaje 1" }).click()
    }
    await page.screenshot({ path: info.outputPath("offline-redirects.png"), animations: "disabled" })
    await comparison.getByTestId("open-reading-notes").click()
    await expect(comparison.locator("blockquote")).toHaveText(passages)
  } finally { await page.context().setOffline(false) }
  expect(requests).toEqual(["energía comparada", ...origins])
  expect(local.events.filter(e => e.lookup).map(e => e.lookup)).toEqual(["energía comparada"])
  expect(local.events.filter(e => e.read)).toEqual([])
  expect(writes).toEqual([])
  await expect(editor).toHaveValue("Consulta sin enviar")
  expect(errors).toEqual([])
})

test("confirms the requested and final reading addresses before retaining a redirected source", async ({ page, local }) => {
  const { reader, address, action, errors, writes } = await start(page, local.api)
  const selected = "https://datos.example.org/costa"
  const destination = "https://campo.example.org/informe?mes=6&zona=sur"
  await address.fill("energía comparada")
  await address.press("Enter")
  await reader.getByTestId("reader-pin").nth(1).click()
  await action("Revisar fuentes").click()
  await expect(reader.locator(".reader-review")).toContainText("Pendiente de lectura")
  await reader.getByTestId("reader-compare").click()
  const compare = page.getByTestId("reader-comparison")
  await compare.getByRole("button", { name: "Citar pasaje 1" }).click()
  await compare.getByTestId("open-reading-notes").click()
  await compare.getByLabel("Nota de la cita 1").fill("Anotación privada")
  await compare.getByRole("button", { name: "Cerrar comparación" }).click()
  await expect(reader.locator(".reader-review")).toContainText(destination)
  await reader.getByTestId("reader-saved").click()
  const save = action("Guardar lectura")
  const question = await savePrompt(page, save, false)
  expect(question.split("\n").filter(line => line.startsWith("https://"))).toEqual([selected, destination])
  expect(question).not.toMatch(/Anotación privada|estación del sur|Mediciones|Resultados del equipo/)
  await expect(action("Retomar lectura")).toHaveCount(0)
  expect(await savePrompt(page, save, true)).toBe(question)
  await expect(reader.getByTestId("reader-copy")).toContainText("Copia guardada en este dispositivo.")
  await action("Cerrar navegador").click()
  await page.getByTestId("workspace-search").click()
  await reader.getByTestId("reader-saved").click()
  await action("Retomar lectura").click()
  await action("Revisar fuentes").click()
  await reader.getByTestId("reader-compare").click()
  await compare.locator("summary").click()
  await expect(compare).toContainText(selected)
  await expect(compare).toContainText(destination)
  await compare.getByTestId("open-reading-notes").click()
  await expect(compare.getByLabel("Nota de la cita 1")).toHaveValue("Anotación privada")
  expect(local.events.filter(e => e.read)).toEqual([{ read: selected }])
  expect(writes).toEqual([])
  expect(errors).toEqual([])
})

test("reaching six tabs cannot launch a seventh request and closing clears the session", async ({ page, local }) => {
  const { reader, address, tabs, create, action, errors } = await start(page, local.api)
  await address.fill("mapas solares")
  await address.press("Control+Enter")
  await expect(reader.locator(".reader-hit")).toHaveCount(3)
  for (let i = 0; i < 4; i++) await create.click()
  await expect(tabs).toHaveCount(6)
  await expect(create).toBeDisabled()
  await address.fill("texto temporal")
  await address.press("Control+Enter")
  await expect(reader.getByRole("alert")).toContainText("seis pestañas")
  await expect(address).toHaveValue("texto temporal")
  await expect(tabs).toHaveCount(6)
  await tabs.nth(1).click()
  await expect(reader.getByTestId("reader-open-tab").first()).toBeDisabled()
  await action("Cerrar navegador").click()
  await expect(reader).toHaveCount(0)
  await page.getByTestId("workspace-search").click()
  await expect(address).toHaveValue("")
  await expect(tabs).toHaveCount(0)
  expect(local.events.filter(e => e.searched)).toHaveLength(1)
  expect(errors).toEqual([])
})

test("holds a load in a background tab, closes it and ignores late responses", async ({ page, local }) => {
  const { reader, address, create, tabs, close, content, errors } = await start(page, local.api)
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  let started = 0, settled = 0
  await page.route("**/search/reader", async route => {
    if (route.request().postDataJSON().value !== "consulta retenida") return route.fallback()
    started++
    await wait
    await route.fulfill({ json: { kind: "search", query: "consulta retenida", results: [] } }).catch(() => {})
    settled++
  })
  try {
    await address.fill("consulta retenida")
    await address.press("Enter")
    await expect.poll(() => started).toBe(1)
    await create.click()
    await address.fill(url)
    await address.press("Enter")
    await expect(content.locator(".reader-page")).toContainText("La energía aumentó un 12 %.")
    await close.first().click()
    await expect(tabs).toHaveCount(0)
    release()
    await expect.poll(() => settled).toBe(1)
    await expect(address).toHaveValue(url)
    await expect(reader).not.toContainText("consulta retenida")
    expect(local.events.filter(e => e.read).map(e => e.read)).toEqual([url])
    expect(errors).toEqual([])
  } finally { release() }
})

test("restores the scroll of long pages and history without a second fetch", async ({ page, local }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { reader, tabs, content, create, address, errors, action } = await start(page, local.api)
  let reads = 0
  await page.route("**/search/reader", async route => {
    const request = route.request().postDataJSON()
    if (request.kind !== "page") return route.fallback()
    reads++
    await route.fulfill({ json: {
      kind: "page", url: request.value, domain: "atlas.example.org", title: "Cuaderno de campo", truncated: false,
      text: Array.from({ length: 120 }, (_, i) => "Párrafo " + i + ". Observaciones en el litoral.").join("\n\n"),
    } })
  })
  await address.fill(url)
  await address.press("Enter")
  await expect(reader.locator(".reader-page")).toContainText("Párrafo 119")
  const scroll = () => content.evaluate(el => el.scrollTop)
  await content.evaluate(el => { el.scrollTop = 730 })
  await expect.poll(scroll).toBe(730)
  await create.click()
  await expect.poll(scroll).toBe(0)
  await tabs.first().click()
  await expect.poll(scroll).toBe(730)
  await address.fill("energía comparada")
  await address.press("Enter")
  await expect(reader.locator(".reader-hit")).toHaveCount(3)
  await expect.poll(scroll).toBe(0)
  await action("Atrás").click()
  await expect.poll(scroll).toBe(730)
  expect(reads).toBe(1)
  expect(errors).toEqual([])
})

test("quotes the observed redirect once and saves its actual destination while changing tabs", async ({ page, local, request }, info) => {
  const { reader, address, tabs, create, action, editor, errors, writes } = await start(page, local.api)
  const original = "https://datos.example.org/costa"
  const final = "https://campo.example.org/informe?mes=6&zona=sur"
  const passage = "En junio la estación del sur recibió 5,6 horas de sol al día."
  await address.fill("energía comparada")
  await address.press("Enter")
  await reader.getByTestId("reader-pin").nth(1).click()
  await action("Mediciones de campo").click()
  await expect(address).toHaveValue(final)
  await expect(reader.locator(".reader-page")).toContainText(passage)
  await expect(reader.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")

  // Hold only the confirmed write. Both link reads and the eventual POST
  // still go through the real per-test Express routes and fake memory store.
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  let submitted = 0
  await page.route("**/api/memory", async route => {
    if (route.request().method() === "POST") {
      submitted++
      await hold
    }
    await route.fallback()
  })
  try {
    const prompt = await savePrompt(page, action("Guardar enlace en memoria"), true)
    expect(prompt.split("\n").filter(line => line.startsWith("https://"))).toEqual([final])
    await expect.poll(() => submitted).toBe(1)
    await action("Atrás").click()
    await expect(address).toHaveValue("energía comparada")
    await action("Adelante").click()
    await expect(address).toHaveValue(final)
    await expect(action("Guardar enlace en memoria")).toHaveAttribute("aria-disabled", "true")
    await create.click()
    await reader.getByTestId("reader-saved").click()
    await expect(reader.getByText("Aún no guardaste enlaces.")).toBeVisible()
    await reader.getByRole("searchbox").fill("campo")
  } finally { release() }
  await expect(reader.getByTestId("reader-saved-open")).toContainText(final)
  await expect(reader.getByRole("searchbox")).toHaveValue("campo")
  await tabs.first().click()
  await expect(action("Enlace guardado")).toHaveAttribute("aria-disabled", "true")
  await action("Revisar fuentes").click()
  await reader.getByTestId("reader-compare").click()
  const comparison = page.getByTestId("reader-comparison")
  await comparison.locator("summary").click()
  await expect(comparison).toContainText(original)
  await expect(comparison).toContainText(final)
  await comparison.getByRole("button", { name: "Citar pasaje 1" }).click()
  await comparison.getByTestId("open-reading-notes").click()
  await expect(comparison.locator("blockquote")).toHaveText(passage)
  await page.screenshot({ path: info.outputPath("reader-redirect-note.png") })
  await expect(editor).toHaveValue("Consulta sin enviar")
  expect(submitted).toBe(1)
  expect(writes).toEqual(["/api/memory"])
  expect(local.events.filter(e => e.read)).toEqual([{ read: original }])
  expect(local.events.filter(e => e.request === "/api/memory/links")).toHaveLength(2)
  const memory = await (await request.get(local.api + "/memory")).json()
  expect(memory.entries.map((entry: { text: string }) => entry.text)).toEqual([final])
  expect(errors).toEqual([])
})

for (const width of [1366, 390]) {
  test("keeps the included notebook local across first chat creation at " + width, async ({ page, local }, info) => {
    await page.setViewportSize({ width, height: width > 960 ? 936 : 844 })
    const { reader, address, tabs, hits, open, action, editor, writes, errors, sent } = await start(page, local.api)
    const privateNote = "Nota local sobre el cuarto pasaje"
    const excerpt = "La energía aumentó un 12 %."
    const message = "Consulta sin enviar\nFuente " + url
    const posts: Record<string, unknown>[] = []
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/ai/generate") {
        posts.push(request.postDataJSON())
      }
    })
    await address.fill("energía comparada")
    await address.press("Enter")
    await expect(hits).toHaveCount(3)
    await open.nth(1).click()
    await expect(reader.locator(".reader-page")).toContainText("5,6 horas de sol")
    await tabs.first().click()
    await open.first().click()
    await expect(reader.locator(".reader-page")).toContainText(excerpt)
    await expect(tabs).toHaveCount(3)
    await reader.getByTestId("reader-pin").click()
    await action("Revisar fuentes").click()
    await reader.getByTestId("reader-compare").click()
    const compare = page.getByTestId("reader-comparison")
    await compare.getByRole("button", { name: "Citar pasaje 4" }).click()
    await compare.getByTestId("open-reading-notes").click()
    const note = compare.getByLabel("Nota de la cita 1")
    await note.fill(privateNote)
    await compare.getByRole("button", { name: "Cerrar comparación" }).click()
    await reader.getByTestId("reader-use-list").click()
    await expect(editor).toHaveValue(message)
    expect(writes).toEqual([])
    expect(sent("/chats")).toHaveLength(0)

    const hold = Promise.withResolvers<void>()
    let creating = 0
    await page.route(/\/api\/chats(?:\?.*)?$/, async route => {
      if (route.request().method() === "POST") {
        creating++
        await hold.promise
      }
      await route.fallback()
    })
    try {
      await editor.press("Enter")
      await expect.poll(() => creating).toBe(1)
      await expect(reader).toHaveCount(0)
      expect(posts).toEqual([])
    } finally { hold.resolve() }

    await expect(page.getByTestId("reader-coverage")).toHaveText("Fuentes leídas · 1 de 1 · 1 parcial", { timeout: 15_000 })
    await page.getByTestId("workspace-open-reader").click()
    await expect(tabs).toHaveCount(0)
    await expect(reader.getByRole("listitem")).toHaveCount(1)
    await reader.getByTestId("reader-compare").click()
    await compare.getByTestId("open-reading-notes").click()
    await expect(note).toHaveValue(privateNote)
    await expect(compare.locator("blockquote")).toHaveText(excerpt)
    await page.screenshot({ path: info.outputPath("first-reader-turn-" + width + ".png"), animations: "disabled" })
    expect(creating).toBe(1)
    expect(sent("/chats")).toHaveLength(1)
    expect(writes).toEqual(["/api/ai/generate"])
    expect(posts).toEqual([expect.objectContaining({ prompt: message, chatId: "workspace-chat", webSearchMode: "dedicated" })])
    const outgoing = JSON.stringify([sent("/chats"), posts])
    for (const localOnly of [privateNote, excerpt, "datos.example.org", "campo.example.org", "revista.example.org"]) {
      expect(outgoing).not.toContain(localOnly)
    }
    expect(sent("/agent/task")).toHaveLength(0)
    expect(local.events.filter(e => e.lookup).map(e => e.lookup)).toEqual(["energía comparada"])
    expect(local.events.filter(e => e.read).map(e => e.read)).toEqual(["https://datos.example.org/costa", url])
    expect(local.events.filter(e => e.target).map(e => e.target)).toEqual([url])
    expect(local.events.filter(e => e.submitted).map(e => e.submitted)).toEqual([message])
    expect(errors).toEqual([])
  })
}
