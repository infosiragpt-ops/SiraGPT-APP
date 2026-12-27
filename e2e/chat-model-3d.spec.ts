import { expect, test, type Page, type Route } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"
import { writeGlb } from "../backend/src/services/media/glb"

/**
 * «genera esta imagen en 3D» on the real screen: the request goes to the
 * server that makes models, and what comes back is turned, enlarged and
 * downloaded inside the chat. Only the server is simulated.
 */
test.describe.configure({ timeout: 120_000 })
test.use({
  viewport: { width: 1440, height: 900 }, actionTimeout: 15_000,
  launchOptions: { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
})

const CHAT = "logo-chat"
/** What draws a model comes with the first one, and here the processor draws it. */
const FIRST_MODEL = { timeout: 30_000 }
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="#fff"/><path d="M140 140h520v180H340v340H140z" fill="#0f766e"/></svg>`

/** A block of 20 × 20 × 5 cm. */
function block(): Buffer {
  const [position, normal, index]: number[][] = [[], [], []]
  for (const [axis, side] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]) {
    const start = position.length / 3
    for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const point = [0, 0, 0]
      point[axis] = side
      point[(axis + 1) % 3] = u * side
      point[(axis + 2) % 3] = v
      position.push(point[0] / 2, point[1] / 2, point[2] / 8)
      normal.push(...[0, 1, 2].map((one) => (one === axis ? side : 0)))
    }
    index.push(start, start + 1, start + 2, start, start + 2, start + 3)
  }
  const at = new Float32Array(position)
  return writeGlb([{ colour: "#0f766e", position: at, normal: new Float32Array(normal), uv: new Float32Array((at.length / 3) * 2), index: new Uint32Array(index) }], { size: 0.2 })
}
const model = block()

async function openLogo(page: Page) {
  const state = await fixture(page, "PRO", "workspace-owner", [{ id: CHAT, title: "Logo de la cafetería" }])
  const row = (id: string, role: string, content: string, files: unknown[] = [], metadata?: Record<string, unknown>) =>
    ({ id, role, content, chatId: CHAT, timestamp: new Date().toISOString(), files: JSON.stringify(files), metadata })
  const logo = { id: "logo", fileId: "logo", type: "image", mimeType: "image/png", name: "logo.png", url: "/uploads/images/logo.png", width: 800, height: 800, aspectRatio: "1:1", chatId: CHAT }
  const messages = [row("q1", "USER", "crea el logo de mi cafetería"), row("a1", "ASSISTANT", logo.url, [logo])]
  const asked: any[] = []
  const converted: string[] = []
  const task = { id: "", status: "" }
  const progress = () => ({
    meta: { taskId: task.id }, steps: [{ id: "direct", label: "Modelando en 3D", icon: "thought", status: task.status === "running" ? "running" : "done", toolCalls: [] }],
    artifacts: [], approvals: [], checkpoints: [], qualityGates: [], repairs: [], finalText: "", done: task.status !== "running",
  })
  const work = () => { messages.at(-1)!.content = "```agent-task-state\n" + JSON.stringify(progress()) + "\n```" }
  await page.route("**/uploads/images/logo.png", route => route.fulfill({ contentType: "image/svg+xml", body: LOGO }))
  await page.route("**/uploads/images/*.glb", route => route.fulfill({ contentType: "model/gltf-binary", body: model }))
  await page.route(`**/api/chats/${CHAT}`, route => route.request().method() === "GET"
    ? route.fulfill({ json: { chat: { id: CHAT, title: "Logo de la cafetería", userId: "workspace-owner", messages } } })
    : route.fallback())
  await page.route("**/api/ai/intent/picture", route => route.fulfill({ json: { kind: "model3d", pictureId: "logo" } }))
  await page.route("**/api/ai/generate-3d", (route: Route) => {
    const body = route.request().postDataJSON()
    asked.push(body)
    Object.assign(task, { id: `model-task-${asked.length}`, status: "running" })
    messages.push(row(`q${task.id}`, "USER", body.prompt), row(`a${task.id}`, "ASSISTANT", "", [], { source: "agent-task", kind: "model3d", taskId: task.id }))
    work()
    const reply = messages.at(-1)!
    return route.fulfill({ status: 202, json: { ok: true, taskId: task.id, chatId: CHAT, userMessageId: messages.at(-2)!.id, assistantMessageId: reply.id, content: reply.content, metadata: reply.metadata } })
  })
  await page.route("**/api/ai/generate-3d/*/*", route => {
    converted.push(new URL(route.request().url()).pathname)
    return route.fulfill({ contentType: "model/stl", body: "solid logo\nendsolid logo\n" })
  })
  await page.route("**/api/agent/task/*/events?*", route => route.fulfill({ json: { ok: true, taskId: task.id, chatId: CHAT, status: task.status, events: [], streamState: progress() } }))
  await page.route(`**/api/chats/${CHAT}/pending-stream`, route => route.fulfill({ json: {
    ok: true, pending: null, activeTasks: task.status === "running" ? [{ taskId: task.id, status: "running" }] : [], latestTask: task.id ? { taskId: task.id, status: task.status } : null,
  } }))
  await page.locator(`[data-chat-row-id="${CHAT}"]:visible`).first().click()
  await expect(page.locator('img[src*="/uploads/images/logo.png"]')).toBeVisible()
  return {
    ...state, asked, converted,
    async ask(text: string) {
      const composer = page.locator("textarea:visible").last()
      await composer.fill(text)
      await composer.press("Enter")
      await expect.poll(() => asked.length).toBeGreaterThan(0)
    },
    deliver() {
      task.status = "completed"
      Object.assign(messages.at(-1)!, {
        content: "Tu logo ya es un modelo 3D. Gíralo con el dedo; el STL es el que se imprime.",
        files: JSON.stringify([{ fileId: "model-1", type: "model3d", mimeType: "model/gltf-binary", name: "logo-cafe-norte.glb", title: "Logo Café Norte", size: model.length, url: "/uploads/images/generated-1.glb", posterUrl: "/uploads/images/logo.png", pictureId: "logo", made: { make: "flat", size: 20, finish: "matte" } }]),
        metadata: { source: "agent-task", kind: "model3d", taskId: task.id, status: "completed" },
      })
    },
  }
}

test("a picture asked for in 3D comes back as a model that is turned, enlarged and downloaded", async ({ page }, info) => {
  const { ask, deliver, asked, converted, errors } = await openLogo(page)
  await ask("genera esta imagen en 3D")
  expect(asked).toEqual([expect.objectContaining({ prompt: "genera esta imagen en 3D", chatId: CHAT, fileIds: [] })])
  await expect(page.locator(".msg--user").filter({ hasText: "genera esta imagen en 3D" })).toBeInViewport()
  await expect(page.getByText("Modelando en 3D").first()).toBeVisible()
  await page.screenshot({ path: info.outputPath("1-esperando.png") })
  deliver()
  const card = page.getByTestId("model-3d")
  await expect(card).toBeVisible()
  const stage = card.getByRole("group", { name: /Logo Café Norte/ })
  await expect(stage.locator("canvas")).toBeVisible(FIRST_MODEL)
  await expect(stage).toHaveAttribute("aria-busy", "false")
  await expect(card).toContainText("20 × 20 × 5 cm")
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath("2-listo.png") })
  // With the keys, and with the mouse.
  await stage.focus()
  await page.keyboard.press("ArrowRight")
  await page.waitForTimeout(400)
  const before = await stage.screenshot()
  const box = (await stage.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.45, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(600)
  expect((await stage.screenshot()).equals(before)).toBe(false)
  await page.screenshot({ path: info.outputPath("3-girado.png") })

  await card.getByRole("button", { name: /^Ampliar/ }).click()
  const large = page.getByRole("dialog")
  await expect(large.locator("canvas")).toBeVisible()
  await expect(large.getByRole("group", { name: /Logo Café Norte/ })).toHaveAttribute("aria-busy", "false")
  await page.waitForTimeout(400)
  await page.screenshot({ path: info.outputPath("4-ampliado.png") })
  await page.keyboard.press("Escape")
  // What is still open is named, so that a failure says which window it is.
  await expect.poll(() => large.evaluateAll(all => all.map(one => `${one.getAttribute("data-state")} ${one.getAttribute("aria-label") || one.textContent?.slice(0, 80)}`))).toEqual([])

  await card.getByRole("button", { name: /^Descargar/ }).click()
  await page.screenshot({ path: info.outputPath("5-menu.png") })
  const saving = page.waitForEvent("download")
  await page.getByRole("menuitem", { name: /STL/ }).click()
  expect((await saving).suggestedFilename()).toBe("logo-cafe-norte.stl")
  expect(converted).toEqual(["/api/ai/generate-3d/model-1/stl"])
  expect(errors).toEqual([])
})

test("on a phone the page scrolls over the model and nothing covers it", async ({ page }, info) => {
  const { ask, deliver, errors } = await openLogo(page)
  await page.setViewportSize({ width: 402, height: 874 })
  await ask("hazlo en 3D")
  deliver()
  const card = page.getByTestId("model-3d")
  await expect(card.locator("canvas")).toBeVisible(FIRST_MODEL)
  await expect(card.locator("canvas")).toHaveCSS("touch-action", "pan-y")
  await card.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await page.screenshot({ path: info.outputPath("6-telefono.png") })
  const box = (await card.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(402)
  await card.getByRole("button", { name: /^Ampliar/ }).click()
  await expect(page.getByRole("dialog").locator("canvas")).toBeVisible()
  await page.waitForTimeout(400)
  await page.screenshot({ path: info.outputPath("7-telefono-ampliado.png") })
  expect(errors).toEqual([])
})
