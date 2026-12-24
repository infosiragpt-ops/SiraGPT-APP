import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import { mkdir } from "node:fs/promises"

/**
 * Integrated navigator beside the computer. APIs are stubbed.
 * LOCAL frontend evidence only; remote pixels/CDP are verified separately in
 * e2e/browser-live-desktop.cjs. No real credentials or production calls.
 */

test.describe.configure({ timeout: 120_000 })
test.use({ locale: "es-PE" })

const user = {
  id: "browser-user",
  name: "Usuario de prueba",
  email: "browser@example.test",
  plan: "PRO",
  isAdmin: false,
  isSuperAdmin: false,
  apiUsage: 0,
  monthlyLimit: 100_000,
  createdAt: "2026-08-26T00:00:00.000Z",
  updatedAt: "2026-08-26T00:00:00.000Z",
}

const chat = {
  userId: user.id,
  id: "browser-chat",
  title: "Navegador QA",
  model: "deepseek-v4-flash",
  createdAt: "2026-08-26T00:00:00.000Z",
  updatedAt: "2026-08-26T00:00:00.000Z",
  messages: [] as unknown[],
}

async function fulfillJson(route: Route, payload: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  })
}

const sessionId = "sess-browser-fixture"
const siteA = "https://example.com/a"
const siteB = "https://example.com/b"
const siteC = "https://example.com/c"
type TabFixture = { id: string; history: string[]; index: number }
type BrowserAction = { type: string; tabId?: string; width?: number; height?: number }
function titleFor(url: string): string {
  if (url === "about:blank") return "Nueva pestaña"
  if (url === "https://www.google.com/") return "Google"
  if (url === "https://www.google.com/search?q=google") return "google - Buscar con Google"
  if (url === siteA) return "Página A"
  if (url === siteB) return "Página B"
  if (url === siteC) return "Página C"
  return "Inicio QA"
}

async function mockApi(page: Page, { home = false, initialUrl = "https://www.google.com/" }: { home?: boolean; initialUrl?: string } = {}) {
  const conversationId = home ? null : chat.id
  const ownsConversation = (value: unknown) => home ? value == null || value === "" : value === chat.id
  const tabs: TabFixture[] = [{ id: "fixture-tab-1", history: [home ? "about:blank" : initialUrl], index: 0 }]
  let nextId = 2
  let activeTabId = tabs[0].id
  let presentation: "embedded" | "desktop" = "desktop"
  let viewport = { width: 1920, height: 1080 }
  let chatPosts = 0
  let failNextNavigate = false
  let navigationGate: Promise<void> | null = null
  let release: (() => void) | null = null
  let activityReads = 0
  let sessionPosts = 0
  const navigated: string[] = []
  const actions: BrowserAction[] = []
  let lostReceipt: { type: string; gate?: Promise<void> } | undefined
  const interrupted: string[] = []
  const unexpected: string[] = []
  const pageErrors: string[] = []
  page.on("pageerror", (error) => pageErrors.push(error.name + ": " + error.message))
  const active = () => tabs.find((tab) => tab.id === activeTabId)!
  const currentUrl = (tab = active()) => tab.history[tab.index]
  const createTab = () => {
    const tab = { id: `fixture-tab-${nextId++}`, history: ["about:blank"], index: 0 }
    tabs.push(tab)
    activeTabId = tab.id
  }
  const state = () => ({
    tabs: tabs.map((tab) => ({ id: tab.id, title: titleFor(currentUrl(tab)), url: currentUrl(tab) })),
    activeTabId, canGoBack: active().index > 0,
    canGoForward: active().index < active().history.length - 1,
    presentation, viewport: { ...viewport },
  })
  const envelope = () => ({
    ok: true, browser: state(), sessionId, conversationId, userId: user.id,
    conversationBound: !home, sessionKey: home ? "browser-user" : "browser-user_c_browser-chat",
  })
  const reject = async (route: Route, description: string) => {
    unexpected.push(description)
    return fulfillJson(route, { ok: false, error: "unexpected_frontend_fixture_request" }, 501)
  }
  await page.addInitScript(({ home }) => {
    localStorage.setItem("auth-token", "local-browser-fixture-not-a-credential")
    if (!home) localStorage.setItem("currentChatId", "browser-chat")
    localStorage.setItem("siragpt.locale", "es")
    document.cookie = "NEXT_LOCALE=es; path=/; samesite=lax"
  }, { home })
  const handleApiRoute = async (route: Route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api(?=\/|$)/, "")
    const method = request.method()
    if (path === "/auth/me") return fulfillJson(route, { user })
    if (path === "/health" && method === "HEAD") return route.fulfill({ status: 204 })
    if (path === "/health") return fulfillJson(route, { status: "healthy" })
    if (path === "/ai/models") return fulfillJson(route, { models: [{
      id: "m1", name: "Sira Rápido", displayName: "Sira Rápido", provider: "DeepSeek", type: "TEXT", isActive: true,
    }] })
    if (path === "/payments/subscription") return fulfillJson(route, { plan: "PRO", status: "active", subscription: null, apiUsage: 0, monthlyLimit: 100_000 })
    if (path === "/chats" && method === "POST") {
      chatPosts++
      if (home) return reject(route, "opening the home browser must not create a chat")
      return fulfillJson(route, { chat }, 201)
    }
    if (path === "/chats" && method === "GET") return fulfillJson(route, { chats: home ? [] : [chat], pagination: { page: 1, limit: 20, total: home ? 0 : 1, pages: home ? 0 : 1 } })
    if (path === `/chats/${chat.id}`) return fulfillJson(route, { chat })
    if (path === "/desktop/status") return fulfillJson(route, { enabled: true, poolWarm: 1 })
    if (path === "/desktop/sessions") return fulfillJson(route, { error: "prefer_agent_computer" }, 503)
    if (path === "/agent-computer/sessions" && method === "POST") {
      const body = request.postDataJSON() as { conversationId?: string } | null
      if (!ownsConversation(body?.conversationId || url.searchParams.get("conversationId"))) return reject(route, "session owner mismatch")
      sessionPosts++
      return fulfillJson(route, { ...envelope(), userId: user.id,
        embedUrl: "/sessions/sess-browser-fixture/novnc/vnc.html?autoconnect=1",
      }, 201)
    }
    if (path === `/agent-computer/sessions/${sessionId}` && method === "GET") return fulfillJson(route, envelope())
    if (path === "/agent-computer/activity" && method === "GET") {
      if (!ownsConversation(url.searchParams.get("conversationId"))) return reject(route, "activity owner mismatch")
      if (url.searchParams.get("browser") === "1") {
        if (url.searchParams.get("sessionId") !== sessionId) return reject(route, "browser activity requires owned session")
        activityReads++
        return fulfillJson(route, envelope())
      }
      return fulfillJson(route, { activity: null, url: currentUrl(), title: titleFor(currentUrl()) })
    }
    if (path === "/agent-computer/navigate" && method === "POST") {
      const body = request.postDataJSON() as { url?: string; conversationId?: string; tabId?: string; sessionId?: string }
      if (body.sessionId !== sessionId) return reject(route, "navigation must reuse the owned session")
      if (!ownsConversation(body.conversationId)) return reject(route, "navigate owner mismatch")
      const tab = body.tabId ? tabs.find((item) => item.id === body.tabId) : active()
      if (!tab || !body.url || !/^https?:\/\//.test(body.url)) return reject(route, "invalid navigation target")
      navigated.push(body.url)
      if (navigationGate) await navigationGate
      if (failNextNavigate) {
        failNextNavigate = false
        return route.fulfill({ status: 502, contentType: "text/html", body: "<!doctype html><title>Local fixture failure</title><p>Upstream unavailable</p>" })
      }
      if (currentUrl(tab) !== body.url) {
        tab.history.splice(tab.index + 1)
        tab.history.push(body.url)
        tab.index++
      }
      activeTabId = tab.id
      return fulfillJson(route, { ...envelope(), url: currentUrl() })
    }
    if (path === "/agent-computer/action" && method === "POST") {
      const body = request.postDataJSON() as { sessionId?: string; conversationId?: string; focus?: string; action?: BrowserAction }
      if (!ownsConversation(body.conversationId)) return reject(route, "action owner mismatch")
      if (!body.action && ["browser", "chrome", "desktop", "terminal", "files"].includes(body.focus || "")) return fulfillJson(route, { ok: true })
      if (body.sessionId !== sessionId || !body.action) return reject(route, "browser action requires owned session")
      const action = body.action
      const selected = action.tabId ? tabs.find((tab) => tab.id === action.tabId) : active()
      actions.push(action)
      switch (action.type) {
        case "browser_tab_create": createTab(); break
        case "browser_tab_select":
          if (!selected || !action.tabId) return reject(route, "select unknown tab")
          activeTabId = selected.id
          break
        case "browser_tab_close": {
          if (!selected || !action.tabId) return reject(route, "close unknown tab")
          const index = tabs.indexOf(selected)
          // Production keeps a real blank replacement before closing the last
          // target: frontend empty state never means losing Chrome/CDP.
          if (tabs.length === 1) createTab()
          tabs.splice(index, 1)
          if (activeTabId === selected.id) activeTabId = tabs[Math.min(index, tabs.length - 1)].id
          break
        }
        case "browser_back": if (active().index > 0) active().index--; break
        case "browser_forward": if (active().index < active().history.length - 1) active().index++; break
        case "browser_reload": break
        case "browser_present": presentation = "embedded"; break
        case "browser_restore": presentation = "desktop"; break
        case "browser_resize":
          if (!Number.isInteger(action.width) || !Number.isInteger(action.height)
            || action.width! < 32 || action.width! > 1920 || action.height! < 32 || action.height! > 1080) {
            return reject(route, "resize requires bounded integer CSS dimensions")
          }
          viewport = { width: action.width!, height: action.height! }
          break
        default: return reject(route, `unknown browser action: ${action.type}`)
      }
      // Drop the reply only after the fixture committed the tab/history effect.
      if (lostReceipt && lostReceipt.type === action.type) {
        const { gate } = lostReceipt
        lostReceipt = undefined
        interrupted.push(action.type)
        if (gate) await gate
        return route.abort("connectionreset")
      }
      return fulfillJson(route, envelope())
    }
    if (path === "/agent-computer/login-handoff") return fulfillJson(route, { active: false, conversationId })
    if (path.startsWith("/agent-computer/")) return reject(route, `unsupported browser endpoint: ${method} ${path}`)
    // Unrelated application shell APIs are outside this browser fixture.
    return fulfillJson(route, {})
  }
  await page.route("**/api/**", handleApiRoute)
  await page.route("http://localhost:5000/**", handleApiRoute)
  const fixture = {
    navigated, actions, unexpected, pageErrors, state,
    interrupted,
    dropReceipt: (type: string, gate?: Promise<void>) => { lostReceipt = { type, gate } },
    getActivityReads: () => activityReads,
    getSessionPosts: () => sessionPosts,
    getChatPosts: () => chatPosts,
    failNavigation: () => { failNextNavigate = true },
    holdNavigation: () => { navigationGate = new Promise<void>((resolve) => { release = resolve }) },
    releaseNavigation: () => { release?.(); release = null; navigationGate = null },
  }
  fixtures.set(page, fixture)
  return fixture
}

