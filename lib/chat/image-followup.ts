import { imageAssetsFromMessages } from "@/lib/image-workspace"
import { isImageAnalysisPrompt } from "@/lib/ai-service"
import { asksOnlyForFormat } from "../../backend/src/services/media/picture-format"
import { asksForWords, linkedPictures, pictureOrdinal, pictureRequest, picturesMeant, saysHowItShouldBe, turnsIntoText } from "../../backend/src/services/media/media-request"
import { pictureAct, placesOf } from "../../backend/src/services/media/picture-which"
import { wantsGif } from "../../backend/src/services/media/gif-request"

/**
 * What the words alone say, for when the picked model did not answer
 * (picture-intent.ts). «quiero que sea rectángulo para portada de Facebook»,
 * «cambia el título», «más grande el logo»: right after an image answer, the
 * message edits that image. Only clear edits count here; the normal chat
 * answers everything else, and it sees the picture.
 */
const OTHER_DELIVERABLE_RE =
  /\b(?:word|docx|excel|xlsx|pdf|ppt|pptx|powerpoint|presentacion(?:es)?|diapositivas?|documentos?|parrafos? \d+|informe|reporte|tabla|codigo|html|pagina web|sitio web|videos?|audio|cancion|musica|voz|correo|email|busca(?:r|me)?|investiga|transcri\w+|articulo|caption|copy|descripcion|post para)\b/
const QUESTION_RE = /[?¿]|^(?!donde .*\bpon(?:le|lo|la)?\b)(?:que|cual|como|cuando|cuanto|donde|quien|por que|what|how|why|who|when)\b(?!\s+(?:sea|quede|tenga|diga|este|se vea|el|la|los|las)\b)/
const NEW_THING_RE =
  /\b(?:crea|creame|genera|generame|dibuja|dibujame|disena|disename|haz|hazme|create|generate|draw|make)\s+(?:un|una|unos|unas|otro|otra|a|an|another|\d+)\s/
const FORMAT_RE =
  /\b(?:rectang\w+|horizontal|vertical|cuadrad[oa]|panoramic[oa]|a?portada|banner|cabecera|historia|story|miniatura|\d{1,2}:\d{1,2}|mas (?:anch[oa]|alt[oa]|larg[oa]|grande|pequen[oa]))\b/
const FORMAT_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien)[\s,]+)*(?:(?:quiero|necesito|quisiera|prefiero|me gustaria)\s+que\s+(?:sea|este|quede|tenga|fuera|estuviera|quedara|tuviera)|que (?:sea|quede|este|tenga)|(?:lo|la) (?:quiero|necesito)|hazl[oa]|ponl[oa]|pasal[oa]|adaptal[oa]|conviertel[oa]|dejal[oa]|en|para|como)\b/
const EDIT_LEAD_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien|por favor|porfavor|me gusta)[\s,]+)*(?:pero\s+)?(?:cambia(?:le|lo|la)?|modifica(?:le|lo|la|me)?|edita(?:le|lo|la|me)?|retoca(?:le|lo|la|me)?|transforma(?:lo|la)?|vuelve(?:lo|la)?|quita(?:le|lo|la)?|elimina(?:le|lo|la)?|borra(?:le|lo|la)?|agrega(?:le|lo|la)?|anade(?:le|lo|la)?|pon(?:le|lo|la)|coloca(?:le|lo|la)?|mete(?:le|lo|la)?|hazl[oa]|mejora(?:lo|la)?|arregla(?:lo|la)?|saca(?:le|lo|la)|corrige(?:lo|la)?|ajusta(?:lo|la)?|aumenta|reduce|centra(?:lo|la)?|mueve(?:lo|la)?|reemplaza|sustituye|recorta(?:lo|la)?|adapta(?:lo|la)?|conviertel[oa]|aclara(?:lo|la)?|oscurece(?:lo|la)?|pinta(?:le|lo|la)?|usa|mas|menos|sin|con|lo mismo|no me gustan? (?:el|la|los|las)|en estilo|estilo|change|edit|modify|retouch|transform|turn it|remove|add|put|replace|make it|fix|move|crop|resize)\b/
const DIRECT_CLITIC_EDIT_RE =
  /^(?:(?:ahora|pero|y|mejor|ok|vale|si|listo|bien|por favor|porfavor)[\s,]+)*(?:mejoral[oa]|modifica(?:le|lo|la)|edita(?:le|lo|la)|retoca(?:le|lo|la)|transforma(?:lo|la)|vuelve(?:lo|la)|ponle|quitale|cambiale|agregale|anadele|borrale|eliminale|hazl[oa]|conviertel[oa]|adaptal[oa]|recortal[oa]|pinta(?:le|lo|la))\b/
