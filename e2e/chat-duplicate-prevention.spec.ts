import { expect, test } from "@playwright/test"
import { bubble, open, queueKey, setup } from "./helpers/followup-queue"

for (const method of ["Enter", "double click"]) {
  test("one initial " + method + " dispatch and a deliberate repeat after the answer", async ({ page }) => {
    const state = await setup(page, "text")
    const composer = await open(page)
    const input = composer.locator("textarea")
    const prompt = "Explica brevemente qué significa presupuesto."
    try {
      await input.fill(prompt)
      if (method === "Enter") {
        await input.press("Enter")
        await input.press("Enter")
      } else {
        await composer.locator("button.composer-send-button").dblclick()
      }
      await expect.poll(() => state.calls.length).toBe(1)
      await expect(bubble(page, prompt)).toHaveCount(1)
      await expect(input).toHaveValue("")
      const queued = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), queueKey)
      expect(queued).toEqual([])
    } finally {
      state.releaseFirst()
    }
    await expect(page.getByText(/Primer resultado: la reunión trata/).first()).toBeVisible()
    expect(state.calls).toHaveLength(1)
    await expect(bubble(page, prompt)).toHaveCount(1)
    await input.fill(prompt)
    await input.press("Enter")
    await expect(page.getByText(/Seguimiento 2 completado/).first()).toBeVisible()
    await expect(bubble(page, prompt)).toHaveCount(2)
    const committed = state.messages.filter(row => row.role === "USER" && row.content === prompt)
    expect(committed.length).toBe(2)
    const keys = committed.map(row => JSON.parse(row.metadata!).idempotencyKey)
    expect(keys.every(key => typeof key === "string" && key.length > 0)).toBeTruthy()
    expect(new Set(keys).size).toBe(2)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(bubble(page, prompt)).toHaveCount(2)
    await expect(page.getByText(/Seguimiento 2 completado/).first()).toBeVisible()
    expect(state.calls).toHaveLength(2)
  })
}
