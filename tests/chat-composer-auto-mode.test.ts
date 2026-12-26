import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { detectComposerAutoMode, toolForMessage, __test } from "../lib/chat/composer-auto-mode"

const mode = (input: string, ctx?: Parameters<typeof detectComposerAutoMode>[1]) => detectComposerAutoMode(input, ctx)?.mode ?? null

describe("composer auto mode — deterministic intent → tool chip", () => {
  it("keeps a find-in-page command local even when the text sounds time-sensitive", () => {
    for (const prompt of [
      "Busca en esta página el precio de hoy", "Busca en la página actual los avisos de hoy",
      "Busca en esta pestaña las noticias", "Search this page for news today",
    ]) assert.equal(mode(prompt), null, prompt)
    for (const prompt of [
      "Busca en la web el precio de hoy", "Busca en la web cómo usar Buscar en esta página",
      "Busca en esta página y en internet los precios de hoy",
    ]) assert.equal(mode(prompt), "web_search", prompt)
  })

  it("switches on Imágenes for create requests", () => {
    assert.equal(mode("crea una imagen de un gato astronauta"), "image")
    assert.equal(mode("hazme un logo minimalista para una cafetería"), "image")
    assert.equal(mode("genera 3 fotos hiperrealistas de un bosque, formato vertical"), "image")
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

  it("takes a picture with music or a podcast in it for a picture, and homework about them for text", () => {
    for (const prompt of ["crea una imagen de un gato cantando una cancion", "crea una imagen de una banda tocando musica", "hazme un logo para mi podcast"]) {
      assert.equal(mode(prompt), "image", prompt)
    }
    for (const prompt of [
      "dame un resumen del audio", "hazme un speech de ventas", "crea un guion para mi podcast", "crea una app de musica",
      "crea una animacion en css", "quiero ver un video de como sumar fracciones", "quiero aprender musica", "haz una lista de canciones de los 80",
    ]) assert.equal(mode(prompt), null, prompt)
    assert.ok(!["music", "voice"].includes(String(mode("haz un ensayo sobre la musica criolla"))))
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

  it("recognizes explicit web requests with or without the article, without claiming an academic database", () => {
    for (const prompt of ["busca en web el atlas solar", "busca el atlas en la web", "Búscame en WEB: mapas de riego"]) {
      assert.equal(mode(prompt), "web_search", prompt)
    }
    assert.equal(mode("Busca en Web of Science un artículo sobre riego"), null)
    assert.equal(mode("Busca en el documento cómo diseñar una web"), null)
    assert.equal(mode("Traduce «busca en la web el atlas solar»"), null)
    assert.equal(mode("En el chat anterior dije sin buscar en la web. Ahora busca en web el atlas solar"), "web_search")
    assert.equal(mode("Busca en internet quién escribió «sin buscar en la web»"), "web_search")
  })

  it("respects explicit refusals even with freshness cues and keeps other requested tools", () => {
    for (const prompt of [
      "Sin buscar en la web, resume las últimas noticias",
      "No buscar en web el atlas solar",
      "No quiero buscar en la web el atlas solar",
      "No quiero que busques en internet las noticias de hoy",
      "Revisa las noticias de hoy sin consultar la web",
      "Sin búsqueda web, resume las últimas noticias",
      "Busca las noticias de hoy solo con lo anterior.",
      "Busca los precios de hoy. No consultes otras fuentes.",
      "Busca las noticias de hoy sin consultas externas.",
    ]) assert.equal(mode(prompt), null, prompt)
    assert.equal(mode("Crea un Excel sin buscar en la web"), "xlsx")
    assert.equal(mode("Crea un Excel solo con lo ya leído"), "xlsx")
    assert.equal(mode("No uses solo lo anterior, busca en la web las noticias de hoy"), "web_search")
    assert.equal(mode("Busca en la web la expresión «solo con lo anterior»"), "web_search")
    assert.equal(mode("Sin buscar en mis archivos, busca en la web el atlas solar"), "web_search")
  })

  it("with a tool left on, the words may still ask for another one", () => {
    for (const [on, text, tool] of [
      ["music", "haz un video con esta canción", "video"], ["music", "crea un audio que diga hola", "speech"], ["video", "hazme una canción de amor", "music"], ["speech", "crea una canción con ese texto", "music"],
      // About what was just made: the tool stays.
      ["music", "más alegre", "music"], ["music", "ponle voz de mujer", "music"], ["video", "ponle música de fondo", "video"], ["video", "un perro cantando una canción", "video"], ["speech", "ahora en inglés", "speech"],
    ] as const) assert.equal(toolForMessage(text, on), tool, `${on}: ${text}`)
  })

  it("exposes the settings extractors", () => {
    assert.equal(__test.extractMusicDuration("una pista de 45 segundos"), 45)
    assert.equal(__test.cleanVoicePrompt("Lee este texto: buenas noches a todos"), "buenas noches a todos")
  })
})
