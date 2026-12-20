/**
 * Auto mode for the /agentes composer.
 *
 * "crea una imagen de un gato", "hazme un word con…", "genera una ppt sobre…",
 * "haz un video de…", "compón una canción…", "narra este texto", "busca en
 * internet…": the request itself says which tool the user wants. This pure,
 * deterministic classifier turns that into a composer mode + the settings the
 * text implies (aspect ratio, count, quality, duration…) so the right chip
 * switches on with sensible defaults before the send — the user never has to
 * open the "+" menu first.
 *
 * Reuses the routing vocabulary of lib/ai-service.ts (video/music/voice media
 * patterns, image-analysis guard, output-format requests) and mirrors the
 * backend media-intent lexicon, so client and server agree.
 */

import {
  ROUTING_PATTERNS,
  extractRequestedVideoAspectRatio,
  extractRequestedVideoAudio,
  extractRequestedVideoDurationSeconds,
  extractRequestedVideoResolution,
  isImageAnalysisPrompt,
  shouldAutoActivateVideoGeneration,
} from "@/lib/ai-service"
import { isAudioComposerFile, isMediaUnderstandingTurn, isVideoComposerFile } from "@/lib/chat/composer-files"
import { detectDocumentChatFormat } from "@/lib/document-chat-request"

export type ComposerAutoMode = "image" | "video" | "music" | "voice" | "web_search" | "docx" | "xlsx" | "pptx"

export type ComposerAutoSettings = {
  imageAspectRatio?: string
  imageCount?: number
  imageQuality?: string
  videoDuration?: number
  videoAspectRatio?: string
  videoResolution?: string
  videoAudio?: boolean
  musicDurationSeconds?: number
  documentFormat?: "docx" | "xlsx" | "pptx"
}

export type ComposerAutoDecision = {
  mode: ComposerAutoMode
  confidence: "high" | "medium"
  settings: ComposerAutoSettings
  cleanedPrompt: string
  reason: string
}

export type ComposerAutoContext = {
  attachments?: Array<{ name?: string | null; mimeType?: string | null; type?: string | null }>
  activeMode?: ComposerAutoMode | null
}

function normalize(text: string): string {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(
      /\bpar\s+a(portadas?|banners?|historias?|fotos?|imagenes?|facebook|instagram|youtube|tiktok|linkedin|cover|cabecera)\b/g,
      "para $1",
    )
    .replace(/\boris[a-z]*ntal\w*\b/g, "horizontal")
    .replace(/\boriz[a-z]*ntal\w*\b/g, "horizontal")
    .replace(/\bvertial\b/g, "vertical")
    .replace(/\s+/g, " ")
    .trim()
}

// Verbs that mean "produce it", shared by every mode.
const CREATE_VERB =
  "(?:cr(?:ea|eame|ear|eas)|gener(?:a|ame|ar|as|ate)|haz(?:me|melo|lo|la)?|hace(?:r|me)|dame|quiero|necesito|produc(?:e|eme|ir)|dise[nñ](?:a|ame|ar)|dibuj(?:a|ame|ar)|pint(?:a|ame|ar)|ilustr(?:a|ame|ar)|render(?:iza|izar)?|make|create|generate|draw|design|render|produce)"

const IMAGE_NOUN =
  "(?:imagen(?:es)?|image|foto(?:s|grafia|grafias)?|photo|picture|ilustraci(?:on|ones)|illustration|dibujo(?:s)?|drawing|logo(?:tipo|s)?|render(?:s)?|poster(?:s)?|afiche(?:s)?|banner(?:s)?|portada(?:s)?|wallpaper|thumbnail|miniatura|icono(?:s)?|icon|sticker(?:s)?|retrato(?:s)?|caricatura(?:s)?|infograf(?:ia|ias)|arte digital|pixel art)"

const IMAGE_NOUN_RE = new RegExp(`\\b${IMAGE_NOUN}\\b`, "i")

const IMAGE_CREATE_RE = new RegExp(
  `\\b${CREATE_VERB}\\b[^.?!]{0,90}\\b${IMAGE_NOUN}\\b|\\b${IMAGE_NOUN}\\b[^.?!]{0,60}\\b${CREATE_VERB}\\b`,
  "i",
)

