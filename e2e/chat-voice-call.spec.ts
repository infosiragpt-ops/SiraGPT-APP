import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { expect, test, type Page, type Route } from "@playwright/test"

// A whole call with a person who asks twice: the second time, over the answer.
// The microphone hears a file; who reads it, who answers and who gives the
// voice are doubles, so what is real here is the call itself.
const RATE = 16_000
const SPOKEN = [[1.4, 3.2], [9.5, 11.6]]

function wav(seconds: number, voiced: number[][]): Buffer {
  const samples = new Int16Array(Math.round(RATE * seconds))
  for (const [from, to] of voiced) {
    for (let at = Math.round(from * RATE); at < to * RATE; at += 1) {
      const time = at / RATE
      const syllable = 0.35 + 0.65 * Math.abs(Math.sin(Math.PI * 4 * time))
      let sum = 0
      for (let harmonic = 1; harmonic <= 14; harmonic += 1) sum += Math.sin(2 * Math.PI * (130 + 14 * Math.sin(2 * time)) * harmonic * time) / harmonic
      samples[at] = Math.round(Math.max(-1, Math.min(1, sum * 0.3 * syllable)) * 26_000)
    }
  }
  const header = Buffer.alloc(44)
  header.write("RIFF", 0); header.writeUInt32LE(36 + samples.byteLength, 4); header.write("WAVEfmt ", 8)
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24)
  header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
  header.write("data", 36); header.writeUInt32LE(samples.byteLength, 40)
  return Buffer.concat([header, Buffer.from(samples.buffer)])
}

const microphone = path.join(mkdtempSync(path.join(tmpdir(), "call-")), "voice.wav")
writeFileSync(microphone, wav(60, SPOKEN))

test.describe.configure({ timeout: 240_000 })
test.use({
  locale: "es-PE",
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${microphone}%noloop`] },
})

const user = { id: "call-user", name: "Valeria Castro", email: "valeria@example.com", plan: "PRO", isAdmin: false, isSuperAdmin: false, apiUsage: 0, monthlyLimit: 100_000 }
const model = { id: "call-text", name: "deepseek-v4-flash", displayName: "DeepSeek V4 Flash", provider: "DeepSeek", type: "TEXT", isActive: true }
const ASKED = ["¿Cuál es la capital de Perú?", "¿Y cuánta gente vive ahí?"]
const ANSWERS = ["La capital de Perú es Lima, una ciudad grande junto al mar.", "Viven cerca de diez millones de personas."]
const json = (route: Route, payload: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) })

async function open(page: Page) {
  const state = { asked: [] as Record<string, any>[], said: [] as string[], heard: 0 }
  const now = "2026-12-27T16:00:00.000Z"
  const chat = { id: "call-chat", userId: user.id, title: "Capital de Perú", model: model.name, messages: [] as Record<string, unknown>[], createdAt: now, updatedAt: now }
  let made = false
  await page.addInitScript(() => {
    localStorage.setItem("auth-token", "call-token")
    localStorage.setItem("selectedModel", "deepseek-v4-flash")
    localStorage.removeItem("currentChatId")
  })
  const answer = async (route: Route) => {
    const request = route.request()
    const where = new URL(request.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (where === "/auth/me") return json(route, { user })
    if (where === "/health") return json(route, { status: "healthy" })
    if (where === "/ai/models") return json(route, { models: [model] })
    if (where === "/chats") {
      if (request.method() === "POST") { made = true; return json(route, { chat }) }
      return json(route, { chats: made ? [chat] : [], pagination: { page: 1, limit: 20, total: Number(made), pages: 1 } })
    }
    if (where === `/chats/${chat.id}`) return json(route, { chat })
    if (where === "/elevenlabs/speech-to-text") {
      // The same phrase may be read again when it goes on after a pause.
      state.heard += 1
      return json(route, { success: true, text: ASKED[state.asked.length] ?? "", language: "es" })
    }
    if (where === "/voice/call/speech") {
      state.said.push(request.postDataJSON().text)
      return route.fulfill({ status: 200, contentType: "audio/wav", body: wav(state.asked.length === 1 ? 20 : 1.5, [[0, 20]]) })
    }
    if (where === "/ai/generate") {
      const body = request.postDataJSON()
      const reply = ANSWERS[state.asked.length]
      state.asked.push(body)
      const metadata = JSON.stringify({ idempotencyKey: body.idempotencyKey || request.headers()["idempotency-key"] })
      const id = state.asked.length
      chat.messages.push(
        { id: `user-${id}`, chatId: chat.id, role: "USER", content: body.prompt, timestamp: new Date().toISOString(), metadata },
        { id: `assistant-${id}`, chatId: chat.id, role: "ASSISTANT", content: reply, timestamp: new Date().toISOString(), metadata },
      )
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify({ content: reply })}\n\ndata: [DONE]\n\n` })
    }
    return json(route, {})
  }
  await page.route("**/api/**", answer)
  await page.route("http://localhost:5000/**", answer)
  await page.goto("/agentes")
  await expect(page.getByLabel("Mensaje para SiraGPT")).toBeVisible({ timeout: 120_000 })
  return state
}

