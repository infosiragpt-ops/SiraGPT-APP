import { expect, type Locator, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"
import { test, workspace } from "./helpers/workspace-http"

test.use({ locale: "es-PE" })
test.describe.configure({ timeout: 100_000 })

const pageUrl = "https://atlas.example.org/sol"
const note = "Segunda aparición, en la cuarta línea."

async function open(page: Page) {
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const button = (name: string) => reader.getByRole("button", { name, exact: true })
  const address = reader.getByRole("textbox", { name: "Busca o pega una dirección web" })
  await expect(address).toBeFocused()
  return {
    reader, address, button, tabs: reader.locator("[data-reader-tab]"), saved: reader.getByTestId("reader-saved"),
    copy: reader.getByTestId("reader-copy"), age: reader.getByTestId("reader-age"),
    body: reader.locator(".reader-content"), article: reader.locator(".reader-page"),
  }
}

async function confirm(page: Page, action: Locator, message: RegExp, accept = true) {
  const dialog = page.waitForEvent("dialog", { timeout: 6000 })
  const click = action.click()
  const prompt = await dialog
  const text = prompt.message()
  if (accept) await prompt.accept()
  else await prompt.dismiss()
  await click
  expect(text).toMatch(message)
}

async function rows(page: Page) {
  // Inspect only the isolated reading database in this synthetic browser.
  return page.evaluate(() => new Promise<{ key: string; data: string }[]>((resolve, reject) => {
    const req = indexedDB.open("sira-reader")
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction("sessions")
      const table = tx.objectStore("sessions")
      const keys = table.getAllKeys()
      const values = table.getAll()
      tx.onabort = () => { db.close(); reject(tx.error) }
      tx.oncomplete = () => {
        db.close()
        resolve(keys.result.map((key, i) => ({ key: String(key), data: values.result[i].payload })))
      }
    }
  }))
}

async function fits(section: Locator) {
  expect(await section.evaluate(el => [...el.querySelectorAll("button")].filter(button =>
    button.getBoundingClientRect().height < 44 || button.clientWidth < 44 || el.scrollWidth > el.clientWidth + 1
  ).map(button => button.textContent))).toEqual([])
}

