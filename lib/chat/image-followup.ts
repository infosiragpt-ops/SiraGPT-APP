import { imageAssetsFromMessages, type WorkspaceImage } from "@/lib/image-workspace"
import { isImageAnalysisPrompt } from "@/lib/ai-service"
export { extractSpokenImageSettings } from "@/lib/chat/composer-auto-mode"

/**
 * «quiero que sea rectángulo para portada de Facebook», «cambia el título»,
 * «más grande el logo»: right after an image answer, the message edits that
 * image even when the user picked no tool. Only clear edits count here (the
 * normal chat answers everything else); with the Imágenes tool on, the server
 * already reads any continuation as an edit.
 */
const OTHER_DELIVERABLE_RE =
  /\b(?:word|docx|excel|xlsx|pdf|ppt|pptx|powerpoint|presentacion(?:es)?|diapositivas?|documento|informe|reporte|tabla|codigo|html|pagina web|sitio web|videos?|audio|cancion|musica|voz|correo|email|busca(?:r|me)?|investiga|transcri\w+|articulo|caption|descripcion)\b/
const PICTURE_REF_NOUN_SRC =
  "(?:imagen(?:es)?|foto(?:s|grafia|grafias)?|diseno|banner|portada|afiche|poster|flyer|cartel|image|photo|picture)"
// Explicit spatial/locative destination ON or INSIDE the picture («en la
// imagen», «en el copy de la imagen», «dentro de la imagen», «encima de la
// foto», «on the image»). Deliberately excludes «para» (accompanying copy),
// «sobre» (Spanish "about"), and bare «de la imagen» without a locative.
const LOCATIVE_PICTURE_SRC =
  "(?:(?:en|dentro\\s+de|encima\\s+de)\\s+"
  + "(?:(?:la\\s+(?:parte|esquina)\\s+(?:superior|inferior|izquierda|derecha|de\\s+arriba|de\\s+abajo)(?:\\s+(?:izquierda|derecha))?|el\\s+(?:copy|texto|titulo|fondo|centro|borde|pie|encabezado))\\s+de(?:l|\\s+(?:la|el|esta|este|esa|ese|mi))\\s+"
  + "|(?:la|el|esta|este|esa|ese|mi)\\s+)"
  + `${PICTURE_REF_NOUN_SRC}`
  + "|(?:on|in|onto|inside)\\s+(?:the\\s+(?:copy|text|title)\\s+of\\s+)?(?:the|this|that|my)\\s+"
  + `${PICTURE_REF_NOUN_SRC})\\b`
const LOCATIVE_PICTURE_RE = new RegExp(`\\b${LOCATIVE_PICTURE_SRC}`)
const PRECEDING_LOCATIVE_PICTURE_RE = new RegExp(`\\b${LOCATIVE_PICTURE_SRC}\\s*,?\\s*$`)
// Text-authoring requests for an external social post or copy always stay on
// normal chat, even when combined with an image edit in the same turn.
// «escribe» / «write» are evaluated per clause in hasExternalWriteRequest so
// text explicitly placed ON the picture («escribe Oferta en el copy de la
// imagen», «escribe un copy en la imagen») can edit the picture while external
// copy («escribe un copy para esta imagen») stays on normal chat.
const TEXT_POST_OR_COPY_REQUEST_RE =
  /\b(?:redacta(?:me)?|dame|sugiere(?:me)?|propone?(?:me)?|inventa(?:me)?|draft|give me|suggest)\b[^.?!]{0,36}\b(?:copy|post(?:\s+(?:para|de))?|publicacion(?:es)?)\b|\b(?:haz(?:me)?|crea(?:me)?|genera(?:me)?|prepara(?:me)?|arma(?:me)?|quiero|necesito|create|generate|make)\s+(?:(?:un|una|el|la|este|esta|otro|otra|nuevo|nueva|buen|mejor|a|an|the|some)\s+){0,2}(?:copy|post(?:\s+(?:para|de))?|publicacion(?:es)?)\b/
const WRITE_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien|por favor|porfavor|me gusta)[\s,]+)*(?:pero\s+)?(?:escribe(?:me|le|lo|la)?|write)\b/
const WRITE_VERB_GLOBAL_RE = /\b(?:escribe(?:me|le|lo|la)?|write)\b/g
const EXTERNAL_POST_OBJECT_RE =
  /^(?:escribe(?:me|le|lo|la)?|write)\s+(?:(?:un|una|el|la|este|esta|otro|otra|nuevo|nueva|buen|mejor|a|an|the|some)\s+){0,2}(?:post|publicacion(?:es)?)\b/