test("asks by voice, hears the answer, interrupts it and finds everything written in the chat", async ({ page }, info) => {
  const state = await open(page)
  const box = page.getByLabel("Mensaje para SiraGPT")
  await box.fill("Un borrador que sigo escribiendo")
  await page.getByRole("button", { name: "Iniciar llamada por voz" }).click()
  const call = page.getByTestId("voice-call")
  await expect(call).toBeVisible()
  await expect(call).toContainText("Te escucho")
  await expect(page.getByTestId("voice-call-start")).toBeHidden()

  await expect(call).toHaveAttribute("data-phase", "speaking", { timeout: 20_000 })
  expect(state.asked).toHaveLength(1)
  expect(state.asked[0]).toMatchObject({ prompt: ASKED[0], chatId: "call-chat", voiceCall: true, disableAgentic: true })
  expect(state.said).toEqual([ANSWERS[0]])
  await expect(page.getByTestId("voice-call-caption")).toHaveText(ANSWERS[0])
  await expect(page.getByTestId("user-message").filter({ hasText: ASKED[0] })).toBeVisible()
  await page.screenshot({ path: info.outputPath("speaking.png") })

  // The person talks over it: it is silent, and answers the new question.
  await expect.poll(() => state.asked.length, { timeout: 25_000 }).toBe(2)
  expect(state.asked[1]).toMatchObject({ prompt: ASKED[1], chatId: "call-chat", voiceCall: true })
  await expect.poll(() => state.said).toEqual(ANSWERS)
  await expect(call).toHaveAttribute("data-phase", "listening", { timeout: 10_000 })

  await page.getByRole("button", { name: "Terminar llamada" }).click()
  await expect(call).toBeHidden()
  await expect(box).toHaveValue("Un borrador que sigo escribiendo")
  for (const [index, asked] of ASKED.entries()) {
    await expect(page.getByTestId("user-message").filter({ hasText: asked })).toHaveCount(1)
    await expect(page.getByText(ANSWERS[index], { exact: true }).first()).toBeVisible()
  }
  await page.waitForTimeout(500)
  expect(state.asked).toHaveLength(2)
})

test("on a phone the call fits, can be muted and silenced, and closes the microphone", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices
    const ask = devices.getUserMedia.bind(devices)
    devices.getUserMedia = async (how) => (window as any).stream = await ask(how)
  })
  const state = await open(page)
  await page.getByRole("button", { name: "Iniciar llamada por voz" }).click()
  const call = page.getByTestId("voice-call")
  await expect(call).toHaveAttribute("data-phase", "speaking", { timeout: 20_000 })
  await page.screenshot({ path: info.outputPath("phone.png") })
  for (const name of ["Silenciar micrófono", "Interrumpir", "Terminar llamada"]) {
    const { x, width, height } = (await page.getByRole("button", { name }).boundingBox())!
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x + width).toBeLessThanOrEqual(390)
    expect(height).toBeGreaterThanOrEqual(36)
  }
  await page.getByRole("button", { name: "Interrumpir" }).click()
  await expect(call).toHaveAttribute("data-phase", "listening")
  await page.getByRole("button", { name: "Silenciar micrófono" }).click()
  await expect(call).toContainText("Micrófono silenciado")
  await page.waitForTimeout(9_000) // the second phrase is said to nobody
  expect(state.asked).toHaveLength(1)
  await page.getByRole("button", { name: "Terminar llamada" }).click()
  await expect(call).toBeHidden()
  expect(await page.evaluate(() => (window as any).stream.getAudioTracks()[0].readyState)).toBe("ended")
})

test("says what to do when the microphone is refused, and leaves the box as it was", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("", "NotAllowedError") }
  })
  await open(page)
  const box = page.getByLabel("Mensaje para SiraGPT")
  await box.fill("Hola")
  await page.getByRole("button", { name: "Iniciar llamada por voz" }).click()
  await expect(page.getByText(/permiso|micrófono/i).first()).toBeVisible()
  await expect(page.getByTestId("voice-call")).toBeHidden()
  await expect(page.getByTestId("voice-call-start")).toBeVisible()
  await expect(box).toHaveValue("Hola")
})
