import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

test.use({ locale: "es-PE", viewport: { width: 1440, height: 900 } })

const url = /\/api\/chats\/workspace-chat$/
const previous = "La edición anterior fija 41 entregas."
const updated = "El acta corregida fija 52 entregas."
const title = "Energía solar"

function history(content: string, id = "workspace-chat") {
  const now = new Date().toISOString()
  return { chat: { id, title, model: "deepseek-v4-flash", createdAt: now, updatedAt: now, messages: [
    { id: "question", chatId: id, role: "USER", content: "¿Cuántas entregas?", createdAt: now },
    { id: "answer", chatId: id, role: "ASSISTANT", content, createdAt: now },
  ] } }
}

function latch() {
  let resolve!: () => void
  const ready = new Promise<void>(done => { resolve = done })
  return { ready, resolve }
}

async function openChat(page: Page) {
  await page.getByTestId("workspace-search-chats").click()
  await page.locator('[data-chat-search-dialog="1"]').getByText(title, { exact: true }).click()
  await expect.poll(() => saved(page)).toBe("workspace-chat")
}

async function fresh(page: Page) {
  await page.locator('[data-sidebar-new-agent="true"]').click()
  await expect.poll(() => saved(page)).toBeNull()
  await expect(page).toHaveURL(/\/agentes$/)
}

function saved(page: Page) {
  return page.evaluate(() => localStorage.getItem("currentChatId"))
}

for (const mode of ["new", "reopened", "not found"] as const) {
  test("a late history response cannot replace the selected view after " + mode, async ({ page }) => {
    const { sent, errors, editor } = await fixture(page)
    const deferred = latch()
    const requested = latch()
    let count = 0
    await page.route(url, async route => {
      if (++count !== 1) return route.fulfill({ json: history(updated) })
      requested.resolve()
      await deferred.ready
      return mode === "not found"
        ? route.fulfill({ status: 404, json: { error: "No disponible" } })
        : route.fulfill({ json: history(previous) })
    })
    await openChat(page)
    await requested.ready
    await fresh(page)
    if (mode !== "new") {
      await openChat(page)
      await expect(page.getByText(updated, { exact: true }).first()).toBeVisible()
    }
    const draft = "Borrador del espacio elegido"
    await editor.fill(draft)
    const late = page.waitForResponse(url)
    deferred.resolve()
    await (await late).finished()
    // Commit a real new draft after the deferred response. Wait for the
    // debounce to write to the correct slot before checking negative state.
    await editor.press("End")
    await editor.press("!")
    const slot = mode === "new" ? "__new__" : "workspace-chat"
    await expect.poll(() => page.evaluate(key =>
      localStorage.getItem("sira:chat-draft:workspace-owner:" + key), slot)).toBe(draft + "!")
    expect(await saved(page)).toBe(mode === "new" ? null : "workspace-chat")
    await expect(editor).toHaveValue(draft + "!")
    await expect(page.getByText(previous, { exact: true })).toHaveCount(0)
    if (mode !== "new") await expect(page.getByText(updated, { exact: true }).first()).toBeVisible()
    expect(count).toBe(mode === "new" ? 1 : 2)
    for (const path of ["/ai/generate", "/chats", "/agent/task"]) expect(sent(path)).toEqual([])
    expect(errors).toEqual([])
  })
}
