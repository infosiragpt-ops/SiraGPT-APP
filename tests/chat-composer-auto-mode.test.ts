import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { detectComposerAutoMode, extractSpokenImageSettings, hasExplicitSearchOrComputerCommand, __test } from "../lib/chat/composer-auto-mode"

const mode = (input: string, ctx?: Parameters<typeof detectComposerAutoMode>[1]) => detectComposerAutoMode(input, ctx)?.mode ?? null

describe("composer auto mode — deterministic intent → tool chip", () => {
  it("switches on Imágenes for create requests and extracts settings", () => {
    assert.equal(mode("crea una imagen de un gato astronauta"), "image")
    assert.equal(mode("hazme un logo minimalista para una cafetería"), "image")
    assert.equal(mode("genera 3 fotos hiperrealistas de un bosque, formato vertical"), "image")
    const decision = detectComposerAutoMode("genera 3 fotos hiperrealistas de un bosque, formato vertical")!
    assert.deepEqual(decision.settings, { imageCount: 3, imageAspectRatio: "9:16", imageQuality: "4K" })
    assert.equal(detectComposerAutoMode("dibuja un poster horizontal en 4k de una ciudad")!.settings.imageAspectRatio, "16:9")
    assert.equal(mode("make an illustration of a dragon"), "image")
  })

  it("never hijacks image analysis or figurative uses of 'imagen'", () => {
    assert.equal(mode("describe esta imagen"), null)
    assert.equal(mode("transcribe la foto"), null)
    assert.equal(mode("¿qué ves en esta imagen?"), null)
    assert.equal(mode("crea una estrategia para mejorar la imagen corporativa de la empresa"), null)
    assert.equal(mode("explícame qué es una imagen mental"), null)
  })

  it("switches on Video / Música / Voz with their settings", () => {
    const video = detectComposerAutoMode("haz un video vertical de 10 segundos de un perro corriendo sin audio")!
    assert.equal(video.mode, "video")
    assert.deepEqual(video.settings, { videoDuration: 10, videoAspectRatio: "9:16", videoAudio: false })
    const music = detectComposerAutoMode("crea una canción de rock de 2 minutos sobre el verano")!
    assert.equal(music.mode, "music")
    assert.equal(music.settings.musicDurationSeconds, 120)
    const voice = detectComposerAutoMode("narra este texto: Había una vez un reino lejano.")!
    assert.equal(voice.mode, "voice")
    assert.equal(voice.cleanedPrompt, "Había una vez un reino lejano.")
  })

  it("keeps lyrics, opinions and advice on plain chat", () => {
    assert.equal(mode("escribe la letra de una canción sobre el mar"), null)
    assert.equal(mode("dame tu voz sobre este tema"), null)
    assert.equal(mode("¿qué canción me recomiendas para estudiar?"), null)
    assert.equal(mode("cuéntame la historia de la música clásica"), null)
  })

  it("switches on the document formats for create/export requests", () => {
    assert.equal(mode("crea un word con un contrato de arrendamiento"), "docx")
    assert.equal(mode("hazme una ppt sobre energías renovables con 8 diapositivas"), "pptx")
    assert.equal(mode("genera un excel con el presupuesto mensual"), "xlsx")
    assert.equal(mode("redacta un informe ejecutivo en pdf"), "docx")
    assert.equal(mode("exportalo a excel"), "xlsx")
  })

  it("does not treat questions or edits of an attached document as a new file", () => {
    const attachments = [{ name: "tesis.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }]
    assert.equal(mode("¿cuántas páginas tiene el word?", { attachments }), null)
    assert.equal(mode("corrige la ortografía del documento", { attachments }), null)
    assert.equal(mode("resume el archivo adjunto", { attachments }), null)
    assert.equal(mode("crea un nuevo word a partir de este documento", { attachments }), "docx")
  })

  it("switches on web search for live-information requests only", () => {
    assert.equal(mode("busca en internet las últimas noticias sobre el dólar"), "web_search")
    assert.equal(mode("investiga en la web el precio actual del bitcoin"), "web_search")
    assert.equal(mode("busca un sinónimo de rápido"), null)
    assert.equal(mode("hola"), null)
  })

  it("exposes the settings extractors", () => {
    assert.equal(__test.extractImageCount("dame cuatro versiones"), 4)
    assert.equal(__test.extractImageCount("dame 12 imagenes"), 4, "clamped to the picker maximum")
    assert.equal(__test.extractMusicDuration("una pista de 45 segundos"), 45)
    assert.equal(__test.cleanVoicePrompt("Lee este texto: buenas noches a todos"), "buenas noches a todos")
  })

  it("extracts spoken aspect ratio, quality, and count even with colloquial phrasing or typos", () => {
    assert.deepEqual(
      extractSpokenImageSettings("quiero que sea rectángulo par aportada de Facebook"),
      { imageAspectRatio: "16:9" },
    )
    assert.deepEqual(
      extractSpokenImageSettings("quiero que sea rectangular para portada de Facebook"),
      { imageAspectRatio: "16:9" },
    )
    assert.deepEqual(
      extractSpokenImageSettings("dame 3 versiones verticales en 4K para historia de Instagram"),
      { imageAspectRatio: "9:16", imageCount: 3, imageQuality: "4K" },
    )
    assert.deepEqual(
      extractSpokenImageSettings("quiero que sea vertical para historia de Facebook"),
      { imageAspectRatio: "9:16" },
    )
    assert.deepEqual(
      extractSpokenImageSettings("ahora en 16x9 en 2k"),
      { imageAspectRatio: "16:9", imageQuality: "2K" },
    )
  })

  it("keeps document deliverables mentioning a cover or image on their document mode", () => {
    assert.equal(mode("crea un word con portada de tesis"), "docx")
    assert.equal(mode("hazme una ppt con esta imagen de fondo"), "pptx")
    assert.equal(mode("crea una imagen basada en este documento"), "image")
  })

  it("never auto-activates Imágenes for social post/copy text requests mentioning a photo or image, while preserving legitimate image creation", () => {
    const imgAttachment = [{ name: "turnitin.png", mimeType: "image/png" }]
    for (const text of [
      "hazme un post para Facebook con esta imagen",
      "crea un post para LinkedIn sobre esta foto",
      "dame un copy para esta foto",
      "dame un copy para esta imagen",
      "dame un copy en la imagen",
      "con esta imagen hazme un post para Facebook",
      "dame 3 opciones de copy para esta imagen",
      "quiero que me hagas un post para Facebook con esta imagen",
      "genera un caption para esta imagen",
      "dame una descripción de esta imagen",
      "hazme un título para esta portada",
      "make a Facebook post with this image",
      "create a caption for this photo",
      "escribe un copy en la imagen",
      "escríbeme un copy en la imagen",
      "escríbeme un copy para esta imagen",
    ]) {
      assert.equal(mode(text), null, `without attachment: ${text}`)
      assert.equal(mode(text, { attachments: imgAttachment }), null, `with attachment: ${text}`)
    }

    // Legitimate image creation mentioning a post/copy as destination or detail still activates Imágenes
    const fbImg = detectComposerAutoMode("hazme una imagen horizontal para un post para Facebook")
    assert.equal(fbImg?.mode, "image")
    assert.equal(fbImg?.settings.imageAspectRatio, "16:9")

    const igImg = detectComposerAutoMode("genera una foto cuadrada para un post de Instagram")
    assert.equal(igImg?.mode, "image")
    assert.equal(igImg?.settings.imageAspectRatio, "1:1")

    const bannerCopy = detectComposerAutoMode("crea un banner para Facebook con el copy Oferta")
    assert.equal(bannerCopy?.mode, "image")
    assert.equal(bannerCopy?.settings.imageAspectRatio, "16:9")

    const leadingPost = detectComposerAutoMode("para un post de Instagram crea una imagen cuadrada de un café")
    assert.equal(leadingPost?.mode, "image")
    assert.equal(leadingPost?.settings.imageAspectRatio, "1:1")

    // PR #1158 framing request with portada keeps image settings
    const fbCover = detectComposerAutoMode("quiero que sea rectángulo par aportada de Facebook")
    assert.equal(fbCover?.mode, "image")
    assert.equal(fbCover?.settings.imageAspectRatio, "16:9")

    // Mixed search/computer + generation must not flip Imágenes chip (handled by agentic runtime)
    assert.equal(hasExplicitSearchOrComputerCommand("busca en internet tendencias de diseño 2026 y crea una imagen para Instagram"), true)
    assert.equal(hasExplicitSearchOrComputerCommand("busca en vivo ofertas de laptops y crea un banner para Facebook"), true)
    assert.equal(hasExplicitSearchOrComputerCommand("abre tu computadora y búscame ofertas de prendas de vestir de mujer"), true)
    assert.equal(hasExplicitSearchOrComputerCommand("reserva una cita médica mañana"), true)
    assert.equal(hasExplicitSearchOrComputerCommand("agenda una cita en el DMV"), true)
    assert.equal(hasExplicitSearchOrComputerCommand("abre https://clinica.pe y reserva una cita"), true)
    assert.equal(hasExplicitSearchOrComputerCommand("entra a https://clinica.pe y crea un banner con su logo"), true)
    assert.equal(hasExplicitSearchOrComputerCommand("crea un banner con el texto: reserva una cita y abre https://clinica.pe"), true)
    assert.equal(hasExplicitSearchOrComputerCommand("crea un banner usando el logo de https://clinica.pe"), true)
    // Real navigation/open commands with QUOTED destination URLs must remain detected
    assert.equal(hasExplicitSearchOrComputerCommand('abre "https://example.com" y luego crea un banner'), true)
    assert.equal(hasExplicitSearchOrComputerCommand('entra a "https://example.com" y crea un banner con su logo'), true)
    assert.equal(hasExplicitSearchOrComputerCommand('visita «https://example.com» y hazme un afiche'), true)
    assert.equal(hasExplicitSearchOrComputerCommand("abre 'https://example.com' y reserva una cita"), true)
    assert.equal(hasExplicitSearchOrComputerCommand('abre "www.example.com" y luego crea un banner'), true)
    assert.notEqual(mode('abre "https://example.com" y luego crea un banner'), "image")
    assert.notEqual(mode('entra a "https://example.com" y crea un banner con su logo'), "image")
    assert.notEqual(mode('visita «https://example.com» y hazme un afiche'), "image")
    // Same URL as printed text ON a banner or image stays image creation/edit
    assert.equal(hasExplicitSearchOrComputerCommand('crea un banner con el texto "https://example.com"'), false)
    assert.equal(hasExplicitSearchOrComputerCommand('crea un banner para Facebook que diga "https://example.com"'), false)
    assert.equal(hasExplicitSearchOrComputerCommand('crea un banner con el texto: visita "https://example.com"'), false)
    assert.equal(hasExplicitSearchOrComputerCommand('escribe "https://example.com" en la imagen'), false)
    assert.equal(hasExplicitSearchOrComputerCommand('cambia el texto de la imagen a "visita https://example.com"'), false)
    assert.equal(mode('crea un banner con el texto "https://example.com"'), "image")
    assert.equal(mode('crea un banner para Facebook que diga "https://example.com"'), "image")
    assert.equal(mode('crea un banner con el texto: visita "https://example.com"'), "image")
    assert.equal(hasExplicitSearchOrComputerCommand("crea un banner para Facebook con el copy Oferta"), false)
    assert.equal(hasExplicitSearchOrComputerCommand("cambia el copy de la imagen a Oferta"), false)
    assert.equal(hasExplicitSearchOrComputerCommand("cambia las fuentes de la imagen y pon Oferta"), false)
    // Quoted/printed ad copy and printed URLs on banners/posters must NOT be mistaken for booking or browsing commands
    assert.equal(hasExplicitSearchOrComputerCommand("crea un banner para una clínica con el texto: reserva una cita"), false)
    assert.equal(hasExplicitSearchOrComputerCommand('crea un afiche para clínica con el texto "agenda una cita hoy"'), false)
    assert.equal(hasExplicitSearchOrComputerCommand("crea un banner para Facebook que diga https://clinica.pe"), false)
    assert.equal(hasExplicitSearchOrComputerCommand("crea un afiche con la web www.clinica-lima.pe y el copy Oferta"), false)
    assert.equal(hasExplicitSearchOrComputerCommand("crea un banner para una clínica con el texto: visita https://clinica.pe"), false)
    assert.equal(hasExplicitSearchOrComputerCommand("escribe https://clinica.pe en la imagen"), false)
    assert.equal(hasExplicitSearchOrComputerCommand("cambia el texto de la imagen a: reserva una cita"), false)
    assert.equal(hasExplicitSearchOrComputerCommand('cambia el copy de la imagen a "busca tu oferta hoy"'), false)
    assert.equal(mode("crea un banner para una clínica con el texto: reserva una cita"), "image")
    assert.equal(mode('crea un afiche para clínica con el texto "agenda una cita hoy"'), "image")
    assert.equal(mode("crea un banner para Facebook que diga https://clinica.pe"), "image")
    assert.equal(mode("crea un afiche con la web www.clinica-lima.pe y el copy Oferta"), "image")
    assert.equal(mode("crea un banner para una clínica con el texto: visita https://clinica.pe"), "image")
    assert.notEqual(mode("busca en internet tendencias de diseño 2026 y crea una imagen para Instagram"), "image")
    assert.notEqual(mode("busca en vivo ofertas de laptops y crea un banner para Facebook"), "image")
    assert.notEqual(mode("investiga en internet precios de café en Lima y genera un afiche con los resultados"), "image")
    assert.notEqual(mode("entra a https://clinica.pe y crea un banner con su logo"), "image")
    assert.notEqual(mode("crea un banner con el texto: reserva una cita y abre https://clinica.pe"), "image")
  })

  it("integrates spoken image settings into handleImageGeneration while preserving PR #1158 follow-up routes", () => {
    const chatSource = fs.readFileSync(
      path.join(process.cwd(), "components", "chat-interface-enhanced.tsx"),
      "utf8",
    )
    assert.match(chatSource, /import \{ extractSpokenImageSettings, isImageEditFollowup, latestAnswerImage \} from '@\/lib\/chat\/image-followup'/)
    assert.match(chatSource, /const spokenImageSettings = extractSpokenImageSettings\(prompt\);/)
    assert.match(chatSource, /aspectRatio: effectiveAspectRatio,\s*quality: effectiveQuality,\s*imageCount: effectiveImageCount,/)
    assert.match(chatSource, /latestAnswerImage\(chatToUpdate\?\.messages \|\| \[\], chatToUpdate\?\.id\)/)
    assert.match(chatSource, /const isAttachedImageEditTurn = !isFreePlan/)
    assert.match(chatSource, /const explicitSearchOrComputerCommand = hasExplicitSearchOrComputerCommand\(msg\);/)
    assert.match(chatSource, /const hasCurrentTurnMediaRoute = !hasDedicatedConnector/)
    assert.match(chatSource, /const hasRecentImageEditFollowup = !isFreePlan/)
    assert.match(chatSource, /&& !imageOnlyTurn\s*&& !hasCurrentTurnMediaRoute\s*&& !hasRecentImageEditFollowup/)
    assert.match(chatSource, /const followupEditTarget = !imageEditTarget/)
  })
})
