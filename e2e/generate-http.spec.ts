import { test, expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import JSZip from "jszip"
import { source } from "./helpers/workspace-app"
import { withGeneration } from "./helpers/generate-browser"

const answer = "El atlas confirma el valor de 71."
const preference = "Prefiero resúmenes con la palabra Nimbo."

async function reopenedHistory(page: Page) {
  // The previous page may still be reconciling its own turn. A response
  // from that request can disappear on navigation. Require a GET *started*
  // by the new document, not just a response with a matching URL.
  let committed = false
  const mark = (frame: ReturnType<Page["mainFrame"]>) => {
    if (frame === page.mainFrame()) committed = true
  }
  page.on("framenavigated", mark)
  try {
    const [request] = await Promise.all([
      page.waitForRequest(r => committed && r.method() === "GET" &&
        new URL(r.url()).pathname === "/api/chats/workspace-chat" && r.frame() === page.mainFrame(),
      { timeout: 35_000 }),
      page.goto("/agentes?id=workspace-chat", { waitUntil: "domcontentloaded" }),
    ])
    const response = await request.response()
    if (!response) throw new Error("The reopened chat had no history response")
    expect(response.status()).toBe(200)
    return response.json()
  } finally {
    page.off("framenavigated", mark)
  }
}

async function ask(page: Page, editor: ReturnType<Page["locator"]>) {
  await page.getByTestId("workspace-memory").click()
  const dialog = page.getByRole("dialog")
  const input = dialog.getByLabel("Nuevo recuerdo")
  await input.fill(preference)
  await input.press("Enter")
  await expect(dialog.getByText(preference, { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await prepareAtlas(page, editor)
  await editor.press("Enter")
}

const atlasPrompt = "Resume las conclusiones de esta fuente pública."
async function prepareAtlas(page: Page, editor: ReturnType<Page["locator"]>) {
  const prompt = atlasPrompt
  await editor.fill(prompt)
  await expect(editor).toBeFocused()
  const mobile = page.viewportSize()!.width < 768
  await page.getByTestId(mobile ? "workspace-open-reader" : "workspace-search").click()
  const reader = page.getByTestId("workspace-reader")
  const box = reader.getByRole("textbox")
  await box.fill("atlas solar")
  await box.press("Enter")
  await reader.getByRole("button", { name: source.title }).click()
  await expect(reader.getByText("Lectura integrada del atlas.")).toBeVisible()
  await reader.getByRole("button", { name: "Usar en el chat" }).click()
  await expect(editor).toHaveValue(prompt + "\nFuente " + source.url)
}

for (const scenario of ["normal", "resumed", "corrected"] as const) {
  const interrupt = scenario !== "normal"
  const corrected = scenario === "corrected"
  test("search, memory, generate SSE, persisted history and DOCX " + scenario, async ({ page }, info) => {
    test.setTimeout(100_000)
    await page.setViewportSize({ width: interrupt ? 390 : 1440, height: interrupt ? 844 : 932 })
    const args = corrected ? ["--interrupt", "--correct"] : interrupt ? ["--interrupt"] : []
    await withGeneration(page, args, async ({ state, events, child }) => {
      const { editor, errors, uploads, sent } = state
      const post = "/api/ai/generate"
      const replay = post + "/replay"
      const requests = () => events.filter(event => event.request === post || event.request === replay)
      const terminal = interrupt ? replay : post
      await ask(page, editor)
      await expect.poll(() => events.filter(e => e.generation || e.failure), { timeout: 20_000 }).toEqual([
        { generation: "workspace-chat", atlas: true, memory: true },
      ])
      expect(events.filter(e => e.lookup)).toEqual([{ lookup: "atlas solar", user: "owner" }])
      expect(events.filter(e => e.preview)).toEqual([{ preview: source.url }])
      const finalAnswer = (corrected ? "Versión corregida. " : interrupt ? "Primera parte. " : "") + answer
      if (interrupt) {
        await expect(page.getByText("Primera parte.", { exact: true }).first()).toBeVisible()
        child.send("interrupt")
        await expect.poll(requests, { timeout: 15_000 }).toHaveLength(2)
        expect(requests()[1]).toMatchObject({ request: replay, method: "GET", resumed: true, position: 1 })
        if (corrected) {
          await expect(page.getByText("Versión corregida.", { exact: true }).first()).toBeVisible()
          await expect(page.getByText("Primera parte.", { exact: true })).toHaveCount(0)
          // Break the follower as well. It must read from the consumed
          // replacement position, never restart or paint the stale draft.
          child.send("interrupt")
          await expect.poll(requests, { timeout: 15_000 }).toHaveLength(3)
          expect(requests()[2]).toMatchObject({ request: replay, method: "GET", resumed: true, position: 2 })
        }
        child.send("finish")
        if (corrected) {
          // The live view must render tokens after a correction before history
          // is available. A later chat refresh could otherwise mask a stale UI.
          await expect(page.getByText(finalAnswer, { exact: true }).first()).toBeVisible({ timeout: 4500 })
          expect(events.filter(e => e.finished === post || e.finished === replay)).toEqual([])
          child.send("persist")
        }
      }
      await expect.poll(() => events.find(e => e.finished === terminal), { timeout: 20_000 }).toMatchObject({
        status: 200, counts: { usage: 1, quota: 1 }, models: 1, readers: 1, rows: ["USER", "ASSISTANT"],
      })
      await expect(page.getByText(finalAnswer, { exact: true }).first()).toBeVisible()
      await page.screenshot({ animations: "disabled", path: info.outputPath("stream-" + scenario + ".png") })
      // Distinguish a slow navigation or missing history read from a lost
      // render. The reloaded tab must get both rows over HTTP before export.
      const { chat } = await reopenedHistory(page)
      expect(chat).toMatchObject({ id: "workspace-chat", messages: [
        { role: "USER" }, { role: "ASSISTANT", content: finalAnswer },
      ] })
      await expect(page.getByText(finalAnswer, { exact: true }).first()).toBeVisible()
      expect(await page.evaluate(() => localStorage.getItem("currentChatId"))).toBe("workspace-chat")
      const actions = page.getByRole("toolbar", { name: "Acciones del mensaje" })
      await actions.getByRole("button", { name: "Más acciones" }).click()
      await page.getByRole("menuitem", { name: "Crear documento" }).click()
      await expect(page.getByTestId("studio-source")).toHaveValue(finalAnswer)
      await page.getByTestId("answer-links").click()
      await expect(page.getByTestId("studio-source")).toHaveValue(/docs\.example\.org\/atlas/)
      const pending = page.waitForEvent("download")
      await page.getByTestId("studio-download").click()
      const result = await pending
      expect(result.suggestedFilename()).toBe("Respuesta.docx")
      const zip = await JSZip.loadAsync(await readFile(await result.path()))
      const xml = await zip.file("word/document.xml")!.async("text")
      expect(xml.split(answer)).toHaveLength(2)
      expect(xml).toContain(source.url)
      expect(xml).not.toContain("Nimbo")
      if (corrected) {
        expect(xml).toContain("Versión corregida.")
        expect(xml).not.toContain("Primera parte.")
      }
      expect(events.filter(e => e.failure)).toEqual([])
      expect(events.filter(e => e.read)).toEqual([{ read: source.url }])
      expect(requests().filter(e => !e.resumed)).toHaveLength(1)
      expect(requests().filter(e => e.method === "POST")).toHaveLength(1)
      expect(requests()).toHaveLength(corrected ? 3 : interrupt ? 2 : 1)
      expect(sent("/ai/generate/replay")).toEqual([])
      expect(sent("/ai/generate")).toEqual([])
      expect(uploads).toEqual([])
      expect(errors).toEqual([])
    })
  })
}

// Chromium can discard EventSource bodies before Network.getResponseBody.
// Tee this exact browser response once, leaving the original fetch promise,
// stream and HTTP request untouched. No replay or second request.
async function observeGenerationStream(page: Page) {
  return page.evaluateHandle(() => {
    const received = Promise.withResolvers<string>()
    const original = window.fetch
    window.fetch = (input, init) => {
      const pending = original.call(window, input, init)
      const url = new URL(input instanceof Request ? input.url : input, window.location.href)
      if (url.pathname === "/api/ai/generate") {
        window.fetch = original
        received.resolve(pending.then(response => response.clone().text()))
      }
      return pending
    }
    return { text: received.promise }
  })
}

for (const { scenario, contrast, priorAtlas, recover = false } of [
  { scenario: "desktop with one search", contrast: false, priorAtlas: false },
  { scenario: "mobile with additional research", contrast: true, priorAtlas: false },
  { scenario: "desktop after reading the atlas", contrast: false, priorAtlas: true },
  { scenario: "desktop after an empty search", contrast: false, priorAtlas: false, recover: true },
]) {
  test("site filters from composer through agent and reopened sources " + scenario, async ({ page }, info) => {
    test.setTimeout(100_000)
    await page.setViewportSize(contrast ? { width: 390, height: 844 } : { width: 1440, height: 932 })
    const prompt = "Busca en la web Panel solar site:docs.example.org -site:old.docs.example.org" + (contrast ? " 2026" : "")
    const hosts = ["docs.example.org", "guides.docs.example.org"]
    const urls = hosts.map(host => "https://" + host + "/guia")
    const marker = "El panel solar aparece en la ficha"
    const args = contrast ? ["--scoped-search", "--contrast"] : ["--scoped-search"]
    if (recover) args.push("--recover-search")
    await withGeneration(page, args, async ({ state, events }) => {
      const { editor, errors, uploads, sent } = state
      const opened: string[] = []
      const pages = ["Ficha de prueba del panel", "Guía de prueba del panel"]
      if (recover) {
        // The first navigation in a new tab needs a context route. No public
        // request is allowed through, including for a wrong or extra link.
        page.context().on("request", request => {
          if (urls.includes(request.url())) opened.push(request.url())
        })
        await page.context().route("**/*", route => {
          const request = route.request()
          if (["127.0.0.1", "localhost"].includes(new URL(request.url()).hostname)) return route.fallback()
          const index = urls.indexOf(request.url())
          if (index < 0 || request.method() !== "GET" || !request.isNavigationRequest()) return route.abort()
          return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>" + pages[index] + "</h1>" })
        })
      }
      const turns = priorAtlas ? 2 : 1
      const prior = priorAtlas ? [
        { role: "USER", content: atlasPrompt + "\nFuente " + source.url }, { role: "ASSISTANT", content: answer },
      ] : []
      const completions = () => events.filter(e => e.finished === "/api/ai/generate")
      const nextHistory = () => page.waitForResponse(response => response.request().method() === "GET"
        && response.request().frame() === page.mainFrame()
        && new URL(response.url()).pathname === "/api/chats/workspace-chat", { timeout: 30_000 })
      if (priorAtlas) {
        await prepareAtlas(page, editor)
        // Observe history for the submitted turn only. Loading and selecting
        // the source must not consume the timeout for that request.
        const [first] = await Promise.all([nextHistory(), editor.press("Enter")])
        await expect.poll(completions, { timeout: 30_000 }).toMatchObject([{
          status: 200, counts: { usage: 1, quota: 1 }, models: 1, readers: 1, rows: ["USER", "ASSISTANT"],
        }])
        await expect(page.getByText(answer, { exact: true }).first()).toBeVisible()
        expect(first.status()).toBe(200)
        const { chat } = await first.json()
        expect(chat).toMatchObject({ id: "workspace-chat", userId: "owner", messages: prior })
        await expect(page.locator("article.msg--assistant")).toHaveAttribute("data-message-id", chat.messages[1].id)
        await expect(editor).toHaveValue("")
      }
      const copy = await observeGenerationStream(page)
      // Keep the real automatic history GET pending until the user
      // opens the streamed answer. Neither response is replaced or replayed.
      const release = Promise.withResolvers<void>()
      let savedIds: string[] = []
      let pendingSync = false
      page.once("close", () => release.resolve())
      await page.route(/\/api\/chats\/workspace-chat(?:\?.*)?$/, async route => {
        if (!pendingSync && route.request().method() === "GET") {
          pendingSync = true
          await release.promise
        }
        if (!page.isClosed()) await route.fallback()
      })
      const wire = page.waitForResponse(response => response.request().method() === "POST"
        && new URL(response.url()).pathname === "/api/ai/generate", { timeout: 45_000 })
      await editor.fill(prompt)
      await expect(editor).toBeFocused()
      await editor.press("Enter")
      const stream = await wire
      expect(stream.status()).toBe(200)
      expect(stream.request().postDataJSON()).toMatchObject({ prompt, chatId: "workspace-chat", webSearchMode: "dedicated" })
      await expect.poll(() => completions().at(-1), { timeout: 30_000 }).toMatchObject({
        status: 200, counts: { usage: turns, quota: turns }, models: Number(priorAtlas), readers: Number(priorAtlas),
        rows: [...prior.map(m => m.role), "USER", "ASSISTANT"],
      })
      expect(stream.headers()["content-type"]).toContain("text/event-stream")
      const lines = (await copy.evaluate(observation => observation.text)).split(/\r?\n/)
      await copy.dispose()
      expect(lines.filter(line => line === "data: [DONE]")).toHaveLength(1)
      const frames = lines.filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)))
      const discovery = frames.filter(frame => frame.type === "web_sources")
      expect(discovery).toHaveLength(1)
      expect(discovery[0]).toMatchObject({
        query: prompt, sources: urls.map(url => ({ url, contextIncluded: true })),
      })
      expect(frames.map(frame => frame.content || "").join("")).toContain(marker)

      // The first search counts once. The second is required for research and
      // can narrow the user's allowed sites, but must never broaden them.
      const expectedLookups = ["Busca en la web Panel solar" + (contrast ? " 2026" : "")]
      if (contrast || recover) expectedLookups.push("Panel solar referencia")
      const lookups = () => events.filter(e => e.scopedLookup).map(e => e.scopedLookup)
      expect(lookups()).toEqual(expectedLookups)
      const initial = { scopedModel: 1, prepared: true, priorAtlas, urls }
      expect(events.filter(e => e.scopedModel)).toEqual(recover ? [
        { scopedModel: 1, prepared: false, priorAtlas: false, urls: [] },
        { scopedModel: 2, prepared: false, priorAtlas: false, urls, observation: urls, citations: [1, 2] },
      ] : contrast
        ? [initial, { ...initial, scopedModel: 2, observation: [urls[0]] }] : [initial])

      async function checkSources(stage: string) {
        const bubble = page.locator("article.msg--assistant").filter({ hasText: marker })
        await expect(bubble).toBeVisible({ timeout: 20_000 })
        await page.getByRole("button", { name: "Ver 2 fuentes", exact: true }).click()
        const panel = page.locator("[data-sources-panel]:visible")
        await expect(panel).toContainText(prompt)
        if (stage === "stream") {
          await expect(bubble).toHaveAttribute("data-message-id", /^msg-ai-workspace-chat-/)
          await expect.poll(() => pendingSync, { timeout: 20_000 }).toBe(true)
          const confirmed = nextHistory()
          release.resolve()
          const sync = await confirmed
          expect(sync.status()).toBe(200)
          const { chat } = await sync.json()
          expect(chat).toMatchObject({ id: "workspace-chat", userId: "owner", messages: [
            ...prior, { role: "USER", content: prompt }, { role: "ASSISTANT", content: expect.stringContaining(marker) },
          ] })
          savedIds = chat.messages.map((row: { id: string }) => row.id)
          expect(new Set(savedIds).size).toBe(turns * 2)
          await expect(bubble).toHaveAttribute("data-message-id", savedIds[savedIds.length - 1])
          await expect(panel).toContainText(prompt)
        }
        const links = panel.getByRole("link")
        await expect(links).toHaveCount(2)
        for (const [index, url] of urls.entries()) {
          const link = links.nth(index)
          await expect(link).toHaveAttribute("href", url)
          await expect(link).toContainText("Panel solar " + hosts[index])
          await expect(link).toContainText("Fuente " + (index + 1) + " · En el contexto")
        }
        await page.screenshot({ animations: "disabled", path: info.outputPath("site-filters-" + stage + ".png") })
        if (recover) {
          const previous = stage === "stream" ? [] : urls
          expect(opened).toEqual(previous)
          expect(events.filter(e => e.read || e.preview || e.request === "/api/search/reader")).toEqual([])
          for (const [index, url] of urls.entries()) {
            const link = links.nth(index)
            await expect(link).toHaveAttribute("target", "_blank")
            const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click()])
            try {
              await expect(tab).toHaveURL(url)
              await expect(tab.getByRole("heading")).toHaveText(pages[index])
              expect(opened).toEqual([...previous, ...urls.slice(0, index + 1)])
            } finally { await tab.close() }
            await expect(panel).toContainText(prompt)
          }
        }
        await panel.getByRole("button", { name: "Cerrar", exact: true }).click()
        await expect(panel).toHaveCount(0)
      }
      try { await checkSources("stream") } finally { release.resolve() }
      const { chat } = await reopenedHistory(page)
      expect(chat).toMatchObject({ id: "workspace-chat", userId: "owner", messages: [
        ...prior,
        { role: "USER", content: prompt }, { role: "ASSISTANT", content: expect.stringContaining(marker) },
      ] })
      expect(chat.messages.map((row: { id: string }) => row.id)).toEqual(savedIds)
      if (priorAtlas) {
        const first = chat.messages[1].metadata
        const atlas = typeof first === "string" ? JSON.parse(first) : first
        expect(atlas.webSources).toMatchObject([{ url: source.url, readerIndex: 1 }])
        await expect(page.getByText(answer, { exact: true }).first()).toBeVisible()
      }
      const { metadata } = chat.messages.at(-1)
      const saved = typeof metadata === "string" ? JSON.parse(metadata) : metadata
      expect(saved.webSources).toEqual(discovery[0].sources)
      expect(saved.webSearchMeta.query).toBe(prompt)
      await checkSources("history")
      expect(lookups()).toEqual(expectedLookups)
      if (recover) {
        expect(opened).toEqual([...urls, ...urls])
        expect(events.filter(e => e.read || e.preview || e.request === "/api/search/reader")).toEqual([])
      }
      expect(events.filter(e => e.request === "/api/ai/generate")).toHaveLength(turns)
      expect(events.filter(e => e.failure || e.read || e.generation || e.lookup)).toEqual(priorAtlas ? [
        { lookup: "atlas solar", user: "owner" }, { read: source.url },
        { generation: "workspace-chat", atlas: true, memory: false },
      ] : [])
      expect(sent("/ai/generate")).toEqual([])
      expect(sent("/agent/task")).toEqual([])
      expect(uploads).toEqual([])
      expect(errors).toEqual([])
    })
  })
}
