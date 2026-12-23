import { expect, test } from "@playwright/test"
import { fixture, source } from "./helpers/workspace-app"

// Real Next UI in Chromium. All APIs are stateful test doubles. No live sites,
// model credentials, external sessions, uploads or real memory are required.
test.describe.configure({ timeout: 120_000 })
test.use({ locale: "es-PE", viewport: { width: 1440, height: 900 } })

test("document menus return keyboard focus on Escape and leave the main landmark available", async ({ page }) => {
  const state = await fixture(page)
  for (const id of ["workspace-create", "workspace-edit"]) {
    const trigger = page.getByTestId(id)
    await trigger.focus()
    await page.keyboard.press("Enter")
    const region = page.getByRole("region", { name: (await trigger.innerText()).trim(), exact: true })
    const menu = region.getByRole("menu")
    await expect(menu).toBeVisible()
    await expect(menu.getByRole("menuitem").first()).toBeFocused()
    await expect.soft(page.getByRole("main").first()).toBeVisible({ timeout: 1200 })
    await page.keyboard.press("Escape")
    await expect(region).not.toBeVisible()
    await expect.soft(trigger).toBeFocused({ timeout: 1500 })
  }
  expect(state.sent("/ai/generate")).toEqual([])
  expect(state.sent("/agent/task")).toEqual([])
  expect(state.errors).toEqual([])
})

test("recent chats are grouped into labelled lists in the sidebar navigation", async ({ page }) => {
  await fixture(page, "PRO", "workspace-owner", [
    { id: "workspace-chat", title: "Energía solar" }, { id: "otro", title: "Energía eólica" },
  ])
  const sidebar = page.getByRole("navigation", { name: "Menú lateral", exact: true })
  const list = sidebar.getByRole("list", { name: "Hoy", exact: true })
  await expect(list).toBeVisible({ timeout: 5000 })
  await expect(list.getByRole("listitem")).toHaveCount(2)
  await expect(list.locator(":scope > li.chat-history-item")).toHaveCount(2)
  await expect(sidebar.locator("ul > :not(li)")).toHaveCount(0)
  await expect(list).toContainText("Energía solar")
  const recents = sidebar.locator('[aria-controls="sidebar-recent-chats-content"]')
    .getByText("Chats recientes", { exact: true })
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 864 })
    await expect(recents).toBeVisible()
    await expect.poll(() => recents.evaluate(element => {
      const text = document.createRange()
      text.selectNodeContents(element)
      return { lines: text.getClientRects().length, fits: element.scrollWidth <= element.clientWidth + 1 }
    })).toEqual({ lines: 1, fits: true })
  }
})

test("the two modes preserve drafts, never provision on click, and use document and planning tools explicitly", async ({ page }) => {
  const state = await fixture(page)
  await expect(page.getByTestId("workspace-chat")).toHaveAttribute("aria-pressed", "true")
  await state.editor.fill("mi agenda")
  await page.getByTestId("workspace-coding").click()
  await expect(page.getByRole("heading", { name: "¿Qué construimos?" })).toBeVisible()
  await expect(state.editor).toHaveValue("mi agenda")
  await page.getByRole("button", { name: "Crear aplicación" }).click()
  await expect(state.editor).toHaveValue("Crea una aplicación para mi agenda")
  await page.getByTestId("workspace-chat").click()
  await expect(state.editor).toHaveValue("Crea una aplicación para mi agenda")
  await state.editor.fill("energía solar")
  await page.getByTestId("workspace-create").click()
  await page.getByRole("menuitem", { name: /Word/ }).click()
  await expect(page.getByTestId("chat-skill-chip-docx")).toBeVisible()
  await expect(state.editor).toHaveValue(/Word sobre energía solar/)
  await page.getByRole("button", { name: /Quitar la skill/ }).click()
  await state.editor.fill("mi semana")
  await page.getByTestId("workspace-plan").click()
  await expect(state.editor).toHaveValue("Prepara un plan para mi semana")
  for (const path of ["/codex/projects", "/ai/generate", "/agent/task", "/chats", "/search/reader"]) expect(state.sent(path)).toEqual([])
  expect(state.errors).toEqual([])
})

