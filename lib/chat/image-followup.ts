import { imageAssetsFromMessages, type WorkspaceImage } from "@/lib/image-workspace"
import { isImageAnalysisPrompt } from "@/lib/ai-service"

/**
 * «quiero que sea rectángulo para portada de Facebook», «cambia el título»,
 * «más grande el logo»: right after an image answer, the message edits that
 * image even when the user picked no tool. Only clear edits count here (the
 * normal chat answers everything else); with the Imágenes tool on, the server
 * already reads any continuation as an edit.
 */
const OTHER_DELIVERABLE_RE =
  /\b(?:word|docx|excel|xlsx|pdf|ppt|pptx|powerpoint|presentacion(?:es)?|diapositivas?|documento|informe|reporte|tabla|codigo|html|pagina web|sitio web|videos?|audio|cancion|musica|voz|correo|email|busca(?:r|me)?|investiga|transcri\w+|articulo|caption|copy|descripcion|post para)\b/
const QUESTION_RE = /[?¿]|^(?:que|cual|como|cuando|cuanto|donde|quien|por que|what|how|why|who|when)\b(?!\s+(?:sea|quede|tenga|diga|este|se vea)\b)/
const NEW_PICTURE_RE =
  /\b(?:crea|creame|genera|generame|dibuja|dibujame|disena|disename|haz|hazme|create|generate|draw|make)\s+(?:un|una|unos|unas|otro|otra|a|an|another|\d+)\s/
const FORMAT_RE =
  /\b(?:rectang\w+|horizontal|vertical|cuadrad[oa]|panoramic[oa]|a?portada|banner|cabecera|historia|story|miniatura|\d{1,2}:\d{1,2}|mas (?:anch[oa]|alt[oa]|larg[oa]|grande|pequen[oa]))\b/
const FORMAT_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien)[\s,]+)*(?:(?:quiero|necesito|quisiera|prefiero|me gustaria)\s+que\s+(?:sea|este|quede|tenga)|que (?:sea|quede|este|tenga)|(?:lo|la) (?:quiero|necesito)|hazl[oa]|ponl[oa]|pasal[oa]|adaptal[oa]|conviertel[oa]|dejal[oa]|en|para|como)\b/
const EDIT_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien|por favor|porfavor|me gusta)[\s,]+)*(?:pero\s+)?(?:cambia(?:le|lo|la)?|quita(?:le|lo|la)?|elimina(?:le|lo|la)?|borra(?:le|lo|la)?|agrega(?:le|lo|la)?|anade(?:le|lo|la)?|pon(?:le|lo|la)|hazl[oa]|mejora(?:lo|la)?|corrige(?:lo|la)?|ajusta(?:lo|la)?|aumenta|reduce|centra(?:lo|la)?|mueve(?:lo|la)?|reemplaza|sustituye|recorta(?:lo|la)?|adapta(?:lo|la)?|conviertel[oa]|aclara(?:lo|la)?|oscurece(?:lo|la)?|usa|mas|menos|sin|change|remove|add|replace|make it|fix|move|crop|resize)\b/
const PICTURE_PART_RE =
  /\b(?:imagen|foto|diseno|fondo|color(?:es)?|logo|titulo|texto|letras?|tipografia|fuente|borde|marco|sombra|luz|brillo|contraste|estilo|tamano|rojo|roja|azul|celeste|verde|amarill[oa]|naranja|morad[oa]|rosad[oa]|negr[oa]|blanc[oa]|gris|dorad[oa]|oscur[oa]|clar[oa]|grande|pequen[oa]|background|colou?r|title|text|font|darker|lighter|bigger|smaller)\b/

function normalize(text: string): string {
  return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim()
}

export function isImageEditFollowup(text: string): boolean {
  const value = normalize(text)
  if (!value || value.split(" ").length > 40) return false
  if (QUESTION_RE.test(value) || OTHER_DELIVERABLE_RE.test(value) || NEW_PICTURE_RE.test(value) || isImageAnalysisPrompt(text)) return false
  return (FORMAT_LEAD_RE.test(value) && (FORMAT_RE.test(value) || PICTURE_PART_RE.test(value)))
    || (EDIT_LEAD_RE.test(value) && (PICTURE_PART_RE.test(value) || FORMAT_RE.test(value)))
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