// "imagen corporativa/mental/de marca" and similar are not pictures.
const IMAGE_FALSE_POSITIVE_RE =
  /\b(?:imagen (?:corporativa|mental|de marca|publica|personal|profesional|institucional)|imagen que (?:proyect|d[ae]|transmit)|buena imagen|mala imagen|foto(?:s)? de perfil (?:que|donde)|logo(?:tipo)?s? (?:existentes?|actual(?:es)?) (?:que|y))\b/i

// Requests whose direct object is written social copy / a post / caption /
// description («hazme un post para Facebook con esta imagen», «crea un post
// para LinkedIn sobre esta foto», «dame un copy para esta foto», «dame un copy
// en la imagen») ask for text, not a brand-new generated picture. Legitimate
// picture creation mentioning a post/copy AFTER the picture noun («hazme una
// imagen horizontal para un post para Facebook», «crea un banner con el copy
// Oferta») is unaffected because the verb's object is the picture noun.
const TEXT_SOCIAL_CREATE_OBJECT_RE = new RegExp(
  `\\b(?:${CREATE_VERB}|hag(?:as|a)|escrib(?:as|e|a|eme)|redact(?:as|e|a|ame)|des|propongas)\\b\\s+`
  + `(?:(?:un|una|unos|unas|el|la|los|las|otro|otra|nuevo|nueva|buen|buena|mejor|corto|breve|a|an|the|some|facebook|instagram|linkedin|twitter|social)\\s+){0,3}`
  + `(?:(?:\\d+|dos|tres|cuatro|cinco|varios|varias)\\s+)?`
  + `(?:(?:opciones?|versiones?|variantes?|ideas?|propuestas?|ejemplos?)\\s+de\\s+)?`
  + `(?:copy|copies|caption(?:s)?|post(?:s)?|publicacion(?:es)?|hilo(?:s)?|thread(?:s)?|tweet(?:s)?|descripcion(?:es)?|texto(?:s)?|titular(?:es)?|titulo(?:s)?|eslogan(?:es)?|slogan(?:s)?|frase(?:s)?|guion(?:es)?|mensaje(?:s)?|alt\\s*text)\\b`,
  "i",
)

const MUSIC_FALSE_POSITIVE_RE =
  /\b(?:letra(?:s)? (?:de|para) (?:una |la )?canci[oó]n|escrib\w* (?:la |una )?(?:letra|canci[oó]n)|analiza\w* (?:la |esta )?canci[oó]n|acordes|partitura|tablatura|historia de la m[uú]sica|teor[ií]a musical)\b/i

const VOICE_FALSE_POSITIVE_RE =
  /\b(?:tu (?:voz|opini[oó]n)|voz (?:pasiva|activa)|en voz alta te|dar(?:le)? voz a|voz de mando|voz narrativa|voz del autor)\b/i

const QUESTION_OR_IDEATION_RE =
  /^(?:que|qu[eé]|cual|cu[aá]l|como|c[oó]mo|por que|por qu[eé]|cuando|cu[aá]ndo|donde|d[oó]nde|quien|qui[eé]n|cuanto|cu[aá]nto|explica|explicame|dime|cuentame|recomienda|sugiere|ideas? (?:de|para)|opciones (?:de|para))\b/i

const WEB_SEARCH_RE =
  /\b(?:busca(?:me|r)?|buscalo|investiga(?:me|r)?|averigua(?:me|r)?|consulta(?:me|r)?|search|look up|google(?:a|alo|ar)?)\b[^.?!]{0,60}\b(?:en (?:internet|la web|google|la red|linea|online)|online|noticias|ultim(?:a|as|o|os) (?:noticias|novedades)|actualizad[oa]|hoy|esta semana|este mes|precio actual|cotizaci[oó]n)\b|\b(?:ultim(?:as|os) noticias|noticias de hoy|que paso hoy|que esta pasando|tendencias actuales)\b/i

