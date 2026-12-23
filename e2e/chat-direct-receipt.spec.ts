import { test, expect, type Page, type Route } from "@playwright/test"
import { withGeneration } from "./helpers/generate-browser"

const prompt = "Resume en una frase las conclusiones del atlas solar."
const final = "El atlas confirma el valor de 71."
const chatId = "workspace-chat"
const history = "/api/chats/" + chatId

// The real composer creates this entry. Inspect only the fake owner's
// matching envelope. Never seed the state under test or release its lease.
function receipt(page: Page) {
  return page.evaluate(({ chatId, prompt }) => {
    const prefix = 'sira:pending-turn:v2:"owner":'
    const items = Object.keys(localStorage).filter(key => key.startsWith(prefix))
      .map(key => JSON.parse(localStorage.getItem(key)!))
      .filter(item => item.chatId === chatId && item.content === prompt)
    return items.map(item => ({ kind: item.terminalKind, policy: item.retryPolicy }))
  }, { chatId, prompt })
}

test("an unacknowledged turn with empty history offers just the draft after the lease expires", async ({ page }, info) => {
  test.setTimeout(125_000)
  await page.setViewportSize({ width: 1280, height: 844 })
  await withGeneration(page, ["--before-ack"], async ({ state, events }) => {
    const { editor, errors } = state
    const posts = () => events.filter(e => e.method === "POST" && e.request === "/api/ai/generate")
    await editor.fill(prompt)
    await editor.press("Enter")
    await expect.poll(posts, { timeout: 20_000 }).toHaveLength(1)
    await expect.poll(() => receipt(page)).toEqual([{ kind: "turn_dispatching", policy: "manual" }])
    await page.clock.setFixedTime(new Date(Date.now() + 180_000))
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === history),
      page.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded" }),
    ])
    expect((await response.json()).chat).toMatchObject({ id: chatId, userId: "owner", messages: [] })
    await expect(editor).toBeVisible({ timeout: 45_000 })
    const recover = page.getByRole("button", { name: "Recuperar borrador", exact: true })
    await expect(recover).toBeVisible()
    await page.clock.setFixedTime(new Date(Date.now() + 265_000))
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await expect(editor).toHaveValue("")
    const recents = page.locator('#sidebar-recent-chats-toolbar [aria-controls="sidebar-recent-chats-content"]')
      .getByText("Chats recientes", { exact: true })
    await expect(recents).toBeVisible()
    expect(await recents.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
    await page.screenshot({ path: info.outputPath("recover.png"), animations: "disabled" })
    await recover.click()
    await expect(editor).toHaveValue(prompt)
    await expect(recover).toHaveCount(0)
    expect(posts()).toHaveLength(1)
    expect(events.filter(e => e.generation || e.failure)).toEqual([])
    expect(errors).toEqual([])
  })
})