for (const width of [1366, 390, 320]) {
  test("resumes notes, tabs and filters after a reload without repeating a web request at " + width, async ({ page, local }, info) => {
    await page.setViewportSize({ width, height: width > 960 ? 936 : 844 })
    const { editor, errors, sent } = await workspace(page, local.api)
    const web: string[] = []
    page.on("request", request => {
      if (request.method() !== "GET" && /\/api\/(search\/reader|memory|ai\/generate)/.test(request.url()))
        web.push(new URL(request.url()).pathname)
    })
    await editor.fill("Texto privado sin enviar")
    await editor.blur()
    const { reader, address, tabs, saved, copy, age, body, article, button } = await open(page)
    await address.fill("mapas solares")
    await reader.getByTestId("reader-filters").click()
    await reader.getByLabel("Sitio y subdominios").fill("atlas.example.org")
    await reader.getByLabel("Preferir resultados de").selectOption("week")
    await button("Buscar").click()
    await reader.getByTestId("reader-pin").click()
    await reader.getByTestId("reader-open-tab").click()
    await expect(article).toContainText("La energía aumentó un 12 %.")
    await button("Revisar fuentes").click()
    const compare = page.getByTestId("reader-comparison")
    const notes = compare.getByTestId("reader-notes")
    await reader.getByTestId("reader-compare").click()
    await compare.getByRole("button", { name: "Citar pasaje 4" }).click()
    await compare.getByTestId("open-reading-notes").click()
    await notes.getByLabel("Nota de la cita 1").fill(note)
    await compare.getByRole("button", { name: "Cerrar comparación" }).click()
    await button("Volver a la lectura").click()
    await expect(address).toHaveValue(pageUrl)
    await address.fill("Borrador apartado")
    const position = await body.evaluate(el => { el.scrollTop = 58; return el.scrollTop })
    await saved.click()
    await confirm(page, button("Guardar lectura"), /sin cifrar[\s\S]*2 pestañas[\s\S]*mapas solares/, false)
    expect(await rows(page)).toEqual([])
    await confirm(page, button("Guardar lectura"), /atlas\.example\.org/)
    await expect(copy.getByRole("status")).toHaveText("Copia guardada en este dispositivo.")
    await expect(copy).toContainText("2 pestañas · 1 fuente · 1 cita")
    await fits(copy)
    const data = await rows(page)
    expect(data).toHaveLength(1)
    expect(data[0].key).toEqual(JSON.stringify(["workspace-owner", null]))
    expect(data[0].data).not.toMatch(/Borrador apartado|Texto privado|workspace-fixture|auth-token|refresh-family/i)
    expect(JSON.parse(data[0].data)).toMatchObject({ active: 1, quotes: [{ index: 3, note }] })
    await page.screenshot({ path: info.outputPath("reader-copy-" + width + ".png"), animations: "disabled" })
    expect(web).toEqual(["/api/search/reader", "/api/search/reader"])
    await expect(editor).toHaveValue("Texto privado sin enviar")
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(editor).toBeVisible()
    await open(page)
    await expect(address).toHaveValue("")
    await expect(tabs).toHaveCount(0)
    await saved.click()
    await button("Retomar lectura").click()
    await expect(address).toHaveValue(pageUrl)
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true")
    await expect(age).toContainText("Copia local")
    await expect(article).toContainText("La energía aumentó un 12 %.")
    expect(await body.evaluate(el => el.scrollTop)).toBe(position)
    await fits(age)
    await page.screenshot({ path: info.outputPath("reader-age-" + width + ".png"), animations: "disabled" })
    await tabs.first().click()
    await expect(address).toHaveValue("mapas solares")
    await expect(reader.getByTestId("reader-applied")).toContainText("Última semana")
    await expect(reader.getByTestId("reader-applied")).toContainText("atlas.example.org")
    await button("Revisar fuentes").click()
    await reader.getByTestId("reader-compare").click()
    await compare.getByTestId("open-reading-notes").click()
    await expect(notes.getByLabel("Nota de la cita 1")).toHaveValue(note)
    await notes.getByRole("button", { name: "Ver cita 1 en el texto" }).click()
    await expect(compare.locator('[data-passage="4"] p')).toBeFocused()
    await compare.getByRole("button", { name: "Cerrar comparación" }).click()
    await tabs.nth(1).click()
    expect(web).toHaveLength(2)
    await age.getByRole("button").click()
    await expect(age).toHaveCount(0)
    await expect(article).toContainText("La energía aumentó un 12 %.")
    expect(web).toHaveLength(3)
    await tabs.first().click()
    await expect(age).toBeVisible()
    await saved.click()
    await confirm(page, button("Borrar copia"), /borrar la copia/i)
    await expect(copy.getByRole("status")).toContainText("eliminada")
    expect(await rows(page)).toEqual([])
    expect(local.events.filter(event => event.lookup)).toHaveLength(1)
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })
}

async function standalone(page: Page, owner = "workspace-owner") {
  const state = await fixture(page, "PRO", owner)
  await page.route(/\/api\/memory\/links\?confirmAccount=1$/, route => {
    expect(route.request().headers()["x-memory-account"]).toBe(encodeURIComponent(owner))
    return route.fulfill({ json: { account: owner, links: [], truncated: false } })
  })
  return { ...state, ...await open(page) }
}

async function saveReading(page: Page, value: string) {
  const result = await standalone(page)
  const { reader, saved, address } = result
  await address.fill(value)
  await address.press("Enter")
  await expect(reader.locator(".reader-hit, .reader-page")).toBeVisible()
  await saved.click()
  return result
}