type BrowserFixture = Awaited<ReturnType<typeof mockApi>>
const fixtures = new WeakMap<Page, BrowserFixture>()
const address = (page: Page) => page.getByRole("textbox", { name: "Dirección del navegador", exact: true })
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
async function screenshot(page: Page, name: string) {
  if (process.env.CI) return
  await mkdir("output", { recursive: true })
  await page.screenshot({ path: `output/local-browser-${name}.png`, fullPage: false })
}
async function openPanel(page: Page, viewport = { width: 1280, height: 800 }, { home = false }: { home?: boolean } = {}) {
  await page.setViewportSize(viewport)
  await page.goto(home ? "/agentes?browser=1" : "/agentes?id=browser-chat&browser=1", { waitUntil: "domcontentloaded", timeout: 120_000 })
  await expect(page.getByTestId("chat-agent-computer-panel")).toBeVisible({ timeout: 60_000 })
  await expect(address(page)).toHaveCount(1)
  await expect(page.getByRole("tablist", { name: "Pestañas del navegador", exact: true })).toHaveCount(1)
  await expect.poll(() => fixtures.get(page)!.getActivityReads()).toBeGreaterThan(0)
  await expect(page.getByRole("tab", { selected: true })).toHaveCount(1)
}
async function navigate(page: Page, url: string) {
  await address(page).fill(url)
  await address(page).press("Enter")
  await expect.poll(() => fixtures.get(page)!.state().tabs.find((tab) => tab.id === fixtures.get(page)!.state().activeTabId)?.url).toBe(url)
  await expect(address(page)).toHaveValue(url)
  await expect(page.getByRole("tab", { selected: true })).toContainText(titleFor(url))
}
async function assertInsideViewport(page: Page, control: Locator) {
  await expect(control).toBeVisible()
  const box = await control.boundingBox()
  const viewport = page.viewportSize()!
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.y).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1)
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1)
}
async function assertViewportMatchesHost(page: Page, fixture: BrowserFixture) {
  const box = await page.getByTestId("browser-viewport").boundingBox()
  expect(box).not.toBeNull()
  const scale = Math.min(1, 1920 / box!.width, 1080 / box!.height)
  const expected = { width: Math.max(32, Math.floor(box!.width * scale)), height: Math.max(32, Math.floor(box!.height * scale)) }
  await expect.poll(() => fixture.state().viewport).toEqual(expected)
  expect(fixture.actions.filter((action) => action.type === "browser_resize").at(-1)).toMatchObject(expected)
}

type SafeUiPhase =
  | "home_open" | "home_empty" | "home_create_tab" | "home_focus" | "home_focus_style"
  | "home_focus_dark_border" | "home_focus_light_border" | "home_focus_outline"
  | "home_focus_inactive" | "home_focus_token_missing" | "home_focus_rule_missing" | "home_focus_rule_unreadable"
  | "home_focus_color_unparsed" | "home_focus_neutral" | "home_focus_color_notblue" | "home_focus_border_zero"
  | "keyboard_tab_focus" | "keyboard_tab_focus_lost" | "keyboard_tab_indicator_missing"
  | "keyboard_close_focus" | "keyboard_close_focus_lost" | "keyboard_close_indicator_missing" | "keyboard_focus_style"
  | "home_navigate" | "home_viewport" | "home_no_chat" | "home_same_session"
  | "home_url_owner" | "home_storage_owner" | "fixture_requests" | "frontend_exceptions"

function safeUiPhase(phase: SafeUiPhase) {
  const annotations = test.info().annotations
  for (let index = annotations.length - 1; index >= 0; index -= 1) {
    if (annotations[index].type === "sira_safe_ui_phase") annotations.splice(index, 1)
  }
  annotations.push({ type: "sira_safe_ui_phase", description: phase })
}

async function assertFocusedAddressStyle(page: Page) {
  safeUiPhase("home_focus_style")
  await expect.poll(async () => {
    const state = await address(page).evaluate((element) => {
      const style = getComputedStyle(element)
      const channels = style.borderTopColor.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/)
      let focusRule = false
      let rulesReadable = true
      // Inspect only whether the owned focus declaration exists. CSS text and
      // custom-property values never leave this browser evaluation.
      const inspectRules = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule
            && rule.selectorText.split(",").some((selector) => selector.trim() === "input.sira-browser-address:focus")
            && rule.style.getPropertyValue("border-color")) focusRule = true
          if ("cssRules" in rule) inspectRules((rule as CSSGroupingRule).cssRules)
        }
      }
      for (const sheet of Array.from(document.styleSheets)) {
        try { inspectRules(sheet.cssRules) } catch { rulesReadable = false }
      }
      return {
        blueBorder: !!channels && Number(channels[1]) < 60 && Number(channels[2]) > 100
          && Number(channels[3]) > 150 && parseFloat(style.borderTopWidth) > 0,
        noOutline: style.outlineStyle === "none",
        active: document.activeElement === element,
        tokenPresent: style.getPropertyValue("--celeste").trim().length > 0,
        focusRule,
        rulesReadable,
        colorParsed: !!channels,
        neutralColor: !!channels && channels[1] === channels[2] && channels[2] === channels[3],
        positiveBorder: parseFloat(style.borderTopWidth) > 0,
      }
    })
    safeUiPhase(!state.blueBorder
      ? (!state.active ? "home_focus_inactive"
        : !state.tokenPresent ? "home_focus_token_missing"
        : !state.focusRule ? (state.rulesReadable ? "home_focus_rule_missing" : "home_focus_rule_unreadable")
        : !state.colorParsed ? "home_focus_color_unparsed"
        : !state.positiveBorder ? "home_focus_border_zero"
        : state.neutralColor ? "home_focus_neutral" : "home_focus_color_notblue")
      : (!state.noOutline ? "home_focus_outline" : "home_focus_style"))
    return { blueBorder: state.blueBorder, outline: state.noOutline ? "none" : "present" }
  }, { message: "The focused omnibox must render a blue border without the browser's second outline" }).toEqual({ blueBorder: true, outline: "none" })
}

async function assertKeyboardFocusIndicator(control: Locator, kind: "tab" | "close") {
  await expect.poll(async () => {
    const state = await control.evaluate((element) => ({
      active: document.activeElement === element,
      hasIndicator: getComputedStyle(element).boxShadow !== "none",
    }))
    safeUiPhase(!state.active
      ? (kind === "tab" ? "keyboard_tab_focus_lost" : "keyboard_close_focus_lost")
      : !state.hasIndicator
        ? (kind === "tab" ? "keyboard_tab_indicator_missing" : "keyboard_close_indicator_missing")
        : "keyboard_focus_style")
    return state.hasIndicator
  }).toBe(true)
}

