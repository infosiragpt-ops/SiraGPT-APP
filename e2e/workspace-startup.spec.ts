import { expect, test, type Request } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { fixture } from "./helpers/workspace-app"

test.use({ locale: "es-PE", viewport: { width: 1440, height: 900 } })

test("overlaps local chat code with verification without showing private data", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  if (!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname)) throw Error("Local app only")
  const origin = new URL(baseURL).origin
  const started = Date.now()
  const pending = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const scripts = new Map<Request, { beforeAuth: boolean; bytes?: number; chat?: boolean }>()
  let released = false
  let lastChange = started
  let failures = 0
  let privateRequests = 0
  page.on("request", req => {
    const url = new URL(req.url())
    if (url.origin !== origin) return
    if (!released && /^\/api\/(?:chats|memory|projects|files|search|codex|agent-task|ai\/generate)(?:\/|$)/.test(url.pathname)) {
      privateRequests++
    }
    if (req.resourceType() !== "script" && !url.pathname.endsWith(".js")) return
    scripts.set(req, { beforeAuth: !released })
    lastChange = Date.now()
  })
  page.on("requestfailed", req => {
    if (scripts.has(req)) { scripts.get(req)!.bytes = 0; failures++ }
  })
  page.on("response", async response => {
    const script = scripts.get(response.request())
    if (!script) return
    try {
      if (!response.ok()) throw Error("script unavailable")
      const body = await response.body()
      // These two controls occur together only in chat-interface-enhanced.
      // Identify the actual served JS even when build hashes, the bundler or
      // next/dynamic's manifest entries differ between the two builds.
      script.chat = body.includes("workspace-open-reader") && body.includes("chat-scroll-to-bottom")
      script.bytes = body.length
    } catch {
      script.bytes = 0
      failures++
    } finally { lastChange = Date.now() }
  })
  const quiet = () => scripts.size > 0 && [...scripts.values()].every(s => s.bytes !== undefined) &&
    Date.now() - lastChange >= 500
  const measure = () => {
    const rows = [...scripts.values()]
    return {
      elapsedMs: Date.now() - started, requests: rows.length, completed: rows.filter(s => s.bytes !== undefined).length,
      jsBodyBytes: rows.reduce((n, s) => n + (s.bytes ?? 0), 0), chatScripts: rows.filter(s => s.chat).length,
    }
  }

  // The workspace fixture installs the fallback for all API requests before
  // navigation. Add the more specific route as soon as navigation starts,
  // before the application scripts can request the synthetic profile.
  const navigation = page.waitForRequest(req => req.isNavigationRequest() && new URL(req.url()).pathname === "/agentes")
  const ready = fixture(page, "PRO", "workspace-owner", [{ id: "workspace-chat", title: "Cuaderno ficticio 217" }])
  await navigation
  let profiles = 0
  await page.route("**/api/auth/me", async route => {
    profiles++
    pending.resolve()
    await release.promise
    await route.fallback()
  })
  let during
  let visible
  try {
    await Promise.race([pending.promise, ready.then(() => { throw Error("Profile gate did not run") })])
    // Bound the pause well below the app's auth timeout. A script still
    // downloading at release is attributed by its original request time.
    const settled = await expect.poll(quiet, { timeout: 3500, intervals: [100, 150, 250] })
      .toBe(true).then(() => true, () => false)
    visible = await page.evaluate(() => ({
      mounted: Boolean(document.querySelector('[data-testid="agents-home"],[data-testid="chat-composer-surface"]')),
      privateText: /Cuaderno ficticio 217|Marina López/.test(document.body.innerText),
    }))
    during = { ...measure(), settled }
  } finally {
    released = true
    release.resolve()
  }
  const { editor, errors, sent } = await ready
  await expect(editor).toBeEditable()
  await expect(page.getByTestId("agents-home")).toBeVisible()
  await expect.poll(quiet, { timeout: 25_000, intervals: [100, 150, 250] }).toBe(true)
  const initial = measure()
  const requestedBeforeAuth = [...scripts.values()].filter(s => s.chat && s.beforeAuth).length
  const metrics = { during, initial, requestedBeforeAuth, privateRequests, profiles, failures }
  console.log("WORKSPACE_STARTUP", JSON.stringify(metrics))
  await info.attach("startup.json", { contentType: "application/json", body: JSON.stringify(metrics, null, 2) })
  await page.screenshot({ path: info.outputPath("workspace-ready-1440.png"), animations: "disabled" })

  // Keep the previous build's baseline and screenshot even on regression.
  expect(failures).toBe(0)
  expect(profiles).toBe(1)
  expect(visible).toEqual({ mounted: false, privateText: false })
  expect(privateRequests).toBe(0)
  expect(sent("/chats")).toHaveLength(0)
  expect(sent("/ai/generate")).toHaveLength(0)
  expect(errors).toEqual([])
  expect(initial.chatScripts).toBe(1)
  expect(requestedBeforeAuth).toBe(1)
})