const WRITE_TRANSCRIPTION_RE =
  /\b(?:que\s+(?:aparece|esta|sale|se\s+ve|ves|dice|tiene|contiene|hay)|lo\s+que\s+(?:dice|aparece|esta|hay|se\s+ve|ves)|what(?:\s+is|'s)?\s+(?:written|shown|in|on))\b/
// «post para/de <red>» or «publicación» is allowed only as a trailing purpose
// adjunct to a clear image edit («pon la imagen horizontal para un post para
// Facebook», «hazla cuadrada para un post de Instagram»), never as the subject
// being created or edited («hazme un post para Facebook», «pon la imagen en un
// post de Facebook», «cambia el texto del post para Facebook»).
const SOCIAL_POST_RE = /\b(?:post\s+(?:para|de)|publicacion(?:es)?)\b/g
const SOCIAL_POST_PURPOSE_PREFIX_RE = /\S+\s+(?:para|como)\s+(?:un\s+|una\s+|el\s+|la\s+|mi\s+)?$/
const SOCIAL_PUBLISH_RE =
  /\bpon(?:er|la|lo)?\b[^.?!]{0,24}\ben\s+(?:facebook|instagram|linkedin|tiktok|twitter|x|whatsapp|redes)\b/
// «copy» is allowed only when it clearly targets text ON the picture («cambia
// el copy de la imagen», «ponle un copy corto en la imagen», «cambia el copy
// del banner a Oferta»). Bare «cambia el copy», «cambia el copy del post», or
// «copy para/sobre esta imagen» stay on normal chat per #1158's boundary.
const COPY_WORD_RE = /\bcopy\b/
const COPY_EXTERNAL_POST_RE = new RegExp(
  "\\bcopy\\b(?:\\s+(?:corto|largo|nuevo|principal|publicitario))?\\s+"
  + "(?:(?:de(?:l|\\s+la)?|para)\\s+(?:el\\s+|la\\s+|un\\s+|una\\s+|este\\s+|esta\\s+|mi\\s+)?"
  + "(?:post|publicacion(?:es)?|publicar|redes|facebook|instagram|linkedin|tiktok|twitter|x|anuncio|campana)\\b"
  + "|(?:para|sobre|que\\s+(?:acompana\\w*|va\\s+con))\\s+(?:a\\s+)?(?:el\\s+|la\\s+|un\\s+|una\\s+|este\\s+|esta\\s+|mi\\s+)?"
  + `${PICTURE_REF_NOUN_SRC}\\b)`
)
const COPY_ON_PICTURE_RE = new RegExp(
  `\\bcopy\\b[^.?!]{0,48}\\b(?:de|del|en|a|al|encima\\s+de|dentro\\s+de|on|in|of)\\s+(?:la|el|esta|este|esa|ese|mi|the|this|that)?\\s*${PICTURE_REF_NOUN_SRC}\\b`
  + `|\\b(?:en|a|al|de|del|encima\\s+de|dentro\\s+de|on|in)\\s+(?:la|el|esta|este|esa|ese|mi|the|this|that)?\\s*${PICTURE_REF_NOUN_SRC}\\b[^.?!]{0,30}\\bcopy\\b`
)
const QUESTION_RE = /[?¿]|^(?:que|cual|como|cuando|cuanto|donde|quien|por que|what|how|why|who|when)\b(?!\s+(?:sea|quede|tenga|diga|este|se vea)\b)/
const NEW_PICTURE_RE =
  /\b(?:crea|creame|genera|generame|dibuja|dibujame|disena|disename|haz|hazme|create|generate|draw|make)\s+(?:un|una|unos|unas|otro|otra|a|an|another|\d+)\s/
const FORMAT_RE =
  /\b(?:rectang\w+|horizontal|vertical|cuadrad[oa]|panoramic[oa]|a?portada|banner|cabecera|historia|story|miniatura|\d{1,2}:\d{1,2}|mas (?:anch[oa]|alt[oa]|larg[oa]|grande|pequen[oa]))\b/
const FORMAT_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien)[\s,]+)*(?:(?:quiero|necesito|quisiera|prefiero|me gustaria)\s+que\s+(?:sea|este|quede|tenga)|que (?:sea|quede|este|tenga)|(?:lo|la) (?:quiero|necesito)|hazl[oa]|ponl[oa]|pasal[oa]|adaptal[oa]|conviertel[oa]|dejal[oa]|en|para|como)\b/
const EDIT_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien|por favor|porfavor|me gusta)[\s,]+)*(?:pero\s+)?(?:cambia(?:le|lo|la)?|quita(?:le|lo|la)?|elimina(?:le|lo|la)?|borra(?:le|lo|la)?|agrega(?:le|lo|la)?|anade(?:le|lo|la)?|pon(?:le|lo|la)?|haz(?:l[oa]|\s+(?:mas|menos|el|la|los|las|est[ae]))|mejora(?:lo|la)?|corrige(?:lo|la)?|ajusta(?:lo|la)?|aumenta|reduce|centra(?:lo|la)?|mueve(?:lo|la)?|reemplaza|sustituye|recorta(?:lo|la)?|adapta(?:lo|la)?|conviertel[oa]|aclara(?:lo|la)?|oscurece(?:lo|la)?|usa|mas|menos|sin|change|remove|add|replace|make it|fix|move|crop|resize)\b/
const PICTURE_PART_RE =
  /\b(?:imagen|foto|fotografia|diseno|afiche|poster|flyer|cartel|fondo|color(?:es)?|logo|titulo|texto|letras?|tipografia|fuente|borde|marco|sombra|luz|brillo|contraste|estilo|tamano|rojo|roja|azul|celeste|verde|amarill[oa]|naranja|morad[oa]|rosad[oa]|negr[oa]|blanc[oa]|gris|dorad[oa]|oscur[oa]|clar[oa]|grande|pequen[oa]|image|photo|picture|background|colou?r|title|text|font|darker|lighter|bigger|smaller)\b/