test("the reader keeps one accessible workspace heading, the search draft and focus across split and full width", async ({ page }) => {
  const { editor, errors, sent } = await fixture(page)
  const top = page.getByRole("heading", { level: 1 })
  const welcome = "¿En qué trabajamos?"
  const draft = "Revisa los resultados"
  await expect(top).toHaveText(welcome)
  await editor.fill(draft)
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox")
  const query = "bibliotecas de la Sierra"
  await expect(address).toBeFocused()
  await address.fill(query)

  for (const [width, height] of [[1440, 860], [768, 860], [320, 860], [1440, 420], [1440, 860]]) {
    await page.setViewportSize({ width, height })
    await expect(top).toHaveCount(1)
    await expect(top).toHaveText(width === 1440 ? welcome : "Espacio de trabajo")
    await expect(reader.getByRole("heading", { level: 2, name: "Navegador", exact: true })).toBeAttached()
    await expect(address).toHaveValue(query)
    await expect(address).toBeFocused()
    await expect(editor).toHaveValue(draft)
  }

  await reader.getByLabel("Cerrar navegador").click()
  await expect(top).toHaveCount(1)
  await expect(top).toHaveText(welcome)
  await expect(editor).toHaveValue(draft)
  for (const path of ["/search/reader", "/ai/generate", "/agent/task"]) expect(sent(path)).toEqual([])
  expect(errors).toEqual([])
})

test("reader is explicit, navigates safely, preserves history, and sends a source once after user submission", async ({ page }) => {
  const state = await fixture(page)
  await state.editor.fill("Usa fuentes fiables.")
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox")
  await expect(address).toBeFocused()
  expect(state.sent("/search/reader")).toHaveLength(0)
  await address.fill("http://localhost/restringido")
  await address.press("Enter")
  await expect(reader.getByRole("alert")).toContainText("dirección pública")
  expect(state.sent("/search/reader")).toHaveLength(0)
  await address.fill("energía solar en Perú")
  await address.press("Enter")
  await reader.getByRole("button", { name: source.title }).click()
  await expect(reader.getByText("Texto del atlas.", { exact: false })).toBeVisible()
  await expect(reader.getByText(/Lectura parcial/)).toBeVisible()
  await expect(reader.locator("img,script,iframe")).toHaveCount(0)
  await reader.getByRole("button", { name: "Relacionado" }).click()
  await expect(address).toHaveValue("https://docs.example.org/otra")
  await reader.getByRole("button", { name: "Atrás" }).click()
  await expect(address).toHaveValue(source.url)
  await reader.getByRole("button", { name: "Atrás" }).click()
  await expect(address).toHaveValue("energía solar en Perú")
  await reader.getByRole("button", { name: "Adelante" }).click()
  await expect(address).toHaveValue(source.url)
  expect(state.sent("/search/reader")).toHaveLength(3)
  const remember = reader.getByRole("button", { name: "Guardar enlace en memoria" })
  page.once("dialog", d => d.dismiss())
  await remember.click()
  expect(state.sent("/memory")).toHaveLength(0)
  page.once("dialog", d => d.accept())
  await remember.click()
  await expect(reader.getByLabel("Enlace guardado")).toBeVisible()
  expect(state.sent("/memory").map(c => c.body.text)).toEqual([source.url])
  await reader.getByRole("button", { name: "Usar en el chat" }).click()
  await expect(state.editor).toHaveValue("Usa fuentes fiables.\nFuente " + source.url)
  await reader.getByRole("button", { name: "Usar en el chat" }).click()
  await expect(state.editor).toHaveValue("Usa fuentes fiables.\nFuente " + source.url)
  expect(state.sent("/ai/generate")).toHaveLength(0)
  await state.editor.press("Enter")
  await expect.poll(() => state.sent("/ai/generate").length).toBe(1)
  const [turn] = state.sent("/ai/generate")
  expect(turn.body).toMatchObject({ webSearchMode: "dedicated", chatId: "workspace-chat" })
  expect(turn.body.prompt).toContain(source.url)
  expect(turn.body.prompt).not.toContain("Texto del atlas")
  expect(state.sent("/agent/task")).toEqual([])
  expect(state.sent("/agent-computer/sessions")).toEqual([])
  await expect(page.getByTestId("workspace-reader")).toHaveCount(0)
  expect(state.errors).toEqual([])
})