const PICTURE_PART_RE =
  /\b(?:imagen|foto|diseno|fondo|color(?:es)?|logo|titulo|texto|letras?|tipografia|fuente|borde|marco|sombra|luz|brillo|contraste|estilo|tamano|rojo|roja|azul|celeste|verde|amarill[oa]|naranja|morad[oa]|rosad[oa]|negr[oa]|blanc[oa]|gris|dorad[oa]|oscur[oa]|clar[oa]|grande|pequen[oa]|acuarela|anime|cartoon|caricatura|pixel|3d|realista|fotorrealista|ilustracion|oleo|blanco y negro|sepia|vintage|neon|cyberpunk|minimalista|playa|bosque|noche|dia|atardecer|cielo|sol|luna|sombrero|lentes|gafas|ropa|vestido|traje|pose|cara|rostro|sonrisa|ojos|pelo|cabello|persona|animal|escena|paisaje|background|colou?r|title|text|font|darker|lighter|bigger|smaller|style|hat|glasses|beach|night|sunset|blue|red|green|yellow|black|white|pink|purple|orange|brown|gold(?:en)?)\b/
// «mejora el texto de mi ensayo», «más texto a la explicación»: a text of the person or of the chat.
const NON_IMAGE_EDIT_RE =
  /\b(?:cambia de tema|de tema|el tema|mi letra|(?:textos?|titulos?|letras?|fuente|estilo) (?:del?|en|al?) (?:(?:mi|la|el|tu|su|est[ea]) )?(?:ensayo|carta|tesis|tesina|monografia|redaccion|explicacion|respuesta|resumen|curriculum|cv|cuento|poema|parrafos?|discurso|guion))\b/
// Homework is solved, never redrawn: «hazlo por mí», «ponle nota».
const HOMEWORK_RE = /\b(?:por mi|paso a paso|notas?|respuestas?|ejercicios?|preguntas?|problemas?|tareas?|examen)\b/
// «completa el dibujo», «que el perro sea negro», «escribe Feliz Día arriba»
const WORKS_ON_IT_RE =
  /\b(?:completa|termina|colorea|regenera|restaura|arregla|une|junta)\w* (?:el|la|los|las|esta|este|estas|estos) (?:\w+ )?(?:dibujos?|imagen(?:es)?|fotos?|logos?|ilustracion(?:es)?|afiches?|carteles?)\b|^(?:haz|deja|pon|pasa|vuelve|convierte)(?:me)? (?:el|la|mi|esta|este) (?:dibujo|imagen|foto|logo|ilustracion|afiche|cartel) (?:en|a|como|estilo|mas|menos|con|sin)\b|^(?:ahora |pero |y )*que (?:(?:diga|lleve)n?|(?:el|la|los|las|su|sus) .{2,40} (?:sean?|tengan?|digan?|lleven?|esten?))\b|\b(?:quiero|necesito) (?:esta?|el|la) (?:misma? )?(?:dibujo|imagen|foto|logo|afiche) (?:con|sin|en|mas|pero)\b|\b(?:primer|segundo|medio) plano\b/
