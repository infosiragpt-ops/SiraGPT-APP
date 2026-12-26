import { expect, test, type Page, type Route } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

/**
 * The image tools on the real screen, from the picture to the new version.
 * Only the server is simulated, as it works: the request is saved with a card
 * and answered at once, and the picture arrives later. What counts here is what
 * the person sees from the moment an edit is sent, and what the server receives.
 */
test.describe.configure({ timeout: 120_000 })
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 })

const CHAT = "shoes-chat"
const OTHER = "another-chat"
const COLORS: Record<string, string> = { negras: "#27272a", nuevas: "#7c3aed" }
const drawing = (color: string, [width, height] = [800, 600]) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 800 600" preserveAspectRatio="xMidYMid slice">
  <rect width="800" height="600" fill="#f4f4f5"/><rect x="90" y="420" width="620" height="40" rx="20" fill="#d4d4d8"/>
  <path d="M100 420q10-120 60-190l90 50q60-20 90-60l120 100q70 50 210 60 40 10 40 40z" fill="${color}"/></svg>`

async function openPicture(page: Page) {
  const state = await fixture(page, "PRO", "workspace-owner", [{ id: CHAT, title: "Zapatillas" }, { id: OTHER, title: "Otra conversación" }])
  const picture = (name: string) => ({
    id: name, fileId: name, type: "image", mimeType: "image/png", name: `${name}.png`,
    url: `/uploads/images/${name}.png`, width: 800, height: 600, aspectRatio: "4:3", chatId: CHAT,
    next: name === "negras" ? ["Hazlas para estado de WhatsApp", "Con cordones dorados"] : ["Ahora de noche"],
  })
  const row = (id: string, role: string, content: string, files: unknown[] = [], metadata?: Record<string, unknown>) =>
    ({ id, role, content, chatId: CHAT, timestamp: new Date().toISOString(), files: JSON.stringify(files), metadata })
  const messages = [
    row("q1", "USER", "crea unas zapatillas negras"),
    row("a1", "ASSISTANT", picture("negras").url, [picture("negras")]),
  ]
  const drawn: any[] = []
  // The task of the last picture asked for.
  const task = { id: "", status: "", error: undefined as string | undefined }
  const progress = () => ({
    meta: { taskId: task.id }, steps: [{ id: "direct", label: "Creando la imagen", icon: "thought", status: task.status === "running" ? "running" : task.error ? "error" : "done", toolCalls: [] }],
    artifacts: [], approvals: [], checkpoints: [], qualityGates: [], repairs: [], finalText: "", done: task.status !== "running", error: task.error,
  })
  const work = (status: string, error?: string) => {
    Object.assign(task, { status, error })
    const reply = messages.at(-1)!
    Object.assign(reply, status === "completed"
      ? { content: picture("nuevas").url, files: JSON.stringify([picture("nuevas")]) }
      : { content: "```agent-task-state\n" + JSON.stringify(progress()) + "\n```" })
    Object.assign(reply.metadata!, { status })
  }
  const answer = (fail = false) => fail ? work("error", "El modelo de imagen no respondió. Inténtalo de nuevo.") : work("completed")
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
    task.id = `picture-task-${drawn.length}`
    const { userMessageId, userText, ...request } = body
    if (userMessageId) messages.splice(messages.findIndex(({ id }) => id === userMessageId) + 1)
    else messages.push(row(`q${task.id}`, "USER", userText || body.prompt))
    const metadata = { source: "agent-task", kind: "image", taskId: task.id, picture: { aspectRatio: "800:600", imageCount: 1, sourceUrl: picture("negras").url, request: { ...request, userText } } }
    messages.push(row(`a${task.id}`, "ASSISTANT", "", [], metadata))
    work("running")
    const reply = messages.at(-1)!
    return route.fulfill({ status: 202, json: { ok: true, taskId: task.id, chatId: CHAT, userMessageId: messages.at(-2)!.id, assistantMessageId: reply.id, content: reply.content, metadata } })
  })
  await page.route("**/api/agent/task/*/events?*", route => route.fulfill({ json: { ok: true, taskId: task.id, chatId: CHAT, status: task.status, events: [], streamState: progress() } }))
  await page.route("**/api/agent/task/*/cancel", route => { work("cancelled", "aborted"); return route.fulfill({ json: { ok: true, taskId: task.id, status: "cancelled" } }) })
  await page.route(`**/api/chats/${CHAT}/pending-stream`, route => route.fulfill({ json: {
    ok: true, pending: null, activeTasks: task.status === "running" ? [{ taskId: task.id, status: "running" }] : [], latestTask: task.id ? { taskId: task.id, status: task.status } : null,
  } }))
  await page.locator(`[data-chat-row-id="${CHAT}"]:visible`).first().click()
  await page.locator('img[src*="/uploads/images/negras.png"]').click()
  await page.getByRole("button", { name: "Editar imagen", exact: true }).click()
  const viewer = page.getByTestId("image-viewer")
  const words = viewer.getByRole("textbox", { name: /Describir ediciones|Escribir comentario/ })
  await expect(words).toBeVisible()
  const card = page.getByTestId("image-generation-frame")
  return {
    ...state, viewer, words, card, drawn, answer,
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

test("what was foreseen for a picture is asked with one tap, and what was being written stays", async ({ page }, info) => {
  const { viewer, drawn, answer, asked, errors } = await openPicture(page)
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)
  await page.setViewportSize({ width: 402, height: 874 })
  const composer = page.locator("textarea:visible").last()
  await composer.fill("mañana compro unas")
  const next = page.getByRole("group", { name: /^(Qué más hacer con la imagen|What to do next with the picture)$/ })
  await next.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath("previstos.png") })
  await next.getByRole("button", { name: "Hazlas para estado de WhatsApp" }).click()
  await asked("Hazlas para estado de WhatsApp")
  await expect(next).toHaveCount(0)
  await expect(composer).toHaveValue("mañana compro unas")
  expect(drawn).toEqual([expect.objectContaining({ prompt: "Hazlas para estado de WhatsApp", chatId: CHAT, fileId: "negras", operation: "edit" })])
  answer()
  await expect(next.getByRole("button")).toHaveText(["Ahora de noche"])
  expect(errors).toEqual([])
})

test("a picture goes on without its page: it is still taking shape after a reload or another chat, and is asked for once", async ({ page }, info) => {
  const { viewer, words, card, drawn, answer, asked, errors } = await openPicture(page)
  await words.fill("quiero que estas zapatillas estén en 3d")
  await viewer.getByRole("button", { name: "Enviar edición" }).click()
  await asked("estén en 3d")

  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(card).toHaveCount(1, { timeout: 60_000 })
  await asked("estén en 3d")
  await expect(card.locator("img")).toHaveAttribute("src", /\/uploads\/images\/negras\.png$/)
  await page.screenshot({ path: info.outputPath("tras-recargar.png") })

  await page.locator(`[data-chat-row-id="${OTHER}"]:visible`).first().click()
  await expect(card).toHaveCount(0)
  await page.locator(`[data-chat-row-id="${CHAT}"]:visible`).first().click()
  await asked("estén en 3d")
  answer()
  await expect(page.locator('img[src*="/uploads/images/nuevas.png"]')).toBeInViewport()
  await expect(card).toHaveCount(0)
  await expect(page.locator(".msg--user").filter({ hasText: "estén en 3d" })).toHaveCount(1)
  expect(drawn).toHaveLength(1)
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

test("an edit that fails says so and goes again as it was; a stopped one leaves the chat free", async ({ page }, info) => {
  const { viewer, words, card, drawn, answer, asked } = await openPicture(page)
  await words.fill("con cordones dorados")
  await viewer.getByRole("button", { name: "Enviar edición" }).click()
  await asked("con cordones dorados")
  answer(true)
  await expect(card).toHaveCount(0)
  await expect(page.getByText("El modelo de imagen no respondió.").first()).toBeVisible()
  await page.screenshot({ path: info.outputPath("fallo.png") })
  const { userText: _words, ...request } = drawn[0]
  const again = page.getByRole("button", { name: /^(Intentar de nuevo|Try again)$/ })
  await again.click()
  await expect(card).toBeInViewport()
  await expect.poll(() => drawn.length).toBe(2)
  expect(drawn[1]).toMatchObject(request)
  await expect(page.locator(".msg--user").filter({ hasText: "cordones dorados" })).toHaveCount(1)
  await page.getByRole("button", { name: /Detener/ }).last().click()
  await expect(card).toHaveCount(0)
  await expect(page.locator(".msg--user").filter({ hasText: "cordones dorados" })).toHaveCount(1)
  await expect(page.getByText("Tarea detenida por el usuario.").first()).toBeVisible()
  await expect(again).toBeVisible()
  await page.screenshot({ path: info.outputPath("detenida.png") })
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
  const order = [await top(".msg--user", "crea unas"), await top('img[src*="/uploads/images/negras.png"]'), await top(".msg--user", "color morado"), await top("[data-testid=image-generation-frame]")]
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(drawn).toEqual([expect.objectContaining({ prompt: "las zapatillas de color morado", chatId: CHAT, fileId: "negras", operation: "edit" })])
  answer()
  await expect(card).toHaveCount(0)
  await expect(page.locator('img[src*="/uploads/images/nuevas.png"]')).toBeInViewport()
})

/** A chat with a picture in three formats, and the PDF and the SVG that were asked for with them. */
async function openFormats(page: Page, link = "") {
  const state = await fixture(page, "PRO", "workspace-owner", [{ id: CHAT, title: "Zapatillas" }])
  const sizes: Record<string, [number, number]> = {}
  const picture = (name: string, width: number, height: number, label?: string) => {
    sizes[`${name}.png`] = [width, height]
    return { id: name, fileId: name, type: "image", mimeType: "image/png", name: `${name}.png`, url: `/uploads/images/${name}.png`, width, height, prompt: "zapatillas", formatLabel: label }
  }
  const file = (id: string, mimeType: string) => ({ id, fileId: id, type: "document", mimeType, name: `miniatura.${id}`, url: `/uploads/images/miniatura.${id}`, size: 120_000 })
  const answers = [
    [picture("negras", 1024, 1024)],
    [picture("miniatura", 1280, 720, "miniatura de YouTube · 1280 × 720"), picture("historia", 1080, 1920, "historia · 1080 × 1920"),
      picture("portada", 1640, 624, "portada de Facebook · 1640 × 624"), file("pdf", "application/pdf"), file("svg", "image/svg+xml")],
  ]
  const messages = answers.flatMap((files, index) => ["USER", "ASSISTANT"].map((role) => ({
    id: `${role}-${index}`, role, chatId: CHAT, timestamp: new Date().toISOString(),
    content: role === "USER" ? ["crea unas zapatillas", "ahora en miniatura para YouTube, historia y portada, y en pdf y svg"][index] : "",
    files: JSON.stringify(role === "USER" ? [] : files),
  })))
  await page.route("**/uploads/images/*", async route => {
    await new Promise(resolve => setTimeout(resolve, 300)) // the pictures arrive after the text
    return route.fulfill({ contentType: "image/svg+xml", body: drawing("#7c3aed", sizes[new URL(route.request().url()).pathname.split("/").pop()!]) })
  })
  await page.route(`**/api/chats/${CHAT}`, route => route.request().method() === "GET"
    ? route.fulfill({ json: { chat: { id: CHAT, title: "Zapatillas", userId: "workspace-owner", messages } } })
    : route.fallback())
  await page.goto(`/agentes?id=${CHAT}${link}`)
  return state
}

test("a chat opens at its end with every format in its shape, and a link opens it at a picture", async ({ page }, info) => {
  const { errors } = await openFormats(page)
  await expect(page.getByRole("group", { name: "Archivo: miniatura.svg" })).toBeInViewport({ timeout: 60_000 })
  await expect(page.getByRole("group", { name: "Archivo: miniatura.pdf" })).toHaveCount(1)
  // The SVG is a file to download, not one more picture.
  await expect(page.getByTestId("image-action-chevron")).toHaveCount(4)
  for (const [name, shape] of [["miniatura de YouTube", 1280 / 720], ["historia", 1080 / 1920], ["portada de Facebook", 1640 / 624]] as const) {
    const box = (await page.locator("figure").filter({ hasText: name }).locator("img").boundingBox())!
    expect(box.width / box.height).toBeCloseTo(shape, 1)
  }
  await page.screenshot({ path: info.outputPath("formatos.png") })

  await page.goto(`/agentes?id=${CHAT}&message=ASSISTANT-0`)
  await expect(page.locator('img[src*="/uploads/images/negras.png"]')).toBeInViewport({ timeout: 60_000 })
  await expect(page.getByRole("group", { name: "Archivo: miniatura.svg" })).not.toBeInViewport()
  expect(errors).toEqual([])
})

for (const { name, width, height } of [{ name: "computer", width: 1024, height: 640 }, { name: "phone", width: 390, height: 844 }]) {
  test(`the menu of a picture is readable and stays on the screen: ${name}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    const { errors, editor } = await openFormats(page)
    const arrows = page.getByTestId("image-action-chevron")
    await expect(arrows).toHaveCount(4, { timeout: 60_000 })
    // The story is narrow and next to the edge: its menu used to go off the screen.
    for (const index of [2, 3]) {
      await arrows.nth(index).scrollIntoViewIfNeeded()
      await arrows.nth(index).click()
      const menu = page.getByTestId("image-action-menu")
      await expect(menu).toBeVisible()
      await expect.poll(async () => {
        const box = (await menu.boundingBox())!
        return box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height + 1
      }).toBe(true)
      await expect(menu).toHaveCSS("background-color", /^rgb\(/) // no transparency
      const last = menu.getByRole("menuitem", { name: "Descargar" })
      await expect.poll(() => last.evaluate((item) => {
        const { x, y, width: w, height: h } = item.getBoundingClientRect()
        return item.contains(document.elementFromPoint(x + w / 2, y + h / 2)) // nothing over it, neither the message box
      })).toBe(true)
      if (index === 2) await page.screenshot({ path: info.outputPath("menu.png") })
      if (index === 2) await page.keyboard.press("Escape")
      else await menu.getByRole("menuitem", { name: "Responder a esta imagen" }).click()
      await expect(menu).toHaveCount(0)
    }
    await expect(page.getByTestId("composer-image-reply-banner")).toBeVisible()
    await expect(editor).toBeFocused()
    expect(errors).toEqual([])
  })
}

