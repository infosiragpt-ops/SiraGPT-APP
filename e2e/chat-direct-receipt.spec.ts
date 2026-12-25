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
    const recents = page.locator('#sidebar-recent-chats-toolbar [aria-controls="sidebar-recent-chats-content"] > span').first()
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

test("a reload in the middle of an answer shows it again, with its question, and asks nothing twice", async ({ page }, info) => {
  test.setTimeout(135_000)
  await page.setViewportSize({ width: 320, height: 740 })
  await withGeneration(page, ["--before-text"], async ({ state, child, events }) => {
    const { editor, errors } = state
    const launches = () => events.filter(e => e.method === "POST" && e.request === "/api/ai/generate")
    const follows = () => events.filter(e => e.method === "GET" && e.request === "/api/ai/generate/replay")
    const question = page.locator(".chat-user-bubble-inner").filter({ hasText: prompt })
    const answer = page.getByText(final, { exact: true }).first()
    const stop = page.getByRole("button", { name: "Detener generación" })
    const ack = page.waitForResponse(r => new URL(r.url()).pathname === "/api/ai/generate")
    await editor.fill(prompt)
    await editor.press("Enter")
    expect((await ack).headers()["x-stream-replay"]).toBe("get")
    await expect.poll(() => events.some(e => e.held === "before-text")).toBe(true)
    expect(await receipt(page)).toEqual([{ kind: "turn_accepted", policy: "manual" }])
    // Expire the first tab's 150 s lease without rewriting its entry.
    await page.clock.setFixedTime(new Date(Date.now() + 180_000))
    await page.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded" })
    await expect(editor).toBeVisible({ timeout: 45_000 })
    await expect(question).toHaveCount(1, { timeout: 20_000 })
    await expect(question).toBeVisible()
    await expect(stop).toBeVisible()
    await expect.poll(follows).toHaveLength(1)
    expect(follows()[0]).toMatchObject({ resumed: true, position: 0 })
    // Neither the lost page's draft nor a reconnection may ask again. Advance
    // past any retry backoff: a fixed Date.now would mask a delayed POST.
    await page.clock.setFixedTime(new Date(Date.now() + 265_000))
    await page.evaluate(() => window.dispatchEvent(new Event("online")))
    await expect(page.getByRole("button", { name: "Comprobar entrega", exact: true })).toHaveCount(0)
    const draft = "Trabaja ahora sobre el segundo párrafo."
    await editor.fill(draft)
    await page.screenshot({ path: info.outputPath("live.png"), animations: "disabled" })
    child.send("finish")
    await expect(answer).toBeVisible({ timeout: 30_000 })
    await expect(stop).toHaveCount(0)
    await expect.poll(() => receipt(page)).toEqual([])
    await expect(question).toHaveCount(1)
    await expect(editor).toHaveValue(draft)
    await expect.poll(() => events.findLast(e => e.finished === "/api/ai/generate/replay"))
      .toMatchObject({ status: 200, models: 1, rows: ["USER", "ASSISTANT"] })
    // Saved: another reload shows the same pair, with nothing left to follow.
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(answer).toBeVisible({ timeout: 45_000 })
    await expect(question).toHaveCount(1)
    await expect(stop).toHaveCount(0)
    expect(follows()).toHaveLength(1)
    expect(launches()).toHaveLength(1)
    expect(events.filter(e => e.generation === chatId)).toHaveLength(1)
    expect(events.filter(e => e.failure)).toEqual([])
    expect(errors).toEqual([])
  })
})