// «pon todo en vertical», «cambia el 2x1 por 3x1», «cambia las medidas», «al flyer ponle mi logo»
// Not «cambia las medidas de la receta» nor «pon el teléfono 987654321 en mis contactos».
const A_DESIGN = "(?:imagen(?:es)?|fotos?|diseno|flyer|volante|afiche|poster|tarjeta|cartel|letrero|banner|post|logo|portada|lienzo|image|photo|picture|design)"
const CHANGES_WHAT_IS_THERE_RE = new RegExp(
  "^(?:(?:ahora|pero|y|mejor|solo|ok|vale|si)[\\s,]+)*(?:" + [
    "pon(?:me)? .{0,40}\\b(?:vertical|horizontal|cuadrad[oa]s?|tamano)\\b",
    "pon(?:me)? .{2,60} en (?:el|la|mi|este|esta) (?:banner|flyer|volante|tarjeta|imagen|foto|diseno|post|portada|poster|invitacion)\\b",
    "pon(?:le|lo|la)? (?:un |el )?\\d{1,4} ?[x:] ?\\d|pon (?:el|la|las) (?:medidas?|precio|telefono|numero|fecha|hora) (?:de |a )?\\S{0,3}\\d(?!.{0,60}\\b(?:en|a) (?:mis?|el|la|los|una?) (?:contactos?|agenda|calendario|lista|notas?|recordatorios?)\\b)",
    "(?:cambi|reemplaz|change|replace)\\w* (?:(?:solo|only|el|la|los|las|the) ){0,2}(?:(?:\\S+ ){0,3}\\d[\\d.,:x]* ?(?:por|a|to|for|with) (?:el |la |the )?\\d|(?:medidas?|dimension(?:es|s)?)\\b(?! (?:del|de (?:la|el|l[ao]s|mis?|una?)|of (?:the|my|an?)) (?!" + A_DESIGN + "\\b))|(?:flyer|volante|afiche|tarjeta|cartel|letrero|post|pantalla)\\b)",
    "al? (?:(?:la|este|esta|mi) )?(?:flyer|volante|afiche|poster|cartel|banner|post|logo|tarjeta|imagen|foto|diseno) (?:pon|cambi|quit|agreg|anad|borr)",
  ].join("|") + ")",
)
const WRITES_ON_IT_RE =
  /^(?:escrib\w+|pon\w*|coloca\w*|traduce\w*|define|write|put|donde)\b.*\b(?:arriba|abajo|encima|debajo|centro|medio|esquina|fondo|titulo|letras?|bordes?|afiche|cartel|logo|top|bottom|pon(?:le|lo|la)?)\b/

function normalize(text: string): string {
  return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim()
}

// «¿podrías quitarle el fondo?», «quiero que le pongas un sombrero», «¿lo
// puedes hacer en azul?»: the order that the courtesy carries.
const COURTESY_RE =
  /^[¿¡\s]*(?:(?:hola|oye|por favor|porfa\w*|y|ahora|ok|pero|entonces|bueno|ya)[\s,]+)*(?:(l[oae]s?|se)\s+)?(?:(?:me |nos )?(?:puedes?|podrias?|podras|podriamos|podemos)|(?:quiero|quisiera|necesito|me gustaria|prefiero)(?: que)?|can (?:you|we)|could you|would you|i (?:want|need)(?: you)? to)\s+(?:(?:por favor|me|nos|please)\s+)*(?:(l[oae]s?|se)\s+)?/
const SPOKEN_VERBS: Array<[RegExp, string]> = ([
  ["cambi", "cambia"], ["modifi(?:c|qu)", "modifica"], ["edit", "edita"], ["reto(?:c|qu)", "retoca"], ["transform", "transforma"], ["v(?:o|ue)lv", "vuelve"], ["quit", "quita"], ["elimin", "elimina"], ["borr", "borra"],
  ["agregu?", "agrega"], ["anad", "anade"], ["pon(?:er|g)", "pon"], ["colo(?:c|qu)", "coloca"], ["met", "mete"], ["ha(?:cer|g)", "haz"], ["mejor", "mejora"], ["arregl", "arregla"], ["sa(?:c|qu)", "saca"], ["corr(?:eg|ij)", "corrige"],
  ["ajust", "ajusta"], ["aument", "aumenta"], ["redu(?:c|zc)", "reduce"], ["centr", "centra"], ["m(?:o|ue)v", "mueve"], ["reempla[zc]", "reemplaza"], ["sustitu", "sustituye"], ["recort", "recorta"], ["adapt", "adapta"],
  ["conv(?:e|ie)rt", "convierte"], ["aclar", "aclara"], ["oscure(?:c|zc)", "oscurece"], ["pint", "pinta"], ["us", "usa"], ["escrib", "escribe"],
] as const).map(([stem, order]) => [new RegExp(`^${stem}(?:ar|er|ir|y?[ae]s?|)(l[oae]s?)?(?=\\s|$)`), order])

