import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { expect, test, type Page, type Route } from "@playwright/test"

// The person says three phrases with a pause after each one: a microphone that
// hears this file. Nothing said may be lost, and nothing may be sent.
const RATE = 16_000
const SPOKEN = [[0.6, 2.6], [3.8, 6.3], [7.5, 9.5]]

function voice(): string {
  const samples = new Int16Array(RATE * 60)
  for (const [from, to] of SPOKEN) {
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
  const file = path.join(mkdtempSync(path.join(tmpdir(), "voice-")), "voice.wav")
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]))
  return file
}

test.describe.configure({ timeout: 240_000 })
test.use({
  locale: "es-PE",
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${voice()}%noloop`] },
})

const user = { id: "dictation-user", name: "Valeria Castro", email: "valeria@example.com", plan: "PRO", isAdmin: false, isSuperAdmin: false, apiUsage: 0, monthlyLimit: 100_000 }
const model = { id: "m", name: "claude-sonnet-5", displayName: "Claude Sonnet 5", provider: "Anthropic", type: "TEXT" }
const json = (route: Route, payload: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) })

type Heard = { audio: string; answer?: unknown }

/** `reads` answers each recording in the order they arrive. */
async function open(page: Page, reads: (heard: number) => { text?: string; status?: number }) {
  const heard: Heard[] = []
  const sent: string[] = []
  await page.addInitScript(() => { localStorage.setItem("auth-token", "dictation-token"); localStorage.removeItem("currentChatId") })
  const answer = async (route: Route) => {
    const request = route.request()
    const where = new URL(request.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (where === "/auth/me") return json(route, { user })
    if (where === "/health") return json(route, { status: "healthy" })
    if (where === "/ai/models") return json(route, { models: [model] })
    if (where === "/chats" && request.method() === "GET") return json(route, { chats: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } })
    if (where === "/elevenlabs/speech-to-text") {
      const { text = "", status = 200 } = reads(heard.length)
      heard.push({ audio: request.postDataBuffer()!.toString("base64") })
      return json(route, status === 200 ? { success: true, text } : { error: "La transcripción no está disponible." }, status)
    }
    if (request.method() === "POST" && /^\/(?:ai|agent|chats|doc)\b/.test(where)) sent.push(where)
    return json(route, {})
  }
  await page.route("**/api/**", answer)
  await page.route("http://localhost:5000/**", answer)
  await page.goto("/agentes")
  await expect(page.getByLabel("Mensaje para SiraGPT")).toBeVisible({ timeout: 120_000 })
  return { heard, sent }
}

/** How long a recording lasts, and how much of it is voice, as a browser decodes it. */
const measure = (page: Page, body: string) => page.evaluate(async (encoded) => {
  const bytes = Uint8Array.from(atob(encoded), (letter) => letter.charCodeAt(0))
  const text = new TextDecoder("latin1").decode(bytes)
  const from = text.indexOf("\r\n\r\n", text.indexOf('name="audio"')) + 4
  const until = text.indexOf("\r\n--", text.length - 200)
  const decoded = await new AudioContext().decodeAudioData(bytes.slice(from, until).buffer)
  const samples = decoded.getChannelData(0)
  const step = Math.round(decoded.sampleRate / 20)
  let voiced = 0
  for (let at = 0; at + step < samples.length; at += step) {
    let power = 0
    for (let index = at; index < at + step; index += 1) power += samples[index] ** 2
    if (Math.sqrt(power / step) > 0.01) voiced += 1
  }
  return { seconds: decoded.duration, voiced: voiced / 20 }
}, body)

test("hears everything through the pauses, shows the words and leaves them in the box", async ({ page }) => {
  const phrases = ["Necesito una presentación", "de gestión administrativa", "en color rosado"]
  let done = false
  const { heard, sent } = await open(page, (index) => ({ text: done ? "Necesito una presentación de gestión administrativa, en color rosado." : phrases[index] }))
  const box = page.getByLabel("Mensaje para SiraGPT")
  const surface = page.getByTestId("chat-composer-surface")
  await box.fill("Hola.")
  const { height } = (await surface.boundingBox())!

  // Two quick clicks are one: the dictation does not start and stop at once.
  await page.getByRole("button", { name: "Dictar al chat" }).dblclick()
  const panel = page.getByTestId("dictation")
  await expect(panel).toHaveAttribute("data-phase", "recording")
  await expect(page.getByLabel("Enviar (⏎)")).toBeHidden()
  await expect(panel).toContainText("Escuchando…")
  expect((await surface.boundingBox())!.height).toBeCloseTo(height, 0)

  // The words arrive after each pause, and the pauses end nothing.
  await expect(panel).toContainText("Hola. Necesito una presentación de gestión administrativa en color rosado", { timeout: 20_000 })
  await expect(panel).toHaveAttribute("data-phase", "recording")
  done = true
  await page.keyboard.press("Enter") // «Listo» has the focus
  await expect(box).toHaveValue("Hola. Necesito una presentación de gestión administrativa, en color rosado.")
  await expect(panel).toBeHidden()
  await expect(box).toBeFocused()
  await page.waitForTimeout(800)
  expect(sent).toEqual([])

  expect(heard).toHaveLength(4)
  const whole = await measure(page, heard[3].audio)
  const said = SPOKEN.reduce((sum, [from, to]) => sum + to - from, 0)
  expect(whole.seconds).toBeGreaterThan(9.5)
  expect(whole.voiced).toBeGreaterThan(said - 0.7)
  let inPhrases = 0
  for (const { audio } of heard.slice(0, 3)) inPhrases += (await measure(page, audio)).voiced
  expect(inPhrases).toBeGreaterThan(said - 0.9)
})

test("«Cancelar» leaves the box as it was, and a failure keeps the recording", async ({ page }) => {
  let broken = true
  const { sent } = await open(page, () => (broken ? { status: 503 } : { text: "un resumen de este libro" }))
  const box = page.getByLabel("Mensaje para SiraGPT")
  await box.fill("Haz  para mañana.")
  await box.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(4, 4))
  await page.getByRole("button", { name: "Dictar al chat" }).click()
  const panel = page.getByTestId("dictation")
  await expect(panel).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(box).toHaveValue("Haz  para mañana.")

  await box.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(4, 4))
  await page.getByRole("button", { name: "Dictar al chat" }).click()
  await page.waitForTimeout(1500)
  await page.getByRole("button", { name: "Terminar dictado" }).click()
  await expect(panel).toContainText("No se pudo transcribir. Tu grabación sigue aquí.", { timeout: 60_000 })
  broken = false
  await page.getByRole("button", { name: "Reintentar" }).click()
  await expect(box).toHaveValue("Haz un resumen de este libro para mañana.")
  expect(sent).toEqual([])
})