test("a picture of another chat is shown with the answer, live and after a reload, and can be changed from there", async ({ page }, info) => {
  const state = await fixture(page, "PRO", "workspace-owner", [{ id: CHAT, title: "Zapatillas" }])
  const logo = { type: "image", id: "logo", fileId: "logo", url: "/uploads/images/logo.png", name: "logo.png", width: 800, height: 600, formatLabel: "13 dic · Tienda" }
  const row = (id: string, role: string, content: string, files: unknown[] = []) => ({ id, role, content, chatId: CHAT, timestamp: new Date().toISOString(), files: JSON.stringify(files) })
  const messages = [row("q0", "USER", "hola"), row("a0", "ASSISTANT", "¡Hola!")]
  const [asked, drawn]: any[][] = [[], []]
  await page.route("**/uploads/images/*.png", route => route.fulfill({ contentType: "image/svg+xml", body: drawing("#b91c1c") }))
  await page.route(`**/api/chats/${CHAT}`, route => route.request().method() === "GET"
    ? route.fulfill({ json: { chat: { id: CHAT, title: "Zapatillas", userId: "workspace-owner", messages } } }) : route.fallback())
  await page.route("**/api/ai/intent/picture", route => route.fulfill({ json: { kind: "edit", pictureId: "logo" } }))
  await page.route("**/api/ai/generate-image", route => { drawn.push(route.request().postDataJSON()); return route.fulfill({ status: 400, json: { error: "Fin de la prueba." } }) })
  await page.route("**/api/ai/generate", route => {
    const { prompt } = route.request().postDataJSON()
    asked.push(prompt)
    const reply = "Este es el logo que me pasaste el 13 de diciembre."
    messages.push(row("q1", "USER", prompt), row("a1", "ASSISTANT", reply, [logo]))
    const frames = [{ type: "answer_pictures", files: [logo] }, { content: reply }]
    return route.fulfill({ contentType: "text/event-stream", body: `${frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("")}data: [DONE]\n\n` })
  })
  await page.locator(`[data-chat-row-id="${CHAT}"]:visible`).first().click()
  const box = page.locator('[data-testid="chat-composer-surface"]:visible textarea').last()
  const send = async (text: string) => { await box.fill(text); await box.press("Enter") }
  const shown = page.locator(".chat-assistant-message").last()
  const see = async () => {
    await expect(shown.locator('img[src*="/uploads/images/logo.png"]')).toBeInViewport({ timeout: 30_000 })
    await expect(shown).toContainText("Este es el logo que me pasaste el 13 de diciembre.")
    await expect(shown).toContainText("13 dic · Tienda")
    await expect(shown.locator("img[src*='logo.png']")).toHaveCount(1)
  }

  await send("muéstrame el logo que te pasé")
  await see()
  await page.screenshot({ path: info.outputPath("logo-en-la-respuesta.png") })
  await page.reload({ waitUntil: "domcontentloaded" })
  await see()
  expect([asked, drawn]).toEqual([["muéstrame el logo que te pasé"], []])

  // It is the picture in view now.
  await send("ponlo en azul")
  await expect.poll(() => drawn).toEqual([expect.objectContaining({ prompt: "ponlo en azul", fileId: "logo", operation: "edit" })])
  expect(state.errors).toEqual([])
})