test("an accepted direct turn survives reload before its first token without another POST", async ({ page }, info) => {
  test.setTimeout(135_000)
  await page.setViewportSize({ width: 320, height: 740 })
  await withGeneration(page, ["--before-text"], async ({ state, child, events }) => {
    const { editor, errors } = state
    const launches = () => events.filter(e => e.method === "POST" && e.request === "/api/ai/generate")
    const reads = () => events.filter(e => e.method === "GET" && e.request === history)
    const ack = page.waitForResponse(r => new URL(r.url()).pathname === "/api/ai/generate")
    await editor.fill(prompt)
    await editor.press("Enter")
    expect((await ack).headers()["x-stream-replay"]).toBe("get")
    await expect.poll(() => events.some(e => e.held === "before-text")).toBe(true)
    const firstReceipt = await receipt(page)
    expect(launches()).toHaveLength(1)
    const first = reads().length
    // Expire the first tab's 150 s lease without rewriting its entry.
    await page.clock.setFixedTime(new Date(Date.now() + 180_000))
    await page.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded" })
    await expect(editor).toBeVisible({ timeout: 45_000 })
    await expect.poll(() => reads().length).toBeGreaterThan(first)
    const stateOnReload = await receipt(page)
    // Advance past any retry backoff too. Keeping Date.now fixed during
    // the entire test masks the previous client's delayed automatic POST.
    await page.clock.setFixedTime(new Date(Date.now() + 265_000))
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    const check = page.getByRole("button", { name: "Comprobar entrega", exact: true })
    const recover = page.getByRole("button", { name: "Recuperar borrador", exact: true })
    // A retry on reconnect could relaunch this turn after a reload.
    // Watch the wire as well as the database. A provider could deduplicate.
    await expect.poll(async () => await check.isVisible() || launches().length > 1, { timeout: 20_000 }).toBe(true)
    expect(launches()).toHaveLength(1)
    await expect(check).toBeVisible()
    expect(firstReceipt).toEqual([{ kind: "turn_accepted", policy: "manual" }])
    expect(stateOnReload).toEqual(firstReceipt)
    await expect(recover).toBeVisible()
    for (const button of [check, recover]) {
      // Sonner animates the whole notice. Wait until the hit target is
      // entirely on screen and check its rendered size, not just its CSS.
      await expect.poll(() => button.evaluate(b => {
        const box = b.getBoundingClientRect()
        return {
          inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
          height: box.height >= 44 && b.clientHeight >= 44,
          fits: b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1,
        }
      })).toEqual({ inside: true, height: true, fits: true })
    }
    await page.screenshot({ path: info.outputPath("delivery.png"), animations: "disabled" })
    const draft = "Trabaja ahora sobre el segundo párrafo."
    await editor.fill(draft)
    child.send("finish")
    await expect.poll(() => {
      child.send("inspect")
      return events.filter(e => e.snapshot).at(-1)
    }).toMatchObject({ snapshot: ["USER", "ASSISTANT"], models: 1 })
    const before = reads().length
    await check.click()
    await expect.poll(() => reads().length).toBeGreaterThan(before)
    await expect(editor).toHaveValue(draft)
    expect(launches()).toHaveLength(1)
    await expect(page.getByText(final, { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => receipt(page)).toEqual([])
    await expect(check).toHaveCount(0)
    await expect(editor).toHaveValue(draft)
    expect(events.filter(e => e.generation === chatId)).toHaveLength(1)
    expect(launches()).toHaveLength(1)
    expect(events.filter(e => e.failure)).toEqual([])
    expect(errors).toEqual([])
  })
})

test("a live atlas reply paints while heartbeat history and persistence are held", async ({ page }, info) => {
  test.setTimeout(125_000)
  await page.setViewportSize({ width: 1280, height: 844 })
  await withGeneration(page, ["--before-text", "--ping-probe"], async ({ state, child, events }) => {
    const { editor, errors } = state
    const endpoint = "/api/ai/generate"
    const launches = () => events.filter(e => e.method === "POST" && e.request === endpoint)
    const answer = page.getByText(final, { exact: true }).first()
    const ack = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === endpoint)
    await editor.fill(prompt)
    await editor.press("Enter")
    expect((await ack).headers()["x-stream-replay"]).toBe("get")
    await expect.poll(() => events.some(e => e.held === "before-text")).toBe(true)
    await expect.poll(() => receipt(page)).toEqual([{ kind: "turn_accepted", policy: "manual" }])
    expect(launches()).toHaveLength(1)
    await expect(answer).toHaveCount(0)

    // Do not count a history read from mounting or assigning the chat.
    // A cancelled probe can leave this handler waiting after live text wins.
    const gate = Promise.withResolvers<void>()
    const match = (url: URL) => url.pathname === history
    let armed = false
    let held = 0
    const holdHistory = async (route: Route) => {
      if (armed && route.request().method() === "GET") {
        held++
        await gate.promise
      }
      await route.fallback()
    }
    await page.route(match, holdHistory)
    try {
      armed = true
      child.send("ping")
      await expect.poll(() => ({ written: events.some(e => e.ping === "written"), held }))
        .toEqual({ written: true, held: 1 })
      child.send("finish")
      await expect.poll(() => events.find(e => e.held === "before-persist"))
        .toMatchObject({ persistedAssistant: false })
      // An awaited history check stalls here. Neither its GET nor the
      // assistant row is available to paint an answer from a later sync.
      await expect(answer).toBeVisible()
      expect(held).toBe(1)
      expect(events.filter(e => e.finished === endpoint)).toEqual([])
      expect(launches()).toHaveLength(1)
      await page.screenshot({ path: info.outputPath("heartbeat-live.png"), animations: "disabled" })
    } finally {
      armed = false
      gate.resolve()
      if (child.connected) child.send("persist")
      await page.unroute(match, holdHistory)
    }
    await expect.poll(() => events.find(e => e.finished === endpoint), { timeout: 20_000 }).toMatchObject({
      status: 200, models: 1, rows: ["USER", "ASSISTANT"], counts: { usage: 1, quota: 1 },
    })
    await expect.poll(() => receipt(page)).toEqual([])
    await expect(answer).toBeVisible()
    expect(launches()).toHaveLength(1)
    expect(events.filter(e => e.request === endpoint + "/replay" || e.failure)).toEqual([])
    expect(errors).toEqual([])
  })
})