test("late searches, cancellation and closing the panel cannot overwrite another result", async ({ page }) => {
  const state = await fixture(page)
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox")
  await address.fill("cuota")
  await address.press("Enter")
  await expect(reader.getByRole("alert")).toContainText("límite de consultas")
  await address.fill("espera")
  await address.press("Enter")
  await expect(reader.getByRole("button", { name: "Detener" })).toBeVisible()
  await address.fill("viento")
  await address.press("Enter")
  await expect(reader.getByRole("heading", { name: "viento" })).toBeVisible()
  state.slowRelease()
  await reader.getByRole("button", { name: "Actualizar" }).click()
  await expect(reader.getByRole("heading", { name: "viento" })).toBeVisible()
  expect(state.sent("/search/reader").map(c => c.body.value)).toEqual(["cuota", "espera", "viento", "viento"])
  await reader.getByRole("button", { name: "Cerrar navegador" }).click()
  await page.getByTestId("workspace-search").click()
  await expect(address).toHaveValue("")
  await expect(reader.getByRole("button", { name: "Atrás" })).toBeDisabled()
  expect(state.errors).toEqual([])
})

test("memory distinguishes an outage, confirms deletion and supports the full manual editing loop", async ({ page }) => {
  const state = await fixture(page)
  const open = page.getByTestId("workspace-memory")
  state.failMemory(true)
  await open.click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("alert")).toContainText("No se pudo leer")
  state.failMemory(false)
  await dialog.getByText("Reintentar").click()
  const input = dialog.getByLabel("Nuevo recuerdo")
  await input.fill("x".repeat(401))
  await expect(dialog.getByRole("alert")).toContainText("400")
  await expect(dialog.getByRole("button", { name: "Añadir" })).toBeDisabled()
  await input.fill("Responde con tablas")
  await input.press("Enter")
  await expect(dialog.getByText("Responde con tablas", { exact: true })).toBeVisible()
  await dialog.getByLabel("Editar recuerdo").click()
  await dialog.getByLabel("Texto del recuerdo").fill("Responde en español")
  await dialog.getByLabel("Guardar recuerdo").click()
  await expect(dialog.getByText("Responde en español", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await open.click()
  const remove = dialog.getByLabel("Borrar recuerdo")
  page.once("dialog", d => d.dismiss())
  await remove.click()
  expect(state.messages).toHaveLength(1)
  page.once("dialog", d => d.accept())
  await remove.click()
  await expect(dialog.getByText(/Aún no hay nada/)).toBeVisible()
  expect(state.messages).toHaveLength(0)
  expect(state.errors).toEqual([])
})

for (const width of [320, 390, 768, 1024, 1440]) {
  test("controls and search stay within the viewport at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 800 })
    await fixture(page, width === 320 || width === 1024 ? "FREE" : "PRO")
    await page.evaluate(() => document.fonts.ready)
    const checks = async (selector: string) => page.locator(selector).evaluateAll(nodes =>
      nodes.filter(n => {
        const box = n.getBoundingClientRect()
        return box.width && (box.left < -1 || box.right > window.innerWidth + 1 || box.bottom > innerHeight + 1)
      }).map(n => n.getAttribute("aria-label") || n.textContent))
    await expect(page.getByTestId("workspace-actions")).toBeVisible()
    expect(await checks(".chat-header-row button,.workspace-actions button,.workspace-home .composer-send-button")).toEqual([])
    await page.getByTestId("workspace-search").click()
    const panel = page.getByTestId("workspace-reader")
    await expect(panel.getByRole("textbox")).toBeVisible()
    expect(await checks(".workspace-reader button,.reader-address,.workspace-reader")).toEqual([])
    if (width < 768) await expect(page.getByTestId("chat-composer-surface")).toBeHidden()
    await panel.getByLabel("Cerrar navegador").click()
    await expect(page.getByTestId("chat-composer-surface")).toBeVisible()
  })
}