test.beforeEach(() => {
  test.info().annotations.push({ type: "evidence", description: "LOCAL rendered frontend, API fixture; remote Chrome/X11 is a separate real gate" })
})
test.afterEach(async ({ page }) => {
  const fixture = fixtures.get(page)
  fixture?.releaseNavigation()
  if (fixture?.unexpected.length) safeUiPhase("fixture_requests")
  expect(fixture?.unexpected || [], "Unsupported browser requests must fail the fixture").toEqual([])
  if (fixture?.pageErrors.length) safeUiPhase("frontend_exceptions")
  expect(fixture?.pageErrors || [], "No frontend runtime exception").toEqual([])
})

for (const width of [1520, 390]) {
  test(`citation browser returns to sources without replacing a tab or replaying a request at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 930 })
    const state = await mockApi(page, { initialUrl: siteB })
    const webSources = [siteA, siteB, siteC].map((url, i) => ({ title: "Atlas regional " + (i + 1), url, contextIncluded: i < 2 }))
    const thread = { ...chat, messages: [
      { id: "question", chatId: chat.id, role: "USER", content: "Consulta el atlas", createdAt: chat.createdAt },
      { id: "answer", chatId: chat.id, role: "ASSISTANT", content: "Dos registros [1] [2].", createdAt: chat.createdAt,
        metadata: JSON.stringify({ webSources, webSearchMeta: { query: "Atlas" } }) },
    ] }
    await page.route(/\/chats(?:\/browser-chat)?(?:\?.*)?$/, route => {
      if (route.request().method() !== "GET") return route.fallback()
      return fulfillJson(route, new URL(route.request().url()).pathname.endsWith("/chats")
        ? { chats: [thread], pagination: { page: 1, limit: 20, total: 1, pages: 1 } } : { chat: thread })
    })
    const posts: string[] = []
    const checks: string[] = [], used: string[] = []
    await page.route(/\/agent-computer\/sessions\/sess-browser-fixture(?:\?.*)?$/, async route => {
      const request = route.request()
      expect(request.method()).toBe("GET")
      expect(new URL(request.url()).searchParams.get("conversationId")).toBe(chat.id)
      checks.push(chat.id)
      await route.fallback()
    })
    await page.route("**/api/agent-computer/browser-source?*", route => {
      const request = route.request()
      const tab = state.state().tabs.find(row => row.id === state.state().activeTabId)!
      expect(request.method()).toBe("GET")
      expect(Object.fromEntries(new URL(request.url()).searchParams)).toEqual({ conversationId: chat.id, sessionId, tabId: tab.id })
      used.push(tab.url)
      return fulfillJson(route, { ok: true, sessionId, conversationId: chat.id, userId: user.id, tabId: tab.id, url: tab.url })
    })
    page.on("request", request => {
      if (request.method() === "POST") posts.push(new URL(request.url()).pathname)
    })
    await page.route("**/api/search/reader", route => {
      const { kind, value } = route.request().postDataJSON()
      expect([kind, value]).toEqual(["page", siteC])
      return fulfillJson(route, { kind, url: value, title: titleFor(value), domain: "example.com", text: "Cifra seleccionada 42.", truncated: false })
    })
    await page.goto("/agentes?id=" + chat.id, { waitUntil: "domcontentloaded" })
    const chip = button(page, "Ver 3 fuentes")
    const composer = page.getByTestId("chat-composer-surface").locator("textarea")
    const panel = page.locator("[data-sources-panel]")
    const reader = page.getByTestId("workspace-reader")
    const open = page.getByTestId("workspace-open-reader")
    const visit = button(page, "Abrir fuente 1 en el navegador")
    const back = button(page, "Volver a Fuentes")
    await expect(chip).toBeVisible({ timeout: 90_000 })
    await composer.fill("Mi borrador anterior")
    if (width >= 768) {
      await expect(page.getByTestId("chat-computer-button")).toBeVisible()
      await expect(page.getByTestId("chat-browser-button")).toBeVisible()
      await expect(page.locator('[data-testid="chat-computer-button"] + [data-testid="chat-browser-button"]')).toHaveCount(1)
      await open.click()
      const box = reader.getByRole("textbox")
      await box.fill(siteC)
      await box.press("Enter")
      await expect(reader.getByText("Cifra seleccionada 42.")).toBeVisible()
      await reader.getByTestId("reader-pin").click()
      await expect(reader.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")
    }
    await chip.click()
    await expect(reader).toHaveCount(0)
    const link = panel.getByRole("link").filter({ hasText: "Atlas regional 1" })
    await expect(link).toHaveAttribute("href", siteA)
    await expect(link).toHaveAttribute("target", "_blank")
    await visit.scrollIntoViewIfNeeded()
    await assertInsideViewport(page, visit)
    await visit.press("Enter")
    await expect(panel).toBeHidden()
    await expect(address(page)).toHaveValue(siteA, { timeout: 30_000 })
    await expect(page.getByRole("tab")).toHaveCount(2)
    expect(state.state().tabs.map(tab => tab.url)).toEqual([siteB, siteA])
    await assertInsideViewport(page, back)
    await expect(back).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(visit).toBeFocused()
    await expect(link).toBeVisible()
    const before = checks.length
    expect(before).toBeGreaterThan(0)
    await visit.press("Enter")
    await expect(address(page)).toHaveValue(siteA, { timeout: 30_000 })
    await expect(page.getByRole("tab")).toHaveCount(2)
    expect(checks.length).toBeGreaterThan(before)
    if (width >= 768) {
      await chip.press("Enter")
      await expect(address(page)).toHaveCount(0)
    } else {
      await back.press("Enter")
      await expect(visit).toBeFocused()
    }
    await expect(link).toBeVisible()
    await expect(composer).toHaveValue("Mi borrador anterior")
    expect(used).toEqual([])
    if (width >= 768) {
      await panel.getByRole("button", { name: "Cerrar", exact: true }).click()
      await open.click()
      await expect(reader.getByText("Cifra seleccionada 42.")).toBeVisible()
      await expect(reader.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")
    } else {
      await visit.press("Enter")
      await expect(address(page)).toHaveValue(siteA, { timeout: 30_000 })
      await (await sourceMenu(page, "Usar en el chat")).click()
      await expect(panel).toHaveCount(0)
      await expect(composer).toBeVisible()
      await expect(composer).toHaveValue("Mi borrador anterior\nFuente " + siteA)
      expect(used).toEqual([siteA])
    }
    expect(posts.filter(path => path.endsWith("/search/reader"))).toHaveLength(width >= 768 ? 1 : 0)
    expect(posts.filter(path => /\/(?:workspace|generate|task|messages|memory|chats)$/.test(path))).toEqual([])
    expect(state.navigated).toEqual([siteA])
    expect(state.actions.filter(action => action.type === "browser_tab_create")).toHaveLength(1)
    expect(state.getSessionPosts()).toBe(1)
    expect(state.getChatPosts()).toBe(0)
  })
}

test("interactive browser checks lost receipts for tabs and history with GET only", async ({ page }, info) => {
  const fixture = await mockApi(page, { initialUrl: siteA })
  await openPanel(page)
  await navigate(page, siteB)
  await navigate(page, siteC)
  const expected: string[] = []
  const mutations = () => fixture.actions.map(action => action.type).filter(type => type !== "browser_resize")
  for (const [control, type, url, count] of [
    ["Atrás", "browser_back", siteB, 1],
    ["Adelante", "browser_forward", siteC, 1],
    ["Recargar página", "browser_reload", siteC, 1],
    ["Nueva pestaña", "browser_tab_create", "about:blank", 2],
    ["Cerrar pestaña Nueva pestaña", "browser_tab_close", siteC, 1],
  ] as const) {
    fixture.dropReceipt(type)
    expected.push(type)
    await button(page, control).click()
    await expect(page.getByTestId("browser-error")).toContainText("No pude confirmar la acción")
    await expect(button(page, "Reintentar")).toHaveCount(0)
    expect(fixture.interrupted).toEqual(expected)
    expect(fixture.state().tabs).toHaveLength(count)
    const check = button(page, "Comprobar estado")
    await expect(check).toBeEnabled()
    if (type === "browser_tab_close") await page.screenshot({ path: info.outputPath("interactive-check.png") })
    const before = fixture.getActivityReads()
    await check.click()
    await expect(page.getByTestId("browser-error")).toHaveCount(0)
    // Polling can run too. Both kinds of reads require the original session.
    expect(fixture.getActivityReads()).toBeGreaterThan(before)
    await expect(page.getByRole("tab")).toHaveCount(count)
    await expect(page.getByRole("tab", { selected: true })).toContainText(titleFor(url))
    await expect(address(page)).toHaveValue(url === "about:blank" ? "" : url)
    expect(mutations()).toEqual(["browser_present", ...expected])
    expect(fixture.navigated).toEqual([siteB, siteC])
    expect(fixture.getSessionPosts()).toBe(1)
    expect(fixture.getChatPosts()).toBe(0)
  }
})

test("interactive browser checks existing tabs when closed before the creation receipt", async ({ page }) => {
  const fixture = await mockApi(page, { initialUrl: siteA })
  await openPanel(page)
  const gate = Promise.withResolvers<void>()
  fixture.dropReceipt("browser_tab_create", gate.promise)
  try {
    await button(page, "Nueva pestaña").click()
    await expect.poll(() => fixture.interrupted).toEqual(["browser_tab_create"])
    expect(fixture.state().tabs).toHaveLength(2)
    await button(page, "Cerrar navegador").click()
    await expect(page.getByTestId("chat-agent-computer-panel")).toHaveCount(0)
  } finally { gate.resolve() }
  const commands = () => fixture.actions.map(action => action.type).filter(type => type !== "browser_resize")
  await expect.poll(commands).toEqual(["browser_present", "browser_tab_create", "browser_restore"])
  await page.getByTestId("chat-browser-button").click()
  await expect(page.getByRole("tab")).toHaveCount(2)
  await expect(page.getByRole("tab", { name: "Página A", exact: true })).toBeVisible()
  await expect(page.getByRole("tab", { selected: true })).toContainText("Nueva pestaña")
  await expect(page.getByTestId("browser-error")).toHaveCount(0)
  expect(commands()).toEqual(["browser_present", "browser_tab_create", "browser_restore", "browser_present"])
  expect(fixture.navigated).toEqual([])
  expect(fixture.getChatPosts()).toBe(0)
})

test("browser navigation controls are accessible and unique", async ({ page }) => {
  const fixture = await mockApi(page)
  await openPanel(page)
  expect(fixture.navigated, "Opening preserves the existing page without a forced navigation").toEqual([])
  for (const name of ["Atrás", "Adelante", "Recargar página", "Nueva pestaña", "Cerrar navegador"]) {
    await expect(button(page, name)).toHaveCount(1)
    await expect(button(page, name)).toBeVisible()
  }
  await expect(page.getByTestId("integrated-browser-bar")).toHaveCount(1)
  await navigate(page, siteA)
  const navigations = [...fixture.navigated]
  await button(page, "Cerrar navegador").click()
  await expect(page.getByTestId("chat-agent-computer-panel")).toHaveCount(0)
  await page.getByTestId("chat-browser-button").click()
  await expect(address(page)).toHaveCount(1)
  await expect(address(page)).toHaveValue(siteA)
  await expect(page.getByRole("tab", { selected: true })).toContainText("Página A")
  expect(fixture.navigated, "Reopening preserves the current target without replaying navigation").toEqual(navigations)
  await screenshot(page, "desktop")
})
test("tabs create, select and close without losing the session; last tab becomes a real blank target", async ({ page }) => {
  const fixture = await mockApi(page)
  await openPanel(page)
  await navigate(page, siteA)
  await button(page, "Nueva pestaña").click()
  await expect(page.getByRole("tab")).toHaveCount(2)
  await expect(page.getByTestId("browser-empty-state")).toBeVisible()
  await navigate(page, siteB)
  await page.getByRole("tab", { name: "Página A", exact: true }).click()
  await expect(address(page)).toHaveValue(siteA)
  await button(page, "Cerrar pestaña Página B").click()
  await expect(page.getByRole("tab")).toHaveCount(1)
  await expect(address(page)).toHaveValue(siteA)
  const sessionCount = fixture.getSessionPosts()
  await button(page, "Cerrar pestaña Página A").click()
  await expect(page.getByRole("tab")).toHaveCount(1)
  await expect(page.getByRole("tab", { selected: true })).toContainText("Nueva pestaña")
  await expect(page.getByTestId("browser-empty-state")).toContainText("Navega con SiraGPT")
  expect(fixture.state().tabs[0].url).toBe("about:blank")
  expect(fixture.getSessionPosts()).toBe(sessionCount)
  await screenshot(page, "empty-desktop")
  await button(page, "Maximizar navegador").click()
  await expect(button(page, "Restaurar navegador")).toBeVisible()
  const expanded = await page.getByTestId("chat-agent-computer-panel").boundingBox()
  expect(expanded!.width).toBeGreaterThan(1000)
  await screenshot(page, "empty-maximized")
  await button(page, "Restaurar navegador").click()
  await expect(button(page, "Maximizar navegador")).toBeVisible()
  expect(fixture.getSessionPosts()).toBe(sessionCount)
})
test("reloading the chat restores both tabs only after the session check and never replays navigation", async ({ page }) => {
  const fixture = await mockApi(page, { initialUrl: siteA })
  await openPanel(page)
  await button(page, "Nueva pestaña").click()
  await expect(page.getByRole("tab", { selected: true })).toContainText("Nueva pestaña")
  await navigate(page, siteB)
  const visits = [...fixture.navigated]
  const before = fixture.getSessionPosts()
  const presentations = () => fixture.actions.filter(action => action.type === "browser_present").length
  const shown = presentations()
  const acquisition = Promise.withResolvers<void>()
  const validation = Promise.withResolvers<void>()
  const issued: (string | null)[] = []
  const confirmations: (string | null)[] = []
  const timings: Record<string, number> = {}
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  await page.route(/\/agent-computer\/sessions(?:\/sess-browser-fixture)?(?:\?.*)?$/, async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === "POST" && url.pathname.endsWith("/sessions")) {
      timings.post = elapsed()
      issued.push(url.searchParams.get("conversationId"))
      await acquisition.promise
    } else if (request.method() === "GET" && url.pathname.endsWith("/" + sessionId)) {
      timings.get = elapsed()
      confirmations.push(url.searchParams.get("conversationId"))
      await validation.promise
    }
    await route.fallback()
  })
  async function expectUnconfirmed() {
    expect(presentations()).toBe(shown)
    await expect(page.getByRole("tab", { name: /Página [AB]/ })).toHaveCount(0)
    await expect(page.getByTestId("desktop-screen")).toHaveCount(0)
  }
  try {
    const auto = new URL(page.url()).searchParams.get("browser") === "1"
    await page.reload({ waitUntil: "domcontentloaded" })
    timings.dom = elapsed()
    if (!auto) {
      await expect(page.getByText(chat.title, { exact: true }).first()).toBeVisible()
      await page.getByTestId("chat-browser-button").click()
    }
    // Hydration is separate from the session check, as on first open. Hold
    // acquisition so the GET deadline cannot start before the UI is ready.
    await expect(page.getByTestId("chat-agent-computer-panel")).toBeVisible({ timeout: 60_000 })
    timings.panel = elapsed()
    await expect.poll(() => issued).toEqual([chat.id])
    expect(confirmations).toEqual([])
    await expectUnconfirmed()
    timings.postReleased = elapsed()
    acquisition.resolve()
    await expect.poll(() => confirmations).toEqual([chat.id])
    await expectUnconfirmed()
  } finally {
    acquisition.resolve()
    validation.resolve()
    timings.getReleased = elapsed()
    await test.info().attach("reload-session-ms", { contentType: "application/json", body: JSON.stringify(timings) })
  }
  await expect(page.getByRole("tab")).toHaveCount(2)
  await expect(page.getByRole("tab", { selected: true })).toContainText("Página B")
  await expect(address(page)).toHaveValue(siteB)
  await page.getByRole("tab", { name: "Página A", exact: true }).click()
  await expect(address(page)).toHaveValue(siteA)
  expect(visitCounts()).toEqual({ sessions: 1, checks: 1, presentations: 1, createdTabs: 1 })
  expect(fixture.navigated).toEqual(visits)
  function visitCounts() {
    return {
      sessions: fixture.getSessionPosts() - before, checks: confirmations.length,
      presentations: presentations() - shown,
      createdTabs: fixture.actions.filter(action => action.type === "browser_tab_create").length,
    }
  }
})

test("back, forward and reload follow confirmed tab history", async ({ page }) => {
  const fixture = await mockApi(page)
  await openPanel(page)
  await navigate(page, siteA)
  await navigate(page, siteB)
  await expect(button(page, "Adelante")).toBeDisabled()
  await button(page, "Atrás").click()
  await expect(address(page)).toHaveValue(siteA)
  await expect(page.getByRole("tab", { selected: true })).toContainText("Página A")
  await button(page, "Adelante").click()
  await expect(address(page)).toHaveValue(siteB)
  const target = fixture.state().activeTabId
  await button(page, "Recargar página").click()
  await expect.poll(() => fixture.actions.filter((action) => action.type === "browser_reload").length).toBe(1)
  expect(fixture.state().activeTabId).toBe(target)
  await expect(address(page)).toHaveValue(siteB)
  await expect(button(page, "Adelante")).toBeDisabled()
})
test("focused URL draft survives activity polling and navigates only on Enter", async ({ page }) => {
  const fixture = await mockApi(page)
  await openPanel(page)
  await navigate(page, siteA)
  const before = fixture.navigated.length
  const reads = fixture.getActivityReads()
  await address(page).fill(siteC)
  await expect(address(page)).toBeFocused()
  await expect.poll(() => fixture.getActivityReads(), { timeout: 15_000 }).toBeGreaterThan(reads)
  await expect(address(page)).toHaveValue(siteC)
  expect(fixture.navigated.length).toBe(before)
  await address(page).press("Enter")
  await expect(page.getByRole("tab", { selected: true })).toContainText("Página C")
})
test("a typed address survives closing the background tab and stays local until confirmed", async ({ page }, info) => {
  const fixture = await mockApi(page)
  await openPanel(page)
  await navigate(page, siteA)
  await button(page, "Nueva pestaña").click()
  await expect(page.getByRole("tab")).toHaveCount(2)
  await navigate(page, siteB)
  const previous = fixture.navigated.slice()
  const draft = siteC + "?revision=3"
  await address(page).fill(draft)
  await button(page, "Cerrar pestaña Página A").click()
  await expect(page.getByRole("tab")).toHaveCount(1)
  await expect(page.getByRole("tab", { selected: true })).toContainText("Página B")
  await expect(address(page)).toHaveValue(draft)
  expect(fixture.state().tabs[0].url).toBe(siteB)
  await page.screenshot({ path: info.outputPath("interactive-address-draft.png"), animations: "disabled" })
  await address(page).press("Escape")
  await expect(address(page)).toHaveValue(siteB)
  expect(fixture.navigated).toEqual(previous)

  // A different active tab must never inherit that draft.
  await address(page).fill(draft)
  await button(page, "Nueva pestaña").click()
  await expect(page.getByRole("tab")).toHaveCount(2)
  await expect(page.getByTestId("browser-empty-state")).toBeVisible()
  await expect(address(page)).toHaveValue("")
  await page.getByRole("tab", { name: "Página B", exact: true }).click()
  await expect(address(page)).toHaveValue(siteB)
  expect(fixture.navigated).toEqual(previous)
})

test("a delayed navigation and HTML 502 never claim a new page or strand controls", async ({ page }) => {
  const fixture = await mockApi(page)
  await openPanel(page)
  await navigate(page, siteA)
  fixture.holdNavigation()
  fixture.failNavigation()
  await address(page).fill(siteB)
  await address(page).press("Enter")
  await expect.poll(() => fixture.navigated.at(-1)).toBe(siteB)
  await expect(page.getByRole("tab", { selected: true })).toContainText("Página A")
  expect(fixture.state().tabs.find((tab) => tab.id === fixture.state().activeTabId)?.url).toBe(siteA)
  await expect(page.getByRole("status").filter({ hasText: "Abriendo página" })).toHaveCount(1)
  await expect(button(page, "Recargar página")).toBeDisabled()
  await screenshot(page, "loading-local")
  fixture.releaseNavigation()
  await expect(page.getByTestId("browser-error")).toBeVisible()
  await expect(page.getByTestId("browser-error")).toHaveAttribute("role", "alert")
  await expect(page.getByRole("tab", { selected: true })).toContainText("Página A")
  await expect(page.getByTestId("browser-error")).not.toContainText("<!doctype")
  await screenshot(page, "error-local")
  await navigate(page, siteB)
  await expect(page.getByTestId("browser-error")).toHaveCount(0)
})
test("javascript URLs never reach navigate", async ({ page }) => {
  const fixture = await mockApi(page)
  await openPanel(page)
  const before = fixture.navigated.length
  await address(page).fill("javascript:alert(1)")
  await address(page).press("Enter")
  await expect(page.getByTestId("browser-error")).toBeVisible()
  expect(fixture.navigated.length).toBe(before)
  expect(fixture.navigated.join("\n")).not.toMatch(/javascript:/i)
})
test("mobile 390x844 keeps one usable omnibox and browser controls inside the screen", async ({ page }) => {
  const fixture = await mockApi(page)
  await openPanel(page, { width: 390, height: 844 })
  await assertViewportMatchesHost(page, fixture)
  await navigate(page, siteA)
  await assertInsideViewport(page, address(page))
  for (const name of ["Atrás", "Adelante", "Recargar página", "Nueva pestaña", "Cerrar navegador"]) {
    await assertInsideViewport(page, button(page, name))
  }
  const size = await address(page).boundingBox()
  expect(size!.width).toBeGreaterThanOrEqual(100)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await screenshot(page, "mobile")
  await button(page, "Cerrar pestaña Página A").click()
  await expect(page.getByTestId("browser-empty-state")).toBeVisible()
  await assertInsideViewport(page, page.getByTestId("browser-empty-state"))
  await screenshot(page, "empty-mobile")
  const mobileViewport = fixture.state().viewport
  await page.setViewportSize({ width: 430, height: 900 })
  await expect.poll(() => fixture.state().viewport).not.toEqual(mobileViewport)
  await assertViewportMatchesHost(page, fixture)
  const restored = fixture.actions.filter((action) => action.type === "browser_restore").length
  await button(page, "Cerrar navegador").click()
  await expect(page.getByTestId("chat-agent-computer-panel")).toHaveCount(0)
  await expect.poll(() => fixture.actions.filter((action) => action.type === "browser_restore").length).toBeGreaterThan(restored)
})


test("keyboard tab navigation moves selection and focus together", async ({ page }) => {
  await mockApi(page)
  await openPanel(page)
  await navigate(page, siteA)
  await button(page, "Nueva pestaña").click()
  await navigate(page, siteB)
  const first = page.getByRole("tab", { name: "Página A", exact: true })
  const second = page.getByRole("tab", { name: "Página B", exact: true })
  await first.click()
  await expect(first).toHaveAttribute("aria-selected", "true")
  await first.focus()
  await first.press("ArrowRight")
  await expect(second).toHaveAttribute("aria-selected", "true")
  safeUiPhase("keyboard_tab_focus")
  await expect(second).toBeFocused()
  await assertKeyboardFocusIndicator(second, "tab")
  await second.press("Home")
  await expect(first).toHaveAttribute("aria-selected", "true")
  await expect(first).toBeFocused()
  await first.press("Tab")
  const close = button(page, "Cerrar pestaña Página A")
  safeUiPhase("keyboard_close_focus")
  await expect(close).toBeFocused()
  await assertKeyboardFocusIndicator(close, "close")
  await expect(address(page)).toHaveValue(siteA)
})


async function assertHomeBrowserOwnership(page: Page, { dark = false }: { dark?: boolean } = {}) {
  safeUiPhase("home_open")
  const fixture = await mockApi(page, { home: true })
  await openPanel(page, { width: 1280, height: 800 }, { home: true })
  if (dark) await expect(page.locator("html")).toHaveClass(/(?:^|\s)dark(?:\s|$)/)
  const sessionCount = fixture.getSessionPosts()
  safeUiPhase("home_empty")
  expect(fixture.navigated, "A blank home browser must not navigate to a default website").toEqual([])
  await expect(page.getByTestId("browser-empty-state")).toBeVisible()
  safeUiPhase("home_create_tab")
  await button(page, "Nueva pestaña").click()
  await expect(page.getByTestId("browser-empty-state")).toBeVisible()
  safeUiPhase("home_focus")
  await expect(address(page)).toBeFocused()
  await assertFocusedAddressStyle(page)
  safeUiPhase("home_navigate")
  await navigate(page, siteA)
  safeUiPhase("home_viewport")
  await assertViewportMatchesHost(page, fixture)
  safeUiPhase("home_no_chat")
  expect(fixture.getChatPosts()).toBe(0)
  safeUiPhase("home_same_session")
  expect(fixture.getSessionPosts()).toBe(sessionCount)
  safeUiPhase("home_url_owner")
  expect(new URL(page.url()).searchParams.get("id")).toBeNull()
  safeUiPhase("home_storage_owner")
  expect(await page.evaluate(() => localStorage.getItem("currentChatId"))).toBeNull()
  await screenshot(page, dark ? "home-dark-local" : "home-local")
}

test("home browser uses the owned member session without fabricating a conversation", async ({ page }) => {
  await assertHomeBrowserOwnership(page)
})

test("home browser preserves the focused omnibox and owned member session in the saved dark theme", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("theme", "dark"))
  await assertHomeBrowserOwnership(page, { dark: true })
})


test.describe("reference browser frame", () => {
  test.use({ deviceScaleFactor: 2 })
  test("matches the compact reference and keeps desktop tools reachable without a bottom dock", async ({ page }) => {
    const fixture = await mockApi(page, { initialUrl: "https://www.google.com/search?q=google" })
    await openPanel(page, { width: 724, height: 1078 })
    await expect(page.getByTestId("agent-computer-dock-os")).toHaveCount(0)
    await expect(page.getByRole("link", { name: "Abrir en otra pestaña" })).toHaveAttribute("href", "https://www.google.com/search?q=google")
    await expect.poll(() => page.getByRole("tab", { selected: true }).locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    const tab = await page.getByRole("tab", { selected: true }).boundingBox()
    const add = await button(page, "Nueva pestaña").boundingBox()
    expect(add!.x - tab!.x - tab!.width).toBeLessThan(40)
    for (const name of ["Más opciones del navegador", "Anotar página", "Interactuar con la página", "Cerrar navegador"]) {
      await assertInsideViewport(page, button(page, name))
    }
    const frame = await page.getByTestId("agent-computer-shell").boundingBox()
    expect(frame!.x).toBe(7)
    expect(frame!.y).toBe(1)
    await screenshot(page, "reference-frame")
    await button(page, "Más opciones del navegador").click()
    await page.getByRole("menuitem", { name: "Escritorio", exact: true }).click()
    await expect(page.getByTestId("agent-computer-dock-os")).toBeVisible()
    await expect.poll(() => fixture.actions.filter((action) => action.type === "browser_restore").length).toBeGreaterThan(0)
    await page.getByTestId("agent-computer-dock-os").getByRole("button", { name: "Navegador", exact: true }).click()
    await expect(page.getByTestId("agent-computer-dock-os")).toHaveCount(0)
    await expect(address(page)).toHaveValue("https://www.google.com/search?q=google")
    expect(fixture.navigated).toEqual([])
  })
})

test("changing conversations dismisses the first browser without opening another session", async ({ page }) => {
  const fixture = await mockApi(page, { initialUrl: siteA })
  const other = { ...chat, id: "other-browser-chat", title: "Segunda conversación" }
  // Every browser request must still belong to the initial conversation.
  await page.route(/\/api\/chats(?:\?.*)?$/, route => route.request().method() === "GET"
    ? fulfillJson(route, { chats: [chat, other], pagination: { page: 1, limit: 20, total: 2, pages: 1 } })
    : route.fallback())
  await page.route(/\/api\/chats\/other-browser-chat(?:\?.*)?$/, route => fulfillJson(route, { chat: other }))
  await openPanel(page, { width: 1500, height: 870 })
  await expect(address(page)).toHaveValue(siteA)
  const posts = fixture.getSessionPosts()
  const row = page.locator('[data-chat-row-id="other-browser-chat"]')
  await row.click()
  await expect.poll(() => page.evaluate(() => localStorage.getItem("currentChatId"))).toBe(other.id)
  await expect(page.getByTestId("chat-agent-computer-panel")).toHaveCount(0)
  expect(fixture.getSessionPosts()).toBe(posts)
  expect(fixture.navigated).toEqual([])
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("siragpt:computer-login-handoff", {
    detail: { active: true, conversationId: "browser-chat", site: "atlas.example.org", kind: "password" },
  })))
  await expect(page.getByTestId("chat-agent-computer-panel")).toHaveCount(0)
  expect(fixture.getSessionPosts()).toBe(posts)
})

test("a Spanish search commits once, and private text stays in the address bar", async ({ page }) => {
  const fixture = await mockApi(page)
  await openPanel(page)
  const bar = address(page)
  for (const q of ["contraseña: FICTICIO", "contacto soporte@example.org", "abrir http://panel.interno.local"]) {
    await bar.fill(q)
    await bar.press("Enter")
    await expect(bar).toHaveValue(q)
    expect(fixture.navigated).toEqual([])
  }
  await bar.fill("Perú")
  await bar.press("Enter")
  const url = "https://www.google.com/search?q=Per%C3%BA"
  await expect(bar).toHaveValue(url)
  expect(fixture.navigated).toEqual([url])
})

for (const width of [390, 1440]) {
  test("reader round trips preserve the existing browser, filters and session at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    const state = await mockApi(page, { initialUrl: siteA })
    const original = state.state().tabs[0]
    const reads: string[] = [], checks: string[] = []
    const query = "mapas solares"
    await page.route(/\/agent-computer\/sessions\/sess-browser-fixture(?:\?.*)?$/, route => {
      expect(route.request().method()).toBe("GET")
      checks.push(new URL(route.request().url()).searchParams.get("conversationId") || "")
      return route.fallback()
    })
    await page.route("**/api/search/reader", route => {
      const request = route.request().postDataJSON()
      reads.push(request.value)
      if (request.kind === "search") {
        expect(request).toEqual({ kind: "search", value: query, site: "atlas.example.org" })
        return fulfillJson(route, { kind: "search", query, site: request.site, results: [] })
      }
      expect(request).toEqual({ kind: "page", value: siteB })
      return fulfillJson(route, { kind: "page", url: siteB, title: titleFor(siteB), domain: "example.com", text: "Lectura B.", truncated: false })
    })
    await page.goto("/agentes?id=" + chat.id, { waitUntil: "domcontentloaded" })
    const open = page.locator('[data-testid="workspace-open-reader"]:visible, [data-testid="workspace-search"]:visible').first()
    await expect(open).toBeVisible({ timeout: 90_000 })
    await open.click()
    const reader = page.getByTestId("workspace-reader")
    const box = reader.getByRole("textbox", { name: "Busca o pega una dirección web" })
    const visit = reader.getByRole("button", { name: "Interactivo", exact: true })
    const back = async () => {
      await button(page, "Más opciones del navegador").press("Enter")
      const command = page.getByRole("menuitem", { name: "Volver al lector" })
      await assertInsideViewport(page, command)
      await expect(command).toBeFocused()
      await command.press("Enter")
      await expect(box).toBeFocused()
    }
    await box.fill(query)
    await reader.getByTestId("reader-filters").click()
    await reader.getByLabel("Sitio y subdominios").fill("atlas.example.org")
    await reader.getByRole("button", { name: "Buscar", exact: true }).click()
    await expect(reader.getByRole("heading", { name: query })).toBeVisible()
    await visit.click()
    await expect(address(page)).toHaveValue(siteA, { timeout: 30_000 })
    await back()
    await expect(box).toHaveValue(query)
    await expect(visit).toHaveAttribute("title", "Abrir el navegador interactivo sin enviar la búsqueda filtrada")
    expect(state.navigated).toEqual([])
    expect(state.state().tabs).toEqual([original])
    await box.fill(siteB)
    await box.press("Enter")
    await expect(reader.getByText("Lectura B.")).toBeVisible()
    if (width >= 768) {
      const validations = checks.length
      await page.getByTestId("chat-browser-button").click()
      await expect(address(page)).toHaveValue(siteA, { timeout: 30_000 })
      await back()
      await expect(box).toHaveValue(siteB)
      expect(checks.length).toBeGreaterThan(validations)
      expect(state.getSessionPosts()).toBe(1)
      expect(state.navigated).toEqual([])
      expect(state.state().tabs).toEqual([original])
    }
    await visit.click()
    await expect(address(page)).toHaveValue(siteB, { timeout: 30_000 })
    const previous = state.state()
    expect(previous.tabs).toHaveLength(2)
    expect(previous.tabs[0]).toEqual(original)
    await page.getByRole("tab", { name: "Página A" }).click()
    await expect(address(page)).toHaveValue(siteA)
    await back()
    await expect(box).toHaveValue(siteB)
    await visit.click()
    await expect(address(page)).toHaveValue(siteB, { timeout: 30_000 })
    expect(state.state().tabs).toEqual(previous.tabs)
    expect(state.state().activeTabId).toBe(previous.activeTabId)
    expect(state.getSessionPosts()).toBe(1)
    expect(checks.length).toBeGreaterThanOrEqual(3)
    expect(new Set(checks)).toEqual(new Set([chat.id]))
    await button(page, "Cerrar navegador").click()
    await expect(address(page)).toHaveCount(0)
    await open.click()
    await expect(box).toHaveValue(siteB)
    await visit.click()
    await expect(address(page)).toHaveValue(siteB, { timeout: 30_000 })
    expect(state.getSessionPosts()).toBe(2)
    expect(reads).toEqual([query, siteB])
    expect(state.navigated).toEqual([siteB])
    expect(state.state().tabs).toEqual(previous.tabs)
    expect(state.getChatPosts()).toBe(0)
  })

  test("reader keeps its tabs, annotated citation and draft through an interactive visit at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 })
    const state = await mockApi(page, { home: true })
    const reads: string[] = [], turns: string[] = []
    page.on("request", req => {
      const path = new URL(req.url()).pathname
      if (req.method() === "POST" && /\/(?:generate|task|messages|memory)$/.test(path)) turns.push(path)
    })
    await page.route("**/api/search/reader", async route => {
      const { kind, value } = route.request().postDataJSON()
      expect(kind).toBe("page")
      expect([siteA, siteB]).toContain(value)
      reads.push(value)
      return fulfillJson(route, {
        kind, url: value, domain: "example.com", title: titleFor(value),
        text: value === siteA ? "Cifra seleccionada 42." : "Referencia adicional 28.", truncated: false,
      })
    })
    await page.goto("/agentes", { waitUntil: "domcontentloaded" })
    const draft = page.getByTestId("chat-composer-surface").locator("textarea")
    const open = page.locator('[data-testid="workspace-open-reader"]:visible, [data-testid="workspace-search"]:visible').first()
    await expect(draft).toBeVisible({ timeout: 90_000 })
    await open.click()
    const reader = page.getByTestId("workspace-reader")
    const box = reader.getByRole("textbox")
    await box.fill(siteA)
    await box.press("Enter")
    await expect(reader.getByText("Cifra seleccionada 42.")).toBeVisible()
    await reader.getByTestId("reader-pin").click()
    await reader.getByTestId("reader-new-tab").click()
    await box.fill(siteB)
    await box.press("Enter")
    await expect(reader.getByText("Referencia adicional 28.")).toBeVisible()
    const review = reader.getByRole("button", { name: "Revisar fuentes" })
    const compare = reader.getByTestId("reader-compare")
    const dialog = page.getByTestId("reader-comparison")
    const closeComparison = async () => {
      await dialog.getByRole("button", { name: "Cerrar comparación", exact: true }).click()
      await expect(dialog).toHaveCount(0)
    }
    const expectReadingB = async () => {
      await expect(reader.getByRole("tab")).toHaveCount(2)
      await expect(box).toHaveValue(siteB)
      await expect(review).toHaveAttribute("aria-expanded", "false")
      await expect(reader.getByText("Referencia adicional 28.")).toBeVisible()
    }
    const note = page.getByTestId("reader-quote").getByRole("textbox")
    await review.click()
    await compare.click()
    await page.getByTestId("passages").getByRole("button").click()
    await page.getByTestId("open-reading-notes").click()
    await note.fill("Anotación solo del lector")
    await closeComparison()
    // The closing notes dialog has its own identically named return action.
    await reader.getByTestId("reader-selection").getByRole("button", { name: "Volver a la lectura", exact: true }).click()
    await expectReadingB()

    await reader.getByRole("button", { name: "Interactivo" }).click()
    await expect(address(page)).toHaveValue(siteB, { timeout: 30_000 })
    await button(page, "Cerrar navegador").click()
    await expect(address(page)).toHaveCount(0)
    await open.click()
    await expectReadingB()
    await reader.getByTestId("reader-use-list").click()
    await expect(draft).toBeVisible()
    await expect(draft).toHaveValue(/Fuente https:\/\/example\.com\/a$/)
    await expect(draft).not.toHaveValue(/Anotación|Cifra seleccionada|Referencia adicional/)
    if (width < 768) {
      await expect(reader).toHaveCount(0)
      await open.click()
    }
    await expectReadingB()
    await review.click()
    await compare.click()
    await page.getByTestId("open-reading-notes").click()
    await expect(note).toHaveValue("Anotación solo del lector")
    await expect(page.getByTestId("reader-quote")).toContainText("Cifra seleccionada 42.")
    await closeComparison()
    await reader.getByRole("button", { name: "Cerrar navegador" }).click()
    await open.click()
    await expect(box).toHaveValue("")
    await expect(reader.getByTestId("reader-selection")).toHaveCount(0)
    expect(reads).toEqual([siteA, siteB])
    expect(state.navigated).toEqual([siteB])
    expect(state.getChatPosts()).toBe(0)
    expect(turns).toEqual([])
    expect(state.unexpected).toEqual([])
    expect(state.pageErrors).toEqual([])
  })
}

const sourceMenu = async (page: Page, label: "Usar en el chat" | "Guardar enlace en memoria" | "Enlace guardado") => {
  await button(page, "Más opciones del navegador").click()
  const item = page.getByRole("menuitem", { name: label, exact: true })
  await expect(item).toBeVisible()
  return item
}

async function sourceFixture(page: Page, initialUrl = siteA) {
  const fixture = await mockApi(page, { initialUrl })
  const checked: string[][] = [], saved: unknown[] = [], turns: string[] = []
  const fields = { ok: true, sessionId, conversationId: chat.id, userId: user.id, tabId: "fixture-tab-1", url: siteA }
  let snapshot = { ...fields }
  let blocked: Promise<void> | undefined
  let release: (() => void) | undefined
  await page.route("**/api/agent-computer/browser-source?*", async route => {
    const req = route.request()
    const params = new URL(req.url()).searchParams
    checked.push([req.method(), ...Array.from(params.keys()).sort()])
    expect(Object.fromEntries(params)).toEqual({
      conversationId: chat.id, sessionId, tabId: fields.tabId,
    })
    if (blocked) await blocked
    await fulfillJson(route, snapshot)
  })
  await page.route("**/api/memory", async route => {
    if (route.request().method() !== "POST") return route.fallback()
    const body = route.request().postDataJSON()
    expect(route.request().headers()["x-memory-account"]).toBe("browser-user")
    saved.push(body)
    return fulfillJson(route, { entry: { id: "sample", ...body } }, 201)
  })
  page.on("request", req => {
    if (req.method() === "POST" && /\/(?:generate|task|messages|reader)$/.test(new URL(req.url()).pathname)) turns.push(req.url())
  })
  return {
    ...fixture, checked, saved, turns,
    next: (patch: Partial<typeof fields>) => { snapshot = { ...fields, ...patch } },
    hold() { blocked = new Promise<void>(resolve => { release = resolve }) },
    release() { release?.(); blocked = undefined },
  }
}

for (const width of [390, 1440]) {
  test("active public tab becomes a single draft source only on request at " + width, async ({ page }) => {
    const state = await sourceFixture(page, siteA + "#solo-aqui")
    await openPanel(page, { width, height: 870 })
    const draft = page.getByTestId("chat-composer-surface").locator("textarea")
    if (width > 768) await draft.fill("Contrasta este informe")
    expect(state.checked).toEqual([])
    await (await sourceMenu(page, "Usar en el chat")).click()
    await expect(draft).toBeVisible()
    await expect(draft).toHaveValue(/Fuente https:\/\/example.com\/a$/)
    if (width > 768) {
      await (await sourceMenu(page, "Usar en el chat")).click()
      await expect.poll(() => state.checked.length).toBe(2)
      await expect(draft).toHaveValue("Contrasta este informe\nFuente " + siteA)
    } else {
      await expect(page.getByTestId("chat-agent-computer-panel")).toHaveCount(0)
    }
    expect(state.checked[0]).toEqual(["GET", "conversationId", "sessionId", "tabId"])
    expect(state.saved).toEqual([])
    expect(state.turns).toEqual([])
    expect(state.navigated).toEqual([])
  })
}

test("saving a browser link requires confirmation, revalidates the tab and stores only the URL", async ({ page }) => {
  const state = await sourceFixture(page, siteA + "#solo-aqui")
  await openPanel(page)
  for (const accept of [false, true]) {
    page.once("dialog", async dialog => {
      expect(dialog.type()).toBe("confirm")
      expect(dialog.message()).toContain(siteA)
      expect(dialog.message()).not.toContain("solo-aqui")
      if (accept) await dialog.accept()
      else await dialog.dismiss()
    })
    await (await sourceMenu(page, "Guardar enlace en memoria")).click()
    if (!accept) expect(state.saved).toEqual([])
  }
  await expect.poll(() => state.saved).toEqual([{ text: siteA, category: "work" }])
  await expect(await sourceMenu(page, "Enlace guardado")).toHaveAttribute("aria-disabled", "true")
  expect(state.checked).toHaveLength(1)
  expect(state.turns).toEqual([])
  expect(state.navigated).toEqual([])
})

function acceptBookmark(page: Page, url: string) {
  const confirmations: string[] = []
  page.on("dialog", async dialog => {
    const lines = dialog.message().split("\n").filter(line => line.startsWith("https://"))
    if (dialog.type() !== "confirm" || lines.length !== 1 || lines[0] !== url) {
      confirmations.push("unexpected")
      await dialog.dismiss()
      return
    }
    confirmations.push(url)
    await dialog.accept()
  })
  return confirmations
}

test("a pending bookmark survives a tab round trip without a second memory POST", async ({ page }, info) => {
  const state = await sourceFixture(page)
  const confirmations = acceptBookmark(page, siteA)
  let accept!: () => void
  const blocked = new Promise<void>(resolve => { accept = resolve })
  const writes: unknown[] = []
  await page.route("**/api/memory", async route => {
    const request = route.request()
    if (request.method() !== "POST") return route.fallback()
    expect(request.headers()["x-memory-account"]).toBe(user.id)
    writes.push(request.postDataJSON())
    await blocked
    return route.fallback()
  })
  const expected = [{ text: siteA, category: "work" }]
  async function select(title: string, url: string) {
    await page.getByRole("tab", { name: title, exact: true }).click()
    await expect(page.getByRole("tab", { selected: true })).toContainText(title)
    await expect(address(page)).toHaveValue(url)
    await expect(button(page, "Nueva pestaña")).toBeEnabled()
  }
  async function otherTab() {
    const save = await sourceMenu(page, "Guardar enlace en memoria")
    await expect(save).toBeEnabled()
    await page.keyboard.press("Escape")
  }
  try {
    await openPanel(page, { width: 1440, height: 900 })
    await (await sourceMenu(page, "Guardar enlace en memoria")).click()
    await expect.poll(() => writes).toEqual(expected)
    await button(page, "Nueva pestaña").click()
    await expect(page.getByRole("tab")).toHaveCount(2)
    await navigate(page, siteB)
    await otherTab()
    await select("Página A", siteA)
    const again = await sourceMenu(page, "Guardar enlace en memoria")
    // Negative control. If the menu becomes actionable, try a second
    // confirmed save before the original reply and count both requests.
    if (await again.isEnabled()) {
      await again.click()
      await expect.poll(() => writes.length).toBe(2)
    }
    expect(writes).toEqual(expected)
    await expect(again).toHaveAttribute("aria-disabled", "true")
    expect(state.saved).toEqual([])
    await page.keyboard.press("Escape")
  } finally {
    accept()
  }
  await expect.poll(() => state.saved).toEqual(expected)
  await expect(await sourceMenu(page, "Enlace guardado")).toHaveAttribute("aria-disabled", "true")
  await page.screenshot({ path: info.outputPath("tab-bookmark-receipt.png"), animations: "disabled" })
  await page.keyboard.press("Escape")
  await select("Página B", siteB)
  await otherTab()
  await select("Página A", siteA)
  await expect(await sourceMenu(page, "Enlace guardado")).toHaveAttribute("aria-disabled", "true")
  expect(writes).toEqual(expected)
  expect(state.saved).toEqual(expected)
  expect(confirmations).toEqual([siteA])
  expect(state.checked).toHaveLength(1)
  expect(state.turns).toEqual([])
  expect(state.pageErrors).toEqual([])
  expect(state.unexpected).toEqual([])
})

test("a confirmed bookmark removal enables a fresh save without leaving the active tab", async ({ page }, info) => {
  const state = await sourceFixture(page)
  const confirmations = acceptBookmark(page, siteA)
  const lists: string[] = []
  let links: string[] = []
  await page.route("**/api/memory/status", route => fulfillJson(route, { stats: { total: Math.min(1, state.saved.length) } }))
  await page.route("**/api/memory/links*", route => {
    const req = route.request()
    expect(req.method()).toBe("GET")
    expect(req.headers()["x-memory-account"]).toBe(user.id)
    lists.push(new URL(req.url()).search)
    return fulfillJson(route, { account: user.id, truncated: false, links })
  })
  await openPanel(page, { width: 1440, height: 860 })
  const first = { text: siteA, category: "work" }
  await (await sourceMenu(page, "Guardar enlace en memoria")).click()
  await expect.poll(() => state.saved).toEqual([first])
  await expect(await sourceMenu(page, "Enlace guardado")).toHaveAttribute("aria-disabled", "true")
  expect(lists).toEqual([])
  links = [siteA]
  await page.getByRole("menuitem", { name: "Enlaces guardados", exact: true }).click()
  const picker = page.getByTestId("live-bookmarks")
  await expect(picker.getByTestId("live-bookmark").locator("bdi")).toHaveText(siteA)
  // Another view removes this URL. Only the complete refreshed list proves it.
  links = []
  await picker.getByRole("button", { name: "Actualizar enlaces" }).click()
  await expect(picker.getByText("Sin enlaces públicos disponibles para esta pestaña.", { exact: true })).toBeVisible()
  await expect(picker.getByTestId("live-bookmark")).toHaveCount(0)
  await picker.getByRole("button", { name: "Cerrar enlaces guardados" }).click()
  await expect(picker).toHaveCount(0)
  await expect(button(page, "Más opciones del navegador")).toBeFocused()
  await expect(address(page)).toHaveValue(siteA)
  const again = await sourceMenu(page, "Guardar enlace en memoria")
  await expect(again).toBeEnabled()
  expect(state.checked).toHaveLength(1)
  expect(state.saved).toEqual([first])
  expect(confirmations).toEqual([siteA])
  await page.screenshot({ path: info.outputPath("bookmark-removed.png") })
  await again.click()
  await expect.poll(() => state.saved).toEqual([first, first])
  await expect(await sourceMenu(page, "Enlace guardado")).toHaveAttribute("aria-disabled", "true")
  expect(confirmations).toEqual([siteA, siteA])
  expect(state.checked).toHaveLength(2)
  expect(lists).toEqual(["?confirmAccount=1", "?confirmAccount=1"])
  expect(state.navigated).toEqual([])
  expect(state.turns).toEqual([])
  expect(state.unexpected).toEqual([])
  expect(state.pageErrors).toEqual([])
})

test("a pending bookmark remains a single write across a mobile reader round trip", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 860 })
  const state = await mockApi(page, { initialUrl: siteA })
  const confirmations = acceptBookmark(page, siteB)
  const gate = Promise.withResolvers<void>()
  const reads: unknown[] = [], writes: unknown[] = [], turns: string[] = []
  const text = "Referencia local para el marcador."
  await page.route("**/api/memory/status", route => fulfillJson(route, { stats: { total: writes.length } }))
  await page.route("**/api/search/reader", route => {
    reads.push(route.request().postDataJSON())
    return fulfillJson(route, { kind: "page", url: siteB, domain: "example.com", title: titleFor(siteB), text, truncated: false })
  })
  await page.route("**/api/memory", async route => {
    const req = route.request()
    if (req.method() !== "POST") return route.fallback()
    expect(req.headers()["x-memory-account"]).toBe(user.id)
    const body = req.postDataJSON()
    writes.push(body)
    await gate.promise
    return fulfillJson(route, { entry: { id: "synthetic-bookmark", ...body } }, 201)
  })
  page.on("request", req => {
    const path = new URL(req.url()).pathname
    if (req.method() === "POST" && /\/(?:generate|task|messages)$/.test(path)) turns.push(path)
  })
  await page.goto("/agentes?id=" + chat.id, { waitUntil: "domcontentloaded" })
  const open = page.locator('[data-testid="workspace-open-reader"]:visible, [data-testid="workspace-search"]:visible').first()
  await expect(open).toBeVisible({ timeout: 90_000 })
  await open.click()
  const reader = page.getByTestId("workspace-reader")
  const box = reader.getByRole("textbox", { name: "Busca o pega una dirección web" })
  const save = reader.getByRole("button", { name: "Guardar enlace en memoria", exact: true })
  const trip = async () => {
    await reader.getByRole("button", { name: "Interactivo", exact: true }).click()
    await expect(address(page)).toHaveValue(siteB, { timeout: 30_000 })
    await expect(reader).toHaveCount(0)
    await button(page, "Más opciones del navegador").press("Enter")
    const back = page.getByRole("menuitem", { name: "Volver al lector", exact: true })
    await expect(back).toBeFocused()
    await back.press("Enter")
    await expect(box).toBeFocused()
    await expect(box).toHaveValue(siteB)
    await expect(reader.getByText(text)).toBeVisible()
    await expect(reader.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")
  }
  await box.fill(siteB)
  await box.press("Enter")
  await expect(reader.getByText(text)).toBeVisible()
  await reader.getByTestId("reader-pin").click()
  // Establish the real UI handoff before holding the HTTP acknowledgement.
  await trip()
  try {
    await save.click()
    await expect.poll(() => writes).toEqual([{ text: siteB, category: "work" }])
    await expect(save).toHaveAttribute("aria-disabled", "true")
    await trip()
    await expect(save).toHaveAttribute("aria-disabled", "true")
    await save.focus()
    await page.keyboard.press("Enter")
    expect(confirmations).toEqual([siteB])
  } finally { gate.resolve() }
  await expect(reader.getByRole("button", { name: "Enlace guardado", exact: true })).toHaveAttribute("aria-disabled", "true")
  await page.screenshot({ path: info.outputPath("reader-bookmark-confirmed.png") })
  expect(writes).toEqual([{ text: siteB, category: "work" }])
  expect(reads).toEqual([{ kind: "page", value: siteB }])
  expect(state.navigated).toEqual([siteB])
  expect(state.getSessionPosts()).toBe(1)
  expect(state.getChatPosts()).toBe(0)
  expect(turns).toEqual([])
  expect(state.unexpected).toEqual([])
  expect(state.pageErrors).toEqual([])
})

test("a stale page or different session cannot append, and an unsubmitted address cannot be saved", async ({ page }) => {
  const state = await sourceFixture(page)
  await openPanel(page, { width: 1460, height: 900 })
  const draft = page.getByTestId("chat-composer-surface").locator("textarea")
  await draft.fill("Conservar")
  await address(page).fill("informe a medias")
  await expect(await sourceMenu(page, "Guardar enlace en memoria")).toHaveAttribute("aria-disabled", "true")
  await page.keyboard.press("Escape")
  await address(page).press("Escape")
  for (const patch of [{ url: siteB }, { tabId: "other" }, { conversationId: "other" }, { userId: "other" }, { sessionId: "other" }]) {
    state.next(patch)
    const checked = state.checked.length
    await (await sourceMenu(page, "Usar en el chat")).click()
    await expect.poll(() => state.checked.length).toBe(checked + 1)
    await expect(draft).toHaveValue("Conservar")
  }
  state.next({})
  state.hold()
  try {
    await (await sourceMenu(page, "Usar en el chat")).click()
    await expect.poll(() => state.checked.length).toBe(6)
    await button(page, "Cerrar navegador").click()
    await expect(page.getByTestId("chat-agent-computer-panel")).toHaveCount(0)
  } finally { state.release() }
  await expect(draft).toHaveValue("Conservar")
  expect(state.saved).toEqual([])
  expect(state.turns).toEqual([])
})

test("signed, local and account URLs never become shareable browser sources", async ({ page }) => {
  const state = await sourceFixture(page, "https://example.org/?token=FICTICIO")
  await openPanel(page)
  for (const url of ["https://example.org/?token=FICTICIO", "http://localhost:3000/", "https://example.org/login"]) {
    if (url !== "https://example.org/?token=FICTICIO") await navigate(page, url)
    await expect(await sourceMenu(page, "Usar en el chat")).toHaveAttribute("aria-disabled", "true")
    await expect(page.getByRole("menuitem", { name: "Guardar enlace en memoria" })).toHaveAttribute("aria-disabled", "true")
    await page.keyboard.press("Escape")
  }
  expect(state.checked).toEqual([])
  expect(state.saved).toEqual([])
})