// Explicit computer, live-browse, web-search, URL-navigation, booking,
// appointment, or shopping-store commands. Quoted/printed ad-copy payloads
// («con el texto: reserva una cita», «que diga https://clinica.pe», «con la
// web www.clinica.pe») are stripped first so copy meant to be rendered ON a
// banner or image is not mistaken for a live booking or navigation command.
const EXPLICIT_SEARCH_OR_COMPUTER_RE =
  /\b(?:abre(?:me|la)?|abrir|enciende|usa(?:r)?|prende|entra\s+a)\b[^.?!]{0,48}\b(?:tu\s+|la\s+|el\s+|mi\s+)?(?:computadora|ordenador|navegador|browser|overlay|escritorio\s+virtual)\b|\btu\s+computadora\b|\b(?:busca(?:r|me|le|nos)?|investiga(?:r|me)?|navega(?:r)?|search|browse|look\s+up|google(?:a|alo|ar)?)\b|\b(?:en\s+vivo|en\s+el\s+navegador|en\s+internet|en\s+la\s+web|en\s+google|live\s+(?:search|browse)|comprar\s+ropa|tienda\s+de\s+ropa|shopping|reserva(?:r)?\s+(?:un[oa]?|el|la)?\s*(?:vuelo|hotel|mesa|cita|restaurante|turno)|hacer\s+una\s+reserva|booking|agend(?:a|ar)\s+(?:una|la)?\s*cita|pedir\s+cita|saca(?:r)?\s+una\s+cita|cita\s+(?:medica|en\s+el|para|del|de\s+)|dmv|pasaporte|passport)\b/i

const EXPLICIT_URL_COMMAND_RE =
  /\b(?:abre(?:me|la)?|abrir|entra(?:r)?\s+(?:a|en)|visita(?:r)?|navega(?:r)?\s+(?:a|en|por)|lee(?:r)?|revisa(?:r)?|consulta(?:r)?|analiza(?:r)?|extrae(?:r)?|saca(?:r)?|toma(?:r)?|usa(?:r|ndo)?(?:\s+\S+){0,4}\s+de|basad[oa]\s+en|a\s+partir\s+de|desde)\b[^?!]{0,48}(?:https?:\/\/\S+|\bwww\.\S+)|^\s*(?:https?:\/\/\S+|www\.\S+)/i

const CHAINED_AGENT_CMD_LOOKAHEAD =
  "(?:[,;!?]|\\.(?=\\s|$)|\\s+(?:y|e|and)\\s+(?:luego\\s+|despues\\s+)?(?:abre(?:me|la)?|abrir|entra(?:r)?|navega(?:r)?|busca(?:r|me|le)?|investiga(?:r|me)?|compra(?:r)?)\\b)"

const PRINTED_COPY_PAYLOAD_SRC = `(?:(?!${CHAINED_AGENT_CMD_LOOKAHEAD}).){1,140}`

const PRINTED_COPY_CLAUSE_RE = new RegExp(
  `\\b(?:con\\s+(?:el\\s+|un\\s+)?(?:texto|copy|titulo|subtitulo|eslogan|slogan|frase|mensaje|boton|cta)\\s*(?::\\s*|\\s+)|(?:que|donde)\\s+diga\\s*(?::\\s*|\\s+)|diciendo\\s*(?::\\s*|\\s+))${PRINTED_COPY_PAYLOAD_SRC}`,
  "g",
)

const PRINTED_URL_CLAUSE_RE =
  /\bcon\s+(?:la\s+|el\s+|una\s+|un\s+)?(?:url|web|pagina(?:\s+web)?|sitio(?:\s+web)?|enlace|link|direccion)\s*:?\s*(?:https?:\/\/\S+|www\.\S+)/g

const EDIT_TARGET_COPY_CLAUSE_RE = new RegExp(
  `(\\b(?:texto|copy|titulo|subtitulo|eslogan|slogan|frase|mensaje)\\s+(?:de(?:l|\\s+(?:la|el|esta|este|esa|ese|mi))\\s+(?:imagen|foto|banner|afiche|poster|portada|diseno|flyer|cartel)|en\\s+(?:la|esta|esa|mi)\\s+(?:imagen|foto))\\s+(?:a|por)\\s*:?\\s*)${PRINTED_COPY_PAYLOAD_SRC}`,
  "g",
)