// Luis, 2026-12-25: «debemos predecir todo lo que el usuario le pedirá».
const SIGNS = ["Aries", "Tauro", "Géminis", "Cáncer", "Leo", "Virgo", "Libra", "Escorpio", "Sagitario", "Capricornio", "Acuario", "Piscis"]

/** A chat whose words are already read: what each message asks for, and the pictures that the server makes for it. */
async function openSet(page: Page) {
  const state = await fixture(page, "PRO", "workspace-owner", [{ id: CHAT, title: "Zodiaco" }])
  const said: Record<string, object> = {}
  const messages: any[] = []
  const asked: any[] = []
  const videos: any[] = []
  const drawing = { id: "", status: "", pictures: [] as object[], files: [] as object[] }
  const file = (id: string, title: string, more = {}) => ({
    id, fileId: id, title, formatLabel: title, type: "image", mimeType: "image/png", name: `${title}.png`, url: `/uploads/images/${id}.png`, width: 1024, height: 1280, aspectRatio: "4:5", ...more,
  })
  const frame = ({ title, url, aspectRatio }: ReturnType<typeof file>, ready: boolean) => ({ aspectRatio, label: title, ...(ready ? { url } : {}) })
  const card = () => ({
    meta: { taskId: drawing.id }, steps: [{ id: "direct", label: "Creando la imagen", icon: "thought", status: drawing.status, toolCalls: [] }],
    artifacts: [], approvals: [], checkpoints: [], qualityGates: [], repairs: [], finalText: "", done: drawing.status !== "running", pictures: drawing.pictures,
  })
  const save = () => {
    const reply = messages.at(-1)!
    const [first] = drawing.files as Array<{ url: string }>
    Object.assign(reply, drawing.status === "completed" ? { content: first.url, files: JSON.stringify(drawing.files) } : { content: "```agent-task-state\n" + JSON.stringify(card()) + "\n```" })
    reply.metadata.status = drawing.status
  }
  await page.route("**/uploads/images/*.png", route => {
    const [, id] = new URL(route.request().url()).pathname.match(/([^/]+)\.png$/)!
    const hue = [...id].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 7) % 360
    return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1280"><rect width="1024" height="1280" fill="hsl(${hue} 45% 88%)"/><circle cx="512" cy="600" r="300" fill="hsl(${hue} 55% 45%)"/></svg>` })
  })
  await page.route(`**/api/chats/${CHAT}`, route => route.request().method() === "GET"
    ? route.fulfill({ json: { chat: { id: CHAT, title: "Zodiaco", userId: "workspace-owner", messages } } }) : route.fallback())
  await page.route("**/api/ai/intent/picture", route => route.fulfill({ json: said[route.request().postDataJSON().prompt] ?? { kind: null } }))
  await page.route("**/api/ai/models?type=VIDEO", route => route.fulfill({ json: { models: [{ id: "v1", name: "bytedance/seedance-2.0", displayName: "Seedance 2.0", provider: "Fal", type: "VIDEO", isActive: true }] } }))
  await page.route("**/api/ai/generate-video", route => { videos.push(route.request().postDataJSON()); return route.fulfill({ status: 422, json: { error: "El modelo de video no tomó la imagen." } }) })
  await page.route("**/api/ai/generate-image", route => {
    const { userMessageId: _question, ...request } = route.request().postDataJSON()
    asked.push(request)
    Object.assign(drawing, { id: `set-${asked.length}`, status: "running", pictures: [], files: [] })
    const stamp = new Date().toISOString()
    // Each one that changes is seen under its new version (media/picture-card.js).
    const changed = (request.eachFileIds ?? []).map((id: string) => ({ aspectRatio: "4:5", sourceUrl: `/uploads/images/${id}.png` }))
    const metadata = { source: "agent-task", kind: "image", taskId: drawing.id, picture: {
      aspectRatio: "1:1", imageCount: changed.length || Number(/^dame (\d+)/.exec(request.prompt)?.[1] ?? 1), ...(changed.length ? { ...changed[0], formats: changed } : {}),
      ...(request.operation === "again" ? { url: `/uploads/images/${request.fileId}.png` } : {}), request,
    } }
    messages.push({ id: `q-${drawing.id}`, role: "USER", chatId: CHAT, content: request.prompt, files: "[]", timestamp: stamp }, { id: `a-${drawing.id}`, role: "ASSISTANT", chatId: CHAT, files: "[]", timestamp: stamp, metadata })
    save()
    return route.fulfill({ status: 202, json: { ok: true, taskId: drawing.id, chatId: CHAT, userMessageId: `q-${drawing.id}`, assistantMessageId: `a-${drawing.id}`, content: messages.at(-1)!.content, metadata } })
  })
  await page.route("**/api/agent/task/*/events?*", route => route.fulfill({ json: { ok: true, taskId: drawing.id, chatId: CHAT, status: drawing.status, events: [], streamState: card() } }))
  await page.route(`**/api/chats/${CHAT}/pending-stream`, route => route.fulfill({ json: {
    ok: true, pending: null, activeTasks: drawing.status === "running" ? [{ taskId: drawing.id, status: "running" }] : [], latestTask: drawing.id ? { taskId: drawing.id, status: drawing.status } : null,
  } }))
  await page.goto(`/agentes?id=${CHAT}`)
  return {
    ...state, asked, videos, file,
    async send(text: string, verdict: object) {
      said[text] = verdict
      const composer = page.locator("textarea:visible").last()
      await composer.fill(text)
      await composer.press("Enter")
    },
    progress(files: ReturnType<typeof file>[], ready: number) { drawing.pictures = files.map((one, index) => frame(one, index < ready)); save() },
    finish(files: object[]) { Object.assign(drawing, { status: "completed", files }); save() },
  }
}

