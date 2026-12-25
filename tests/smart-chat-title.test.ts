import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import {
  deriveSmartChatTitle,
  isUpgradeableChatTitle,
  titleFromFirstRequest,
  normalizeDisplayChatTitle,
} from "../lib/chat/smart-chat-title"

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8")

describe("smart chat titles & sidebar display normalization", () => {
  it("normalizes common Spanish action-verb typos and polite filler from the /agentes sidebar", () => {
    assert.equal(normalizeDisplayChatTitle("transcirbir"), "Transcribir")
    assert.equal(normalizeDisplayChatTitle("transcibrir"), "Transcribir")
    assert.equal(normalizeDisplayChatTitle("trascribir"), "Transcribir")
    assert.equal(normalizeDisplayChatTitle("transcribir"), "Transcribir")
    assert.equal(normalizeDisplayChatTitle("transcribir porfavor"), "Transcribir")
    assert.equal(normalizeDisplayChatTitle("transcribir por favor!"), "Transcribir")
    assert.equal(normalizeDisplayChatTitle("por favor transcribir"), "Transcribir")
    assert.equal(normalizeDisplayChatTitle("resumri por favor"), "Resumir")
    assert.equal(normalizeDisplayChatTitle("traducri"), "Traducir")
  })

  it("maps empty or placeholder titles to Nuevo chat and strips legacy bot prefixes", () => {
    assert.equal(normalizeDisplayChatTitle(""), "Nuevo chat")
    assert.equal(normalizeDisplayChatTitle("   "), "Nuevo chat")
    assert.equal(normalizeDisplayChatTitle("New Chat"), "Nuevo chat")
    assert.equal(normalizeDisplayChatTitle("🤖 Tarea: Revisar contrato"), "Revisar contrato")
  })

  it("capitalizes natural-language titles while preserving commands, mentions, and code paths", () => {
    assert.equal(
      normalizeDisplayChatTitle("estrategias metacognitivas en educación"),
      "Estrategias metacognitivas en educación",
    )
    assert.equal(normalizeDisplayChatTitle("/planificar lanzamiento"), "/planificar lanzamiento")
    assert.equal(normalizeDisplayChatTitle("@github revisar PR"), "@github revisar PR")
    assert.equal(normalizeDisplayChatTitle("components/app-sidebar.tsx"), "components/app-sidebar.tsx")
  })

  it("enriches bare action-verb prompts with attached file names or URLs", () => {
    assert.equal(
      deriveSmartChatTitle("transcirbir", [{ originalName: "1729102000000-entrevista_final.mp3" }]),
      "Transcribir · entrevista final",
    )
    assert.equal(
      deriveSmartChatTitle("transcribir porfavor", [
        { name: "sesion_1.m4a" },
        { name: "sesion_2.m4a" },
      ]),
      "Transcribir · sesion 1 (+1)",
    )
    assert.equal(
      deriveSmartChatTitle("transcribir https://youtu.be/dQw4w9WgXcQ"),
      "Transcribir · youtu.be/dQw4w9WgXcQ",
    )
    assert.equal(
      deriveSmartChatTitle("https://www.youtube.com/watch?v=abc123xyz99"),
      "Enlace · YouTube · abc123xyz99",
    )
  })

  it("cuts long prompts on word boundaries up to 60 chars instead of slicing mid-word at 30 chars", () => {
    const longPrompt =
      "Diseña una arquitectura de microservicios resiliente para procesamiento de pagos en tiempo real"
    const derived = deriveSmartChatTitle(longPrompt)
    assert.ok(derived.endsWith("…"))
    assert.ok(derived.length <= 61)
    assert.ok(derived.startsWith("Diseña una arquitectura de microservicios resiliente"))
  })

  it("names a chat that opened with a greeting after its first real request", () => {
    const user = (content: string) => ({ role: "USER", content })
    const reply = { role: "ASSISTANT", content: "¡Hola! ¿En qué te ayudo?" }
    assert.equal(titleFromFirstRequest("Hola", [user("Hola"), reply, user("ok, gracias"), user("quiero unas zapatillas negras")]), "Quiero unas zapatillas negras")
    assert.equal(titleFromFirstRequest("Hola", [user("Hola"), reply]), "")
    assert.equal(titleFromFirstRequest("Zapatillas", [user("Hola"), user("hazme un logo")]), "", "a chat with its own name keeps it")
    for (const title of ["Buenas prácticas de cocina", "Hola mundo en Python", "Noche buena"]) {
      assert.equal(isUpgradeableChatTitle(title), false, title)
    }
  })

  it("identifies placeholder and bare-verb titles as upgradeable", () => {
    assert.equal(isUpgradeableChatTitle("New Chat"), true)
    assert.equal(isUpgradeableChatTitle("Nuevo chat"), true)
    assert.equal(isUpgradeableChatTitle("transcirbir"), true)
    assert.equal(isUpgradeableChatTitle("Transcribir"), true)
    assert.equal(isUpgradeableChatTitle("Transcribir · entrevista final"), false)
    assert.equal(isUpgradeableChatTitle("Plan trimestral de marketing"), false)
  })

  it("wires smart chat titles, route prefetch, and brand-safe export across sidebar, context, and backend", () => {
    const sidebar = read("components/app-sidebar.tsx")
    assert.match(sidebar, /normalizeDisplayChatTitle\(value,\s*"Nuevo chat"\)/)
    assert.match(sidebar, /brandModelLabel\(source\.model \|\| chat\.model \|\| ""\)/)
    assert.match(sidebar, /router\.prefetch\(['"]\/agentes['"]\)/)
    // Opening a new chat must keep the previous conversation in Back history.
    const newChat = sidebar.slice(sidebar.indexOf("const startNewChat ="), sidebar.indexOf("const handleNewChat ="))
    assert.match(newChat, /router\.push\(['"]\/agentes['"],\s*\{ scroll: false \}\)/)
    assert.match(newChat, /if \(hasPathChatId\) syncAgentsConversationUrl\(null\)/)
    assert.match(newChat, /else markAgentsNewChatHistoryState\(\)/)
    assert.doesNotMatch(newChat, /router\.replace\(/)
    const apps = sidebar.match(/<SidebarNavItem\s+href="\/conexiones"[\s\S]*?\/>/)?.[0] ?? ""
    assert.match(apps, /prefetchOnHover=\{prefetchOnHover\}/)
    assert.match(apps, /navigate=\{navigate\}/)
    assert.match(sidebar, /<Link\s+href=\{href\}\s+prefetch=\{false\}/)
    assert.match(sidebar, /onPointerEnter=\{\(\) => prefetchOnHover\(href\)\}/)
    assert.match(sidebar, /onFocus=\{\(\) => prefetchOnHover\(href\)\}/)

    const ctx = read("lib/chat-context-integrated.tsx")
    assert.match(ctx, /deriveSmartChatTitle\(initialContent,\s*initialFiles,\s*"Nuevo chat"\)/)

    const chatUi = read("components/chat-interface-enhanced.tsx")
    assert.match(chatUi, /deriveSmartChatTitle\(msg,\s*filesToSend,\s*"Nuevo chat"\)/)

    const backendAi = read("backend/src/routes/ai.js")
    assert.match(read("backend/src/services/chat-title.js"), /function deriveChatTitleFromPrompt\(prompt,\s*attachedFiles\)/)
    assert.match(backendAi, /chatTitleAfter\(chat\.title, prompt, userAttachedOnly\(processedFiles\)\)/)

    const decisionPanel = read("components/chat/decision-panel.tsx")
    assert.match(decisionPanel, /data-decision-kind=\{request\.kind\}/)
    assert.match(decisionPanel, /aria-keyshortcuts=/)
    assert.match(decisionPanel, /handlePanelKeyDown/)

    const briefLine = read("components/chat/request-brief-line.tsx")
    assert.match(briefLine, /data-brief-plane=\{brief\.plane \|\| undefined\}/)
  })
})