for (const width of [390, 1366]) {
  test("keeps unsent terms and filters during retry and reload after 504 at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    const { reader, address, button, sent, errors } = await standalone(page)
    const submitted = { kind: "search", value: "mapas solares", site: "atlas.example.org", freshness: "week" }
    const edited = { kind: "search", value: "lluvia en junio", site: "lluvia.example.org", freshness: "month" }
    const attempts: { request: unknown; query: string }[] = []
    await page.route(/\/api\/search\/reader(?:\?.*)?$/, route => {
      expect(route.request().method()).toBe("POST")
      const request = route.request().postDataJSON()
      attempts.push({ request, query: new URL(route.request().url()).search })
      if (attempts.length === 1 || attempts.length === 3) return route.fulfill({ status: 504, json: { error: "timeout" } })
      return route.fulfill({ json: { kind: "search", query: request.value, site: request.site, freshness: request.freshness, results: [] } })
    })
    const site = reader.getByLabel("Sitio y subdominios")
    const date = reader.getByLabel("Preferir resultados de")
    const retry = button("Reintentar")
    await address.fill(submitted.value)
    await reader.getByTestId("reader-filters").click()
    await site.fill(submitted.site)
    await date.selectOption(submitted.freshness)
    await button("Buscar").click()
    await expect(retry).toBeVisible()
    await address.fill(edited.value)
    await reader.getByTestId("reader-filters").click()
    await site.fill(edited.site)
    await date.selectOption(edited.freshness)
    for (const refresh of [false, true]) {
      if (refresh) await button("Actualizar").click()
      await expect(retry).toHaveAccessibleDescription(/solicitud anterior.*sin enviarse/)
      await retry.press("Enter")
      await expect(reader.getByText(/Estás viendo el resultado anterior/)).toBeVisible()
      await expect(reader.getByRole("heading", { name: submitted.value })).toBeVisible()
      await expect(address).toHaveValue(edited.value)
      await expect(site).toHaveValue(edited.site)
      await expect(date).toHaveValue(edited.freshness)
      await expect(address).toBeFocused()
      expect(attempts).toHaveLength(refresh ? 4 : 2)
    }
    await address.press("Enter")
    await expect(reader.getByRole("heading", { name: edited.value })).toBeVisible()
    await expect(reader.getByText(/Estás viendo el resultado anterior/)).toHaveCount(0)
    expect(attempts).toEqual([
      { request: submitted, query: "" }, { request: submitted, query: "" },
      { request: submitted, query: "?refresh=1" }, { request: submitted, query: "?refresh=1" },
      { request: edited, query: "" },
    ])
    expect(sent("/ai/generate")).toEqual([])
    expect(sent("/memory")).toEqual([])
    expect(errors).toEqual([])
  })
}

test("a reading and its annotated quote survive a visit to Coding until the reader is closed", async ({ page, local }, info) => {
  await page.setViewportSize({ width: 1440, height: 936 })
  const { editor, errors, sent } = await workspace(page, local.api)
  const writes: string[] = []
  page.on("request", request => {
    const { pathname } = new URL(request.url())
    if (request.method() !== "GET" && /^\/api\/(search\/reader|memory|ai\/generate|codex|agent\/task)/.test(pathname)) {
      writes.push(pathname)
    }
  })
  const draft = "Compara los resultados del atlas"
  await editor.fill(draft)
  await editor.blur()
  const { reader, address, article, button } = await open(page)
  await address.fill("mapas solares")
  await reader.getByTestId("reader-filters").click()
  await reader.getByLabel("Sitio y subdominios").fill("atlas.example.org")
  await reader.getByLabel("Preferir resultados de").selectOption("week")
  await button("Buscar").click()
  await reader.getByTestId("reader-pin").click()
  await reader.getByTestId("reader-open-tab").click()
  await expect(article).toContainText("La energía aumentó un 12 %.")
  const compare = page.getByTestId("reader-comparison")
  const field = compare.getByTestId("reader-notes").getByLabel("Nota de la cita 1")
  const viewNotes = () => compare.getByTestId("open-reading-notes").click()
  const closeNotes = async () => {
    await compare.getByRole("button", { name: "Cerrar comparación" }).click()
    await button("Volver a la lectura").click()
  }
  await button("Revisar fuentes").click()
  await reader.getByTestId("reader-compare").click()
  await compare.getByRole("button", { name: "Citar pasaje 4" }).click()
  await viewNotes()
  await field.fill(note)
  await closeNotes()
  await expect(address).toHaveValue(pageUrl)
  await page.getByTestId("workspace-coding").click()
  await expect(reader).toHaveCount(0)
  await expect(page.getByTestId("workspace-coding")).toHaveAttribute("aria-pressed", "true")
  await page.getByTestId("workspace-chat").click()
  await expect(editor).toHaveValue(draft)
  await page.getByTestId("workspace-search").click()
  await expect(address).toHaveValue(pageUrl)
  await expect(article).toContainText("La energía aumentó un 12 %.")
  await button("Revisar fuentes").click()
  await reader.getByTestId("reader-compare").click()
  await viewNotes()
  await expect(field).toHaveValue(note)
  await expect(field).toBeInViewport({ ratio: 0.9 })
  await expect(compare.getByTestId("reader-notes").locator("blockquote")).toBeInViewport()
  await page.screenshot({ path: info.outputPath("reader-coding-note.png"), animations: "disabled" })
  await closeNotes()
  await button("Cerrar navegador").click()
  await expect(reader).toHaveCount(0)
  await open(page)
  await expect(address).toHaveValue("")
  await expect(reader.getByTestId("reader-selection")).toHaveCount(0)
  await expect(editor).toHaveValue(draft)
  expect(writes).toEqual(["/api/search/reader", "/api/search/reader"])
  expect(sent("/ai/generate")).toEqual([])
  expect(errors).toEqual([])
})