test("Escape first cancels a reader edit or request, then closes and returns to the draft", async ({ page }) => {
  const state = await fixture(page)
  const permissions = page.getByTestId("composer-permission-chip")
  await expect(page.getByTestId("composer-permission-option")).toHaveCount(5)
  await expect(page.getByTestId("composer-permission-option").first()).toBeHidden()
  await permissions.click()
  await expect(page.getByTestId("composer-permission-option").first()).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(permissions).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByTestId("composer-permission-option")).toHaveCount(5)
  await state.editor.fill("Texto sin enviar")
  await page.getByTestId("workspace-search").click()
  const panel = page.getByTestId("workspace-reader")
  const input = panel.getByRole("textbox")
  await input.fill("solar")
  await input.press("Enter")
  await expect(panel.getByRole("heading", { name: "solar", exact: true })).toBeVisible()
  await input.fill("consulta temporal")
  await input.press("Escape")
  await expect(input).toHaveValue("solar")
  await input.fill("espera")
  await input.press("Enter")
  await expect(panel.getByRole("button", { name: "Detener" })).toBeVisible()
  await input.press("Escape")
  state.slowRelease()
  await expect(panel.getByRole("heading", { name: "solar", exact: true })).toBeVisible()
  await expect(input).toHaveValue("solar")
  await input.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(state.editor).toBeFocused()
  await expect(state.editor).toHaveValue("Texto sin enviar")
  expect(state.sent("/ai/generate")).toHaveLength(0)
  expect(state.errors).toEqual([])
})

test("history search works in both sidebar layouts and Ctrl+K without sending a web request", async ({ page }) => {
  const state = await fixture(page)
  const queryLog: string[] = []
  await page.route(/\/api\/search\?/, route => {
    const query = new URL(route.request().url()).searchParams.get("q")
    queryLog.push(String(query))
    const hit = { chatId: "workspace-chat", chatTitle: "Una conversación encontrada", role: "USER",
      snippet: "Ejemplo de <mark>girasoles</mark>", timestamp: "2026-08-20T10:00:00Z", rank: 0.9 }
    return route.fulfill({ json: { query, results: [{ ...hit, messageId: "m-1" }, { ...hit, messageId: "m-2" }] } })
  })
  await state.editor.fill("Sin enviar")
  const dialog = page.locator('[data-chat-search-dialog="1"]')
  const input = dialog.getByRole("textbox")
  const expanded = page.getByTestId("workspace-search-chats")
  const collapsed = page.locator("[data-sidebar-collapsed-search]")
  await expect(collapsed).toHaveCount(0)
  await expanded.click()
  await expect(input).toBeFocused()
  await expect(dialog.getByText("Energía solar", { exact: true })).toBeVisible()
  await input.fill("girasoles")
  await expect(dialog.getByText("Una conversación encontrada")).toHaveCount(1)
  await expect(dialog.locator("mark")).toHaveText("girasoles")
  expect(queryLog).toEqual(["girasoles"])
  await input.press("Escape")
  await expect(dialog).toBeHidden()
  await page.getByRole("button", { name: /Contraer barra lateral/ }).first().click()
  await expect(expanded).toHaveCount(0)
  await collapsed.click()
  await expect(input).toHaveValue("")
  await input.press("Control+k")
  await expect(dialog).toBeHidden()
  await page.keyboard.press("Control+k")
  await expect(input).toBeFocused()
  await input.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(state.editor).toHaveValue("Sin enviar")
  expect(queryLog).toEqual(["girasoles"])
  expect(state.sent("/search/reader")).toEqual([])
  expect(state.sent("/ai/generate")).toEqual([])
  expect(state.errors).toEqual([])
})

test("closing the reader clears its pins and a fourth source never replaces the draft", async ({ page }) => {
  const { editor, sent, errors } = await fixture(page)
  const draft = "Compara\nFuente https://a.example.org/\nFuente https://b.example.org/\nFuente https://c.example.org/"
  await editor.fill(draft)
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const address = reader.getByRole("textbox")
  await address.fill("atlas solar")
  await address.press("Enter")
  await reader.getByTestId("reader-pin").click()
  await reader.getByTestId("reader-use-list").click()
  await expect(reader.getByRole("alert")).toContainText("hasta tres fuentes")
  await expect(editor).toHaveValue(draft)
  await reader.getByRole("button", { name: "Cerrar navegador" }).click()
  await page.getByTestId("workspace-search").click()
  await expect(address).toHaveValue("")
  await expect(reader.getByTestId("reader-selection")).toHaveCount(0)
  await expect(editor).toHaveValue(draft)
  for (const path of ["/memory", "/agent/task", "/ai/generate", "/agent-computer/sessions", "/files/upload"]) {
    expect(sent(path)).toEqual([])
  }
  expect(errors).toEqual([])
})

