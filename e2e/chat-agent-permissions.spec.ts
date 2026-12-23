import { expect, test, type Page } from "@playwright/test"
import { fixture } from "./helpers/workspace-app"

// Real Next UI and stream parser. Scripted local fetch transport, no provider,
// remote browsing, tool execution or backend database in this browser test.
test.describe.configure({ timeout: 90_000 })

type Frame = Record<string, unknown>
type StreamControl = { posts: number; frame: (frame: Frame | "done" | "cut") => void }
declare global { interface Window { qaAgentStream: StreamControl } }

async function setup(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window)
    let writer: ReadableStreamDefaultController<Uint8Array>
    const codec = new TextEncoder()
    window.qaAgentStream = {
      posts: 0,
      frame(frame) {
        if (frame === "cut") return writer.error(new TypeError("socket closed"))
        const text = frame === "done" ? "[DONE]" : JSON.stringify(frame)
        writer.enqueue(codec.encode("data: " + text + "\n\n"))
        if (frame === "done") writer.close()
      },
    }
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname !== "/api/ai/generate") return original(input, init)
      window.qaAgentStream.posts++
      const body = new ReadableStream<Uint8Array>({ start(controller) { writer = controller } })
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } })
    }
  })
  const state = await fixture(page)
  const decisions: Array<{ decision: string; permissionId: string }> = []
  await page.route("**/api/agent/permission", route => {
    const decision = route.request().postDataJSON()
    decisions.push(decision)
    return route.fulfill({ json: { ok: true, decision: decision.decision } })
  })
  const posts = () => page.evaluate(() => window.qaAgentStream.posts)
  const send = (...frames: (Frame | "done" | "cut")[]) => page.evaluate(
    list => { for (const frame of list) window.qaAgentStream.frame(frame) }, frames)
  await state.editor.fill("¿Qué diferencias hay entre los dos informes trimestrales?")
  await state.editor.press("Enter")
  await expect.poll(posts, { timeout: 25_000 }).toBe(1)
  return { ...state, posts, send, decisions, card: page.getByTestId("chat-decision-panel") }
}

const a = { id: "one", blockIndex: 1, name: "write_file" }
const b = { id: "two", blockIndex: 2, name: "web_fetch" }
const askA = { ...a, type: "permission_request", seq: 3, permissionId: "permit-a",
  humanDescription: "Guardar el informe trimestral", args: '{"path":"carpeta/Informe.docx","content":"privado de prueba"}' }
const askB = { ...b, type: "permission_request", seq: 4, permissionId: "permit-b", allowChatScope: true,
  humanDescription: "Consultar la página de referencia", args: '{"url":"https://docs.example.org/guia?query=ejemplo"}' }

for (const width of [390, 1366]) {
  test("two interleaved decisions, stale delivery and terminal status at " + width + "px", async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const { decisions, posts, errors, card, send } = await setup(page)
    await send({ ...a, type: "tool_call_start", seq: 1 }, { ...b, type: "tool_call_start", seq: 2 }, askA, askB)
    await expect(card).toBeVisible()
    await expect(card.getByTestId("decision-target")).toHaveText("Destino carpeta/Informe.docx")
    await expect(card.getByText("Permitir siempre en este chat")).toHaveCount(0)
    await expect(page.locator("[data-agent-blocked]")).toHaveText("Esperando tu aprobación")
    await expect(page.locator("[data-agent-status] [data-thinking-live]")).toHaveCount(0)
    await expect(page.getByText("privado de prueba")).toHaveCount(0)
    await send({ ...a, type: "permission_resolved", seq: 20, permissionId: "permit-b", decision: "allow" })
    await card.press("1")
    expect(decisions).toEqual([])
    await card.getByRole("button", { name: /Permitir ahora/ }).click()
    await expect.poll(() => decisions).toEqual([{ decision: "allow", permissionId: "permit-a" }])
    await send({ ...a, type: "permission_resolved", seq: 5, permissionId: "permit-a", decision: "allow" },
      { ...a, type: "tool_executing", seq: 6 }, { ...a, type: "tool_result", seq: 7, durationMs: 200 }, askA)
    await expect(card.getByTestId("decision-target")).toHaveText("Destino docs.example.org")
    await expect(card.getByText("Permitir siempre en este chat")).toBeVisible()
    await expect(card).not.toContainText("query=ejemplo")
    await card.getByRole("button", { name: /Denegar/ }).click()
    await expect.poll(() => decisions).toEqual([{ decision: "allow", permissionId: "permit-a" }, { decision: "deny", permissionId: "permit-b" }])
    await send({ ...b, type: "permission_resolved", seq: 8, permissionId: "permit-b", decision: "deny" },
      { ...b, type: "tool_result", status: "denied", seq: 9, isError: true },
      { type: "agent_done", seq: 10, status: "failed", stoppedReason: "max_steps", toolCalls: 2 },
      { ...askA, seq: 11 }, { content: "Terminé solo la primera parte." }, "done")
    await expect(card).toHaveCount(0)
    await expect(page.locator('[data-agent-status="failed"]')).toContainText("No se pudo completar la tarea")
    await expect(page.getByText("Terminé solo la primera parte.", { exact: true }).first()).toBeVisible()
    await page.getByRole("button", { name: "Actividad del agente" }).click()
    await expect(page.locator("[data-agent-status]")).toContainText("Denegado")
    await expect(page.locator("[data-agent-status]")).not.toContainText("privado de prueba")
    expect(await posts()).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false)
    expect(errors).toEqual([])
  })
}

test("connection loss before the first token after execution keeps the original POST single", async ({ page }) => {
  const { send, posts, errors, card } = await setup(page)
  await send({ ...a, type: "tool_call_start", seq: 1 },
    { ...a, type: "tool_executing", seq: 2, name: "write_file" })
  await expect(page.locator('[data-agent-status="running"]')).toBeVisible()
  await send("cut")
  await expect(page.locator('[data-agent-status="interrupted"]')).toContainText("Se interrumpió la conexión", { timeout: 30_000 })
  await expect(card).toHaveCount(0)
  expect(await posts()).toBe(1)
  expect(errors).toEqual([])
})
