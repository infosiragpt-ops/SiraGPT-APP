// Pictures of /agentes with invented data. Temporary branch: never merged.
import { chromium } from "@playwright/test"
import { mkdirSync, readFileSync, readdirSync } from "node:fs"

const base = "http://localhost:3005"
const out = "/tmp/capturas"
mkdirSync(out, { recursive: true })
const now = Date.now()
const ago = hours => new Date(now - hours * 3600e3).toISOString()

const user = { id: "u-demo", name: "Valeria Castro", email: "valeria@example.com", plan: "PRO", isAdmin: false, isSuperAdmin: false,
  apiUsage: 24000, monthlyLimit: 100000, createdAt: ago(3000), updatedAt: ago(1) }
const models = [
  { id: "m1", name: "deepseek/deepseek-v4-flash", displayName: "DeepSeek V4 Flash", provider: "DeepSeek", type: "TEXT", contextLength: 500000 },
  { id: "m2", name: "deepseek/deepseek-v4-pro", displayName: "DeepSeek V4 Pro", provider: "DeepSeek", type: "TEXT", contextLength: 500000 },
]
const answer = `Sí conviene ampliar el horario, pero solo de jueves a sábado.

## Lo que muestran los datos

Las ventas de la noche crecen **38 %** esos tres días. El resto de la semana no cubren el costo del turno.

| Día | Ventas de noche | Costo del turno | Margen |
| --- | ---: | ---: | ---: |
| Lunes a miércoles | S/ 640 | S/ 720 | −S/ 80 |
| Jueves | S/ 1,480 | S/ 720 | S/ 760 |
| Viernes y sábado | S/ 2,310 | S/ 860 | S/ 1,450 |

### Qué haría primero

1. Abrir hasta las 11 p. m. de jueves a sábado durante cuatro semanas.
2. Medir \`ticket_promedio\` y clientes nuevos cada noche.
3. Decidir con esos números si se suma el miércoles.

> El supuesto más débil es el costo del personal: cambia si el turno pasa de seis horas.

\`\`\`python
margen = ventas_noche - costo_turno
print(f"Margen semanal: S/ {margen.sum():,.0f}")
\`\`\``
const chat = { userId: user.id, id: "c1", title: "Horario nocturno de la cafetería", model: models[1].name, createdAt: ago(1), updatedAt: ago(0.2),
  messages: [
    { id: "m-u1", chatId: "c1", role: "USER", content: "¿Me conviene abrir de noche la cafetería? Usa las ventas de noviembre.", timestamp: ago(0.4) },
    { id: "m-a1", chatId: "c1", role: "ASSISTANT", content: answer, timestamp: ago(0.35),
      generationUsage: { tokensIn: 42000, tokensOut: 900, total: 42900, contextTokens: 42000, contextWindow: 500000, model: models[1].name } },
    { id: "m-u3", chatId: "c1", role: "USER", content: "¿Cuánto personal necesito esas noches?", timestamp: ago(0.34) },
    { id: "m-a3", chatId: "c1", role: "ASSISTANT", content: "Tres personas: dos en barra y una en sala. Los viernes conviene sumar una cuarta entre las 8 y las 10 p. m.", timestamp: ago(0.33) },
    { id: "m-u4", chatId: "c1", role: "USER", content: "Arma el turno de jueves a sábado", timestamp: ago(0.32) },
    { id: "m-a4", chatId: "c1", role: "ASSISTANT", content: "Listo. Jueves de 6 a 11 p. m.; viernes y sábado de 6 a 11:30 p. m., con un descanso de 20 minutos por persona.", timestamp: ago(0.31) },
    { id: "m-u2", chatId: "c1", role: "USER", content: "Resúmelo en una frase para mi socio.", timestamp: ago(0.3) },
    { id: "m-a2", chatId: "c1", role: "ASSISTANT", content: "Abramos de noche solo de jueves a sábado: esos días dejan S/ 2,210 de margen por semana y los demás pierden dinero.", timestamp: ago(0.25) },
  ] }
const titles = [["c1", "Horario nocturno de la cafetería", 0.2], ["c2", "Presentación para inversionistas", 3], ["c3", "Encuesta de satisfacción", 7],
  ["c4", "Corregir el informe trimestral", 28], ["c5", "Ideas para el logotipo", 31], ["c6", "Análisis de ventas en Excel", 80],
  ["c7", "Traducción del contrato", 120], ["c8", "Plan de estudios de inglés", 300], ["c9", "Receta para veinte personas", 700]]
const chats = titles.map(([id, title, h]) => ({ ...chat, id, title, updatedAt: ago(h), createdAt: ago(h), messages: [] }))