for (const width of [320, 768, 1366]) {
  test("find in a reader page highlights real text locally and keeps links alive at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 765 : 890 })
    const nativeSelection = width === 768
    if (nativeSelection) await page.addInitScript(() => Object.defineProperty(window, "Highlight", { value: undefined }))
    const { sent, editor, errors } = await fixture(page)
    await editor.fill("Mantener mi borrador")
    await editor.blur()
    await page.getByTestId("workspace-search").click()
    const reader = page.getByTestId("workspace-reader")
    const address = reader.getByLabel("Busca o pega una dirección web")
    await address.fill("https://docs.example.org/detalle")
    await address.press("Enter")
    await expect(reader.getByText("solar", { exact: true })).toBeVisible()
    const launch = reader.getByRole("button", { name: "Buscar en esta página" })
    await expect(launch).toBeVisible()
    if (width === 320) await launch.click()
    else await address.press("Control+f")
    const find = reader.getByTestId("reader-find")
    const query = find.getByRole("textbox")
    await expect(query).toBeFocused()
    await query.fill("energia solar")
    await expect(find.getByRole("status")).toHaveText("1 de 2")
    const match = () => page.evaluate(fallback => {
      if (fallback) return [window.getSelection()?.toString()]
      const active = CSS.highlights.get("sira-reader-current")
      return active && Array.from(active, range => range.toString())
    }, nativeSelection)
    expect(await match()).toEqual(["Energía solar"])
    await query.press("Enter")
    await expect(find.getByRole("status")).toHaveText("2 de 2")
    expect(await match()).toEqual(["energía solar"])
    await expect(reader.getByRole("button", { name: "energía solar", exact: true })).toBeInViewport()
    await query.press("Shift+Enter")
    await expect(find.getByRole("status")).toHaveText("1 de 2")
    expect(await reader.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("find-" + width + ".png") })
    await query.fill("sin coincidencias")
    await expect(find.getByRole("status")).toHaveText("Sin resultados")
    await expect(find.getByRole("button", { name: "Siguiente coincidencia" })).toBeDisabled()
    await query.fill("energía")
    await query.press("Escape")
    await expect(find).toHaveCount(0)
    await expect(launch).toBeFocused()
    expect(await page.evaluate(() => CSS.highlights.has("sira-reader-all") || CSS.highlights.has("sira-reader-current"))).toBe(false)
    expect(sent("/search/reader")).toHaveLength(1)
    await reader.getByRole("button", { name: "energía solar", exact: true }).click()
    await expect(address).toHaveValue("https://docs.example.org/segunda")
    await reader.getByRole("button", { name: "Cerrar navegador" }).click()
    await expect(editor).toHaveValue("Mantener mi borrador")
    expect(sent("/ai/generate")).toEqual([])
    expect(errors).toEqual([])
  })
}