test("a set: each picture takes its place when it is ready; then all change, one comes back and one moves", async ({ page }, info) => {
  const { asked, videos, file, send, progress, finish, errors } = await openSet(page)
  const signs = SIGNS.map((sign, index) => file(`signo-${index + 1}`, sign))
  const card = page.getByTestId("image-generation-frame")
  const shown = page.locator("figure img")

  await send("dibuja los 12 signos del zodiaco", { kind: "draw" })
  await expect(card).toHaveCount(1)
  progress(signs, 5)
  await expect(card).toHaveCount(12)
  await expect(card.locator("img")).toHaveCount(5)
  await expect(card.nth(4).getByRole("img", { name: "Leo" })).toBeVisible()
  await expect(page.getByText("5 de 12 listas")).toBeInViewport()
  await page.screenshot({ path: info.outputPath("1-naciendo.png") })
  finish(signs.map((sign, index) => ({ ...sign, index: index + 1, count: 12, ...(index ? {} : { next: ["Júntalas en una sola imagen", "Ponlas todas en un PDF"] }) })))
  await expect(card).toHaveCount(0)
  await expect(shown).toHaveCount(12)
  // More than nine go in rows of four, in the same place that each had while it was drawn.
  const places = await Promise.all([0, 1, 2, 3, 4].map(async (index) => (await shown.nth(index).boundingBox())!))
  for (const place of places.slice(1, 4)) expect(place.y).toBeCloseTo(places[0].y, 0)
  expect(places[4].y).toBeGreaterThan(places[0].y + places[0].height)
  await page.screenshot({ path: info.outputPath("2-lista.png"), fullPage: true })

  // Every one of them, over the one it changes.
  const ids = signs.map(({ id }) => id)
  await send("todas en blanco y negro", { kind: "edit", pictureId: ids[0], pictureIds: ids })
  await expect(card).toHaveCount(12)
  await expect(card.first().locator("img")).toHaveAttribute("src", /signo-1\.png$/)
  expect(asked.at(-1)).toMatchObject({ prompt: "todas en blanco y negro", operation: "edit", eachFileIds: ids })
  const grey = signs.map((sign, index) => file(`gris-${index + 1}`, sign.title))
  finish(grey)
  await expect(shown).toHaveCount(24)

  // One of before is here at once, with nothing being drawn.
  await send("vuelve a Leo a color", { kind: "again", pictureId: "signo-5" })
  await expect(card.getByRole("img")).toHaveAttribute("src", /signo-5\.png$/)
  await expect(card).not.toContainText(/Creando|Editando/)
  expect(asked.at(-1)).toMatchObject({ operation: "again", fileId: "signo-5" })
  finish([file("signo-5", "Leo")])
  await expect(card).toHaveCount(0)
  await expect(shown).toHaveCount(25)

  // A video keeps the picture and its shape. One that cannot start gives the message back.
  await send("anímala", { kind: "move", pictureId: "signo-5" })
  await expect.poll(() => videos.length).toBe(1)
  expect(videos[0]).toMatchObject({ prompt: "anímala", aspect_ratio: "9:16", image_urls: [expect.stringMatching(/signo-5\.png$/)] })
  await expect(page.getByText("El modelo de video no tomó la imagen.")).toBeVisible()
  await expect(page.locator("textarea:visible").last()).toHaveValue("anímala")
  await expect(page.locator(".msg--user").filter({ hasText: "anímala" })).toHaveCount(0)
  // The next words are read again: the video tool was not left on.
  await expect(page.getByPlaceholder(/^(?:Escribe un mensaje|Type a message)/)).toBeVisible()
  expect(asked).toHaveLength(3)
  expect(errors).toEqual([])
})

