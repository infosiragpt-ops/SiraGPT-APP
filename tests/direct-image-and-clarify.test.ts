import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

import {
  classifyIntentFastPath,
  isAmbiguousPrompt,
  isLightweightConversationalPrompt,
  isPictureRequest,
} from "../lib/ai-service"
import { detectComposerAutoMode } from "../lib/chat/composer-auto-mode"

describe("automatic direct image creation and editing from chat", () => {
  it("routes direct visual subject prompts like 'crea un burro' to image without any tool selected", () => {
    for (const prompt of [
      "crea un burro",
      "crea un gato espacial",
      "hazme un león rojo",
      "dibuja una casa moderna en la montaña",
      "pinta un atardecer en la playa",
      "genera un dragón dorado",
    ]) {
      assert.equal(isPictureRequest(prompt), true, `picture: ${prompt}`)
      assert.equal(isLightweightConversationalPrompt(prompt), false, `not lightweight text: ${prompt}`)
      assert.equal(classifyIntentFastPath(prompt), "image", `fast path: ${prompt}`)
      assert.equal(detectComposerAutoMode(prompt)?.mode, "image", `composer auto mode: ${prompt}`)
    }
  })

  it("never misroutes documents, apps, games, video, audio, or analysis prompts to image", () => {
    assert.equal(classifyIntentFastPath("crea un word sobre burros"), "doc")
    assert.equal(classifyIntentFastPath("crea una app de gestión"), "webdev")
    assert.notEqual(classifyIntentFastPath("crea un juego de aventuras"), "image")
    assert.equal(classifyIntentFastPath("crea un video de un burro corriendo"), "video")
    assert.equal(classifyIntentFastPath("crea una canción sobre un burro"), "agent_task")
    assert.equal(isPictureRequest("crea un cuento sobre un burro"), false)
    assert.equal(isPictureRequest("crea una estrategia para mejorar la imagen corporativa"), false)
    assert.notEqual(classifyIntentFastPath("describe esta imagen"), "image")
    assert.notEqual(classifyIntentFastPath("¿qué ves en esta foto?"), "image")
  })

  it("reads what the phone's corrector changed: «excel» and «gastos»", () => {
    const prompt = "crea un excelente que pueda medir mis ingresos y gatos"
    assert.equal(classifyIntentFastPath(prompt), "doc")
    assert.equal(isPictureRequest(prompt), false)
    assert.equal(detectComposerAutoMode(prompt)?.mode === "image", false)
    assert.notEqual(classifyIntentFastPath("haz un excelente resumen de la clase"), "doc")
  })

  it("takes a framing word for a picture, not for a house plan", () => {
    assert.equal(classifyIntentFastPath("crea una foto de mi producto en primer plano con fondo blanco"), "image")
    assert.notEqual(classifyIntentFastPath("ahora en primer plano"), "plan")
    assert.equal(classifyIntentFastPath("hazme el plano de una casa de dos pisos"), "plan")
  })

  // The whole list lives in backend/tests/media-request.test.js: the browser
  // reads the same rule.
  it("never draws when nobody asks for a picture", () => {
    for (const prompt of [
      "de la imagen qie te di cual es la respuesta correcta?",
      "resuelve el ejercicio de la imagen",
      "convierte la imagen a texto",
      "hazme un chiste",
      "genera una contraseña segura",
      "haz una suma de 3 y 5",
      "haz una oración con la palabra perro",
      "dame un resumen com si fuera un antecedente de tesis",
      "crea un informe sobre volcanes con una imagen de un volcán",
      "no me hagas una imagen, solo responde",
    ]) {
      assert.equal(isPictureRequest(prompt), false, prompt)
      assert.notEqual(classifyIntentFastPath(prompt), "image", `fast path: ${prompt}`)
      assert.notEqual(detectComposerAutoMode(prompt)?.mode, "image", `composer: ${prompt}`)
    }
  })
})

describe("clarification on unclear and ambiguous prompts", () => {
  it("flags unintelligible text, deictic commands without context, and vague creation requests", () => {
    for (const prompt of [
      "asdfghj",
      "jjjjjj",
      "qwrtyz",
      "...",
      "arréglalo",
      "cámbialo",
      "modifícalo",
      "crea algo de marketing",
      "hazme un material sobre ventas",
      "prepara algo para mi negocio",
    ]) {
      assert.equal(isAmbiguousPrompt(prompt), true, `ambiguous: ${prompt}`)
      assert.equal(classifyIntentFastPath(prompt), "ambiguous", `fast path ambiguous: ${prompt}`)
    }
  })

  it("does not misfire on greetings, concrete prompts, or deictic edits when conversation context exists", () => {
    assert.equal(isAmbiguousPrompt("hola"), false)
    assert.equal(isAmbiguousPrompt("buenos dias"), false)
    assert.equal(isAmbiguousPrompt("crea un burro"), false)
    assert.equal(isAmbiguousPrompt("ayúdame con la tesis"), false)
    assert.equal(isAmbiguousPrompt("genera un informe en Word sobre ventas"), false)
    assert.equal(isAmbiguousPrompt("arréglalo", { hasContext: true }), false)
    assert.equal(isAmbiguousPrompt("modifícalo", { hasContext: true }), false)
  })
})

describe("Coding view redesign and removal of manual Imágenes menu item (source contract)", () => {
  const chatInterface = fs.readFileSync(path.join(process.cwd(), "components", "chat-interface-enhanced.tsx"), "utf8")
  const workspaceControls = fs.readFileSync(path.join(process.cwd(), "components", "chat", "workspace-controls.tsx"), "utf8")
  const appSidebar = fs.readFileSync(path.join(process.cwd(), "components", "app-sidebar.tsx"), "utf8")

  it("omits SiraWave in Coding mode while keeping it in Chat agéntico", () => {
    assert.match(workspaceControls, /\{!coding && <SiraWave coding=\{false\} \/>\}/)
  })

  it("wires CodingControlBar into Coding landing and CodingSidebar into AppSidebar", () => {
    assert.match(chatInterface, /<CodingControlBar/)
    assert.match(chatInterface, /data-testid="coding-new-session-title"/)
    assert.match(appSidebar, /<CodingSidebar/)
    assert.match(appSidebar, /<CodingSidebarHeaderToggle/)
  })

  it("removes the manual Imágenes option from the composer '+' menu", () => {
    assert.doesNotMatch(chatInterface, /Genera imágenes con IA/)
    assert.doesNotMatch(chatInterface, /handleImageGenerationToggle/)
  })

  it("has no image tool left to select: pictures, their format and their number are asked for in words", () => {
    assert.doesNotMatch(chatInterface, /isImageGenerationActive|imagenes-mode-chip|selectedImageModel|setSelectedImage(?:AspectRatio|Count|Quality)/)
  })

  it("lets a picture keep the words of programming that are about it", () => {
    assert.match(chatInterface, /const codingWorkspace = wantsCode && !codeWordsMeanPicture\(msg, \{/)
    // Read as something else, the message goes on as before.
    assert.match(chatInterface, /const programs = wantsCode && \(!picture \|\| picture\.kind === 'words'\)/)
    assert.equal(chatInterface.match(/codingWorkspace: programs,/g)?.length, 2)
  })

  it("routes ambiguous intents explicitly to the clarifying pipeline", () => {
    assert.match(chatInterface, /case 'ambiguous':\s*await runContextPipeline\('ambiguous'\);\s*break;/)
  })
})