for (const width of [320, 1366]) {
  test("saved links recover from outages, reject unsafe values and ignore late responses at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 725 : 900 })
    const { errors, sent, editor } = await fixture(page)
    const long = "https://biblioteca.example.org/coleccion/" + "a".repeat(172) + "?cap=12"
    let release!: () => void
    let finished!: () => void
    let calls = 0
    const delay = new Promise<void>(resolve => { release = resolve })
    const done = new Promise<void>(resolve => { finished = resolve })
    const account = "workspace-owner"
    await page.route(/\/api\/memory\/links\?confirmAccount=1$/, async route => {
      expect(route.request().method()).toBe("GET")
      expect(route.request().headers()["x-memory-account"]).toBe(account)
      calls++
      if (calls === 1) return route.fulfill({ status: 503, json: { error: "private_db_name" } })
      if (calls === 2) return route.fulfill({ json: { account, links: "malformed" } })
      if (calls === 3) {
        await delay
        try {
          await route.fulfill({ json: { account, links: ["https://tarde.example.org/"], truncated: false } })
        } finally { finished() }
        return
      }
      if (calls === 4 || calls === 5) return route.fulfill({ json: {
        ...(calls === 4 ? { account: "other-user" } : {}),
        links: ["https://otra-cuenta.example.org/"], truncated: false,
      } })
      return route.fulfill({ json: { account, links: [
        source.url, "javascript:void(0)", "http://127.0.0.1/", "https://privado.example.org/?token=simulado",
        source.url + "#privado", source.url, null, long,
      ], truncated: true } })
    })
    await editor.fill("Borrador conservado")
    await editor.blur()
    await page.getByTestId("workspace-search").click()
    const panel = page.getByTestId("workspace-reader")
    const bookmarks = panel.getByTestId("reader-saved")
    const address = panel.getByRole("textbox")
    await address.fill("Consulta pendiente")
    await bookmarks.click()
    await expect(panel.getByRole("alert")).toContainText("No pude cargar")
    await expect(panel).not.toContainText("private_db_name")
    await panel.getByRole("button", { name: "Reintentar" }).click()
    await expect.poll(() => calls).toBe(2)
    await expect(panel.getByRole("alert")).toContainText("No pude cargar")
    await panel.getByRole("button", { name: "Reintentar" }).click()
    await expect.poll(() => calls).toBe(3)
    await expect(panel.getByText("Cargando enlaces…")).toBeVisible()
    await panel.getByRole("searchbox").press("Escape")
    await expect(bookmarks).toBeFocused()
    await expect(address).toHaveValue("Consulta pendiente")
    await bookmarks.click()
    const rows = panel.getByTestId("reader-saved-open")
    for (const expected of [4, 5]) {
      await expect.poll(() => calls).toBe(expected)
      await expect(panel.getByRole("alert")).toContainText("No pude cargar")
      await expect(panel).not.toContainText(/otra-cuenta|other-user/)
      await expect(rows).toHaveCount(0)
      await expect(editor).toHaveValue("Borrador conservado")
      await panel.getByRole("button", { name: "Reintentar" }).click()
    }
    await expect(rows).toHaveCount(2)
    release()
    await done
    await expect(rows.nth(1)).toContainText(long)
    await expect(panel).toContainText("100 direcciones")
    await expect(panel).not.toContainText(/privado|tarde|127\.0\.0\.1/)
    await expect(panel.locator("a")).toHaveCount(2)
    const overflow = () => panel.evaluate(root => [root, ...root.querySelectorAll("header,form,li,button,.reader-content")]
      .filter(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1)
      .map(el => el.tagName + "." + el.className))
    expect(await overflow()).toEqual([])
    await page.screenshot({ path: info.outputPath("saved-links-" + width + ".png") })
    await panel.getByRole("searchbox").fill("atlas")
    await panel.getByRole("button", { name: "Usar en el chat" }).click()
    if (await panel.isVisible()) await panel.getByLabel("Cerrar navegador").click()
    await expect(editor).toHaveValue("Borrador conservado\nFuente " + source.url)
    for (const path of ["/ai/generate", "/agent/task", "/search/reader", "/memory", "/agent-computer/sessions"]) {
      expect(sent(path)).toEqual([])
    }
    expect(calls).toBe(6)
    expect(errors).toEqual([])
  })
}