test("loads math only for a formula and keeps the answer visible while typesetting", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)
  if (!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname)) throw Error("Local app only")
  const origin = new URL(baseURL).origin
  const manifest: Record<string, { files: string[] }> = JSON.parse(
    await readFile(".next/react-loadable-manifest.json", "utf8"))
  // Use the import recorded by Next for this build, never a hash or minifier output.
  const paths = new Set(Object.entries(manifest)
    .filter(([name]) => name.endsWith(" -> rehype-katex"))
    .flatMap(([, entry]) => entry.files.filter(file => file.endsWith(".js")).map(file => "/_next/" + file)))
  expect(paths.size).toBeGreaterThan(0)
  const isMath = (url: URL) => url.origin === origin && paths.has(url.pathname)
  const requested: string[] = []
  page.on("request", req => {
    const url = new URL(req.url())
    if (isMath(url)) requested.push(url.pathname)
  })
  const { editor, errors, sent } = await fixture(page)
  const answers = ["El precio es $10. Texto corriente con **énfasis**.", "La fórmula de ejemplo es $x^2$. Fin de la respuesta."]
  let turns = 0
  await page.route(url => ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/api/ai/generate", route => {
    expect(route.request().method()).toBe("POST")
    const content = answers[turns++]
    expect(content).toBeDefined()
    return route.fulfill({ contentType: "text/event-stream", body:
      "data: " + JSON.stringify({ content }) + "\n\ndata: [DONE]\n\n" })
  })
  const prose = page.locator("[data-sgpt-rich-copy-root]")
  await editor.fill("Dame un ejemplo sencillo de un precio.")
  await editor.press("Enter")
  const ordinary = prose.filter({ hasText: "El precio es $10." })
  await expect(ordinary.locator("strong")).toHaveText("énfasis", { timeout: 30_000 })
  await expect(page.locator(".streaming-message")).toHaveCount(0)
  await expect(ordinary.locator(".katex")).toHaveCount(0)
  expect(requested).toEqual([])
  expect(turns).toBe(1)

  const gate = Promise.withResolvers<void>()
  await page.route(isMath, async route => { await gate.promise; await route.fallback() })
  const formula = prose.filter({ hasText: "La fórmula de ejemplo" })
  const article = page.locator("article[data-message-id]").filter({ has: formula })
  let messageId: string | null = null
  let paragraph
  try {
    await editor.fill("Ahora muestra el cuadrado de una variable.")
    await editor.press("Enter")
    await expect(formula).toContainText("Fin de la respuesta.", { timeout: 30_000 })
    await expect(page.locator(".streaming-message")).toHaveCount(0)
    await expect.poll(() => requested.length).toBeGreaterThan(0)
    await expect(formula).toContainText("x^2")
    await expect(formula.locator(".katex")).toHaveCount(0)
    await expect(ordinary).toBeVisible()
    messageId = await article.getAttribute("data-message-id")
    paragraph = await formula.locator("p").first().elementHandle()
    if (!messageId || !paragraph) throw Error("Missing formula message or text while the local math module is paused")
    await editor.fill("Borrador mientras se carga la fórmula")
    await page.screenshot({ path: info.outputPath("math-pending.png"), animations: "disabled" })
  } finally {
    gate.resolve()
  }
  await expect(formula.locator(".katex annotation")).toHaveText("x^2", { timeout: 30_000 })
  await expect(formula.locator(".katex-html")).toBeVisible()
  await expect(article).toHaveAttribute("data-message-id", messageId)
  expect(await paragraph.evaluate(node => node.isConnected && node.querySelector(".katex") !== null)).toBe(true)
  await expect(ordinary.locator("strong")).toHaveText("énfasis")
  await expect(editor).toHaveValue("Borrador mientras se carga la fórmula")
  expect(new Set(requested).size).toBe(requested.length)
  expect(turns).toBe(2)
  expect(sent("/agent/task")).toHaveLength(0)
  expect(errors).toEqual([])
  await page.screenshot({ path: info.outputPath("math-ready.png"), animations: "disabled" })
})