test("a set on the phone: two in a row, and what was foreseen is asked of all of them", async ({ page }, info) => {
  await page.setViewportSize({ width: 402, height: 874 })
  const { asked, file, send, finish, errors } = await openSet(page)
  const logos = ["Moderno", "Clásico", "Minimalista"].map((name, index) => file(`logo-${index + 1}`, name, { width: 1024, height: 1024, aspectRatio: "1:1" }))
  await send("dame 3 logos para mi cafetería", { kind: "draw" })
  // Before and after the server answers.
  await expect(page.getByTestId("image-generation-frame")).toHaveCount(3)
  await expect.poll(() => asked.length).toBe(1)
  await page.waitForTimeout(500)
  await expect(page.getByTestId("image-generation-frame")).toHaveCount(3)
  finish(logos.map((logo, index) => ({ ...logo, ...(index ? {} : { next: ["Júntalas en una sola imagen", "Ponlas todas en un PDF"] }) })))
  const shown = page.locator("figure img")
  await expect(shown).toHaveCount(3)
  const [first, second] = await Promise.all([0, 1].map(async (index) => (await shown.nth(index).boundingBox())!))
  expect(second.y).toBeCloseTo(first.y, 0)
  expect(second.x + second.width).toBeLessThanOrEqual(402)
  await page.getByRole("button", { name: "Ponlas todas en un PDF" }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath("telefono.png") })
  await page.getByRole("button", { name: "Ponlas todas en un PDF" }).click()
  await expect.poll(() => asked.length).toBe(2)
  expect(asked[1]).toMatchObject({ prompt: "Ponlas todas en un PDF", operation: "edit", fileId: "logo-1", referenceFileIds: ["logo-2", "logo-3"] })
  expect(errors).toEqual([])
})

test("a GIF of the pictures of the chat puts them together: no video is paid for", async ({ page }) => {
  const { asked, videos, file, send, finish, errors } = await openSet(page)
  const logos = ["Moderno", "Clásico", "Minimalista"].map((name, index) => file(`logo-${index + 1}`, name))
  await send("dame 3 logos para mi cafetería", { kind: "draw" })
  await expect.poll(() => asked.length).toBe(1)
  finish(logos)
  await expect(page.locator("figure img")).toHaveCount(3)
  // Its first words ask for a new GIF, which is a video. Nobody else reads them here.
  const composer = page.locator("textarea:visible").last()
  await composer.pressSequentially("crea un gif")
  await expect(composer).toHaveAttribute("placeholder", /video/i)
  await composer.pressSequentially(" con estas imágenes")
  await expect(composer).toHaveAttribute("placeholder", /^(?:Escribe un mensaje|Type a message)/)
  await composer.press("Enter")
  await expect.poll(() => asked.length).toBe(2)
  expect(asked[1]).toMatchObject({ prompt: "crea un gif con estas imágenes", operation: "edit", fileId: "logo-1", referenceFileIds: ["logo-2", "logo-3"] })
  expect(videos).toEqual([])
  expect(errors).toEqual([])
})

