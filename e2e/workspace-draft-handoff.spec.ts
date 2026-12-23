import { expect, test } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.use({ locale: "es-PE", viewport: { width: 1440, height: 900 } })

for (const occupied of [false, true]) {
  test("skill handoff from a chat title " + (occupied ? "keeps an occupied home draft" : "fills only its owner's empty home draft"),
    async ({ page, context }, info) => {
      test.setTimeout(110_000)
      const owner = "workspace-owner", peer = "workspace-peer", chatId = "workspace-chat"
      const title = "Energía solar"
      const state = await fixture(page, "PRO", owner, [{ id: chatId, title }])
      const source = "Revisar las cifras de la segunda tabla."
      const existing = "Conserva mi nota sobre inventario."
      const independent = "Texto independiente de la otra cuenta."
      const prefix = "sira:chat-draft:" + owner + ":"
      const home = prefix + "__new__", other = "sira:chat-draft:" + peer + ":__new__"
      const read = (key: string) => page.evaluate(key => localStorage.getItem(key), key)
      await page.evaluate(({ other, independent }) => localStorage.setItem(other, independent), { other, independent })
      if (occupied) await state.editor.fill(existing)
      await expect.poll(() => read(home)).toBe(occupied ? existing : null)

      const question = "Compara los dos paneles del ejemplo."
      const answer = "El panel sur produce más energía en la muestra."
      const timestamp = new Date().toISOString()
      const messages = [question, answer].map((content, i) => ({
        chatId, content, id: "source-" + i, role: i ? "ASSISTANT" : "USER", timestamp,
      }))
      await page.route("**/api/chats/" + chatId, route => route.request().method() === "GET"
        ? route.fulfill({ json: { chat: {
            id: chatId, userId: owner, title, messages, model: "deepseek-v4-flash", createdAt: timestamp, updatedAt: timestamp,
          } } })
        : route.fallback())
      await page.getByTestId("workspace-search-chats").click()
      await page.locator('[data-chat-search-dialog="1"]').getByText(title, { exact: true }).click()
      await expect(page.getByText(question, { exact: true }).first()).toBeVisible()
      await expect(page.getByText(answer, { exact: true }).first()).toBeVisible()
      await expect.poll(() => read("currentChatId")).toBe(chatId)
      await state.editor.fill(source)
      await expect.poll(() => read(prefix + chatId)).toBe(source)
      const trigger = page.getByTestId("chat-title-menu-trigger")
      const skill = page.getByTestId("chat-skill-chip-skill-creator")
      const posts: string[] = []
      page.on("request", request => {
        const url = new URL(request.url())
        if (request.method() === "POST" && url.pathname.startsWith("/api/")) posts.push(url.pathname)
      })
      await trigger.click()
      await page.getByRole("menuitem", { name: "Convertir en habilidad" }).click()
      await expect(trigger).toHaveCount(0)
      if (occupied) {
        await expect(page.getByText(/Conservamos tu borrador/).first()).toBeVisible()
        await expect(state.editor).toHaveValue(existing)
        await expect(skill).toHaveCount(0)
      } else {
        await expect(state.editor).toHaveValue(/^Convierte la conversación «Energía solar» \(ID de sesión workspace-chat\) en una habilidad reutilizable\./)
        await expect(skill).toBeVisible()
      }
      const result = await state.editor.inputValue()
      for (const privateText of [question, answer, independent, source]) expect(result).not.toContain(privateText)
      await expect.poll(() => read(home)).toBe(result)
      expect(await read("currentChatId")).toBeNull()
      expect(await read(prefix + chatId)).toBe(source)
      expect(await read(other)).toBe(independent)
      expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key =>
        key.startsWith("sira:composer-prefill") || key === "sira:try-skill"))).toEqual([])
      await page.screenshot({ path: info.outputPath(occupied ? "skill-kept.png" : "skill-filled.png") })
      expect(posts).toEqual([])

      // A live storage event from another tab changes the identity. It must
      // not deliver the old skill or its source title to the next composer.
      if (!occupied) {
        await page.route("**/api/auth/me", route => route.fulfill({ json: { user: {
          id: peer, name: "Prueba local", email: "example@example.test", plan: "PRO", isAdmin: false,
        } } }))
        await page.route(/\/api\/chats(?:\?|$)/, route => route.fulfill({
          json: { chats: [], pagination: { page: 1, total: 0, pages: 1 } },
        }))
        const sibling = await context.newPage()
        try {
          await sibling.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<p>Prueba local</p>" }))
          await sibling.goto("/switch-user")
          await sibling.evaluate(() => localStorage.setItem("auth-token", "other-workspace-fixture"))
          await expect(state.editor).toHaveValue(independent, { timeout: 20_000 })
          await expect(skill).toHaveCount(0)
          expect(await read(home)).toBe(result)
          expect(await read(prefix + chatId)).toBe(source)
        } finally {
          await sibling.close()
        }
      }
      expect(posts).toEqual([])
      expect(state.errors).toEqual([])
    })
}

