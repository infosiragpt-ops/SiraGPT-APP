import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.describe.configure({ timeout: 110_000 })
test.use({ locale: "es-PE", viewport: { width: 1440, height: 900 } })

const destinations = new Set([
  "/", "/conexiones", "/gpts", "/parafraseo", "/projects", "/library", "/billing", "/settings", "/profile",
])

async function openChat(page: Page, plan: "FREE" | "PRO") {
  const requested = new Set<string>()
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (request.method() === "GET" && destinations.has(path)) requested.add(path)
  })
  const state = await fixture(page, plan)
  await expect(state.editor).toBeEditable()
  await expect(page.getByTestId("workspace-chat")).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByTestId("workspace-coding")).toBeVisible()
  // Let mounted links intersect the viewport before checking for eager loads.
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  expect([...requested]).toEqual([])
  const assertIdle = () => {
    expect(state.errors).toEqual([])
    expect(state.calls.filter(c => c.method === "POST" && /^\/(?:payments|agent|ai\/generate|chats|codex\/projects)\b/.test(c.path))).toEqual([])
  }
  return { requested, assertIdle, editor: state.editor }
}

async function visibleNavigation(page: Page) {
  await expect(page.locator('[data-sidebar-new-agent="true"]:visible')).toBeVisible()
  for (const path of ["/library", "/gpts", "/conexiones", "/projects"]) {
    await expect(page.locator(`a[href="${path}"]:visible`)).toBeVisible()
  }
  await expect(page.getByTestId("sidebar-more-media")).toBeVisible()
}

test("only the hovered and focused sidebar destinations warm up before keyboard navigation", async ({ page }) => {
  const { requested, assertIdle, editor } = await openChat(page, "PRO")
  await visibleNavigation(page)
  await expect(page.getByRole("button", { name: /Marina López/ })).toContainText(/Pro/)
  const gpts = page.locator('a[href="/gpts"]:visible')
  const apps = page.locator('a[href="/conexiones"]:visible')
  await gpts.hover()
  await expect.poll(() => [...requested]).toEqual(["/gpts"])
  await gpts.focus()
  await page.keyboard.press("Tab")
  await expect(apps).toBeFocused()
  await expect.poll(() => [...requested]).toEqual(["/gpts", "/conexiones"])
  await expect(page).toHaveURL(/\/agentes$/)
  assertIdle()

  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/conexiones$/)
  await expect(page.getByTestId("connect-apps-search")).toBeVisible()
  await expect(apps).toHaveAttribute("aria-current", "page")
  await page.locator('[data-sidebar-new-agent="true"]:visible').click()
  await expect(page).toHaveURL(/\/agentes$/)
  await expect(editor).toBeEditable()
  await visibleNavigation(page)
  assertIdle()
})

test("the free plan keeps account actions visible and keyboard focus never starts checkout", async ({ page }) => {
  const { requested, assertIdle } = await openChat(page, "FREE")
  await visibleNavigation(page)
  const account = page.getByRole("button", { name: /Marina López/ })
  await expect(account).toContainText("Plan gratis")
  await account.press("Enter")
  const profile = page.getByRole("menuitem", { name: "Perfil", exact: true })
  const billing = page.getByRole("menuitem", { name: "Facturación", exact: true })
  await expect(profile).toBeFocused()
  await expect.poll(() => [...requested]).toEqual(["/profile"])
  await page.keyboard.press("ArrowDown")
  await expect(billing).toBeFocused()
  await expect.poll(() => [...requested]).toEqual(["/profile", "/billing"])
  await page.keyboard.press("Escape")
  await expect(account).toBeFocused()
  await expect(page).toHaveURL(/\/agentes$/)
  assertIdle()
})

test.describe("mobile", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("opening the drawer waits for a destination, then one tap navigates and closes it", async ({ page }) => {
    const { requested, assertIdle } = await openChat(page, "PRO")
    const apps = page.locator('a[href="/conexiones"]:visible')
    await expect(apps).toHaveCount(0)
    await page.getByRole("button", { name: "Abrir el menú lateral" }).first().tap()
    await visibleNavigation(page)
    expect([...requested]).toEqual([])
    await apps.tap()
    await expect(page).toHaveURL(/\/conexiones$/)
    await expect(page.getByTestId("connect-apps-search")).toBeVisible()
    await expect(apps).toHaveCount(0)
    expect([...requested]).toEqual(["/conexiones"])
    assertIdle()
  })
})