/** A chat that answers in words, or with what its tools make. `wants` is what the picked model reads in a message. */
async function openTalk(page: Page, wants: (text: string, tool: string | undefined) => string) {
  const state = await fixture(page, "PRO", "workspace-owner", [])
  const chat = { id: "talk-chat", title: "Conversación", userId: "workspace-owner" }
  const saved: any[] = []
  const made: { kind: string; text: string; [key: string]: unknown }[] = []
  const answered: string[] = []
  const asked: string[] = []
  const readers = new Set<string>()
  const lists: string[] = []
  const turn = (prompt: string, reply: object) => {
    const [question, answer] = [`q-${saved.length}`, `a-${saved.length}`]
    const row = { chatId: chat.id, timestamp: new Date().toISOString() }
    saved.push({ ...row, id: question, role: "USER", content: prompt }, { ...row, id: answer, role: "ASSISTANT", content: "", ...reply })
    return { userMessageId: question, assistantMessageId: answer }
  }
  /** What the last answer becomes when its work ends. */
  turn.end = (reply: object) => Object.assign(saved.at(-1), reply)
  const model = (type: string, name: string, displayName: string) => ({ id: `m-${type}`, name, displayName, provider: "Fal", type, isActive: true })
  const catalog: Record<string, object[]> = {
    VIDEO: [model("VIDEO", "bytedance/seedance-2.0", "Seedance 2.0")], MUSIC: [model("MUSIC", "Suno V4", "Suno V4")], VOICE: [model("AUDIO", "ElevenLabs", "ElevenLabs")],
  }
  await page.route("**/api/ai/models?type=*", route => {
    const type = new URL(route.request().url()).searchParams.get("type")!
    if (!catalog[type]) return route.fallback()
    lists.push(type)
    return route.fulfill({ json: { models: catalog[type] } })
  })
  await page.route("**/api/chats", route => route.request().method() === "POST" ? route.fulfill({ json: { chat } }) : route.fallback())
  await page.route("**/api/chats/talk-chat", route => route.request().method() === "GET" ? route.fulfill({ json: { chat: { ...chat, messages: saved } } }) : route.fallback())
  await page.route("**/api/ai/intent/picture", route => {
    const { prompt, model, tool } = route.request().postDataJSON()
    asked.push(prompt)
    readers.add(model)
    return route.fulfill({ json: { kind: wants(prompt, tool) } })
  })
  await page.route("**/api/ai/video-status/**", route => route.fulfill({ json: { operationId: "op", status: "completed", filename: "v.mp4", result: {} } }))
  await page.route("**/api/ai/generate-video", route => {
    const { prompt, chatModel } = route.request().postDataJSON()
    made.push({ kind: "video", ...route.request().postDataJSON(), text: prompt })
    readers.add(chatModel)
    turn(prompt, { content: `Video terminado: «${prompt}»`, files: JSON.stringify([{ type: "video", operationId: "op", status: "completed", filename: "v.mp4", prompt }]) })
    return route.fulfill({ json: { success: true, operationId: "op", filename: "v.mp4", status: "processing" } })
  })
  // A song or a voice is a task of the chat: its card is saved, and its player comes when it ends.
  const cards: Record<string, object> = {}
  for (const [path, kind] of [["generate-music", "music"], ["generate-speech", "speech"]]) {
    await page.route(`**/api/ai/${path}`, route => {
      const body = route.request().postDataJSON()
      made.push({ kind, ...body })
      readers.add(body.chatModel)
      const taskId = `task-${made.length}`
      cards[taskId] = { meta: { taskId }, steps: [], approvals: [], checkpoints: [], qualityGates: [], repairs: [], finalText: "", done: true,
        artifacts: [{ id: `${kind}-${made.length}`, filename: `${kind}-${made.length}.mp3`, mime: "audio/mpeg", format: "mp3", category: "audio", kind, model: body.model, brief: body.text, downloadUrl: "/uploads/audio/a.mp3", sizeBytes: 900 }] }
      const content = "```agent-task-state\n" + JSON.stringify(cards[taskId]) + "\n```"
      const metadata = { source: "agent-task", kind, taskId, status: "completed" }
      return route.fulfill({ status: 202, json: { ok: true, taskId, chatId: chat.id, ...turn(body.text, { content, metadata }), content, metadata } })
    })
  }
  await page.route("**/api/agent/task/*/events?*", route => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2)!
    return route.fulfill({ json: { ok: true, taskId, chatId: chat.id, status: "completed", events: [], streamState: cards[taskId] } })
  })
  await page.route("**/api/ai/generate", route => {
    const { prompt, model } = route.request().postDataJSON()
    answered.push(prompt)
    readers.add(model)
    turn(prompt, { content: `Respuesta ${answered.length}` })
    return route.fulfill({ contentType: "text/event-stream", body: `data: ${JSON.stringify({ content: `Respuesta ${answered.length}` })}\n\ndata: [DONE]\n\n` })
  })
  await page.route("**/api/files/upload", route => route.fulfill({ json: { files: [{ id: "pdf", fileId: "pdf", name: "informe.pdf", originalName: "informe.pdf", mimeType: "application/pdf", type: "application/pdf", size: 900, url: "/uploads/workspace-owner/informe.pdf", userId: "workspace-owner" }] } }))
  await page.goto("/agentes")
  const composer = page.locator("textarea:visible").last()
  const send = async (text: string) => { await composer.pressSequentially(text); await composer.press("Enter") }
  return { ...state, composer, send, turn, made, answered, asked, readers, lists, texts: () => made.map(({ kind, text }) => `${kind}: ${text}`) }
}
const slow = { timeout: 20_000 }

test("after a video the words decide: thanks are answered, «más lento» is another one, and a PDF is welcome", async ({ page }, info) => {
  const { composer, send, made, answered, readers, lists, texts } = await openTalk(page, (text, tool) => tool === "video" && text === "más lento" ? "make" : "words")
  await send("crea un video de un perro corriendo")
  await expect(page.locator("video")).toHaveCount(1, slow)
  await send("gracias")
  await expect(page.getByText("Respuesta 1")).toBeVisible(slow)
  await send("¿qué raza es?")
  await expect(page.getByText("Respuesta 2")).toBeVisible(slow)
  expect([texts(), answered]).toEqual([["video: crea un video de un perro corriendo"], ["gracias", "¿qué raza es?"]])
  await send("más lento")
  await expect(page.locator("video")).toHaveCount(2, slow)
  expect([texts().at(-1), answered.length]).toEqual(["video: más lento", 2])
  // Nobody chose its shape, its length or its sound: the server keeps those of the last video.
  expect(made.at(-1)).toMatchObject({ chosen: [], chatModel: "deepseek-v4-flash" })
  // The model that the person picked reads and answers, not the one of the videos.
  expect([...readers]).toEqual(["deepseek-v4-flash"])
  // The video tool is still on; a document is for the chat.
  await expect(composer).toHaveAttribute("placeholder", /video/i)
  // Its models are asked for once in a while, not all the time.
  expect(lists.filter(type => type === "VIDEO").length).toBeLessThan(12)
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas" }).click()
  await page.locator('input[data-accepts-any-format="true"]').first().setInputFiles({ name: "informe.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") })
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("chat-composer-surface").getByText("informe.pdf")).toBeVisible()
  await expect(composer).toHaveAttribute("placeholder", /^(?:Escribe un mensaje|Type a message)/)
  await page.screenshot({ path: info.outputPath("tras-el-video.png") })
})