for (const destination of ["temporary", "occupied", "new"] as const) {
  test("a slow first chat keeps skills and drafts isolated on " + destination, async ({ page }, info) => {
    const owner = "workspace-owner", confirmed = "qa-first-created"
    const { editor, sent, errors, uploads } = await fixture(page, "PRO", owner, [])
    const first = "Explica en dos frases qué es un atlas"
    const following = "Revisar los datos del inventario"
    const existing = "Nota de otra pestaña"
    const draftKey = "sira:chat-draft:" + owner + ":"
    const chip = (name: string) => page.getByTestId("chat-skill-chip-" + name)
    const read = (key: string) => page.evaluate(key => localStorage.getItem(key), key)
    const attachment = page.getByLabel("inventario.txt, adjunto 1 de 1", { exact: true })
    const pending = Promise.withResolvers<void>()
    let creating = 0
    await page.route("**/api/skills", route => route.fulfill({ json: {
      ok: true, skills: ["xlsx", "pdf", "csv"].map(name => ({ name, title: name.toUpperCase(), description: name, source: "builtin" })),
    } }))
    await page.route("**/api/chats", async route => {
      if (route.request().method() !== "POST") return route.fallback()
      creating++
      await pending.promise
      const now = new Date().toISOString()
      return route.fulfill({ json: { chat: {
        id: confirmed, userId: owner, title: "Atlas de prueba", model: "deepseek-v4-flash",
        createdAt: now, updatedAt: now, messages: [],
      } } })
    })
    try {
      await page.getByTestId("workspace-chat").click()
      await editor.fill("/xlsx " + first)
      await expect(chip("xlsx")).toBeVisible()
      await expect(editor).toHaveValue(first)
      await editor.press("Enter")
      await expect.poll(() => creating).toBe(1)
      await expect(chip("xlsx")).toHaveCount(0)
      await editor.fill("/pdf " + following)
      await expect(chip("pdf")).toBeVisible()
      await expect(editor).toHaveValue(following)
      if (destination === "occupied") {
        await page.evaluate(({ target, text }) => localStorage.setItem(target, text),
          { target: draftKey + confirmed, text: existing })
      }
      if (destination === "new") {
        await page.locator('[data-sidebar-new-agent="true"]').click()
        await expect(editor).toHaveValue("")
        await expect(chip("pdf")).toHaveCount(0)
        await editor.fill("/csv " + existing)
        await expect(chip("csv")).toBeVisible()
        await page.getByRole("button", { name: "Adjuntar archivos y herramientas", exact: true }).click()
        await page.locator('input[type="file"][data-accepts-any-format="true"]').setInputFiles({
          name: "inventario.txt", mimeType: "text/plain", buffer: Buffer.from("Dato ficticio: tres paneles."),
        })
        await page.keyboard.press("Escape")
        await expect.poll(() => uploads.length).toBe(1)
        await expect(attachment).toBeVisible()
      }
      expect(sent("/ai/generate")).toHaveLength(0)
    } finally { pending.resolve() }

    await expect.poll(() => sent("/ai/generate").length).toBe(1)
    const body = sent("/ai/generate")[0].body
    expect(body).toMatchObject({ chatId: confirmed, prompt: first, workspaceMode: "chat", skills: ["xlsx"] })
    expect(JSON.stringify(body)).not.toContain("file-fixture")
    const expected = destination === "temporary" ? following : existing
    const scope = destination === "new" ? "__new__" : confirmed
    await expect.poll(() => read(draftKey + scope)).toBe(expected)
    await expect(editor).toHaveValue(expected)
    expect(await read("currentChatId")).toBe(destination === "new" ? null : confirmed)
    await expect(chip("pdf")).toHaveCount(destination === "temporary" ? 1 : 0)
    await expect(chip("csv")).toHaveCount(destination === "new" ? 1 : 0)
    await expect(chip("xlsx")).toHaveCount(0)
    if (destination === "new") {
      await expect(attachment).toBeVisible()
      await expect(page.getByText("Leí la fuente de prueba.", { exact: true })).toHaveCount(0)
    }
    expect(creating).toBe(1)
    expect(sent("/agent/task")).toEqual([])
    expect(errors).toEqual([])
    await page.screenshot({ path: info.outputPath("skill-late-" + destination + ".png") })
  })
}

test("the next mode, draft and caret survive a pending first chat creation", async ({ page }) => {
  test.setTimeout(100_000)
  const { editor, sent, errors } = await fixture(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  let creating = 0
  await page.route("**/api/chats", async route => {
    if (route.request().method() === "POST") {
      creating++
      await pending
    }
    await route.fallback()
  })
  const chat = page.getByTestId("workspace-chat")
  const coding = page.getByTestId("workspace-coding")
  const first = "Explica en dos frases qué es un atlas"
  const second = "Prepara una vista con el mapa"
  try {
    await chat.click()
    await editor.fill(first)
    await editor.press("Enter")
    await expect.poll(() => creating).toBe(1)
    await expect(editor).toHaveValue("")
    await coding.focus()
    await page.keyboard.press("Enter")
    await expect(coding).toHaveAttribute("aria-pressed", "true")
    await editor.fill(second)
    await editor.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(8, 11, "backward"))
    await expect(editor).toBeFocused()
    expect(sent("/ai/generate")).toHaveLength(0)
  } finally {
    release()
  }

  await expect.poll(() => sent("/ai/generate").length).toBe(1)
  expect(sent("/ai/generate")[0].body).toMatchObject({ chatId: "workspace-chat", prompt: first, workspaceMode: "chat" })
  await expect.poll(async () => ({
    coding: await coding.getAttribute("aria-pressed"),
    ...await editor.evaluate((field: HTMLTextAreaElement) => ({
      value: field.value,
      focused: document.activeElement === field,
      selection: [field.selectionStart, field.selectionEnd, field.selectionDirection],
      saved: localStorage.getItem("sira:chat-draft:workspace-owner:workspace-chat"),
      leftover: Object.keys(localStorage).some(key => key.startsWith("sira:chat-draft:workspace-owner:temp-chat-")),
    })),
  })).toEqual({ coding: "true", value: second, focused: true, selection: [8, 11, "backward"], saved: second, leftover: false })

  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(editor).toHaveValue(second)
  expect(creating).toBe(1)
  expect(sent("/ai/generate")).toHaveLength(1)
  expect(sent("/agent/task")).toHaveLength(0)
  expect(sent("/codex/projects")).toHaveLength(0)
  expect(errors).toEqual([])
})
