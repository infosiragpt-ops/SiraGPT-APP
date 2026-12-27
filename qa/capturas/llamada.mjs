// Pictures of a voice call with invented data. Temporary branch: never merged.
import { chromium, webkit } from "@playwright/test"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"

const base = "http://localhost:3005", out = "/tmp/capturas"
mkdirSync(out, { recursive: true })
const RATE = 16000
function wav(seconds, voiced) {
  const samples = new Int16Array(Math.round(RATE * seconds))
  for (const [from, to] of voiced) for (let at = Math.round(from * RATE); at < to * RATE; at++) {
    const time = at / RATE, syllable = 0.35 + 0.65 * Math.abs(Math.sin(Math.PI * 4 * time))
    let sum = 0
    for (let h = 1; h <= 14; h++) sum += Math.sin(2 * Math.PI * (130 + 14 * Math.sin(2 * time)) * h * time) / h
    samples[at] = Math.round(Math.max(-1, Math.min(1, sum * 0.3 * syllable)) * 26000)
  }
  const h = Buffer.alloc(44)
  h.write("RIFF", 0); h.writeUInt32LE(36 + samples.byteLength, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34)
  h.write("data", 36); h.writeUInt32LE(samples.byteLength, 40)
  return Buffer.concat([h, Buffer.from(samples.buffer)])
}
const mic = "/tmp/mic.wav"
writeFileSync(mic, wav(40, [[2.6, 5.2], [16, 18]]))
const real = "/tmp/voz/1.mp3"
const voice = existsSync(real) ? { body: readFileSync(real), contentType: "audio/mpeg" } : { body: wav(6, [[0, 6]]), contentType: "audio/wav" }
console.log("VOICE USED", voice.contentType)

const now = Date.now(), ago = h => new Date(now - h * 3600e3).toISOString()
const user = { id: "u-demo", name: "Valeria Castro", email: "valeria@example.com", plan: "PRO", isAdmin: false, isSuperAdmin: false, apiUsage: 24000, monthlyLimit: 100000, createdAt: ago(3000), updatedAt: ago(1) }
const models = [
  { id: "m1", name: "deepseek/deepseek-v4-flash", displayName: "DeepSeek V4 Flash", provider: "DeepSeek", type: "TEXT", contextLength: 500000, isActive: true },
  { id: "m2", name: "deepseek/deepseek-v4-pro", displayName: "DeepSeek V4 Pro", provider: "DeepSeek", type: "TEXT", contextLength: 500000, isActive: true },
]
const ASK = "¿Me conviene abrir de noche la cafetería?"
const REPLY = "Sí, conviene abrir de jueves a sábado: esas noches vendes un treinta y ocho por ciento más."
const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })

async function mock(page, { theme }) {
  const state = { asked: 0, said: 0, heard: [] }
  const chat = { userId: user.id, id: "c1", title: "Horario nocturno de la cafetería", model: models[0].name, createdAt: ago(1), updatedAt: ago(0.1), messages: [] }
  await page.addInitScript(theme => {
    localStorage.setItem("auth-token", "demo"); localStorage.setItem("theme", theme)
    localStorage.setItem("selectedModel", "deepseek/deepseek-v4-flash"); localStorage.removeItem("currentChatId")
  }, theme)
  const handle = async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (path === "/auth/me") return json(route, { user })
    if (path === "/health") return request.method() === "HEAD" ? route.fulfill({ status: 204 }) : json(route, { status: "healthy" })
    if (path === "/ai/models") return json(route, { models })
    if (path === "/payments/subscription") return json(route, { plan: "PRO", status: "active", subscription: null, apiUsage: 24000, monthlyLimit: 100000 })
    if (path === "/chats") return request.method() === "POST" ? json(route, { chat }) : json(route, { chats: state.asked ? [chat] : [], pagination: { page: 1, limit: 20, total: 0, pages: 1 } })
    if (path === "/chats/c1") return json(route, { chat })
    if (path === "/elevenlabs/speech-to-text") {
      state.heard.push(request.postDataBuffer()?.length)
      return json(route, { success: true, text: state.asked ? "" : ASK, language: "es" })
    }
    if (path === "/voice/call/speech") { state.said++; return route.fulfill({ status: 200, ...voice }) }
    if (path === "/ai/generate") {
      state.asked++
      const body = request.postDataJSON(), metadata = JSON.stringify({ idempotencyKey: body.idempotencyKey })
      await new Promise(resolve => setTimeout(resolve, 2500))
      chat.messages.push({ id: "u1", chatId: "c1", role: "USER", content: body.prompt, timestamp: new Date().toISOString(), metadata },
        { id: "a1", chatId: "c1", role: "ASSISTANT", content: REPLY, timestamp: new Date().toISOString(), metadata })
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: `data: ${JSON.stringify({ content: REPLY })}\n\ndata: [DONE]\n\n` })
    }
    return json(route, {})
  }
  await page.route("**/api/**", handle)
  await page.route("http://localhost:5000/**", handle)
  return state
}