test("two browser windows cannot clobber, reopen or erase a newer reading copy", async ({ page, context }) => {
  const other = await context.newPage()
  const a = await saveReading(page, "Primer estudio")
  const b = await saveReading(other, "Segundo estudio")
  await expect(a.button("Guardar lectura")).toBeEnabled()
  await expect(b.button("Guardar lectura")).toBeEnabled()
  await confirm(page, a.button("Guardar lectura"), /Primer estudio/)
  await expect(a.copy).toContainText("Copia guardada")
  const original = await rows(page)
  await confirm(other, b.button("Guardar lectura"), /Segundo estudio/)
  await expect(b.copy.getByRole("alert")).toContainText("La copia cambió")
  await expect(b.button("Retomar lectura")).toHaveCount(0)
  expect(await rows(page)).toEqual(original)
  await b.button("Volver a cargar").click()
  await confirm(other, b.button("Actualizar copia"), /copia anterior/)
  await expect(b.copy).toContainText("Copia guardada")
  const second = await rows(page)
  expect(second).toHaveLength(1)
  expect(second[0].data).toContain("Segundo estudio")
  await confirm(page, a.button("Borrar copia"), /Borrar la copia/)
  await expect(a.copy.getByRole("alert")).toContainText("La copia cambió")
  expect(await rows(page)).toEqual(second)
  await a.button("Volver a cargar").click()
  await confirm(page, a.button("Retomar lectura"), /Sustituirá/, false)
  await expect(a.copy).toContainText("1 pestaña")
  await confirm(other, b.button("Borrar copia"), /Borrar la copia/)
  await expect(b.copy).toContainText("eliminada")
  await confirm(page, a.button("Retomar lectura"), /Sustituirá/)
  await expect(a.copy.getByRole("alert")).toContainText("La copia cambió")
  await a.saved.click()
  await expect(a.address).toHaveValue("Primer estudio")
  await expect(a.age).toHaveCount(0)
  expect(await rows(page)).toEqual([])
  expect([...a.errors, ...b.errors]).toEqual([])
})

test("a saved reading position is per account and conversation and cannot leak into a blank tab", async ({ page, context }) => {
  const state = await standalone(page)
  const { button, copy, address, body, saved, article } = state
  await address.fill("https://docs.example.org/detalle")
  await address.press("Enter")
  await expect(article).toContainText("Párrafo del informe local.")
  await body.evaluate(el => { el.scrollTop = 315 })
  expect(await body.evaluate(el => el.scrollTop)).toBe(315)
  await saved.click()
  await confirm(page, button("Guardar lectura"), /detalle/)
  await expect(copy).toContainText("Copia guardada")
  const before = await rows(page)
  const other = await context.newPage()
  const secondary = await standalone(other, "another-owner")
  await secondary.address.fill("Otra sesión")
  await secondary.address.press("Enter")
  await expect(secondary.reader.locator(".reader-hit")).toBeVisible()
  await secondary.saved.click()
  await expect(secondary.button("Guardar lectura")).toBeEnabled()
  await expect(secondary.button("Retomar lectura")).toHaveCount(0)
  await other.close()
  await button("Cerrar navegador").click()
  const search = page.getByTestId("workspace-search-chats")
  await search.click()
  await page.locator('[data-chat-search-dialog="1"]').getByText("Energía solar", { exact: true }).click()
  await expect(page.locator('[data-chat-search-dialog="1"]')).toHaveCount(0)
  await open(page)
  await address.fill("Tema distinto")
  await address.press("Enter")
  await expect(state.reader.locator(".reader-hit")).toBeVisible()
  await saved.click()
  await expect(button("Guardar lectura")).toBeEnabled()
  await expect(button("Retomar lectura")).toHaveCount(0)
  await confirm(page, button("Guardar lectura"), /Tema distinto/)
  await expect(copy).toContainText("Copia guardada")
  expect((await rows(page)).map(row => row.key)).toEqual(expect.arrayContaining([
    JSON.stringify(["workspace-owner", "workspace-chat"]), before[0].key,
  ]))
  expect(await rows(page)).toContainEqual(before[0])
  const sibling = await context.newPage()
  // The app remembers the last selected chat in this browser profile.
  const own = await standalone(sibling)
  await own.saved.click()
  await own.button("Retomar lectura").click()
  await expect(own.address).toHaveValue("Tema distinto")
  await own.button("Cerrar navegador").click()
  await sibling.getByRole("button", { name: "Nuevo agente", exact: true }).click()
  await open(sibling)
  await own.saved.click()
  await own.button("Retomar lectura").click()
  await expect(own.article).toContainText("Párrafo del informe local.")
  expect(await own.body.evaluate(el => el.scrollTop)).toBe(315)
  expect(own.sent("/search/reader")).toHaveLength(0)
  expect([...state.errors, ...secondary.errors, ...own.errors]).toEqual([])
})