const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
async function mock(page, { theme, open, signedOut }) {
  await page.addInitScript(({ theme, open, signedOut }) => {
    if (!signedOut) localStorage.setItem("auth-token", "demo")
    localStorage.setItem("theme", theme)
    if (open) localStorage.setItem("currentChatId", "c1"); else localStorage.removeItem("currentChatId")
  }, { theme, open, signedOut })
  const handle = route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace(/^\/api(?=\/|$)/, "")
    if (path === "/auth/me") return signedOut ? json(route, { error: "no" }, 401) : json(route, { user })
    if (path === "/health") return request.method() === "HEAD" ? route.fulfill({ status: 204 }) : json(route, { status: "healthy" })
    if (path === "/ai/models") return json(route, { models })
    if (path === "/payments/subscription") return json(route, { plan: "PRO", status: "active", subscription: null, apiUsage: 24000, monthlyLimit: 100000 })
    if (path === "/chats" && request.method() === "GET") return json(route, { chats, pagination: { page: 1, limit: 20, total: chats.length, pages: 1 } })
    if (path === "/chats/c1") return json(route, { chat })
    return json(route, {})
  }
  await page.route("**/api/**", handle)
  await page.route("http://localhost:5000/**", handle)
}

const desktop = { width: 1440, height: 900 }, phone = { width: 390, height: 844 }
const only = (process.env.SCENES || "").split(",").filter(Boolean)
const scenes = []
const add = (name, options, act) => { if (!only.length || only.some(part => name.includes(part))) scenes.push({ name, ...options, act }) }
for (const theme of ["light", "dark"]) {
  add(`home-desktop-${theme}`, { view: desktop, theme })
  add(`home-phone-${theme}`, { view: phone, theme })
  add(`chat-desktop-${theme}`, { view: desktop, theme, open: true }, async page => { await page.mouse.move(700, 300); await page.mouse.wheel(0, -4000) })
  add(`chat-phone-${theme}`, { view: phone, theme, open: true })
}
add("chat-end-desktop-light", { view: desktop, theme: "light", open: true })
add("coding-desktop-light", { view: desktop, theme: "light" }, page => page.getByTestId("workspace-coding").first().click())
add("typed-desktop-light", { view: desktop, theme: "light" }, page => page.locator("textarea:visible").first().fill("Compara estas dos propuestas y dime cuál firmar"))
add("plus-desktop-light", { view: desktop, theme: "light" }, page => page.locator(".composer-plus-liquid-button:visible").first().click())
add("model-desktop-dark", { view: desktop, theme: "dark" }, page => page.locator(".chat-model-trigger:visible").first().click())
add("sidebar-phone-light", { view: phone, theme: "light" }, page => page.getByTestId("chat-mobile-sidebar-open").click())
add("search-desktop-light", { view: desktop, theme: "light" }, page => page.getByTestId("workspace-search-chats").click())
add("index-desktop-light", { view: desktop, theme: "light", open: true }, page => page.getByTestId("conversation-index").hover())
add("index-desktop-dark", { view: desktop, theme: "dark", open: true }, page => page.getByTestId("conversation-index").hover())
add("search-desktop-dark", { view: desktop, theme: "dark" }, page => page.getByTestId("workspace-search-chats").click())
add("command-desktop-light", { view: desktop, theme: "light" }, async page => { await page.keyboard.press("Control+k"); await page.keyboard.type("conf") })
add("plus-phone-light", { view: phone, theme: "light" }, page => page.locator(".composer-plus-liquid-button:visible").first().click())
add("coding-phone-light", { view: phone, theme: "light" }, page => page.getByTestId("workspace-coding").first().click())
add("login-desktop", { view: desktop, theme: "light", signedOut: true, url: "/auth/login" })
add("login-phone", { view: phone, theme: "light", signedOut: true, url: "/auth/login" })

const browser = await chromium.launch()
for (const scene of scenes) {
  const mobile = scene.view === phone
  const context = await browser.newContext({ viewport: scene.view, locale: "es-PE", colorScheme: scene.theme, timezoneId: "America/Lima",
    isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 })
  const page = await context.newPage()
  try {
    await mock(page, scene)
    await page.goto(base + (scene.url || "/agentes"), { waitUntil: "domcontentloaded", timeout: 90000 })
    await page.waitForSelector(scene.signedOut ? "form" : scene.open ? ".chat-assistant-message" : '[data-testid="chat-composer-surface"]', { timeout: 60000 })
    await page.waitForTimeout(2200)
    if (scene.act) { await scene.act(page); await page.waitForTimeout(1100) }
  } catch (error) { console.log(`!! ${scene.name}: ${String(error).slice(0, 400)}`) }
  await page.screenshot({ path: `${out}/${scene.name}.jpg`, type: "jpeg", quality: 82 }).catch(error => console.log(String(error)))
  await context.close()
}
await browser.close()
for (const file of readdirSync(out)) {
  const data = readFileSync(`${out}/${file}`).toString("base64")
  for (let at = 0, part = 0; at < data.length; at += 12000, part++) console.log(`@@IMG ${file} ${part} ${data.slice(at, at + 12000)}`)
  console.log(`@@END ${file} ${data.length}`)
}