test("another device that opens the chat shows the answer as it is written", async ({ page, browser }) => {
  test.setTimeout(135_000)
  await withGeneration(page, ["--interrupt"], async ({ state, child, events, join }) => {
    const first = page.getByText("Primera parte.", { exact: true }).first()
    const whole = "Primera parte. " + final
    await state.editor.fill(prompt)
    await state.editor.press("Enter")
    await expect(first).toBeVisible({ timeout: 30_000 })
    const elsewhere = await browser.newContext({ viewport: { width: 390, height: 844 } })
    try {
      const phone = await elsewhere.newPage()
      const { editor, errors } = await join(phone)
      await phone.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded" })
      await expect(editor).toBeVisible({ timeout: 45_000 })
      const question = phone.locator(".chat-user-bubble-inner").filter({ hasText: prompt })
      await expect(question).toHaveCount(1, { timeout: 20_000 })
      await expect(phone.getByText("Primera parte.", { exact: true }).first()).toBeVisible()
      await expect(phone.getByRole("button", { name: "Detener generación" })).toBeVisible()
      child.send("finish")
      for (const seen of [page, phone]) {
        await expect(seen.getByText(whole, { exact: true }).first()).toBeVisible({ timeout: 30_000 })
        await expect(seen.getByRole("button", { name: "Detener generación" })).toHaveCount(0)
      }
      await expect(question).toHaveCount(1)
      expect(errors).toEqual([])
    } finally {
      await elsewhere.close()
    }
    expect(events.filter(e => e.method === "POST" && e.request === "/api/ai/generate")).toHaveLength(1)
    expect(events.filter(e => e.method === "GET" && e.request === "/api/ai/generate/replay")).toHaveLength(1)
    expect(events.filter(e => e.generation === chatId)).toHaveLength(1)
    expect(events.filter(e => e.failure)).toEqual([])
    expect(state.errors).toEqual([])
  })
})

const next = "¿Qué limitaciones tiene ese estudio?"
const queue = history + "/queue"

test("a message that waits leaves with its page closed, once the answer before it ends", async ({ page, browser }, info) => {
  test.setTimeout(135_000)
  await withGeneration(page, ["--interrupt"], async ({ state, child, events, join }) => {
    const launches = () => events.filter(e => e.method === "POST" && e.request === "/api/ai/generate")
    await state.editor.fill(prompt)
    await state.editor.press("Enter")
    await expect(page.getByText("Primera parte.", { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await state.editor.fill(next)
    await state.editor.press("Enter")
    await expect.poll(() => events.some(e => e.finished === queue && e.status === 200), { timeout: 15_000 }).toBe(true)
    await page.close()
    expect(launches()).toHaveLength(1)
    child.send("finish")
    await expect.poll(() => events.findLast(e => e.finished === "/api/ai/generate")?.rows, { timeout: 45_000 })
      .toEqual(["USER", "ASSISTANT", "USER", "ASSISTANT"])
    const elsewhere = await browser.newContext({ viewport: { width: 390, height: 844 } })
    try {
      const phone = await elsewhere.newPage()
      const { editor, errors } = await join(phone)
      await phone.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded" })
      await expect(editor).toBeVisible({ timeout: 45_000 })
      await expect(phone.locator(".chat-user-bubble-inner")).toHaveText([prompt, next], { timeout: 20_000 })
      await expect(phone.getByRole("button", { name: "Detener generación" })).toHaveCount(0)
      await phone.screenshot({ path: info.outputPath("answered.png"), animations: "disabled" })
      expect(errors).toEqual([])
    } finally {
      await elsewhere.close()
    }
    expect(launches()).toHaveLength(2)
    expect(events.filter(e => e.failure)).toEqual([])
  })
})

test("after a reload the messages that waited go on by themselves, once each", async ({ page }, info) => {
  test.setTimeout(135_000)
  await withGeneration(page, ["--interrupt"], async ({ state, child, events }) => {
    const { editor, errors } = state
    const launches = () => events.filter(e => e.method === "POST" && e.request === "/api/ai/generate")
    const asked = page.locator(".chat-user-bubble-inner")
    await editor.fill(prompt)
    await editor.press("Enter")
    await expect(page.getByText("Primera parte.", { exact: true }).first()).toBeVisible({ timeout: 30_000 })
    await editor.fill(next)
    await editor.press("Enter")
    await expect.poll(() => events.some(e => e.finished === queue && e.status === 200), { timeout: 15_000 }).toBe(true)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(page.getByRole("button", { name: "Detener generación" })).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText("Primera parte.", { exact: true }).first()).toBeVisible({ timeout: 20_000 })
    await expect(asked.filter({ hasText: next })).toHaveCount(1)
    await page.screenshot({ path: info.outputPath("waiting.png"), animations: "disabled" })
    child.send("finish")
    await expect.poll(launches, { timeout: 12_000 }).toHaveLength(2)
    await expect(page.getByText("Primera parte. " + final, { exact: true })).toHaveCount(2, { timeout: 30_000 })
    await expect(asked).toHaveText([prompt, next])
    await expect(page.getByRole("button", { name: "Detener generación" })).toHaveCount(0)
    // Nobody else sends it later.
    await page.waitForTimeout(20_000)
    expect(launches()).toHaveLength(2)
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