function normalize(text: string): string {
  return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim()
}

function hasNonEditSocialPost(value: string): boolean {
  if (SOCIAL_PUBLISH_RE.test(value)) return true
  SOCIAL_POST_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SOCIAL_POST_RE.exec(value)) !== null) {
    const before = value.slice(0, match.index)
    if (!SOCIAL_POST_PURPOSE_PREFIX_RE.test(before)) return true
  }
  return false
}

function hasNonEditCopy(value: string): boolean {
  if (!COPY_WORD_RE.test(value)) return false
  if (COPY_EXTERNAL_POST_RE.test(value)) return true
  return !COPY_ON_PICTURE_RE.test(value)
}

function hasExternalWriteRequest(value: string): boolean {
  WRITE_VERB_GLOBAL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = WRITE_VERB_GLOBAL_RE.exec(value)) !== null) {
    const tail = value.slice(match.index)
    const before = value.slice(0, match.index)
    if (EXTERNAL_POST_OBJECT_RE.test(tail)) return true
    if (WRITE_TRANSCRIPTION_RE.test(tail)) return true
    const clause = tail.split(
      /\s+(?:y|and)\s+(?=(?:escribe|redacta|dame|haz|crea|genera|prepara|arma|write|draft|give|make|create)\b)/
    )[0]
    if (!LOCATIVE_PICTURE_RE.test(clause) && !PRECEDING_LOCATIVE_PICTURE_RE.test(before)) {
      return true
    }
  }
  return false
}

function stripQuotedLiterals(text: string): string {
  return String(text || "")
    .replace(/"[^"\n]{1,160}"/g, " ")
    .replace(/«[^»\n]{1,160}»/g, " ")
    .replace(/“[^”\n]{1,160}”/g, " ")
    .replace(/(^|[\s:(])'[^'\n]{1,160}'(?=$|[\s,.;:!?])/g, "$1 ")
}

export function isImageEditFollowup(text: string): boolean {
  const value = normalize(text)
  if (!value || value.split(" ").length > 40) return false
  const outerValue = normalize(stripQuotedLiterals(text))
  if (
    QUESTION_RE.test(value)
    || OTHER_DELIVERABLE_RE.test(outerValue)
    || TEXT_POST_OR_COPY_REQUEST_RE.test(value)
    || hasExternalWriteRequest(value)
    || hasNonEditSocialPost(value)
    || hasNonEditCopy(value)
    || NEW_PICTURE_RE.test(value)
    || isImageAnalysisPrompt(text)
  ) return false
  return (FORMAT_LEAD_RE.test(value) && (FORMAT_RE.test(value) || PICTURE_PART_RE.test(value)))
    || (EDIT_LEAD_RE.test(value) && (PICTURE_PART_RE.test(value) || FORMAT_RE.test(value)))
    || (WRITE_LEAD_RE.test(value) && LOCATIVE_PICTURE_RE.test(value))
}

/** The picture of the LAST answer: a text answer in between ends the edit. */
export function latestAnswerImage(messages: any[], chatId?: string): WorkspaceImage | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const role = String(message?.role || "").toUpperCase()
    // The optimistic placeholder of the turn being sent has no content yet.
    if (role !== "ASSISTANT" || (!message.files?.length && !String(message.content || "").trim())) continue
    const image = imageAssetsFromMessages([message], chatId)[0]
    return image?.fileId ? image : null
  }
  return null
}