test("a GIF of a video that the person sends is made of that one, and then of another part of it", async ({ page }, info) => {
  const { composer, send, turn, answered, asked, errors } = await openTalk(page, () => "words")
  const clip = { id: "clip", fileId: "clip", name: "viaje.mp4", originalName: "viaje.mp4", mimeType: "video/mp4", type: "video/mp4", size: 900, url: "/uploads/workspace-owner/viaje.mp4", processingStage: "ready" }
  const gifs: any[] = []
  const made = () => ({ type: "image", ownVideo: "clip", name: "animacion.gif", mimeType: "image/gif", url: `/uploads/images/viaje-${gifs.length}.gif`, width: 480, height: 360 })
  await page.route("**/api/files/upload", route => route.fulfill({ json: { files: [clip] } }))
  await page.route("**/api/files/clip", route => route.fulfill({ json: { file: clip } }))
  await page.route("**/uploads/images/*.gif", route => route.fulfill({ contentType: "image/svg+xml", body: drawing("#27272a") }))
  await page.route("**/api/ai/generate-video", route => {
    gifs.push(route.request().postDataJSON())
    const { prompt } = gifs.at(-1)
    turn(prompt, { content: `Creando video: «${prompt}»`, files: JSON.stringify([{ type: "video", operationId: `op-${gifs.length}`, status: "processing", prompt, ownVideo: "clip", generationType: "video-to-gif" }]) })
    return route.fulfill({ json: { success: true, operationId: `op-${gifs.length}`, status: "processing" } })
  })
  let ready = false
  await page.route("**/api/ai/video-status/**", route => {
    const operationId = new URL(route.request().url()).pathname.split("/").pop()!
    if (!ready) return route.fulfill({ json: { operationId, status: "processing" } })
    turn.end({ content: made().url, files: JSON.stringify([{ ...made(), operationId, status: "completed" }]) })
    return route.fulfill({ json: { operationId, status: "completed", ownVideo: "clip", result: { picture: made() } } })
  })
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas" }).click()
  await page.locator('input[data-accepts-any-format="true"]').first().setInputFiles({ name: "viaje.mp4", mimeType: "video/mp4", buffer: Buffer.from("AAAA") })
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("chat-composer-surface").getByRole("button", { name: "Reproducir viaje.mp4" }).first()).toBeVisible()
  await composer.click()
  await send("haz un gif de los primeros 3 segundos")
  const card = page.locator(".video-liquid-card")
  await expect(card).toContainText("Creando GIF", slow)
  await expect(card).not.toContainText("Seedance")
  await page.screenshot({ path: info.outputPath("creando-gif.png") })
  ready = true
  await expect(page.locator('img[src*="viaje-1.gif"]')).toBeVisible(slow)
  await send("mejor del segundo 5 al 8")
  await expect(page.locator('img[src*="viaje-2.gif"]')).toBeVisible(slow)
  expect(gifs.map(({ prompt, files }) => [prompt, files])).toEqual([["haz un gif de los primeros 3 segundos", ["clip"]], ["mejor del segundo 5 al 8", []]])
  // The video tool was not left on, and nobody had to ask what those words mean.
  expect(asked).toEqual([])
  await expect(composer).toHaveAttribute("placeholder", /^(?:Escribe un mensaje|Type a message)/)
  await send("gracias")
  await expect(page.getByText("Respuesta 1")).toBeVisible(slow)
  expect([answered, gifs.length, errors]).toEqual([["gracias"], 2, []])
  await page.screenshot({ path: info.outputPath("gif-de-su-video.png") })
})

