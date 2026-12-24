import { expect, test, type Page, type Route } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

/**
 * The image tools on the real screen, from the picture to the new version.
 * Only the image model is simulated: what counts here is what the person sees
 * from the moment an edit is sent, and what the server receives.
 */
test.describe.configure({ timeout: 120_000 })
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })

const CHAT = "shoes-chat"
const COLORS: Record<string, string> = { negras: "#27272a", nuevas: "#7c3aed" }
const drawing = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">
  <rect width="800" height="600" fill="#f4f4f5"/><rect x="90" y="420" width="620" height="40" rx="20" fill="#d4d4d8"/>
  <path d="M100 420q10-120 60-190l90 50q60-20 90-60l120 100q70 50 210 60 40 10 40 40z" fill="${color}"/></svg>`

async function openPicture(page: Page) {
  const state = await fixture(page, "PRO", "workspace-owner", [{ id: CHAT, title: "Zapatillas" }])
  const picture = (name: string) => ({
    id: name, fileId: name, type: "image", mimeType: "image/png", name: `${name}.png`,
    url: `/uploads/images/${name}.png`, width: 800, height: 600, aspectRatio: "4:3", chatId: CHAT,
  })
  const row = (id: string, role: string, content: string, files: unknown[] = []) =>
    ({ id, role, content, chatId: CHAT, timestamp: new Date().toISOString(), files: JSON.stringify(files) })
  const messages = [
    row("q1", "USER", "crea unas zapatillas negras"),
    row("a1", "ASSISTANT", picture("negras").url, [picture("negras")]),
  ]
  const drawn: any[] = []
  let answer!: (fail?: boolean) => void
  await page.route("**/uploads/images/*.png", route => route.fulfill({
    contentType: "image/svg+xml", body: drawing(COLORS[new URL(route.request().url()).pathname.match(/([a-z]+)\.png$/)![1]] ?? "#a1a1aa"),
  }))
  await page.route(`**/api/chats/${CHAT}`, route => route.request().method() === "GET"
    ? route.fulfill({ json: { chat: { id: CHAT, title: "Zapatillas", userId: "workspace-owner", messages } } })
    : route.fallback())
  await page.route("**/api/images/assets/negras", (route: Route) => {
    const body = route.request().postDataJSON()
    return route.fulfill({ json: { chatId: CHAT, messageId: "a1", files: [{ ...picture("negras"), comments: body.comments }] } })
  })
  await page.route("**/api/ai/generate-image", async (route: Route) => {
    const body = route.request().postDataJSON()
    drawn.push(body)
    const failed = await new Promise<boolean>(resolve => { answer = (fail = false) => resolve(fail) })
    if (failed) return route.fulfill({ status: 502, json: { error: "El modelo de imagen no respondió. Inténtalo de nuevo.", code: "image_generation_failed" } })
    messages.push(row(`q${messages.length}`, "USER", body.userText || body.prompt), row(`a${messages.length + 1}`, "ASSISTANT", picture("nuevas").url, [picture("nuevas")]))
    return route.fulfill({ json: { files: [picture("nuevas")], messageId: messages.at(-1)!.id, chatId: CHAT } })
  })
  await page.locator(`[data-chat-row-id="${CHAT}"]:visible`).first().click()
  await page.locator('img[src*="/uploads/images/negras.png"]').click()
  await page.getByRole("button", { name: "Editar imagen", exact: true }).click()
  const viewer = page.getByTestId("image-viewer")
  const words = viewer.getByRole("textbox", { name: /Describir ediciones|Escribir comentario/ })
  await expect(words).toBeVisible()
  const card = page.getByTestId("image-generation-frame")
  return {
    ...state, viewer, words, card, drawn, answer: (fail?: boolean) => answer(fail),
    /** The request and the picture on its way, both on screen, with nothing over them. */
    async asked(text: string) {
      await expect(viewer).toHaveCount(0)
      const bubble = page.locator(".msg--user").filter({ hasText: text }).last()
      await expect(bubble).toBeInViewport()
      await expect(card).toBeInViewport({ ratio: 0.9 })
      await expect(card).toContainText("Editando")
      await expect.poll(() => drawn.length).toBeGreaterThan(0)
    },
    async drag() {
      const box = (await viewer.getByTestId("image-viewer-image").boundingBox())!
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7, { steps: 6 })
      await page.mouse.up()
    },
  }
}

test("an edit sent from the viewer shows the request and the new picture loading at once", async ({ page }, info) => {
  const { viewer, words, card, drawn, answer, asked, errors } = await openPicture(page)
  await words.fill("las zapatillas de color morado")
  await page.screenshot({ path: info.outputPath("1-visor.png") })
  await viewer.getByRole("button", { name: "Enviar edición" }).click()
  await asked("las zapatillas de color morado")
  await page.screenshot({ path: info.outputPath("2-cargando.png") })
  expect(drawn).toEqual([expect.objectContaining({ prompt: "las zapatillas de color morado", chatId: CHAT, fileId: "negras", operation: "edit" })])
  expect(drawn[0]).not.toHaveProperty("userText")
  answer()
  await expect(card).toHaveCount(0)
  await expect(page.locator('img[src*="/uploads/images/nuevas.png"]')).toBeInViewport()
  await expect(page.locator(".msg--user").filter({ hasText: "color morado" })).toHaveCount(1)
  await page.screenshot({ path: info.outputPath("3-lista.png") })
  expect(errors).toEqual([])
})

const tools: { name: string; use: (editor: Awaited<ReturnType<typeof openPicture>>) => Promise<void>; bubble: string; sent: Record<string, unknown> }[] = [
  {
    name: "Quitar fondo", bubble: "Quita el fondo", sent: { operation: "edit", background: "transparent" },
    use: ({ viewer }) => viewer.getByRole("button", { name: "Quitar fondo" }).click(),
  },
  {
    name: "Borrar con el pincel", bubble: "Borra la zona marcada",
    sent: { operation: "edit", selection: expect.objectContaining({ width: expect.any(Number) }), maskDataUrl: expect.stringMatching(/^data:image\/png;base64,/), userText: "Borra la zona marcada" },
    use: async ({ viewer, drag }) => {
      await viewer.getByRole("button", { name: "Borrar", exact: true }).click()
      await viewer.getByRole("button", { name: "Pincel" }).click()
      await drag()
      await viewer.getByRole("button", { name: "Borrar selección" }).click()
    },
  },
  {
    name: "Borrar un rectángulo y decir qué va ahí", bubble: "pon un gato dormido",
    sent: { operation: "edit", prompt: "pon un gato dormido", maskDataUrl: expect.stringMatching(/^data:image\/png;base64,/) },
    use: async ({ viewer, words, drag }) => {
      await viewer.getByRole("button", { name: "Borrar", exact: true }).click()
      await viewer.getByRole("button", { name: "Rectángulo" }).click()
      await drag()
      await words.fill("pon un gato dormido")
      await viewer.getByRole("button", { name: "Aplicar edición a la zona" }).click()
    },
  },
  {
    name: "Tamaño", bubble: "Cambia el formato a 16:9", sent: { operation: "reframe", aspectRatio: "16:9" },
    use: async ({ viewer }) => {
      await viewer.getByRole("button", { name: "Tamaño", exact: true }).click()
      await viewer.getByRole("button", { name: "16:9" }).click()
      await viewer.getByRole("button", { name: "Aplicar tamaño" }).click()
    },
  },
  {
    name: "Anotar con palabras", bubble: "aquí un cordón rojo",
    sent: { operation: "edit", userText: "aquí un cordón rojo", prompt: expect.stringMatching(/aquí un cordón rojo[\s\S]*Zona marcada por el usuario/) },
    use: async ({ viewer, words, drag }) => {
      await viewer.getByRole("button", { name: "Anotar", exact: true }).click()
      await drag()
      await words.fill("aquí un cordón rojo")
      await viewer.getByRole("button", { name: "Editar lo marcado" }).click()
    },
  },
  {
    name: "Comentar y aplicar", bubble: "Aplica mi comentario: «suela blanca».",
    sent: { operation: "edit", prompt: expect.stringMatching(/suela blanca \(en el punto \d+ % desde la izquierda, \d+ % desde arriba\)/) },
    use: async ({ viewer, words }) => {
      await viewer.getByRole("button", { name: "Comentar", exact: true }).click()
      await viewer.getByTestId("image-viewer-image").click()
      await words.fill("suela blanca")
      await viewer.getByRole("button", { name: "Guardar comentario" }).click()
      await expect(viewer.getByText("Comentario guardado.")).toBeVisible()
      await viewer.getByRole("button", { name: "Comentar", exact: true }).click()
      await viewer.getByRole("button", { name: "Aplicar comentario" }).click()
    },
  },
]

for (const { name, use, bubble, sent } of tools) test(`${name}: the request is in the chat at once and the picture arrives`, async ({ page }) => {
  const editor = await openPicture(page)
  await use(editor)
  await editor.asked(bubble)
  expect(editor.drawn).toEqual([expect.objectContaining({ chatId: CHAT, fileId: "negras", ...sent })])
  editor.answer()
  await expect(editor.card).toHaveCount(0)
  await expect(page.locator('img[src*="/uploads/images/nuevas.png"]')).toBeInViewport()
  await expect(page.locator(".msg--user").filter({ hasText: bubble })).toHaveCount(1)
  expect(editor.errors).toEqual([])
})

test("an edit that fails says so and goes again as it was; a stopped one leaves the chat free", async ({ page }) => {
  const { viewer, words, card, drawn, answer, asked } = await openPicture(page)
  await words.fill("con cordones dorados")
  await viewer.getByRole("button", { name: "Enviar edición" }).click()
  await asked("con cordones dorados")
  answer(true)
  await expect(card).toHaveCount(0)
  const { streamId: _first, ...request } = drawn[0]
  await page.getByRole("button", { name: /Reintentar/ }).last().click()
  await expect(card).toBeInViewport()
  await expect.poll(() => drawn.length).toBe(2)
  expect(drawn[1]).toMatchObject(request)
  await expect(page.locator(".msg--user").filter({ hasText: "cordones dorados" })).toHaveCount(1)
  await page.getByRole("button", { name: /Detener/ }).last().click()
  await expect(card).toHaveCount(0)
  await expect(page.locator(".msg--user").filter({ hasText: "cordones dorados" })).toHaveCount(1)
})

test("an edit started in the library opens the chat of the picture and draws it there", async ({ page }) => {
  const { viewer, card, drawn, answer, asked } = await openPicture(page)
  await page.route("**/api/library/media-library**", route => route.fulfill({ json: {
    currentPage: 1, totalPages: 1, items: [{ type: "image", id: "negras", fileId: "negras", chatId: CHAT, messageId: "a1",
      url: "/uploads/images/negras.png", filename: "negras.png", prompt: "zapatillas negras", timestamp: new Date().toISOString() }],
  } }))
  await page.goto("/library", { waitUntil: "domcontentloaded" })
  await page.locator('img[src*="/uploads/images/negras.png"]').first().click()
  await viewer.getByRole("textbox", { name: "Describir ediciones" }).fill("las zapatillas de color morado")
  await viewer.getByRole("button", { name: "Enviar edición" }).click()
  await asked("las zapatillas de color morado")
  expect(new URL(page.url()).pathname).toMatch(/^\/agentes/)
  // At the end of the conversation it belongs to, not in the middle of it.
  const top = async (selector: string, hasText?: string) => (await page.locator(selector).filter({ hasText }).first().boundingBox())!.y
  const order = [await top(".msg--user", "crea unas"), await top("img[alt^=Generated]"), await top(".msg--user", "color morado"), await top("[data-testid=image-generation-frame]")]
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(drawn).toEqual([expect.objectContaining({ prompt: "las zapatillas de color morado", chatId: CHAT, fileId: "negras", operation: "edit" })])
  answer()
  await expect(card).toHaveCount(0)
  await expect(page.locator('img[src*="/uploads/images/nuevas.png"]')).toBeInViewport()
})
