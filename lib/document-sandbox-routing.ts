import { parseHighlightRequest } from "../backend/src/modules/doc-sandbox/shared/pdf-highlight-intent"
import { mention } from "../backend/src/services/document-editing/occurrence-notation"
import { coverAddRequest } from "../backend/src/services/docx-engine/cover-request"
import { shouldEditExistingDocument } from "./ai-service"
import { isImageAttachment, parseMessageFiles } from "./chat/composer-files"
import { documentAttachment, documentEditReference, looksLikeExplicitDocumentEdit, isExplicitDocumentEdit, isNewDocumentCreationRequest } from "./document-sandbox-client"
import { isSavXlsxPairEditRequest } from "./generated-artifact-read-intent"
import { fileConversionTarget } from "./file-conversion-intent"

export type DocumentSandboxRoute = "edit" | "clarify" | null
export interface DocumentSandboxAdmission {
  route: DocumentSandboxRoute
  attachments: unknown[]
}
export interface DocumentSandboxAdmissionOptions {
  attachments?: readonly unknown[]
  historyAttachments?: readonly unknown[]
  previewAttachments?: readonly unknown[]
}

/** Never let an ambiguous legacy edit classification select an editor. */
export function routeDocumentSandboxTurn(prompt: string, attachments: readonly unknown[]): "edit" | "clarify" | null {
  // Conversions create a new format; the surgical editor preserves format.
  if (fileConversionTarget(prompt)) return null
  if (isNewDocumentCreationRequest(prompt)) return null
  // F1 cannot edit .sav. Never select only the XLSX from a requested pair.
  if (isSavXlsxPairEditRequest(prompt)) return null
  if (!attachments.some(documentAttachment)) return null
  if (isExplicitDocumentEdit(prompt, attachments)) return "edit"
  return shouldEditExistingDocument(prompt, [...attachments]) ? "clarify" : null
}

const RECENT_HISTORY_MESSAGES = 8

// A follow-up without attachments edits the chat's document only when it names
// something that lives in a document ("cambia el título", "agrega una fila"),
// never a conversational tweak like "cambia el tono de tu respuesta".
const DOCUMENT_TARGET_RE = /\b(?:documento|archivo|word|docx|excel|xlsx|hoja|celda|fila|columna|tabla|powerpoint|pptx|presentacion|diapositiva|slide|pdf|titulo|subtitulo|parrafo|seccion|capitulo|pagina|portada|caratula|anexo|informe|tesis|introduccion|conclusion(?:es)?|bibliografia|referencias|indice|encabezado|pie de pagina|vinetas?|grafico|observaciones?|comentarios?|campos?|casillas?|firma|formulario|matriz|ficha|items?|preguntas?|diapositivas|celdas|filas|columnas|autor(?:a|es|as)?|coautor(?:a|es|as)?|asesor(?:a|es|as)?|tesistas?|bachiller(?:es)?|jurados?)\b/

// «Quita la firma», «cambia el título»: a picture has those too. Over one, a
// change is for the document when the message names it or a part only it has…
const NAMES_THE_DOCUMENT_RE = /\b(?:documento|archivo|word|docx|excel|xlsx|powerpoint|pptx?|pdf|hojas?|celdas?|filas?|columnas?|presentacion|diapositivas?|laminas?|slides?|parrafos?|seccion|capitulo|paginas?|caratula|anexos?|informe|reporte|tesis|tesina|monografia|ensayo|trabajo|contrato|carta|acta|solicitud|curriculum|cv|libro|introduccion|conclusion(?:es)?|bibliografia|referencias|indice|vinetas?|observaciones?|casillas?|formulario|matriz|ficha|coautor(?:a|es|as)?|asesor(?:a|es|as)?|tesistas?|bachiller(?:es)?|jurados?)\b/
// …or when the picture goes into it: «pon mi logo en el encabezado», «cambia la foto de la portada».
const PICTURE_IN_A_PART_RE = /\b(?:imagen|foto\w*|logo\w*|firma|sello|escudo|captura|figura|grafico)\b[^.;\n]{0,40}?\b(?:en|de|del|al?|sobre|bajo)\s+(?:(?:el|la|los|las|mi|cada)\s+)?(?:portada|encabezado|pie|titulo|subtitulo|tabla|grafico|autor(?:a|es|as)?)\b/

function isForTheDocument(prompt: string): boolean {
  const text = prompt.replace(/"[^"\n]*"|“[^“”\n]*”|«[^«»\n]*»/g, " ").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  return NAMES_THE_DOCUMENT_RE.test(text) || PICTURE_IN_A_PART_RE.test(text)
}

export function mentionsDocumentTarget(prompt: string): boolean {
  return DOCUMENT_TARGET_RE.test(prompt.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""))
}