// Luis, 2026-12-25: «no puede perder el contexto de nuestro hilo de conversación». «gracias» was charged as another song.
test("after a song the words decide: thanks are answered, «más alegre» is another one, and a video is a video", async ({ page }, info) => {
  const { composer, send, made, answered, asked, readers, texts, errors } = await openTalk(page, (text, tool) => tool === "music" && text === "más alegre" ? "make" : "words")
  const players = page.locator("audio")
  await send("crea una canción triste sobre el mar")
  await expect(players).toHaveCount(1, slow)
  await send("gracias")
  await expect(page.getByText("Respuesta 1")).toBeVisible(slow)
  await send("más alegre")
  await expect(players).toHaveCount(2, slow)
  await send("¿de qué trataba la primera?")
  await expect(page.getByText("Respuesta 2")).toBeVisible(slow)
  expect(texts()).toEqual(["music: crea una canción triste sobre el mar", "music: más alegre"])
  expect(answered).toEqual(["gracias", "¿de qué trataba la primera?"])
  expect(made.at(-1)).toMatchObject({ chatId: "talk-chat", chatProvider: "DeepSeek", chatModel: "deepseek-v4-flash", model: "Suno V4" })
  // Each message is on screen once, and only what was in doubt was asked about.
  for (const text of ["crea una canción triste sobre el mar", "gracias", "más alegre"]) await expect(page.locator(".msg--user").filter({ hasText: text })).toHaveCount(1)
  expect(asked).toEqual(["más alegre", "¿de qué trataba la primera?"])
  await page.screenshot({ path: info.outputPath("tras-la-cancion.png") })
  // Another tool, only with words: its models were not even loaded.
  await send("crea un audio que diga: Hola a todos")
  await expect(players).toHaveCount(3, slow)
  await send("muchas gracias")
  await expect(page.getByText("Respuesta 3")).toBeVisible(slow)
  await send("crea un video de un perro corriendo")
  await expect(page.locator("video")).toHaveCount(1, slow)
  await expect(composer).toHaveAttribute("placeholder", /video/i)
  // Voz turned on by hand reads whatever is written: nobody is asked about it.
  await page.getByRole("button", { name: "Adjuntar archivos y herramientas" }).click()
  await page.getByRole("menuitem", { name: /^Voz/ }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  await composer.click()
  await send("Muy bien, gracias")
  await expect(players).toHaveCount(4, slow)
  expect(texts().slice(2)).toEqual(["speech: crea un audio que diga: Hola a todos", "video: crea un video de un perro corriendo", "speech: Muy bien, gracias"])
  expect([asked.length, answered.length]).toEqual([2, 3])
  expect([...readers]).toEqual(["deepseek-v4-flash"])
  expect(errors).toEqual([])
})

const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
for (const [ends, how] of Object.entries({
  starts: "its video is there from Send, and then becomes a GIF",
  fails: "it cannot start, and nothing is lost",
  stopped: "Stop before the server answers stops it there too",
})) {
  test(`a new photo that has to move, first message of a chat: ${how}`, async ({ page }) => {
    await fixture(page, "PRO", "workspace-owner", [])
    const chat = { id: "photo-chat", title: "Foto", userId: "workspace-owner" }
    const photo = { id: "photo", fileId: "photo", name: "foto.png", originalName: "foto.png", filename: "foto.png", mimeType: "image/png", type: "image/png", size: 900, url: "/uploads/workspace-owner/foto.png", userId: "workspace-owner" }
    const saved: any[] = []
    const stopped: string[] = []
    let answer!: () => void
    const answered = new Promise<void>(done => { answer = done })
    await page.route("**/uploads/**", route => route.fulfill({ contentType: "image/svg+xml", body: drawing("#5b34b0", [900, 1200]) }))
    await page.route("**/api/files/upload", route => route.fulfill({ json: { files: [photo] } }))
    await page.route("**/api/ai/intent/picture", route => route.fulfill({ json: { kind: "move", pictureId: "photo" } }))
    await page.route("**/api/ai/models?type=VIDEO", route => route.fulfill({ json: { models: [{ id: "v1", name: "bytedance/seedance-2.0", displayName: "Seedance 2.0", provider: "Fal", type: "VIDEO", isActive: true }] } }))
    await page.route("**/api/chats", route => route.request().method() === "POST" ? route.fulfill({ json: { chat } }) : route.fallback())
    await page.route("**/api/chats/photo-chat", route => route.request().method() === "GET" ? route.fulfill({ json: { chat: { ...chat, messages: saved } } }) : route.fallback())
    const states: Record<string, any> = { op: { status: "processing" }, gif: { status: "processing" } }
    await page.route("**/api/ai/video-status/**", route => {
      const operationId = new URL(route.request().url()).pathname.split("/").pop()!
      return route.fulfill({ json: { operationId, ...states[operationId] } })
    })
    await page.route("**/api/ai/video-cancel/**", route => {
      stopped.push(new URL(route.request().url()).pathname.split("/").pop()!)
      saved[1] = { ...saved[1], content: "Video detenido: «anímala»", files: saved[1].files.replace('"processing"', '"cancelled"') }
      return route.fulfill({ json: { success: true } })
    })
    await page.route("**/api/ai/generate-video", async route => {
      await answered
      if (ends === "fails") return route.fulfill({ status: 422, json: { error: "El modelo de video no tomó la foto." } })
      const { prompt, files, aspect_ratio } = route.request().postDataJSON()
      const [operationId, sent] = prompt === "pásalo a gif" ? ["gif", []] : ["op", [photo]]
      if (operationId === "op") expect({ prompt, files, aspect_ratio }).toEqual({ prompt: "anímala", files: ["photo"], aspect_ratio: "9:16" })
      const timestamp = new Date().toISOString()
      saved.push({ id: `q-${operationId}`, role: "USER", chatId: chat.id, content: prompt, timestamp, ...(sent.length ? { files: JSON.stringify(sent) } : {}) },
        { id: `a-${operationId}`, role: "ASSISTANT", chatId: chat.id, content: `Creando video: «${prompt}»`, timestamp, files: JSON.stringify([{ type: "video", operationId, status: "processing", filename: "v.mp4", prompt, aspect_ratio }]) })
      return route.fulfill({ json: { success: true, operationId, filename: "v.mp4", status: "processing" } })
    })
    await page.goto("/agentes")
    await page.getByRole("button", { name: "Adjuntar archivos y herramientas" }).click()
    await page.locator('input[data-accepts-any-format="true"]').first().setInputFiles({ name: "foto.png", mimeType: "image/png", buffer: Buffer.from(DOT, "base64") })
    await page.keyboard.press("Escape")
    const composer = page.getByTestId("chat-composer-surface")
    const attached = composer.getByRole("img", { name: "foto.png" })
    await expect(attached).toBeVisible({ timeout: 20_000 })
    await composer.locator("textarea").fill("anímala")
    await composer.locator("textarea").press("Enter")

    // The server has not answered yet.
    const question = page.locator(".msg--user").filter({ hasText: "anímala" })
    const video = page.getByText("Creando video", { exact: true })
    await expect(video).toBeVisible()
    await expect(question).toHaveCount(1)
    await expect(question.locator("img")).toHaveCount(1)
    if (ends === "stopped") {
      await composer.locator("button.composer-stop-button").click()
      await expect(page.getByText("Video detenido", { exact: true })).toBeVisible()
      await expect(video).toHaveCount(0)
      await expect(composer.locator("button.composer-stop-button")).toHaveCount(0)
      await expect(composer.locator("textarea")).toHaveValue("")
    }
    answer()
    if (ends === "stopped") {
      await expect.poll(() => stopped).toEqual(["op"])
      await expect(page.getByText("Video detenido", { exact: true })).toHaveCount(1)
      await expect(question).toHaveCount(1)
      await expect(page.getByText(/Estoy creando el video|Generación de video detenida/)).toHaveCount(1)
    } else if (ends === "starts") {
      await expect.poll(() => saved.length).toBe(2)
      await expect(page.getByText(/Estoy creando el video/)).toBeVisible()
      await expect(video).toHaveCount(1)
      await expect(question).toHaveCount(1)

      const ends = (row: number, state: any, files: any) => {
        saved[row] = { ...saved[row], content: files.url || "Video terminado: «anímala»", files: JSON.stringify([{ ...JSON.parse(saved[row].files)[0], status: "completed", ...files }]) }
        states[state] = { status: "completed", filename: "v.mp4", result: files.url ? { picture: files } : {} }
      }
      // The page asks how it goes every five seconds.
      const soon = { timeout: 20_000 }
      ends(1, "op", {})
      await expect(page.locator("video")).toHaveCount(1, soon)
      await expect(video).toHaveCount(0)
      // The model is not asked: the words say it all.
      await page.route("**/api/ai/intent/picture", route => route.abort())
      await composer.locator("textarea").fill("pásalo a gif")
      await composer.locator("textarea").press("Enter")
      await expect(page.getByText("Estoy haciendo el GIF: aparecerá aquí en unos segundos.")).toBeVisible()
      ends(3, "gif", { type: "image", url: "/uploads/images/generated-1.gif", fileId: "gif-1", name: "animacion.gif", mimeType: "image/gif", width: 270, height: 480, aspectRatio: "9:16", formatLabel: "GIF · 270×480" })
      const gif = page.locator('.chat-assistant-message img[src$="/uploads/images/generated-1.gif"]')
      await expect(gif).toBeVisible(soon)
      await expect(page.getByText("GIF · 270×480")).toBeVisible()
      await expect(page.locator("video")).toHaveCount(1)
      await expect(page.locator(".msg--user").filter({ hasText: "pásalo a gif" })).toHaveCount(1)
    } else {
      await expect(page.getByText("El modelo de video no tomó la foto.")).toBeVisible()
      await expect(composer.locator("textarea")).toHaveValue("anímala")
      await expect.poll(() => attached.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
      await expect(question).toHaveCount(0)
      await expect(video).toHaveCount(0)
    }
  })
}