function stripQuotedAndPrintedCopy(input: string): string {
  // Unquote standalone URLs («abre "https://example.com"», «visita «https://example.com»»)
  // before stripping general quoted text so real navigation commands with a
  // quoted destination still match EXPLICIT_URL_COMMAND_RE, while printed URLs
  // introduced by «con el texto» / «que diga» / «con la web» are still stripped
  // below (and bare «escribe "https://..." en la imagen» has no navigation verb).
  const withUnquotedUrls = String(input || "")
    .replace(/(["«“])(\s*(?:https?:\/\/[^\s"'«»“”]+|www\.[^\s"'«»“”]+)\s*)(["»”])/g, " $2 ")
    .replace(/(^|[\s:(])'(\s*(?:https?:\/\/[^\s'"]+|www\.[^\s'"]+)\s*)'(?=$|[\s,.;:!?])/g, "$1$2 ")
  const withoutQuotes = withUnquotedUrls
    .replace(/"[^"\n]{1,160}"/g, " ")
    .replace(/«[^»\n]{1,160}»/g, " ")
    .replace(/“[^”\n]{1,160}”/g, " ")
    .replace(/(^|[\s:(])'[^'\n]{1,160}'(?=$|[\s,.;:!?])/g, "$1 ")
  return normalize(withoutQuotes)
    .replace(PRINTED_URL_CLAUSE_RE, " ")
    .replace(PRINTED_COPY_CLAUSE_RE, " ")
    .replace(EDIT_TARGET_COPY_CLAUSE_RE, "$1 ")
    .replace(/\s+/g, " ")
    .trim()
}

export function hasExplicitSearchOrComputerCommand(input: string): boolean {
  const outer = stripQuotedAndPrintedCopy(input)
  if (!outer) return false
  return ROUTING_PATTERNS.computerRequest.test(outer)
    || EXPLICIT_URL_COMMAND_RE.test(outer)
    || WEB_SEARCH_RE.test(outer)
    || EXPLICIT_SEARCH_OR_COMPUTER_RE.test(outer)
}

const DOC_CREATE_RE =
  /\b(?:cr(?:ea|eame|ear)|gener(?:a|ame|ar)|haz(?:me)?|hace(?:r|me)|dame|quiero|necesito|elabora(?:me|r)?|redacta(?:me|r)?|prepara(?:me|r)?|arma(?:me|r)?|construye(?:me|r)?|exporta(?:me|r|lo|la|los|las)?|descarga(?:me|r|lo|la)?|convierte(?:lo|la|me|r)?|pasa(?:lo|la|me|r)?|make|create|generate|write|build|export)\b[^.?!]{0,80}\b(?:word|docx?|excel|xlsx?|hoja de calculo|spreadsheet|ppt|pptx|power ?point|presentaci[oó]n|diapositivas|slides?|deck|documento|informe|reporte|memoria|ensayo|monografia|tesis|carta|oficio|solicitud|curriculum|cv|contrato|acta|plantilla|tabla dinamica|cronograma)\b/i

const DOC_FORMAT_QUESTION_RE =
  /\b(?:que dice|cual es|cuantas? (?:paginas?|filas?|columnas?|hojas?|diapositivas?)|resume\w*|explica\w*|analiza\w*|revisa\w*|corrige\w*|traduce\w*|lee\w*)\b[^.?!]{0,40}\b(?:el|la|este|esta|mi|del|de la)\b[^.?!]{0,20}\b(?:word|docx?|excel|xlsx?|ppt|pptx|presentaci[oó]n|documento|archivo|adjunto)\b/i

const DOC_DELIVERABLE_NOUN_RE =
  /\b(?:word|docx?|excel|xlsx?|hoja de calculo|spreadsheet|ppt|pptx?|power ?point|presentacion(?:es)?|diapositivas?|laminas?|slides?|deck|documento|informe|reporte|memoria|ensayo|monografia|tesis|carta|oficio|solicitud|curriculum|cv|contrato|acta|plantilla|tabla dinamica|cronograma|pdf)\b/

const DOC_DESTINATION_RE =
  /\b(?:a|al|en|dentro de|sobre|into|in|to|onto)\s+(?:el|la|los|las|mi|mis|este|esta|estos|estas|un|una|the|my|this)?\s*(?:word|docx?|excel|xlsx?|ppt|pptx?|power ?point|presentacion(?:es)?|diapositivas?|laminas?|slides?|deck|documento|informe|reporte|tesis|pdf)\b/

function isDocumentDeliverableBeforeImage(normalized: string): boolean {
  const docIdx = normalized.search(DOC_DELIVERABLE_NOUN_RE)
  if (docIdx < 0) return false
  const imgIdx = normalized.search(IMAGE_NOUN_RE)
  if (/\b(?:basad[oa]s?\s+en|con\s+base\s+en|a\s+partir\s+de)\b/.test(normalized)) {
    return imgIdx < 0 || docIdx < imgIdx
  }
  if (DOC_DESTINATION_RE.test(normalized)) return true
  return imgIdx < 0 || docIdx < imgIdx
}

const IMAGE_COUNT_RE = /\b(\d{1,2}|dos|tres|cuatro|cinco|seis)\s+(?:imagenes|imágenes|fotos|ilustraciones|versiones|variantes|variaciones|opciones|images|pictures|versions)\b/i
const NUMBER_WORDS: Record<string, number> = { dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6 }

export function extractImageCount(normalized: string): number | null {
  const m = normalized.match(IMAGE_COUNT_RE)
  if (!m) return null
  const raw = m[1]
  const n = NUMBER_WORDS[raw] || Number(raw)
  if (!Number.isFinite(n) || n < 1) return null
  return Math.min(4, Math.max(1, n))
}

export function extractImageAspectRatio(normalized: string): string | null {
  const ratio = normalized.match(/\b(16:9|9:16|1:1|4:3|3:4|21:9|4:5|3:2|2:3)\b/)
  if (ratio) return ratio[1]
  const cross = normalized.match(/\b(16x9|9x16|1x1|4x3|3x4|21x9|4x5|3x2|2x3)\b/)
  if (cross) return cross[1].replace("x", ":")
  if (/\b(?:cuadrad[oa]s?|square|post de instagram|feed de instagram|foto de perfil|profile picture|avatar)\b/.test(normalized)) return "1:1"
  if (/\b(?:vertical(?:es)?|retrato|portrait|tiktok|reels?|historias?|story|stories|shorts?|para movil|para celular|fondo de pantalla de (?:celular|movil))\b/.test(normalized)) return "9:16"
  if (/\b(?:rectangul[oa]s?|rectangular(?:es)?|rectangles?|horizontal(?:es)?|apaisad[oa]s?|panoramic[oa]s?|landscape|widescreen|youtube|banner(?:s)?|portada(?:s)?(?:\s+de\s+(?:facebook|linkedin|youtube|twitter|x))?|facebook|cabecera(?:s)?|cover|miniatura(?:s)?|thumbnail(?:s)?|wallpaper de escritorio|fondo de pantalla de (?:pc|escritorio|computadora))\b/.test(normalized)) return "16:9"
  if (/\b(?:cinema(?:tico|tografico)?|ultrawide|panavision)\b/.test(normalized)) return "21:9"
  return null
}

export function extractImageQuality(normalized: string): string | null {
  if (/\b(?:4k|ultra hd|uhd|maxima calidad|alta resolucion|resolucion alta|hiperrealista\w*|fotorrealista\w*|ultra detallad[oa]s?)\b/.test(normalized)) return "4K"
  if (/\b2k\b/.test(normalized)) return "2K"
  if (/\b(?:borrador|boceto|rapid[oa]|baja resolucion|sketch|draft|low res)\b/.test(normalized)) return "1K"
  return null
}

/**
 * Extract spoken image settings (aspectRatio, count, quality) directly from raw
 * user text so natural phrasing drives both the UI placeholder ("Generando · 16:9")
 * and the backend payload without clicking any composer button.
 */
export function extractSpokenImageSettings(prompt: string): Pick<ComposerAutoSettings, "imageAspectRatio" | "imageCount" | "imageQuality"> {
  const normalized = normalize(prompt)
  if (!normalized) return {}
  const settings: Pick<ComposerAutoSettings, "imageAspectRatio" | "imageCount" | "imageQuality"> = {}
  const aspect = extractImageAspectRatio(normalized)
  if (aspect) settings.imageAspectRatio = aspect
  const count = extractImageCount(normalized)
  if (count) settings.imageCount = count
  const quality = extractImageQuality(normalized)
  if (quality) settings.imageQuality = quality
  return settings
}

function extractMusicDuration(normalized: string): number | null {
  const m = normalized.match(/\b(\d{1,3})\s*(?:s|seg(?:undo)?s?|sec(?:ond)?s?)\b/) || normalized.match(/\b(\d{1,2})\s*(?:min(?:uto)?s?|minutes?)\b/)
  if (!m) return null
  const isMinutes = /min/.test(m[0])
  const seconds = isMinutes ? Number(m[1]) * 60 : Number(m[1])
  if (!Number.isFinite(seconds) || seconds < 5) return null
  return Math.min(300, seconds)
}

/** Strip "narra:", "lee este texto:" prefixes so TTS reads only the content. */
function cleanVoicePrompt(prompt: string): string {
  const stripped = String(prompt || "")
    .replace(/^\s*(?:por favor\s+)?(?:narra(?:me|r)?|lee(?:me|r)?|convierte(?:lo)?\s+(?:a|en)\s+(?:audio|voz)|pon(?:le)?\s+voz\s+a|dilo\s+en\s+voz\s+alta|genera(?:me)?\s+(?:un\s+)?audio\s+(?:de|con)|haz(?:me)?\s+(?:un\s+)?audio\s+(?:de|con)|read(?:\s+aloud)?|narrate|say)\s*(?:este\s+texto|el\s+siguiente\s+texto|esto|lo\s+siguiente|this)?\s*[:\-–—]?\s*/i, "")
    .trim()
  return stripped || String(prompt || "").trim()
}

function hasImageAttachment(ctx?: ComposerAutoContext): boolean {
  return Boolean(ctx?.attachments?.some((f) => /^image\//i.test(String(f?.mimeType || f?.type || "")) || /\.(?:png|jpe?g|webp|gif|heic)$/i.test(String(f?.name || ""))))
}

function hasMediaAttachment(ctx?: ComposerAutoContext): boolean {
  return Boolean(ctx?.attachments?.some((f) => isAudioComposerFile(f) || isVideoComposerFile(f)))
}

function hasDocumentAttachment(ctx?: ComposerAutoContext): boolean {
  return Boolean(ctx?.attachments?.some((f) => {
    const mime = String(f?.mimeType || f?.type || "")
    const name = String(f?.name || "")
    return /(?:pdf|msword|officedocument|ms-excel|spreadsheet|presentation|text\/plain|csv)/i.test(mime)
      || /\.(?:docx?|pdf|xlsx?|csv|pptx?|txt|md)$/i.test(name)
  }))
}

/**
 * Decide which composer mode the prompt asks for. Returns null when the text
 * is a question, an analysis of an attachment, or plain chat.
 */
export function detectComposerAutoMode(input: string, ctx: ComposerAutoContext = {}): ComposerAutoDecision | null {
  const raw = String(input || "")
  const normalized = normalize(raw)
  if (!normalized || normalized.length < 6) return null
  if (QUESTION_OR_IDEATION_RE.test(normalized)) return null
  // «quiero la transcripción de este video», «dame la transcripción del
  // audio»: work on the attached recording (agent-task media branch), not a
  // tool to switch on.
  if (isMediaUnderstandingTurn(raw, ctx.attachments || [])) return null
  const attachedDoc = hasDocumentAttachment(ctx)
  const attachedImage = hasImageAttachment(ctx)
  // Video and Voz only take text (or images, for video): an attached audio or
  // video is never their input, so it never switches them on.
  const attachedMedia = hasMediaAttachment(ctx)

  // Video (existing contract: same helper the typing effect already uses).
  if (shouldAutoActivateVideoGeneration(raw) && !MUSIC_FALSE_POSITIVE_RE.test(normalized) && !attachedMedia) {
    const settings: ComposerAutoSettings = {}
    const duration = extractRequestedVideoDurationSeconds(raw)
    if (duration) settings.videoDuration = duration
    const aspect = extractRequestedVideoAspectRatio(raw)
    if (aspect) settings.videoAspectRatio = aspect
    const resolution = extractRequestedVideoResolution(raw)
    if (resolution) settings.videoResolution = resolution
    const audio = extractRequestedVideoAudio(raw)
    if (audio !== null) settings.videoAudio = audio
    return { mode: "video", confidence: "high", settings, cleanedPrompt: raw.trim(), reason: "video-create" }
  }

  // Music before voice: "una canción con voz" is a song.
  if (ROUTING_PATTERNS.musicGeneration.test(normalized) && !MUSIC_FALSE_POSITIVE_RE.test(normalized)) {
    const settings: ComposerAutoSettings = {}
    const duration = extractMusicDuration(normalized)
    if (duration) settings.musicDurationSeconds = duration
    return { mode: "music", confidence: "high", settings, cleanedPrompt: raw.trim(), reason: "music-create" }
  }

  // "narra este texto: …", "léeme esto:", "dilo en voz alta" — the prefix IS
  // the instruction; the media pattern needs a second voice noun to fire.
  const VOICE_PREFIX_RE = /^\s*(?:por favor\s+)?(?:narra(?:me|r|lo|la)?|lee(?:me|lo|la)?|leeme|dilo en voz alta|convierte(?:lo)? (?:a|en) (?:audio|voz)|pon(?:le)? voz a|genera(?:me)? (?:un )?audio (?:de|con)|haz(?:me)? (?:un )?audio (?:de|con)|read(?: this)?(?: aloud)?|narrate|say)\b/i
  if (
    (ROUTING_PATTERNS.voiceGeneration.test(normalized) || VOICE_PREFIX_RE.test(normalized))
    && !VOICE_FALSE_POSITIVE_RE.test(normalized)
    && !isImageAnalysisPrompt(raw)
    && !attachedDoc
    && !attachedMedia
  ) {
    return { mode: "voice", confidence: "medium", settings: {}, cleanedPrompt: cleanVoicePrompt(raw), reason: "voice-create" }
  }

  // Image: needs a create verb + picture noun (without a document, written
  // post/copy deliverable, or explicit search/computer command taking
  // precedence); analysis prompts stay on chat.
  if (
    IMAGE_CREATE_RE.test(normalized)
    && !hasExplicitSearchOrComputerCommand(raw)
    && !isDocumentDeliverableBeforeImage(normalized)
    && !TEXT_SOCIAL_CREATE_OBJECT_RE.test(normalized)
    && !IMAGE_FALSE_POSITIVE_RE.test(normalized)
    && !isImageAnalysisPrompt(raw)
  ) {
    // An attached document + "crea una imagen" usually means "based on this" — still image.
    const settings: ComposerAutoSettings = extractSpokenImageSettings(raw)
    return {
      mode: "image",
      confidence: attachedImage ? "medium" : "high",
      settings,
      cleanedPrompt: raw.trim(),
      reason: attachedImage ? "image-edit-or-create" : "image-create",
    }
  }

  // Documents: explicit "create/export a Word/PPT/Excel…" — never questions
  // about an attached file.
  if (DOC_CREATE_RE.test(normalized) && !DOC_FORMAT_QUESTION_RE.test(normalized)) {
    if (attachedDoc && !/\b(?:nuevo|nueva|desde cero|otro|otra|a partir|basad[oa] en|con (?:base|los datos))\b/.test(normalized) && /\b(?:corrige|edita|modifica|cambia|agrega|añade|elimina|borra|reemplaza|actualiza|traduce|resume)\b/.test(normalized)) {
      return null // editing the attachment is the document-edit path, not a new file
    }
    const format = detectDocumentChatFormat(raw)
    const mode: ComposerAutoMode = format === "xlsx" ? "xlsx" : format === "pptx" ? "pptx" : "docx"
    return {
      mode,
      confidence: "high",
      settings: { documentFormat: mode },
      cleanedPrompt: raw.trim(),
      reason: `document-create:${format}`,
    }
  }

  if (WEB_SEARCH_RE.test(normalized)) {
    return { mode: "web_search", confidence: "medium", settings: {}, cleanedPrompt: raw.trim(), reason: "web-search" }
  }

  return null
}

export const __test = {
  extractImageCount,
  extractImageAspectRatio,
  extractImageQuality,
  extractSpokenImageSettings,
  extractMusicDuration,
  cleanVoicePrompt,
}
