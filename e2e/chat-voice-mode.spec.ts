import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { expect, test, type Page, type Route } from "@playwright/test"

// Simulated microphone speaking one clear phrase followed by silence so VAD
// closes the turn automatically and sends it into the active /agentes chat.
const RATE = 16_000
const SPOKEN = [[0.5, 2.2]]

function voiceFile(): string {
  const samples = new Int16Array(RATE * 20)
  for (const [from, to] of SPOKEN) {
    for (let at = Math.round(from * RATE); at < to * RATE; at += 1) {
      const time = at / RATE
      const syllable = 0.4 + 0.6 * Math.abs(Math.sin(Math.PI * 4 * time))
      let sum = 0
      for (let harmonic = 1; harmonic <= 12; harmonic += 1) {
        sum += Math.sin(2 * Math.PI * (140 + 12 * Math.sin(2 * time)) * harmonic * time) / harmonic
      }
      samples[at] = Math.round(Math.max(-1, Math.min(1, sum * 0.32 * syllable)) * 26_000)
    }
  }
  const header = Buffer.alloc(44)
  header.write("RIFF", 0); header.writeUInt32LE(36 + samples.byteLength, 4); header.write("WAVEfmt ", 8)
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(RATE, 24)
  header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
  header.write("data", 36); header.writeUInt32LE(samples.byteLength, 40)
  const file = path.join(mkdtempSync(path.join(tmpdir(), "voice-mode-")), "voice.wav")
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]))
  return file
}

test.describe.configure({ timeout: 240_000 })
test.use({
  locale: "es-PE",
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${voiceFile()}%noloop`,
    ],
  },
})

const user = {
  id: "voice-mode-user",
  name: "Valeria Castro",
  email: "valeria@example.com",
  plan: "PRO",
  isAdmin: false,
  isSuperAdmin: false,
  apiUsage: 0,
  monthlyLimit: 100_000,
}
const model = {
  id: "m",
  name: "claude-sonnet-5",
  displayName: "Claude Sonnet 5",
  provider: "Anthropic",
  type: "TEXT",
}
const json = (route: Route, payload: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) })

async function setupVoiceChat(page: Page) {
  const generated: Array<{ prompt?: string; model?: string }> = []
  let createdChatId = "voice-chat-1"
  let savedMessages: Array<{ id: string; chatId: string; role: string; content: string; timestamp: string }> = []

  await page.addInitScript(() => {
    localStorage.setItem("auth-token", "voice-mode-token")
    localStorage.removeItem("currentChatId")
    // Mock speechSynthesis so playback finishes deterministically in headless Chromium.
    const spoken: string[] = []
    ;(window as unknown as { __spokenReplies?: string[] }).__spokenReplies = spoken
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speaking: false,
        pending: false,
        // Return [] so native SpeechSynthesisUtterance.voice setter never rejects a plain mock object.
        getVoices: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
        cancel: () => {},
        pause: () => {},
        resume: () => {},
        speak: (utt: SpeechSynthesisUtterance) => {
          spoken.push(utt.text)
          setTimeout(() => {
            utt.onstart?.(new Event("start") as SpeechSynthesisEvent)
            setTimeout(() => utt.onend?.(new Event("end") as SpeechSynthesisEvent), 60)
          }, 20)
        },
      },
    })
  })

  const handle = async (route: Route) => {
    const request = route.request()
    const where = new URL(request.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (where === "/auth/me") return json(route, { user })
    if (where === "/health") return json(route, { status: "healthy" })
    if (where === "/ai/models") return json(route, { models: [model] })
    if (where === "/chats" && request.method() === "GET") {
      return json(route, { chats: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } })
    }
    if (where === "/chats" && request.method() === "POST") {
      createdChatId = "voice-chat-1"
      return json(route, {
        chat: {
          id: createdChatId,
          userId: user.id,
          title: "Conversación por voz",
          model: model.name,
          messages: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      })
    }
    if (where === `/chats/${createdChatId}` && request.method() === "GET") {
      return json(route, {
        chat: {
          id: createdChatId,
          userId: user.id,
          title: "Conversación por voz",
          model: model.name,
          messages: savedMessages,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      })
    }
    if (where === "/elevenlabs/speech-to-text") {
      return json(route, { success: true, text: "Hola, dime un dato corto sobre la Luna." })
    }
    if (where === "/ai/generate" && request.method() === "POST") {
      const body = request.postDataJSON() as { prompt?: string; model?: string }
      generated.push({ prompt: body?.prompt, model: body?.model })
      const reply = "La Luna se aleja de la Tierra unos tres coma ocho centímetros cada año."
      savedMessages = [
        { id: "u-1", chatId: createdChatId, role: "USER", content: body?.prompt || "", timestamp: new Date().toISOString() },
        { id: "a-1", chatId: createdChatId, role: "ASSISTANT", content: reply, timestamp: new Date().toISOString() },
      ]
      const sse = [
        `data: ${JSON.stringify({ type: "content", content: reply })}\n\n`,
        "data: [DONE]\n\n",
      ].join("")
      return route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
        body: sse,
      })
    }
    return json(route, {})
  }

  await page.route("**/api/**", handle)
  await page.route("http://localhost:5000/**", handle)
  await page.goto("/agentes")
  await expect(page.getByLabel("Mensaje para SiraGPT")).toBeVisible({ timeout: 120_000 })
  return { generated }
}

test("«Usar el modo de voz» converses hands-free in the current chat with the selected model", async ({ page }) => {
  const { generated } = await setupVoiceChat(page)

  const trigger = page.getByTestId("composer-voice-mode-trigger")
  await expect(trigger).toHaveAttribute("aria-label", "Usar el modo de voz")
  await trigger.click()

  const panel = page.getByTestId("voice-mode-panel")
  await expect(panel).toBeVisible()
  await expect(panel).toHaveAttribute("data-phase", "listening")

  // Speaking + natural pause automatically transcribes, sends with the selected
  // model, renders both bubbles in the chat, speaks the reply, and returns to listening.
  await expect.poll(() => generated.length, { timeout: 25_000 }).toBe(1)
  expect(generated[0]).toEqual({
    prompt: "Hola, dime un dato corto sobre la Luna.",
    model: model.name,
  })
  await expect(page.getByText("Hola, dime un dato corto sobre la Luna.")).toBeVisible()
  await expect(
    page.getByLabel("Respuesta del asistente").getByText("La Luna se aleja de la Tierra unos tres coma ocho centímetros cada año."),
  ).toBeVisible()
  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __spokenReplies?: string[] }).__spokenReplies || []),
    { timeout: 15_000 },
  ).toEqual([expect.stringContaining("La Luna se aleja de la Tierra")])
  await expect(panel).toHaveAttribute("data-phase", "listening", { timeout: 15_000 })

  // Escape exits voice mode cleanly back to the normal composer.
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(page.getByLabel("Mensaje para SiraGPT")).toBeVisible()
})