test("storage denied does not prevent browsing or cause a memory upload", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { get() { throw new DOMException("Blocked", "SecurityError") } })
  })
  const state = await saveReading(page, "lectura sin persistencia")
  await expect(state.copy.getByRole("alert")).toContainText("permisos de almacenamiento")
  await expect(state.button("Guardar lectura")).toHaveCount(0)
  await state.saved.click()
  await expect(state.address).toHaveValue("lectura sin persistencia")
  await expect(state.reader.locator(".reader-hit")).toBeVisible()
  expect(state.sent("/memory")).toHaveLength(0)
  expect(state.errors).toEqual([])
})

test("a damaged record can be deleted and an expired one is purged on the next visit", async ({ page }) => {
  const { copy, saved, button, errors, address } = await saveReading(page, "Consumo de agua")
  const corrupt = (expired: boolean) => page.evaluate(expired => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open("sira-reader")
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction("sessions", "readwrite")
      const table = tx.objectStore("sessions")
      const read = table.openCursor()
      read.onsuccess = () => {
        const row = read.result
        if (!row) { tx.abort(); return }
        const value = row.value
        if (expired) value.expires = Date.now() - 1
        else value.payload = JSON.stringify({ malicious: "Contenido ajeno" })
        row.update(value)
      }
      tx.onabort = () => { db.close(); reject(tx.error) }
      tx.oncomplete = () => { db.close(); resolve() }
    }
  }), expired)
  for (const expired of [false, true]) {
    await confirm(page, button("Guardar lectura"), /Consumo de agua/)
    await expect(copy).toContainText("Copia guardada")
    await saved.click()
    await corrupt(expired)
    await saved.click()
    if (expired) await expect(button("Guardar lectura")).toBeEnabled()
    else {
      await expect(copy.getByRole("alert")).toContainText("dañada")
      await expect(copy).not.toContainText("Contenido ajeno")
      await confirm(page, button("Borrar copia"), /Borrar la copia/)
      await expect(copy).toContainText("eliminada")
    }
    await expect(button("Retomar lectura")).toHaveCount(0)
    expect(await rows(page)).toEqual([])
  }
  await saved.click()
  await expect(address).toHaveValue("Consumo de agua")
  expect(errors).toEqual([])
})

test("concurrent confirmations create only one revision of a blank slot", async ({ page, context }) => {
  const other = await context.newPage()
  const [a, b] = await Promise.all([saveReading(page, "Informe uno"), saveReading(other, "Informe dos")])
  await Promise.all([expect(a.button("Guardar lectura")).toBeEnabled(), expect(b.button("Guardar lectura")).toBeEnabled()])
  await Promise.all([confirm(page, a.button("Guardar lectura"), /Informe uno/), confirm(other, b.button("Guardar lectura"), /Informe dos/)])
  const messages = await Promise.all([a.copy, b.copy].map(panel => panel.locator('[role="status"],[role="alert"]').innerText()))
  expect(messages.filter(msg => msg.includes("Copia guardada"))).toHaveLength(1)
  expect(messages.filter(msg => msg.includes("La copia cambió"))).toHaveLength(1)
  const data = await rows(page)
  expect(data).toHaveLength(1)
  expect(data[0].data).toContain(messages[0].includes("Copia guardada") ? "Informe uno" : "Informe dos")
  expect([...a.errors, ...b.errors]).toEqual([])
})