// «quítales el fondo a todas»: the same order, to several.
const TO_SEVERAL_RE = new RegExp(`\\b(${[...SPOKEN_VERBS.map(([, order]) => order), "deja", "pasa"].join("|")})(l[aeo])s\\b`, "g")

const asks = (value: string, text: string): boolean => QUESTION_RE.test(value) && !saysHowItShouldBe(text)

function plainOrder(words: string): string {
  const value = words.replace(TO_SEVERAL_RE, "$1$2")
  const polite = COURTESY_RE.exec(value)
  if (!polite) return value
  const asked = value.slice(polite[0].length).replace(/[¿?!¡.\s]{1,20}$/, "")
  if (/^(?:change|edit|modify|retouch|transform|turn|remove|add|put|replace|make|fix|move|crop|resize)\b/.test(asked)) return asked
  for (const [verb, order] of SPOKEN_VERBS) {
    const found = verb.exec(asked)
    const it = found?.[1] || [polite[2], polite[1]].find((word) => word && word !== "se") || ""
    if (found) return `${order}${it}${asked.slice(found[0].length)}`
  }
  return value
}

/** «¿cuál es la respuesta correcta?», «resuelve el ejercicio», «pásala a texto»: words about the picture, never another one. */
export function asksAboutPicture(text: string): boolean {
  const value = normalize(text)
  if (HOMEWORK_RE.test(value)) return true
  return !WRITES_ON_IT_RE.test(value) && (isImageAnalysisPrompt(text) || asksForWords(text) || turnsIntoText(text))
}

// «ordénalo de mayor a menor», «solo tres meses», «haz la sala más grande», «enero está mal: son 15», «que las barras sean moradas»
const PIECE_CHANGE_RE = new RegExp([
  "^(?:(?:ahora|pero|y|mejor|tambien)[\\s,]+)*(?:(?:ordena|muestra|separa|agrupa|filtra|invierte|agranda|achica|actualiza|renombra)(?:l[oae]s?)?|(?:traduce|suma|deja)l[oae]s?|(?:pon|deja) (?:el|la|los|las|solo)|solo|en(?! (?:que|cual|cuanto)))\\b",
  "^haz (?:el|la|los|las) .*\\b(?:mas|menos|en|con|sin)\\b",
  "\\bestan? mal\\b",
  "^(?:(?:ahora|pero|y|quiero|quisiera|prefiero|necesito)\\s+)*que (?!me\\b|nos\\b).{0,40}?\\b(?:sea|tenga|diga|lleve|este|salga|muestre|aparezca|sume|calcule|incluya|guarde|quede)n?\\b",
].join("|"))

/** «cámbiale el color», «agrega abril con 30»: a change of the chart, plan or app in view. */
export function ordersChange(text: string): boolean {
  const value = plainOrder(normalize(text))
  return !asks(value, text) && !OTHER_DELIVERABLE_RE.test(value) && !NEW_THING_RE.test(value)
    && (EDIT_LEAD_RE.test(value) || PIECE_CHANGE_RE.test(value) || saysHowItShouldBe(text))
}

// «un logo para mi menú», «mi papá cumple 60 años, quiero una tarjeta»: one more picture, and not another format of this one.
const A_NEW_PIECE_RE = /\b(?:una?|an?) (?:logo|logotipo|icono|icon|sticker) (?:para|pa|for) (?:mis?|el|la|l[ao]s|my|the) (?:menus?|cartas?|flyers?|volantes?|afiches?|tarjetas?|banners?|posters?|folletos?|etiquetas?|invitacion(?:es)?|cards?|labels?)\b|\bcumplen? \d/