const desktop = { width: 1440, height: 900 }, phone = { width: 390, height: 844 }
async function run(engine, name, { view, theme }, act) {
  const mobile = view === phone
  const context = await engine.newContext({ viewport: view, locale: "es-PE", colorScheme: theme, timezoneId: "America/Lima", isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 })
  const page = await context.newPage()
  page.on("pageerror", error => console.log(`!! ${name} page: ${String(error).slice(0, 300)}`))
  if (name === "safari") page.on("console", message => console.log(`-- ${message.type()} ${message.text().slice(0, 300)}`))
  const shot = tag => page.screenshot({ path: `${out}/${name}-${tag}.jpg`, type: "jpeg", quality: 82 })
  const state = await mock(page, { theme })
  try {
    await act.before?.(page)
    await page.goto(base + "/agentes", { waitUntil: "domcontentloaded", timeout: 90000 })
    await page.getByTestId("voice-call-start").waitFor({ timeout: 60000 })
    await page.waitForTimeout(2000)
    await act.run(page, shot, state)
    console.log(`DONE ${name} asked=${state.asked} said=${state.said} heard=${state.heard.length}`)
  } catch (error) { console.log(`!! ${name}: ${String(error).slice(0, 600)}`); await shot("error").catch(() => null) }
  await context.close()
}
const phase = (page, wanted) => page.locator(`[data-testid="voice-call"][data-phase="${wanted}"]`).waitFor({ timeout: 25000 })
const whole = { run: async (page, shot) => {
  await shot("button")
  await page.getByTestId("voice-call-start").click()
  await page.waitForTimeout(900); console.log("TOAST", await page.locator("[data-sonner-toast]").allInnerTexts())
  await phase(page, "listening"); await shot("listening")
  await phase(page, "hearing")
  await phase(page, "thinking"); await page.waitForTimeout(900); await shot("thinking")
  await phase(page, "speaking"); await page.waitForTimeout(1200); await shot("speaking")
  await phase(page, "listening")
  await page.getByRole("button", { name: "Terminar llamada" }).click()
  await page.waitForTimeout(900); await shot("after")
} }

const chrome = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${mic}%noloop`] })
if (!process.env.ONLY) await run(chrome, "desktop-light", { view: desktop, theme: "light" }, whole)
await run(chrome, "desktop-dark", { view: desktop, theme: "dark" }, whole)
await run(chrome, "phone-light", { view: phone, theme: "light" }, whole)
await run(chrome, "menu", { view: desktop, theme: "light" }, { run: async (page, shot) => {
  await page.locator(".chat-model-trigger:visible").first().click(); await page.waitForTimeout(500)
  await page.getByTestId("composer-fast-toggle").click(); await page.waitForTimeout(400); await shot("fast")
  await page.keyboard.press("Escape"); await page.waitForTimeout(400); await shot("sign")
} })
await run(chrome, "refused", { view: phone, theme: "light" }, {
  before: page => page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("", "NotAllowedError") } }),
  run: async (page, shot) => { await page.getByTestId("voice-call-start").click(); await page.waitForTimeout(900); await shot("toast") },
})
await chrome.close()

// The engine of Safari, with a microphone made of the same file.
const safari = await webkit.launch()
const file = readFileSync(mic).toString("base64")
await run(safari, "safari", { view: phone, theme: "light" }, { ...whole, before: page => page.addInitScript(encoded => {
  const getUserMedia = async () => {
    const context = new AudioContext(), to = context.createMediaStreamDestination(), source = context.createBufferSource()
    source.buffer = await context.decodeAudioData(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer)
    source.connect(to); void context.resume(); source.start(); console.log("MIC", context.state, to.stream.getAudioTracks().length)
    return to.stream
  }
  console.log("DEVICES", String(navigator.mediaDevices), typeof AudioWorkletNode, isSecureContext)
  if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: getUserMedia, configurable: true })
  else Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia } })
}, file) })
await safari.close()

for (const [dir, files] of [[out, readdirSync(out)], ["/tmp/voz", existsSync("/tmp/voz") ? readdirSync("/tmp/voz") : []]]) for (const name of files) {
  const data = readFileSync(`${dir}/${name}`).toString("base64")
  for (let at = 0, part = 0; at < data.length; at += 12000, part++) console.log(`@@IMG ${name} ${part} ${data.slice(at, at + 12000)}`)
  console.log(`@@END ${name} ${data.length}`)
}
