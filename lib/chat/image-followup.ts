import { imageAssetsFromMessages, type WorkspaceImage } from "@/lib/image-workspace"
import { isImageAnalysisPrompt } from "@/lib/ai-service"
import { asksForWords, pictureRequest, turnsIntoText } from "../../backend/src/services/media/media-request"

/**
 * «quiero que sea rectángulo para portada de Facebook», «cambia el título»,
 * «más grande el logo»: right after an image answer, the message edits that
 * image. Only clear edits count here; the normal chat answers everything
 * else, and it sees the picture.
 */
const OTHER_DELIVERABLE_RE =
  /\b(?:word|docx|excel|xlsx|pdf|ppt|pptx|powerpoint|presentacion(?:es)?|diapositivas?|documento|informe|reporte|tabla|codigo|html|pagina web|sitio web|videos?|audio|cancion|musica|voz|correo|email|busca(?:r|me)?|investiga|transcri\w+|articulo|caption|copy|descripcion|post para)\b/
const QUESTION_RE = /[?¿]|^(?:que|cual|como|cuando|cuanto|donde|quien|por que|what|how|why|who|when)\b(?!\s+(?:sea|quede|tenga|diga|este|se vea)\b)/
const NEW_THING_RE =
  /\b(?:crea|creame|genera|generame|dibuja|dibujame|disena|disename|haz|hazme|create|generate|draw|make)\s+(?:un|una|unos|unas|otro|otra|a|an|another|\d+)\s/
const FORMAT_RE =
  /\b(?:rectang\w+|horizontal|vertical|cuadrad[oa]|panoramic[oa]|a?portada|banner|cabecera|historia|story|miniatura|\d{1,2}:\d{1,2}|mas (?:anch[oa]|alt[oa]|larg[oa]|grande|pequen[oa]))\b/
const FORMAT_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien)[\s,]+)*(?:(?:quiero|necesito|quisiera|prefiero|me gustaria)\s+que\s+(?:sea|este|quede|tenga)|que (?:sea|quede|este|tenga)|(?:lo|la) (?:quiero|necesito)|hazl[oa]|ponl[oa]|pasal[oa]|adaptal[oa]|conviertel[oa]|dejal[oa]|en|para|como)\b/
const EDIT_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien|por favor|porfavor|me gusta)[\s,]+)*(?:pero\s+)?(?:cambia(?:le|lo|la)?|modifica(?:le|lo|la|me)?|edita(?:le|lo|la|me)?|retoca(?:le|lo|la|me)?|transforma(?:lo|la)?|vuelve(?:lo|la)?|quita(?:le|lo|la)?|elimina(?:le|lo|la)?|borra(?:le|lo|la)?|agrega(?:le|lo|la)?|anade(?:le|lo|la)?|pon(?:le|lo|la)|coloca(?:le|lo|la)?|mete(?:le|lo|la)?|hazl[oa]|mejora(?:lo|la)?|corrige(?:lo|la)?|ajusta(?:lo|la)?|aumenta|reduce|centra(?:lo|la)?|mueve(?:lo|la)?|reemplaza|sustituye|recorta(?:lo|la)?|adapta(?:lo|la)?|conviertel[oa]|aclara(?:lo|la)?|oscurece(?:lo|la)?|pinta(?:le|lo|la)?|usa|mas|menos|sin|en estilo|estilo|change|edit|modify|retouch|transform|turn it|remove|add|put|replace|make it|fix|move|crop|resize)\b/
const DIRECT_CLITIC_EDIT_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien|por favor|porfavor)[\s,]+)*(?:modifica(?:le|lo|la)|edita(?:le|lo|la)|retoca(?:le|lo|la)|transforma(?:lo|la)|vuelve(?:lo|la)|ponle|quitale|cambiale|agregale|anadele|borrale|eliminale|hazl[oa]|conviertel[oa]|adaptal[oa]|recortal[oa]|pinta(?:le|lo|la))\b/
const PICTURE_PART_RE =
  /\b(?:imagen|foto|diseno|fondo|color(?:es)?|logo|titulo|texto|letras?|tipografia|fuente|borde|marco|sombra|luz|brillo|contraste|estilo|tamano|rojo|roja|azul|celeste|verde|amarill[oa]|naranja|morad[oa]|rosad[oa]|negr[oa]|blanc[oa]|gris|dorad[oa]|oscur[oa]|clar[oa]|grande|pequen[oa]|acuarela|anime|cartoon|caricatura|pixel|3d|realista|fotorrealista|ilustracion|oleo|blanco y negro|sepia|vintage|neon|cyberpunk|minimalista|playa|bosque|noche|dia|atardecer|cielo|sol|luna|sombrero|lentes|gafas|ropa|vestido|traje|pose|cara|rostro|sonrisa|ojos|pelo|cabello|persona|animal|escena|paisaje|background|colou?r|title|text|font|darker|lighter|bigger|smaller|style|hat|glasses|beach|night|sunset)\b/
const NON_IMAGE_EDIT_RE = /\b(?:cambia de tema|de tema|el tema)\b/

function normalize(text: string): string {
  return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim()
}

/** «¿cuál es la respuesta correcta?», «resuelve el ejercicio», «pásala a texto»: words about the picture, never another one. */
export function asksAboutPicture(text: string): boolean {
  return isImageAnalysisPrompt(text) || asksForWords(text) || turnsIntoText(text)
}

export function isImageEditFollowup(text: string): boolean {
  const value = normalize(text)
  if (!value || value.split(" ").length > 40) return false
  if (QUESTION_RE.test(value) || OTHER_DELIVERABLE_RE.test(value) || NEW_THING_RE.test(value) || pictureRequest(text).asks || NON_IMAGE_EDIT_RE.test(value) || asksAboutPicture(text)) return false
  if (DIRECT_CLITIC_EDIT_RE.test(value) && value.split(" ").length >= 2) return true
  return (FORMAT_LEAD_RE.test(value) && (FORMAT_RE.test(value) || PICTURE_PART_RE.test(value)))
    || (EDIT_LEAD_RE.test(value) && (PICTURE_PART_RE.test(value) || FORMAT_RE.test(value)))
}

/**
 * True when the user attaches an image directly in normal chat (with zero
 * manual tool selected) and asks to modify/edit/transform it — e.g.
 * "quítale el fondo", "ponle un sombrero", "modifícala en estilo acuarela",
 * "cambia el color del vestido a rojo". Questions/analysis stay on vision chat.
 */
export function isAttachedImageEditPrompt(text: string): boolean {
  const value = normalize(text)
  if (!value || value.split(" ").length > 50) return false
  if (QUESTION_RE.test(value) || OTHER_DELIVERABLE_RE.test(value) || NON_IMAGE_EDIT_RE.test(value) || asksAboutPicture(text)) return false
  if (DIRECT_CLITIC_EDIT_RE.test(value)) return true
  if (/^(?:por favor\s+)?(?:edita|modifica|retoca|transforma|convierte|cambia|quita|elimina|borra|agrega|anade|pon|mejora|restaura|colorea|recorta|edit|modify|retouch|remove|replace|change|add|make|turn)\b/.test(value)) {
    return PICTURE_PART_RE.test(value) || FORMAT_RE.test(value) || /\b(?:esta|la)\s+(?:imagen|foto|fotografia|ilustracion)\b/.test(value)
  }
  return FORMAT_LEAD_RE.test(value) && (FORMAT_RE.test(value) || PICTURE_PART_RE.test(value))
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
