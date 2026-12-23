import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

const owner = "workspace-owner"
const picture = {
  id: "image-1", fileId: "image-1", name: "Sol.png", originalName: "Sol.png",
  url: "/uploads/images/test-sol.png", type: "image", mimeType: "image/png", chatId: "image-home",
}
const chats = [
  { id: "image-home", title: "Observatorio original" },
  { id: "image-team", title: "Plan del equipo" },
  { id: "image-other", title: "Láminas de clase" },
]

async function withImage(page: Page) {
  const state = await fixture(page, "PRO", owner, chats)
  const writes: string[] = []
  const now = new Date().toISOString()
  const row = (index: number) => page.locator('[data-chat-row-id="' + chats[index].id + '"]:visible').first()
  const select = async (index: number) => {
    await row(index).click()
    await expect(row(index)).toHaveAttribute("data-active", "true")
  }
  await page.route("**/uploads/images/test-sol.png", route => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="135"><rect width="320" height="135" fill="#e5eef8"/><circle cx="160" cy="65" r="40" fill="#ffbc3c"/></svg>',
  }))
  await page.route(/\/api\/chats\/image-(?:home|team|other)(?:[/?].*)?$/, route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() !== "GET") {
      writes.push(request.method() + " " + path)
      return route.fulfill({ json: { ok: true } })
    }
    const chat = chats.find(item => path.endsWith("/" + item.id))
    if (!chat) return route.fallback()
    const messages = [
      { id: "q-" + chat.id, role: "USER", content: "Conservar " + chat.title, chatId: chat.id, createdAt: now,
        files: chat.id === picture.chatId ? [picture] : [] },
      { id: "a-" + chat.id, role: "ASSISTANT", content: "Hecho en " + chat.title, chatId: chat.id, createdAt: now },
    ]
    return route.fulfill({ json: { chat: { ...chat, userId: owner, createdAt: now, updatedAt: now, messages } } })
  })
  await select(0)
  const forward = async (viaPicker: boolean) => {
    await page.getByTestId("image-action-chevron").first().click()
    await page.getByRole("menuitem", { name: /Reenviar/ }).click()
    const choices = page.getByTestId("image-action-forward-panel")
    await choices.getByRole("menuitem", { name: viaPicker ? /Enviar a otro chat/ : /Nuevo chat con esta imagen/ }).click()
  }
  return { ...state, forward, writes, row, select }
}

for (const picker of [false, true]) test("forward to a new draft preserves original messages via " +
  (picker ? "destination picker" : "image menu"), async ({ page }, info) => {
  test.setTimeout(100_000)
  await page.setViewportSize({ width: 1366, height: 876 })
  const { errors, sent, editor, writes, row, select, forward } = await withImage(page)
  const unsent = "Conservar estas correcciones para la fuente"
  const response = page.getByText("Hecho en " + chats[0].title, { exact: true })
  await expect(response).toBeVisible()
  await editor.fill(unsent)
  await forward(picker)
  if (picker) await page.getByTestId("image-forward-dialog").getByRole("button", { name: /Crear un nuevo chat/ }).click()
  const banner = page.getByTestId("composer-image-reply-banner")
  await expect.poll(async () => await banner.isVisible() || writes.length > 0).toBe(true)
  expect(writes).toEqual([])
  await expect(banner).toBeVisible()
  await expect(row(0)).toHaveAttribute("data-active", "false")
  await expect(response).toHaveCount(0)
  await expect(editor).toHaveValue("")
  await page.screenshot({ path: info.outputPath("forward.png"), animations: "disabled" })
  await select(0)
  await expect(response).toBeVisible()
  await expect(editor).toHaveValue(unsent)
  await expect(banner).toHaveCount(0)
  expect(writes).toEqual([])
  for (const path of ["/ai/generate", "/chats", "/files/upload", "/ai/generate-image"]) expect(sent(path)).toEqual([])
  expect(errors).toEqual([])
})

for (const leave of [false, true]) test("an image belongs only to the chosen existing chat · " +
  (leave ? "leave before history" : "review then remove"), async ({ page }, info) => {
  test.setTimeout(110_000)
  await page.setViewportSize({ width: 1366, height: 876 })
  const { errors, sent, editor, writes, row, select, forward } = await withImage(page)
  const answer = (i: number) => page.getByText("Hecho en " + chats[i].title, { exact: true })
  const banner = page.getByTestId("composer-image-reply-banner")
  const target = leave ? 2 : 1
  const ownText = "Conservar borrador de " + chats[target].title
  await expect(answer(0)).toBeVisible()
  await select(target)
  await expect(answer(target)).toBeVisible()
  await editor.fill(ownText)
  await select(0)
  await expect(answer(0)).toBeVisible()
  await expect(editor).toHaveValue("")

  const waiting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const path = "/api/chats/image-team"
  await page.route(/\/api\/chats\/image-team(?:\?.*)?$/, async route => {
    if (route.request().method() === "GET") {
      waiting.resolve()
      await release.promise
    }
    return route.fallback()
  })
  await forward(true)
  const dialog = page.getByTestId("image-forward-dialog")
  await dialog.getByRole("button", { name: chats[1].title }).click()
  await expect(dialog).toHaveCount(0)
  await waiting.promise
  const finished = page.waitForEvent("requestfinished", request =>
    new URL(request.url()).pathname === path && request.method() === "GET")
  try {
    if (leave) {
      await select(2)
      await expect(answer(2)).toBeVisible()
      await expect(editor).toHaveValue(ownText)
    }
    await expect(banner).toHaveCount(0)
  } finally { release.resolve() }
  await finished
  if (!leave) {
    await expect(banner).toBeVisible()
    await expect(banner).toHaveCount(1)
    await expect(editor).toHaveValue(ownText)
    await banner.getByRole("button", { name: "Cancelar respuesta a imagen" }).click()
  }
  await expect(row(target)).toHaveAttribute("data-active", "true")
  await expect(answer(target)).toBeVisible()
  await page.screenshot({ path: info.outputPath("destination.png"), animations: "disabled" })
  await expect(editor).toHaveValue(ownText)
  await expect(banner).toHaveCount(0)
  await expect(page.locator(".composer-attachment-rail")).toHaveCount(0)
  expect(writes).toEqual([])
  for (const endpoint of ["/ai/generate", "/agent/task", "/chats", "/files/upload", "/ai/generate-image"]) {
    expect(sent(endpoint)).toEqual([])
  }
  expect(errors).toEqual([])
})
