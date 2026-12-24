import { fork } from "node:child_process"
import { once } from "node:events"
import { writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { chromium, expect, test } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"
import { fixturePort } from "./helpers/fixture-listener"

type Agent = {
  requests: number
  decisions: number
  failures: string[]
  steps: string[]
  point: { x: number; y: number }
  events: Array<{ type: string; name?: string }>
  reason: string | null
  receipt: [string, string][]
}
type Frame = { width: number; height: number }
type Display = { clicks: Array<{ x: number; y: number }>; requests: number; sessions: number; errors: string[] }
type Status = { visits: string[]; clips: Array<number[] | null>; url: string; size: number[] }
type Reply = { id: number; port?: number; result?: unknown; failed?: string; reason?: string }
const query = "energía solar en Perú"
const atlas = "https://atlas.example.org/solar"

// Two real Chromium processes. The app talks to the Express browser API,
// orchestrator and CDP bridge over loopback. Fake auth, search pages, Docker,
// X11/RFB server, memory DB and AI. The release gate for real X11 is separate.
const cases = [[1440, "share"], [390, "share"], [1440, "allow"], [390, "deny"], [1440, "reader"], [390, "reader"], [1440, "receipt"]] as const
for (const [width, operation] of cases) test("live panel " + operation + " at " + width, async ({ page, baseURL }, info) => {
  if (!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname)) throw Error("Local app only")
  test.setTimeout(110_000)
  const desktop = fork(resolve("backend/tests/helpers/browser-panel.cjs"), [], {
    env: { NODE_ENV: "test", LANG: "C.UTF-8", PATH: process.env.PATH,
      SIRA_TEST_CHROMIUM: info.project.use.launchOptions?.executablePath || chromium.executablePath() },
    serialization: "advanced", execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
  })
  let port = 0
  let sequence = 0
  const pending = new Map<number, (reply: Reply) => void>()
  const failures: string[] = []
  desktop.on("message", (msg: Reply) => {
    if (msg.failed) failures.push(msg.failed + " " + msg.reason)
    pending.get(msg.id)?.(msg)
  })
  function ask<T>(op: string, args: object = {}) {
    const id = ++sequence
    return new Promise<T>((done, fail) => {
      const deadline = setTimeout(() => { pending.delete(id); fail(Error(op + " timed out")) }, 15_000)
      pending.set(id, msg => {
        clearTimeout(deadline)
        pending.delete(id)
        if (msg.failed) fail(Error(op + " failed: " + msg.reason))
        else done(msg.result as T)
      })
      desktop.send({ id, op, ...args })
    })
  }
  const display = () => ask<Display>("display")
  const exits = once(desktop, "exit")
  try {
    port = await fixturePort(desktop)
    await page.setViewportSize({ width, height: 900 })
    const { editor, sent, errors } = await fixture(page)
    const writes: string[] = []
    const lists: string[] = []
    let bookmarkViewer = "workspace-owner"
    await page.route(/\/api\/memory(?:\/links(?:\?.*)?)?$/, async route => {
      const req = route.request()
      const url = new URL(req.url())
      const list = req.method() === "GET" && url.pathname.endsWith("/links")
      if (!list && req.method() !== "POST") return route.fallback()
      if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort()
      if (list) lists.push(url.search)
      const response = await fetch("http://127.0.0.1:" + port + url.pathname + url.search, {
        method: req.method(), body: req.postData(), redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { "fixture-viewer": list ? bookmarkViewer : "workspace-owner", "content-type": "application/json",
          "x-memory-account": req.headers()["x-memory-account"] || "missing" },
      })
      const json = await response.json()
      if (!list) writes.push(json?.entry?.text || "missing")
      await route.fulfill({ status: response.status, json })
    })
    const calls: Array<{ path: string; method: string; status: number }> = []
    const verified: string[] = []
    const findFrames: Frame[] = []
    let issuedId = ""
    let issuedKey = ""
    let presented = false
    let loseFullscreen = false
    const actions: string[] = []
    let dropReceipt: string | undefined
    const interrupted: string[] = []
    let inventoryReads = 0
    await page.route(/\/api\/agent-computer\/(?:[^/?]+|sessions\/[^/?]+)(?:\?.*)?$/, async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort()
      const checking = url.pathname.startsWith("/api/agent-computer/sessions/")
      if (checking && (!issuedId || req.method() !== "GET" ||
        url.pathname !== "/api/agent-computer/sessions/" + encodeURIComponent(issuedId) ||
        url.search !== "?conversationId=workspace-chat")) return route.abort()
      // Forward only the test member and JSON body into the isolated server.
      const response = await fetch("http://127.0.0.1:" + port + url.pathname + url.search, {
        method: req.method(), body: req.postData(), redirect: "error", signal: AbortSignal.timeout(20_000),
        headers: { "fixture-viewer": "workspace-owner", "content-type": "application/json", connection: "close" },
      })
      const path = url.pathname.split("/").at(-1)!
      calls.push({ path, method: req.method(), status: response.status })
      const payload = await response.json()
      if (response.ok && path === "browser-find") findFrames.push(payload.result.viewport)
      if (response.ok && path === "sessions" && req.method() === "POST") {
        issuedId = payload.sessionId
        issuedKey = payload.sessionKey
      }
      if (checking && response.ok && payload.sessionId === issuedId && issuedKey &&
        payload.sessionKey === issuedKey && payload.conversationId === "workspace-chat" &&
        payload.conversationBound === true) verified.push(payload.sessionId)
      // There is no X11 window manager in the headless test. Only model the
      // window state. Keep Chrome's viewport, focus, targets and URLs intact.
      if (response.ok && payload.browser) {
        if (path === "activity" && req.method() === "GET" && url.searchParams.get("browser") === "1" &&
          url.searchParams.get("conversationId") === "workspace-chat" && url.searchParams.get("sessionId") === issuedId &&
          payload.ok === true && payload.sessionId === issuedId && payload.sessionKey === issuedKey &&
          payload.conversationBound === true && payload.conversationId === "workspace-chat") inventoryReads++
        if (path === "action") {
          const kind = req.postDataJSON().action.type
          actions.push(kind)
          // Express and the remote Chrome already completed this action.
          // Drop only the acknowledgement to the client, exactly once.
          if (dropReceipt && kind === dropReceipt && response.status === 200 && req.method() === "POST") {
            dropReceipt = undefined
            interrupted.push(kind)
            return route.abort("connectionreset")
          }
          if (kind === "browser_present") presented = true
          if (kind === "browser_restore") presented = false
        }
        payload.browser.presentation = presented && !loseFullscreen ? "embedded" : "desktop"
      }
      await route.fulfill({ status: response.status, json: payload })
    })
    const posts = (path: string) => calls.filter(c => c.method === "POST" && c.path === path)
    await page.goto("/agentes?id=workspace-chat", { waitUntil: "domcontentloaded" })
    await expect.poll(() => page.evaluate(() => localStorage.getItem("currentChatId"))).toBe("workspace-chat")
    if (operation === "receipt") {
      const draft = "Conservar el borrador al comprobar las pestañas"
      const controls = page.getByTestId("integrated-browser-controls")
      const button = (name: string) => controls.getByRole("button", { name, exact: true })
      const address = controls.getByTestId("integrated-browser-url")
      const selected = controls.getByRole("tab", { selected: true })
      const urls = () => ask<string[]>("page-urls")
      const search = "https://www.google.com/search?q=" + encodeURIComponent(query)
      await editor.fill(draft)
      await page.getByTestId("chat-browser-button").click()
      await expect(page.getByTestId("desktop-screen")).toHaveAttribute("data-desktop-connected", "1", { timeout: 20_000 })
      await expect.poll(() => actions.includes("browser_resize")).toBe(true)
      expect(verified).toEqual([issuedId])
      // Three history entries. A repeated Back would land on the wrong page.
      for (const target of [query, atlas, query]) {
        await address.fill(target)
        await address.press("Enter")
        await expect(selected).toContainText(target === atlas ? "Atlas del sur" : "Resultados locales")
        await expect(address).toHaveValue(target === atlas ? atlas : search)
      }
      expect((await ask<Status>("status")).visits).toEqual([search, atlas, search])
      const expected: string[] = []
      const evidence = []
      for (const [label, kind, pages, title] of [
        ["Nueva pestaña", "browser_tab_create", [search, "about:blank"], "Nueva pestaña"],
        ["Cerrar pestaña Nueva pestaña", "browser_tab_close", [search], "Resultados locales"],
        ["Atrás", "browser_back", [atlas], "Atlas del sur"],
        ["Adelante", "browser_forward", [search], "Resultados locales"],
      ] as const) {
        dropReceipt = kind
        expected.push(kind)
        await button(label).click()
        const alert = controls.getByTestId("browser-error")
        const recover = alert.getByRole("button", { name: /^(Comprobar estado|Reintentar)$/ })
        await expect(recover).toBeEnabled()
        expect(interrupted).toEqual(expected)
        const before = await urls()
        expect(before).toEqual(pages)
        const prompt = await recover.innerText()
        if (kind === "browser_back" || kind === "browser_forward") {
          // Send the real Chrome frame through the test RFB display. Verify
          // the Atlas result background or the search link on the panel.
          const back = kind === "browser_back"
          await ask("pixels")
          const canvas = page.getByTestId("desktop-screen").locator("canvas").first()
          await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement, [x, y]) =>
            Array.from(el.getContext("2d")!.getImageData(x, y, 1, 1).data), back ? [48, 262] : [55, 186]))
            .toEqual(back ? [230, 245, 240, 255] : [23, 90, 232, 255])
          if (back) await page.screenshot({ path: info.outputPath("live-receipt.png") })
        }
        const reads = inventoryReads
        await recover.click()
        await expect(alert).toHaveCount(0)
        await expect(controls).toHaveAttribute("aria-busy", "false")
        // Inspect the independent remote browser, not the inventory the UI received.
        const after = await urls()
        const commands = actions.filter(action => action !== "browser_resize" && action !== "browser_present")
        evidence.push({ kind, before, after, commands, reads: inventoryReads - reads })
        await writeFile(info.outputPath("receipt-effects.json"), JSON.stringify(evidence, null, 2))
        expect({ commands, after }).toEqual({ commands: expected, after: pages })
        expect(prompt).toBe("Comprobar estado")
        expect(inventoryReads).toBeGreaterThan(reads)
        await expect(controls.getByRole("tab")).toHaveCount(pages.length)
        await expect(selected).toContainText(title)
        await expect(address).toHaveValue(pages.length === 2 ? "" : pages[0])
        if (kind === "browser_back") await page.screenshot({ path: info.outputPath("live-checked.png") })
      }
      await page.getByTestId("chat-agent-computer-close").click()
      await expect.poll(() => actions.at(-1)).toBe("browser_restore")
      await expect(editor).toHaveValue(draft)
      expect(posts("sessions")).toHaveLength(1)
      expect(posts("navigate")).toHaveLength(3)
      expect(calls.filter(c => c.status >= 400)).toEqual([])
      expect(writes).toEqual([])
      expect(sent("/ai/generate")).toHaveLength(0)
      expect(sent("/agent/task")).toHaveLength(0)
      expect([...errors, ...failures, ...(await display()).errors]).toEqual([])
      return
    }
    if (operation === "reader") {
      // Forward to the same local Express server as the interactive
      // panel. Only page content and the search provider are fixtures.
      const reads: unknown[] = []
      await page.route(/\/api\/search\/reader(?:\?.*)?$/, async route => {
        const req = route.request()
        const url = new URL(req.url())
        if (req.method() !== "POST" || !["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort()
        reads.push(req.postDataJSON())
        const response = await fetch("http://127.0.0.1:" + port + url.pathname + url.search, {
          method: "POST", body: req.postData(), redirect: "error", signal: AbortSignal.timeout(10000),
          headers: { "fixture-viewer": "workspace-owner", "content-type": "application/json" },
        })
        await route.fulfill({ status: response.status, json: await response.json() })
      })
      const address = page.getByTestId("integrated-browser-url")
      const host = page.getByTestId("desktop-screen")
      const reader = page.getByTestId("workspace-reader")
      const box = reader.getByRole("textbox", { name: "Busca o pega una dirección web" })
      const visit = reader.getByRole("button", { name: "Interactivo", exact: true })
      const menu = page.getByRole("button", { name: "Más opciones del navegador" })
      const back = async () => {
        await menu.click()
        await page.getByRole("menuitem", { name: "Volver al lector" }).click()
        await expect(box).toBeFocused()
        await expect(host).toHaveCount(0)
        await expect.poll(() => actions.at(-1)).toBe("browser_restore")
      }
      // A new RFB connection and the viewport confirmation can follow
      // navigation. A real display keeps sending new frames on resize.
      const ready = async (session: number) => {
        await expect(host).toHaveAttribute("data-desktop-connected", "1", { timeout: 20_000 })
        await expect.poll(async () => (await display()).sessions).toBeGreaterThanOrEqual(session)
        await expect.poll(() => actions.lastIndexOf("browser_resize")).toBeGreaterThan(actions.lastIndexOf("browser_restore"))
      }
      const urls = () => ask<string[]>("page-urls")
      const visits = async () => (await ask<Status>("status")).visits
      const typed = "Solo artículos recientes"
      const search = "https://www.google.com/search?q=" + encodeURIComponent(query)
      await editor.fill("Conservar este borrador")
      await page.locator('[data-testid="workspace-open-reader"]:visible, [data-testid="workspace-search"]:visible').first().click()
      await box.fill(typed)
      await reader.getByTestId("reader-filters").click()
      await reader.getByLabel("Sitio y subdominios").fill("docs.example.org")
      await reader.getByRole("button", { name: "Buscar", exact: true }).click()
      await expect(reader.getByRole("heading", { name: typed })).toBeVisible()
      await expect(reader.getByText("Atlas solar local", { exact: true })).toBeVisible()
      await expect(reader.getByText("Resultado de otro sitio")).toHaveCount(0)
      await visit.click()
      await ready(1)
      await expect(address).toBeEnabled()
      expect(await visits()).toEqual([])
      expect(posts("navigate")).toHaveLength(0)
      await address.fill(query)
      await address.press("Enter")
      await expect(page.getByRole("tab", { selected: true })).toContainText("Resultados locales")
      expect(await urls()).toEqual([search])
      const previous = issuedId
      expect(previous).toBeTruthy()
      await back()
      await expect(box).toHaveValue(typed)
      await box.fill(atlas)
      await box.press("Enter")
      await expect(reader.getByText(/Texto del atlas/).first()).toBeVisible()
      await visit.click()
      await expect(address).toHaveValue(atlas, { timeout: 20_000 })
      await expect(page.getByRole("tab", { selected: true })).toContainText("Atlas del sur")
      expect(await urls()).toEqual([search, atlas])
      expect(await visits()).toEqual([search, atlas])
      await ready(2)
      const canvas = host.locator("canvas").first()
      const frame = await ask<Frame>("atlas-pixels")
      await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => ({ width: el.width, height: el.height }))).toEqual(frame)
      expect((await ask<Status>("status")).clips.at(-1)).toEqual([frame.width, frame.height])
      await menu.click()
      await page.getByRole("menuitem", { name: "Buscar en esta página" }).click()
      const find = page.getByTestId("live-browser-find")
      const term = find.getByRole("textbox", { name: "Buscar en esta página" })
      await term.fill("Potencial solar")
      await term.press("Enter")
      await expect(find.getByText("1 de 1", { exact: true })).toBeVisible()
      expect(findFrames).toEqual([frame])
      await expect(page.getByTestId("browser-text-match").first()).toBeVisible()
      await page.screenshot({ path: info.outputPath("reader-find-" + width + ".png") })
      await term.press("Escape")
      await page.getByRole("tab", { name: /Resultados locales/ }).click()
      await expect(address).toHaveValue(search)
      await back()
      await expect(box).toHaveValue(atlas)
      await visit.click()
      await expect(address).toHaveValue(atlas, { timeout: 20_000 })
      await expect(page.getByRole("tab", { selected: true })).toContainText("Atlas del sur")
      expect(await urls()).toEqual([search, atlas])
      expect(await visits()).toEqual([search, atlas])
      await ready(3)
      expect(actions.filter(kind => kind === "browser_tab_create")).toHaveLength(1)
      expect(posts("sessions")).toHaveLength(1)
      expect(posts("navigate")).toHaveLength(2)
      expect(posts("browser-find")).toHaveLength(1)
      expect(issuedId).toBe(previous)
      expect(verified.length).toBeGreaterThanOrEqual(3)
      expect(new Set(verified)).toEqual(new Set([previous]))
      await back()
      await reader.getByRole("button", { name: "Cerrar navegador", exact: true }).click()
      await expect(reader).toHaveCount(0)
      await expect(editor).toHaveValue("Conservar este borrador")
      expect(sent("/ai/generate")).toEqual([])
      expect(sent("/agent/task")).toEqual([])
      expect(reads).toEqual([
        { kind: "search", value: typed, site: "docs.example.org" },
        { kind: "page", value: atlas },
      ])
      expect(writes).toEqual([])
      expect(calls.filter(c => c.status >= 400)).toEqual([])
      expect([...errors, ...failures, ...(await display()).errors]).toEqual([])
      return
    }
    if (operation !== "share") {
      const turn = () => ask<Agent>("turn")
      const accepted = operation === "allow"
      await page.route(/\/api\/(?:ai\/generate|agent\/permission)(?:\?.*)?$/, route => {
        const url = new URL(route.request().url())
        if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort()
        return route.continue({
          url: "http://127.0.0.1:" + port + url.pathname,
          headers: { "fixture-viewer": "workspace-owner", "content-type": "application/json" },
        })
      })
      const chip = page.getByTestId("composer-permission-chip")
      await chip.click()
      await page.locator('[data-permission-level="protected"]').click()
      await expect(chip).toHaveAttribute("data-level", "protected")
      await editor.fill("Usa el navegador integrado, abre " + atlas + ", escribe una ciudad ficticia en Ciudad y pulsa Enter.")
      await editor.press("Enter")
      await expect.poll(async () => (await turn()).steps, { timeout: 25_000 }).toEqual(["computer_navigate"])
      const host = page.getByTestId("desktop-screen")
      await expect(host).toHaveAttribute("data-desktop-connected", "1", { timeout: 15_000 })
      await expect.poll(async () => (await display()).requests).toBeGreaterThan(0)
      await expect.poll(async () => (await ask<Status>("status")).url).toBe(atlas)
      await expect.poll(async () => (await ask<Status>("status")).clips.length).toBeGreaterThan(0)
      const frame = await ask<Frame>("pixels")
      await expect(page.getByTestId("integrated-browser-url")).toHaveValue(atlas)
      await ask("ready")
      const panel = page.getByTestId("chat-decision-panel")
      const accept = panel.getByRole("button", { name: /Permitir ahora/ })
      const deny = panel.getByRole("button", { name: /Denegar/ })
      await expect(panel).toHaveCount(1)
      await expect(panel.getByTestId("decision-target")).toHaveText("Destino https://atlas.example.org")
      await expect(accept).toBeVisible()
      await expect(panel.getByText(/Permitir siempre/)).toHaveCount(0)
      const pin = page.getByTestId("browser-click-target")
      await expect(pin).toBeVisible()
      await expect(pin).toHaveCSS("border-top-color", "rgb(23, 90, 232)")
      const area = (await page.getByTestId("browser-viewport").boundingBox())!
      const overlay = (await page.getByTestId("browser-action-review").boundingBox())!
      expect(Math.abs(overlay.x + overlay.width / 2 - area.x - area.width / 2)).toBeLessThan(1)
      expect(overlay.height).toBeLessThan(area.height / 2)
      const rect = (await pin.boundingBox())!
      expect(rect.y + rect.height).toBeLessThan(overlay.y)
      const canvas = (await host.locator("canvas").first().boundingBox())!
      const { point } = await turn()
      expect(Math.abs(canvas.x + point.x * canvas.width / frame.width - rect.x - rect.width / 2)).toBeLessThan(2)
      expect(Math.abs(canvas.y + point.y * canvas.height / frame.height - rect.y - rect.height / 2)).toBeLessThan(2)
      const form = () => ask<{ city: string; label: string }>("form")
      expect(await form()).toEqual({ city: "", label: "Sin consulta" })
      await page.screenshot({ path: info.outputPath("review-click.png") })
      await accept.click()
      await expect(panel.getByTestId("browser-input-preview")).toHaveText("Arequipa")
      await expect(pin).toHaveCount(0)
      expect(await form()).toEqual({ city: "", label: "Sin consulta" })
      await page.screenshot({ path: info.outputPath("review-type.png") })
      if (accepted) {
        await accept.click()
        await expect(panel.getByRole("heading")).toContainText("Enter")
        expect(await form()).toEqual({ city: "Arequipa", label: "Sin consulta" })
        await ask("pixels")
        await page.screenshot({ path: info.outputPath("review-enter.png") })
        await accept.click()
      } else await deny.click()
      await expect.poll(async () => (await turn()).reason, { timeout: 20_000 }).toBe("finalized")
      await expect(panel).toHaveCount(0)
      const audit = await turn()
      const writes = accepted ? ["computer_click", "computer_type", "computer_keypress"] : ["computer_click", "computer_type"]
      expect(audit.failures).toEqual([])
      expect(audit.requests).toBe(1)
      expect(audit.decisions).toBe(writes.length)
      expect(audit.events.filter(e => e.type === "permission_request").map(e => e.name)).toEqual(writes)
      expect(audit.receipt).toEqual([
        ["computer_navigate", "completed"], ["computer_screenshot", "completed"],
        ["computer_click", "completed"], ["computer_type", accepted ? "completed" : "denied"],
        ...(accepted ? [["computer_keypress", "completed"], ["computer_screenshot", "completed"]] : []),
      ])
      expect(await form()).toEqual(accepted
        ? { city: "Arequipa", label: "Informe de Arequipa" } : { city: "", label: "Sin consulta" })
      await ask("pixels")
      expect((await ask<Status>("status")).visits).toEqual([atlas])
      expect(posts("navigate")).toHaveLength(0)
      expect(posts("sessions")).toHaveLength(1)
      expect(verified).toContain(issuedId)
      expect(sent("/agent/task")).toHaveLength(0)
      await page.getByTestId("chat-agent-computer-close").click()
      await expect.poll(() => actions.at(-1)).toBe("browser_restore")
      await expect(page.getByText(accepted ? /Verifiqué el resultado del formulario/ : /Se denegó la escritura/).first()).toBeVisible()
      expect([...errors, ...failures, ...(await display()).errors]).toEqual([])
      return
    }
    await editor.fill("Analiza el informe")
    await page.getByTestId("chat-browser-button").click()
    const host = page.getByTestId("desktop-screen")
    const canvas = host.locator("canvas").first()
    await expect(host).toHaveAttribute("data-desktop-connected", "1", { timeout: 15_000 })
    expect(verified).toEqual([issuedId])
    if (width === 1440) {
      for (const [viewer, chat] of [["other", "workspace-chat"], ["workspace-owner", "other-chat"]]) {
        const denied = await fetch("http://127.0.0.1:" + port + "/api/agent-computer/sessions/" +
          encodeURIComponent(issuedId) + "?conversationId=" + chat, {
          headers: { "fixture-viewer": viewer }, redirect: "error", signal: AbortSignal.timeout(10_000),
        })
        expect([403, 409]).toContain(denied.status)
        expect(await denied.json()).toMatchObject({ error: "isolation_required" })
      }
    }
    await expect.poll(async () => (await display()).requests).toBeGreaterThan(0)
    await expect.poll(async () => (await ask<Status>("status")).clips.length).toBeGreaterThan(0)
    const address = page.getByTestId("integrated-browser-url")
    await address.fill(query)
    await address.press("Enter")
    await expect(address).toHaveValue("https://www.google.com/search?q=" + encodeURIComponent(query))
    await expect(page.getByRole("tab", { selected: true })).toContainText("Resultados locales")
    const first = await ask<Status>("status")
    expect(first.size).toEqual(first.clips.at(-1))
    expect(first.visits).toEqual([first.url])
    expect(posts("navigate")).toHaveLength(1)
    const frame = await ask<Frame>("pixels")
    expect([frame.width, frame.height]).toEqual(first.size)
    const pixel = (x: number, y: number) => canvas.evaluate((el: HTMLCanvasElement, [x, y]) =>
      Array.from(el.getContext("2d")!.getImageData(x, y, 1, 1).data), [x, y])
    await expect.poll(() => pixel(55, 186)).toEqual([23, 90, 232, 255])
    await page.screenshot({ path: info.outputPath("panel-search.png") })
    const browserMenu = page.getByRole("button", { name: "Más opciones del navegador" })
    await browserMenu.click()
    await page.getByRole("menuitem", { name: "Buscar en esta página" }).click()
    const find = page.getByTestId("live-browser-find")
    const term = find.getByRole("textbox", { name: "Buscar en esta página" })
    await expect(term).toBeFocused()
    await term.fill("solar")
    expect(posts("browser-find")).toEqual([])
    await term.press("Enter")
    await expect(find.getByText("1 de 2", { exact: true })).toBeVisible()
    const marker = page.getByTestId("browser-text-match").first()
    await expect(marker).toBeVisible()
    await expect(marker).toHaveCSS("pointer-events", "none")
    await expect(marker).toHaveCSS("box-shadow", /rgb\(255, 191, 25\)/)
    await term.press("Enter")
    await expect(find.getByText("2 de 2", { exact: true })).toBeVisible()
    const location = await ask<{ x: number; y: number; width: number; height: number }>("match-location")
    const surface = (await canvas.boundingBox())!
    const mark = (await marker.boundingBox())!
    expect(Math.abs(mark.x - surface.x - location.x * surface.width / frame.width)).toBeLessThan(2)
    expect(Math.abs(mark.y - surface.y - location.y * surface.height / frame.height)).toBeLessThan(2)
    expect(Math.abs(mark.width - location.width * surface.width / frame.width)).toBeLessThan(2)
    await page.screenshot({ path: info.outputPath("live-find-" + width + ".png") })
    await term.press("Shift+Enter")
    await expect(find.getByText("1 de 2", { exact: true })).toBeVisible()
    await term.fill("sin coincidencias 123")
    await expect(marker).toHaveCount(0)
    await find.getByRole("button", { name: "Buscar en la pestaña activa" }).click()
    await expect(find.getByText("Sin resultados", { exact: true })).toBeVisible()
    await term.press("Escape")
    await expect(find).toHaveCount(0)
    await address.press("Control+f")
    await expect(term).toBeFocused()
    await expect(term).toHaveValue("")
    await term.press("Escape")
    await expect(marker).toHaveCount(0)
    expect(posts("browser-find").map(call => call.status)).toEqual([200, 200, 200, 200])
    expect((await ask<Status>("status")).visits).toEqual([first.url])
    expect((await display()).clicks).toEqual([])
    expect(writes).toEqual([])
    expect(lists).toEqual([])
    expect(sent("/ai/generate")).toHaveLength(0)
    const box = await canvas.boundingBox()
    expect(box).toBeTruthy()
    await canvas.click({ position: { x: box!.width * 125 / frame.width, y: box!.height * 195 / frame.height } })
    await expect.poll(async () => (await display()).clicks.length).toBe(1)
    const point = (await display()).clicks[0]
    expect(Math.abs(point.x - 125)).toBeLessThan(3)
    expect(Math.abs(point.y - 195)).toBeLessThan(3)
    expect(await ask("select-result", point)).toEqual({ title: "Atlas del sur" })
    await expect(address).toHaveValue(atlas, { timeout: 12_000 })
    await expect(page.getByRole("tab", { selected: true })).toContainText("Atlas del sur")
    expect(await ask("check-city")).toEqual({ output: "Informe de Arequipa" })
    await ask<Frame>("pixels")
    await expect.poll(() => pixel(48, 262)).toEqual([230, 245, 240, 255])
    await page.screenshot({ path: info.outputPath("panel-atlas.png") })
    const menu = page.getByRole("button", { name: "Más opciones del navegador" })
    if (width === 1440) {
      // Simulate a lost full-screen window. Sharing must wait for a confirmed
      // restore and presentation. This must not navigate or replay the click.
      loseFullscreen = true
      await expect(page.getByText(/La vista del navegador necesita reconectarse/)).toBeVisible({ timeout: 12_000 })
      await menu.click()
      await expect(page.getByRole("menuitem", { name: "Usar en el chat" })).toHaveAttribute("aria-disabled", "true")
      await page.keyboard.press("Escape")
      expect(calls.some(c => c.path === "browser-source")).toBe(false)
      loseFullscreen = false
      await page.getByText("Reintentar", { exact: true }).click()
      await expect.poll(() => actions.filter(kind => kind !== "browser_resize"))
        .toEqual(["browser_present", "browser_restore", "browser_present"])
      await expect.poll(async () => (await ask<Status>("status")).clips.at(-1)).toEqual(first.size)
      await expect(page.getByText(/La vista del navegador necesita reconectarse/)).toHaveCount(0)
      expect((await display()).clicks).toEqual([point])
    }
    page.once("dialog", dialog => dialog.accept())
    await menu.click()
    await page.getByRole("menuitem", { name: "Guardar enlace en memoria" }).click()
    await expect.poll(() => writes).toEqual([atlas])
    await address.fill(first.url)
    await address.press("Enter")
    await expect(page.getByRole("tab", { selected: true })).toContainText("Resultados locales")
    await expect(address).toHaveValue(first.url)
    await ask<Frame>("pixels")
    await expect.poll(async () => (await ask<Status>("status")).visits).toEqual([first.url, atlas, first.url])
    const saved = page.getByTestId("live-bookmarks")
    const filter = saved.getByRole("searchbox")
    const target = saved.getByTestId("live-bookmark")
    const openSaved = async () => {
      await menu.click()
      await page.getByRole("menuitem", { name: "Enlaces guardados" }).click()
      await expect(filter).toBeFocused()
    }
    bookmarkViewer = "other"
    await openSaved()
    await expect(saved.getByRole("alert")).toBeVisible()
    await expect(saved).not.toContainText("private.example.org")
    await expect(target).toHaveCount(0)
    bookmarkViewer = "workspace-owner"
    await saved.getByRole("button", { name: "Actualizar enlaces" }).click()
    await expect(target).toContainText(atlas)
    await filter.fill("desconocido")
    await filter.press("Enter")
    await expect(target).toHaveCount(0)
    await expect(saved.getByText("Sin resultados", { exact: true })).toBeVisible()
    await filter.fill("ATLAS")
    await expect(target).toHaveCount(1)
    expect(lists).toEqual(["?confirmAccount=1", "?confirmAccount=1"])
    const overlay = page.locator(".browser-bookmarks-backdrop")
    await expect(overlay).toHaveCSS("z-index", "84")
    await expect(saved).toHaveCSS("z-index", "85")
    expect(await saved.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath("live-bookmarks-" + width + ".png") })
    await filter.press("Escape")
    await expect(saved).toHaveCount(0)
    await expect(menu).toBeFocused()
    await openSaved()
    await expect(filter).toHaveValue("")
    await target.click()
    await expect(saved).toHaveCount(0)
    await expect(address).toBeFocused()
    await expect(address).toHaveValue(atlas)
    await expect(editor).toHaveValue("Analiza el informe")
    expect(posts("navigate")).toHaveLength(2)
    expect((await ask<Status>("status")).visits).toEqual([first.url, atlas, first.url])
    await address.press("Enter")
    await expect(page.getByRole("tab", { selected: true })).toContainText("Atlas del sur")
    await expect(address).toHaveValue(atlas)
    await menu.click()
    await page.getByRole("menuitem", { name: "Usar en el chat" }).click()
    await expect(editor).toHaveValue("Analiza el informe\nFuente " + atlas)
    expect(calls.filter(c => c.path === "browser-source").map(c => c.status)).toEqual([200, 200])
    expect(posts("sessions")).toHaveLength(1)
    expect(posts("navigate")).toHaveLength(3)
    expect(lists).toHaveLength(3)
    expect(writes).toEqual([atlas])
    expect(sent("/ai/generate")).toHaveLength(0)
    expect(sent("/agent/task")).toHaveLength(0)
    expect((await ask<Status>("status")).visits).toEqual([first.url, atlas, first.url, atlas])
    if (width === 1440) {
      // The success toast covers the close control while visible and pauses
      // its dismissal on hover. Let it clear before testing the real click.
      await editor.hover()
      await expect(page.locator('[data-sonner-toast][data-visible="true"]')).toHaveCount(0)
      await page.getByTestId("chat-agent-computer-close").click()
    }
    await expect(host).toHaveCount(0)
    // The X11 clip is cleared before CDP finishes restoring the actual window.
    // Do not tear down Express during that last in-flight request.
    await expect.poll(() => actions.at(-1)).toBe("browser_restore")
    expect(actions.filter(action => action === "browser_restore")).toHaveLength(width === 1440 ? 2 : 1)
    await expect.poll(async () => (await ask<Status>("status")).clips.at(-1)).toBeNull()
    expect(calls.filter(c => c.status >= 400)).toEqual([])
    const rfb = await display()
    expect(rfb.sessions).toBe(1)
    expect(rfb.clicks).toEqual([point])
    expect([...rfb.errors, ...errors, ...failures]).toEqual([])
  } catch (error) {
    if (!page.isClosed()) await page.screenshot({ path: info.outputPath("panel-failure.png"), timeout: 3000 }).catch(() => {})
    throw error
  } finally {
    const summary = desktop.connected && port ? await display().catch(() => null) : null
    const turn = desktop.connected && port && (operation === "allow" || operation === "deny") ? await ask<Agent>("turn").catch(() => null) : null
    await info.attach("local-desktop", { contentType: "application/json", body: JSON.stringify({ failures, summary, turn }) })
    if (!page.isClosed()) await page.close()
    if (desktop.connected) desktop.send("close")
    const cleanup = setTimeout(() => desktop.kill(), 5000)
    const [code] = await exits
    clearTimeout(cleanup)
    expect(code).toBe(0)
  }
})
