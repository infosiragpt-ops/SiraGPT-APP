import { expect, test } from "@playwright/test"
import { bubble, chatId, open, setup, type StoredMessage } from "./helpers/followup-queue"

// Every scenario must render messages in a known test conversation. No live
// model, unseeded account, fixed hydration delay or empty DOM can pass this.
for (const width of [390, 1366]) {
  test("persisted repeats stay visible while extra copies collapse at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 })
    const state = await setup(page, "text")
    const prompt = "Resume las conclusiones de la jornada."
    const answer = "La sesión terminó a las cinco."
    const pair = (id: string, key: string, ms: number): StoredMessage[] => {
      const metadata = JSON.stringify({ idempotencyKey: key })
      const timestamp = new Date(Date.parse(state.messages[1].timestamp) + ms).toISOString()
      return [
        { id: "user-" + id, chatId, role: "USER", content: prompt, timestamp, metadata },
        { id: "answer-" + id, chatId, role: "ASSISTANT", content: answer, timestamp, metadata },
      ]
    }
    const first = pair("north", "confirmed-north", 1000)
    const echo = pair("echo", "confirmed-north", 1200)
    const second = pair("south", "confirmed-south", 1350)
    state.messages.push(...first, ...echo, ...second, ...second)
    const ids = ["initial-user", "initial-assistant", "user-north", "answer-north", "user-south", "answer-south"]
    const verify = async () => {
      await expect(bubble(page, prompt)).toHaveCount(2)
      const articles = page.locator("article[data-message-id]")
      await expect(articles).toHaveCount(ids.length)
      const visible = await articles.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-message-id")))
      expect(visible).toEqual(ids)
      expect(new Set(visible).size).toBe(ids.length)
      await expect(articles.filter({ hasText: answer })).toHaveCount(2)
    }
    await open(page)
    await verify()
    await page.reload({ waitUntil: "domcontentloaded" })
    await verify()
    expect(state.calls).toEqual([])
  })
}
