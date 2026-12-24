import { expect, type Page } from "@playwright/test"
import { test, workspace } from "./helpers/workspace-http"

test.describe.configure({ timeout: 90_000 })
test.use({ locale: "es-PE" })

const fragment = "La estación del valle publica un informe mensual."
const answer = [fragment, "Se registran horas de sol para el informe. ".repeat(38), "Al cierre del mes", fragment,
  "Comparar con el año anterior."].join("\n\n")
const short = "Mostrar los resultados en una tabla breve."

async function open(page: Page, api: string, content: string) {
  const state = await workspace(page, api)
  const now = new Date().toISOString()
  const chatId = "workspace-chat"
  const chat = { id: chatId, title: "Informe del valle", model: "deepseek-v4-flash", createdAt: now, updatedAt: now, messages: [
    { id: "q1", chatId, role: "USER", content: "Resume el informe del valle", createdAt: now },
    { id: "r1", chatId, role: "ASSISTANT", content, createdAt: now },
  ] }
  const calls: { body: unknown; account?: string }[] = []
  page.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/memory") {
      calls.push({ body: req.postDataJSON(), account: req.headers()["x-memory-account"] })
    }
  })
  await page.route(/\/api\/chats(?:\/workspace-chat)?(?:\?.*)?$/, route =>
    route.fulfill({ json: new URL(route.request().url()).pathname.endsWith(chatId) ? { chat } : { chats: [chat] } }))
  await page.goto("/agentes?id=" + chatId, { waitUntil: "domcontentloaded" })
  const menu = page.getByRole("toolbar", { name: "Acciones del mensaje" }).getByRole("button", { name: "Más acciones" })
  await expect(menu).toHaveCount(1)
  await state.editor.fill("Borrador intacto")
  await state.editor.blur()
  const dialog = page.getByRole("dialog", { name: "Guardar en memoria" })
  const show = async () => {
    await menu.click()
    await page.getByRole("menuitem", { name: "Recordar esto" }).click()
    await expect(dialog).toBeVisible()
  }
  await show()
  return { ...state, calls, dialog, show, menu, draft: dialog.getByRole("textbox", { name: "Texto del recuerdo" }),
    save: dialog.getByRole("button", { name: "Guardar en memoria" }) }
}

for (const width of [1366, 390]) test("review a repeated passage before sending a single memory at " + width, async ({ page, local, request }, info) => {
  await page.setViewportSize({ width, height: width > 400 ? 900 : 844 })
  const { api, events } = local
  const { editor, errors, calls, dialog, menu, show, draft, save } = await open(page, api, answer)
  const read = async (headers = {}) => (await (await request.get(api + "/memory", { headers })).json()).entries
  const source = dialog.getByRole("textbox", { name: "Respuesta original" })
  await expect(source).toHaveValue(answer)
  await expect(source).toHaveAttribute("aria-readonly", "true")
  await expect(draft).toHaveValue("")
  await expect(save).toBeDisabled()
  await expect(dialog.getByRole("button", { name: "Usar selección" })).toBeDisabled()
  await draft.fill("Descartar esta frase.")
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(menu).toBeFocused()
  expect(calls).toEqual([])
  await show()
  await expect(draft).toHaveValue("")
  const last = answer.lastIndexOf(fragment)
  await source.focus()
  await source.press("Control+Home")
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight")
  await expect(source).toBeFocused()
  expect(await source.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 6])
  await page.keyboard.type("X")
  await page.keyboard.press("Backspace")
  await expect(source).toHaveValue(answer)
  expect(await source.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 6])
  await dialog.getByRole("button", { name: "Usar selección" }).click()
  await expect(draft).toHaveValue("La est")
  await source.focus()
  await source.evaluate((el: HTMLTextAreaElement, pos) => el.setSelectionRange(pos, pos + 402), 38)
  await expect(dialog.getByRole("button", { name: "Usar selección" })).toBeDisabled()
  await expect(dialog.getByText("Acorta la selección a 400 caracteres.")).toBeVisible()
  await expect(draft).toHaveValue("La est")
  await source.evaluate((el: HTMLTextAreaElement, pos) => el.setSelectionRange(pos.start, pos.end), { start: last, end: answer.length })
  expect(await source.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(last)
  await dialog.getByRole("button", { name: "Usar selección" }).click()
  await expect(draft).toHaveValue(fragment + " Comparar con el año anterior.")
  await draft.fill("á".repeat(401))
  await expect(save).toBeDisabled()
  await expect(dialog).toContainText("401/400")
  await draft.fill("á".repeat(400))
  await expect(save).toBeEnabled()
  await draft.fill("Al cierre del mes,    comparar el informe del valle\ncon el año anterior.")
  await dialog.getByRole("combobox", { name: "Categoría del recuerdo" }).selectOption("work")
  expect(calls).toHaveLength(0)
  expect(await read()).toHaveLength(0)
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: info.outputPath("review-" + width + ".png") })
  await save.click()
  await expect(dialog).toBeHidden()
  await expect(editor).toHaveValue("Borrador intacto")
  const body = { text: "Al cierre del mes, comparar el informe del valle con el año anterior.", category: "work" }
  expect(calls).toEqual([{ body, account: "workspace-owner" }])
  expect(events.filter(e => e.method === "POST" && e.request === "/api/memory")).toHaveLength(1)
  expect(await read()).toEqual([expect.objectContaining(body)])
  expect(await read({ "x-test-viewer": "other" })).toHaveLength(0)
  expect(errors).toEqual([])
})

test("cancel, reject a changed account and retry a short answer without creating twins", async ({ page, request, local }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const { api } = local
  const { calls, errors, dialog, show, draft, save } = await open(page, api, short)
  await expect(draft).toHaveValue(short)
  await dialog.getByRole("button", { name: "Cancelar" }).click()
  expect(calls).toHaveLength(0)
  await show()
  await draft.fill("No")
  await expect(save).toBeDisabled()
  await draft.fill(short)
  await page.route(/\/api\/memory$/, route => route.request().method() === "POST"
    ? route.fallback({ headers: { ...route.request().headers(), "x-test-viewer": "other" } }) : route.fallback(), { times: 1 })
  await save.click()
  await expect(dialog.getByRole("alert")).toContainText(/cuenta/)
  await expect(draft).toHaveValue(short)
  expect(calls).toHaveLength(1)
  for (const headers of [undefined, { "x-test-viewer": "other" }]) {
    expect((await (await request.get(api + "/memory", { headers })).json()).entries).toHaveLength(0)
  }
  await save.click()
  await expect(dialog).toBeHidden()
  await show()
  await save.click()
  await expect(dialog).toBeHidden()
  expect(calls).toHaveLength(3)
  expect((await (await request.get(api + "/memory")).json()).entries).toEqual([
    expect.objectContaining({ text: short, category: "knowledge" }),
  ])
  expect(errors).toEqual([])
})