for (const width of [320, 390, 430]) {
  test("search stays accessible while drafting with a compact keyboard at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 790 })
    const { editor, errors, sent } = await fixture(page)
    const draft = "Revisa la segunda sección sobre energía."
    await expect(page.getByTestId("workspace-actions")).toBeVisible()
    await editor.fill(draft)
    await expect(editor).toBeFocused()
    await expect(page.getByTestId("workspace-actions")).toBeHidden()
    const title = page.getByRole("heading", { level: 1 })
    await expect(title).toHaveText("¿En qué trabajamos?")
    await expect(page.locator(".workspace-welcome")).toHaveCSS("position", "absolute")
    await expect(page.locator(".workspace-welcome")).toHaveCSS("width", "1px")
    const trigger = page.getByTestId("workspace-open-reader")
    await expect(trigger).toBeVisible()
    await expect(trigger).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => [...document.querySelectorAll(".chat-header-row button")].every(el => {
      const box = el.getBoundingClientRect()
      return !box.width || box.left >= -0.5 && box.right <= innerWidth + 0.5
    }))).toBe(true)
    await page.screenshot({ animations: "disabled", path: info.outputPath("draft-search-" + width + ".png") })
    await trigger.click()
    await page.getByTestId("workspace-reader").getByLabel("Cerrar navegador").click()
    await expect(editor).toHaveValue(draft)
    expect(sent("/ai/generate")).toEqual([])
    expect(sent("/search/reader")).toEqual([])
    expect(errors).toEqual([])
  })
}

test("private drafts, sources and history reset when another tab switches users", async ({ page, context }) => {
  const state = await fixture(page)
  const dialog = page.locator('[data-chat-search-dialog="1"]')
  const search = page.getByTestId("workspace-search-chats")
  await search.click()
  await expect(dialog.getByText("Energía solar", { exact: true })).toBeVisible()
  await dialog.getByRole("textbox").press("Escape")
  await state.editor.fill("Borrador privado de la primera cuenta")
  await page.getByTestId("workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  await reader.getByRole("textbox").fill(source.url)
  await reader.getByRole("textbox").press("Enter")
  await reader.getByRole("button", { name: "Usar en el chat" }).click()
  await expect(state.editor).toHaveValue(/Fuente https:/)
  let checks = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route("**/api/auth/me", async route => {
    checks++
    await gate
    await route.fulfill({ json: { user: {
      id: "workspace-next", name: "Otra Cuenta", email: "other@example.test", plan: "PRO", isAdmin: false,
    } } })
  })
  await page.route(/\/api\/chats(?:\?|$)/, route => {
    const now = new Date().toISOString()
    const fields = { messages: [], createdAt: now, updatedAt: now }
    // The list endpoint includes the owner. Include two negative controls
    // to catch a search dialog that accepts every row from the first page.
    const chats = [
      { ...fields, id: "next-chat", userId: "workspace-next", title: "Bosque costero" },
      { ...fields, id: "other-chat", userId: "workspace-owner", title: "Copia ajena" },
      { ...fields, id: "old-chat", title: "Sin propietario" },
    ]
    return route.fulfill({ json: { chats, pagination: { page: 1, limit: 20, total: chats.length, pages: 1 } } })
  })
  // Real storage event across two pages, with no credentials or external calls.
  const other = await context.newPage()
  try {
    await other.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<p>Local</p>" }))
    await other.goto("/switch-user")
    await other.evaluate(() => localStorage.setItem("auth-token", "next-workspace-fixture"))
    await expect.poll(() => checks).toBe(1)
    await expect(reader).toHaveCount(0)
    await expect.poll(() => page.locator("textarea").evaluateAll(nodes =>
      nodes.some(node => node instanceof HTMLTextAreaElement && node.value.includes("Borrador privado")))).toBe(false)
  } finally {
    release()
    await other.close()
  }
  await expect(state.editor).toBeVisible()
  await expect(state.editor).toHaveValue("")
  await search.click()
  await expect(dialog.getByText("Bosque costero", { exact: true })).toBeVisible()
  await expect(page.locator('[data-chat-row-id="next-chat"]')).toContainText("Bosque costero")
  for (const id of ["old-chat", "other-chat", "workspace-chat"]) {
    await expect(page.locator('[data-chat-row-id="' + id + '"]')).toHaveCount(0)
  }
  await expect(dialog.getByText("Energía solar", { exact: true })).toHaveCount(0)
  await expect(dialog.getByText("Copia ajena", { exact: true })).toHaveCount(0)
  await expect(dialog.getByText("Sin propietario", { exact: true })).toHaveCount(0)
  expect(checks).toBe(1)
  for (const path of ["/ai/generate", "/agent/task", "/chats", "/files/upload", "/memory"]) expect(state.sent(path)).toEqual([])
  expect(state.errors).toEqual([])
})