export function isImageEditFollowup(text: string): boolean {
  if (asksOnlyForFormat(text)) return !A_NEW_PIECE_RE.test(normalize(text))
  const value = plainOrder(normalize(text))
  if (!value || value.split(" ").length > 40) return false
  if (asks(value, text) || OTHER_DELIVERABLE_RE.test(value) || NEW_THING_RE.test(value) || pictureRequest(text).asks || NON_IMAGE_EDIT_RE.test(value) || asksAboutPicture(text)) return false
  if (DIRECT_CLITIC_EDIT_RE.test(value) || WORKS_ON_IT_RE.test(value) || CHANGES_WHAT_IS_THERE_RE.test(value) || WRITES_ON_IT_RE.test(value) || saysHowItShouldBe(text)) return true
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
  if (asksOnlyForFormat(text)) return true
  const value = plainOrder(normalize(text))
  if (!value || value.split(" ").length > 50) return false
  if (asks(value, text) || OTHER_DELIVERABLE_RE.test(value) || NON_IMAGE_EDIT_RE.test(value) || asksAboutPicture(text)) return false
  if (DIRECT_CLITIC_EDIT_RE.test(value) || WORKS_ON_IT_RE.test(value) || CHANGES_WHAT_IS_THERE_RE.test(value) || WRITES_ON_IT_RE.test(value) || saysHowItShouldBe(text)) return true
  if (/^(?:por favor\s+)?(?:edita|modifica|retoca|transforma|convierte|cambia|quita|elimina|borra|agrega|anade|pon(?:me)?|mejora|arregla|restaura|colorea|recorta|une|junta|quiero que mejores|edit|modify|retouch|remove|replace|change|add|make|turn)\b/.test(value)) {
    return PICTURE_PART_RE.test(value) || FORMAT_RE.test(value) || /\b(?:estas?|las?)\s+(?:\w+ )?(?:imagen(?:es)?|fotos?|fotografias?|ilustracion(?:es)?|calidad)\b/.test(value)
  }
  return FORMAT_LEAD_RE.test(value) && (FORMAT_RE.test(value) || PICTURE_PART_RE.test(value))
}

const picturesIn = (message: any): string[] => [
  ...imageAssetsFromMessages([message]).map(({ fileId }) => fileId || ""),
  ...linkedPictures(message.content).filter(({ figure }) => !figure).map(({ id }) => id),
].filter(Boolean)

/** The pictures of the LAST answer: a text answer in between ends the work on them. */
function lastAnswerPictures(messages: any[]): string[] {
  // The optimistic placeholder of the turn being sent has no content yet.
  const answer = [...messages].reverse().find((message) => String(message?.role || "").toUpperCase() === "ASSISTANT"
    && (message.files?.length || String(message.content || "").trim()))
  return answer ? picturesIn(answer) : []
}

/** The one of the last answer that the text names («la segunda en azul»), or the first. */
export function latestAnswerPicture(messages: any[], text = ""): string | null {
  const pictures = lastAnswerPictures(messages)
  return pictures[pictureOrdinal(text, pictures.length) ?? 0] || null
}

/**
 * What the words alone order of the pictures of a chat, and of which ones:
 * «júntalas», «vuelve a la anterior», «anímala», or a change of several.
 * `sent` are the ones replied to or attached, which come before the chat's.
 */
export function plainPictureOrder(text: string, messages: any[], sent: string[]): { kind: "join" | "again" | "move" | "edit"; pictureIds: string[] } | null {
  const inView = sent.length ? sent : lastAnswerPictures(messages)
  if (!inView.length) return null
  const all = [...new Set([...inView, ...[...messages].reverse().flatMap(picturesIn)])]
  const act = pictureAct(text)
  if (!act && !picturesMeant(text, inView.length)) return null
  const pictureIds = placesOf(act || "edit", [], text, { inView: inView.length, total: all.length }).map((place) => all[place])
  if (act === "join" && pictureIds.length < 2) return wantsGif(text) ? { kind: "move", pictureIds } : null
  // «vuelve a la anterior», and there is only one.
  if (act === "again" && all.length < 2) return null
  return { kind: act || "edit", pictureIds }
}