// A period in a numbered occurrence is not a sentence boundary. Mask just
// that character on the routing copy, keeping the 80-character guard and
// the actual prompt (including any quoted abbreviations) unchanged.
const occurrencePeriod = new RegExp(
  "\\b(\\d+)\\.(?=ª\\s+(?:(?:y|o)\\s+(?:la\\s+)?\\d+\\.?ª\\s+)?" + mention + "\\b)" +
  "|\\b(" + mention + "\\s+n)\\.(?=[º°]\\s*\\d+\\b)", "g",
)

function hasLiteralDocumentReplacement(prompt: string): boolean {
  const text = prompt.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  const quoted = /"[^"\n]*"|'[^'\n]*'|“[^“”\n]*”|«[^«»\n]*»/g
  const values = text.match(quoted) || []
  if (values.length < 2) return false
  const command = text.replace(quoted, "<literal>").replace(occurrencePeriod, "$1$2 ")
  // Do not let an old document hijack a new code/chat task. Quoted document
  // content itself can contain these words; only the instruction is checked.
  if (/\b(?:codigo|script|proyecto|repositorio|respuesta|mensaje|modelo|proveedor|cuenta)\b/.test(command)) return false
  return /\b(?:cambi\w*|reempla[zc]\w*|sustitu\w*|replace)\b[^.?!]{0,80}<literal>\s+(?:por|con|a|with|to)\s*<literal>/.test(command)
}

export function historyDocumentAttachments(messages: readonly unknown[]): unknown[] {
  const files: unknown[] = []
  for (const message of messages.slice(-RECENT_HISTORY_MESSAGES)) {
    if (!message || typeof message !== "object") continue
    files.push(...parseMessageFiles((message as { files?: unknown }).files))
  }
  return files
}

/**
 * Document editor admission. The server edits by file id (or, on a follow-up,
 * the latest document of the chat), so an explicit edit only needs a document
 * in the composer, the conversation or the open preview — never local bytes.
 */
export function resolveDocumentSandboxAdmission(
  prompt: string,
  options: DocumentSandboxAdmissionOptions = {},
): DocumentSandboxAdmission {
  if (fileConversionTarget(prompt)) return { route: null, attachments: [] }
  if (isNewDocumentCreationRequest(prompt)) return { route: null, attachments: [] }
  // The source-preserving agent must receive the SAV/XLSX pair together.
  // Filtering unsupported .sav from composer/history here would silently
  // start a one-file F1 edit and leave the SPSS output unchanged.
  if (isSavXlsxPairEditRequest(prompt)) return { route: null, attachments: [] }
  const composer = [...(options.attachments || [])].filter((item) => documentAttachment(item))
  const history = [...(options.historyAttachments || [])].filter((item) => documentAttachment(item))
  const preview = (options.previewAttachments || []).find((item) => documentAttachment(item) && documentEditReference(item))
  const explicit = looksLikeExplicitDocumentEdit(prompt)
  // «crea una portada para este documento», «hazle una carátula a mi tesis»: the
  // rule the Word engine uses. It needs a Word to add the cover to; with none in
  // the composer the sentence must point at that file («este documento», «hazle», «la portada»).
  const isWord = (item: unknown) => /\.docx?$/i.test(documentAttachment(item)?.name || "")
  const cover = coverAddRequest(prompt)

  if (composer.length > 0) {
    if (explicit || (cover && composer.some(isWord))) return { route: "edit", attachments: composer }
    if (shouldEditExistingDocument(prompt, composer)) return { route: "clarify", attachments: composer }
    return { route: null, attachments: [] }
  }
  // A picture attached now, or newer than the document, is what «cambia el título» is about.
  const newest = options.attachments?.length ? options.attachments : (options.historyAttachments || []).slice(-1)
  if (!preview && newest.some(isImageAttachment) && !cover?.named && !isForTheDocument(prompt)) return { route: null, attachments: [] }
  const mark = explicit ? parseHighlightRequest(prompt) : null
  const coverHere = Boolean(cover && (cover.named || cover.replace || cover.thisFile)) && (preview ? isWord(preview) : history.some(isWord))
  if (coverHere || (explicit && (mentionsDocumentTarget(prompt) || hasLiteralDocumentReplacement(prompt) ||
      (mark?.kind === "pdf_highlight" && mark.scope.page !== undefined)))) {
    // The visible document is the explicit target, even when a newer one lives
    // in the chat. Only an unpinned follow-up delegates latest-version lookup.
    if (preview) return { route: "edit", attachments: [preview] }
    if (history.length > 0) return { route: "edit", attachments: [] }
  }
  return { route: null, attachments: [] }
}
