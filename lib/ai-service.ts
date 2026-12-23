
"use client"

import { authenticatedFetch } from "./authenticated-fetch"
import { devLog } from "./dev-log"
import { isLiveComputerUsePrompt } from "./computer-login-handoff"
import { declinesWebSearch, permittedWebInstruction } from "../backend/src/services/computer/web-search-directive"
import { isSoftwareBuildRequest } from "./software-build-intent"
import { isGeneratedArtifactReadRequest, isSavXlsxPairEditRequest } from "./generated-artifact-read-intent"
import { isReadOnlyDocumentReview, isReadingConfirmation, isReviewOnlyRequest, wordReviewScope } from "../backend/src/services/document-editing/review-intent"
import { fileConversionTarget } from "./file-conversion-intent"

export interface IntentAnalysis {
  type: "search_tracks" | "search_artists" | "search_playlists" | "get_recommendations" | "general"
  query: string
  confidence: number
}

export type ChatIntent =
  | 'gmail'
  | 'google_services'
  | 'web_search'
  | 'image'
  | 'video'
  | 'ppt'
  | 'figma'
  | 'plan'
  | 'math'
  | 'viz'
  | 'doc'
  | 'artifact'
  | 'chart'
  | 'webdev'
  | 'agent_task'
  | 'text'
  // Meta-intent: prompt is too under-specified to act on. The contract
  // tells the model to ask exactly ONE short clarifying question rather
  // than guess and waste a deliverable on a wrong assumption.
  | 'ambiguous'

export const VALID_CHAT_INTENTS: ChatIntent[] = [
  'gmail',
  'google_services',
  'web_search',
  'image',
  'video',
  'ppt',
  'figma',
  'plan',
  'math',
  'viz',
  'doc',
  'artifact',
  'chart',
  'webdev',
  'agent_task',
  'text',
  'ambiguous',
]

export const AGENTIC_RUNTIME_INTENTS: ChatIntent[] = [
  'agent_task',
  'web_search',
  'doc',
  'ppt',
  'math',
  'viz',
  'chart',
]

export const SEMANTIC_INTENT_BUDGET_MS = 650

export function shouldRouteThroughAgenticRuntime(intent: ChatIntent): boolean {
  return AGENTIC_RUNTIME_INTENTS.includes(intent === 'ppt' ? 'ppt' : normalizeRoutingIntent(intent))
}

export function normalizeRoutingIntent(intent: ChatIntent): ChatIntent {
  // PowerPoint is a downloadable document artifact in the current chat
  // runtime. Keeping "ppt" as a final route lets it fall through to free
  // chat in some shells, which can leak [CREATE_DOCUMENT:*.pptx] markers.
  return intent === 'ppt' ? 'doc' : intent
}

interface SemanticIntentResponse {
  ok?: boolean
  intent?: ChatIntent
  confidence?: number
  needsClarification?: boolean
  finalOutput?: string
  semanticProfile?: {
    primary_intent: string
    secondary_intents: string[]
    user_goal: string
    required_tools: string[]
    output_format: string
    language: string
    quality_level: string
    confidence: number
    needs_clarification: boolean
  }
  contract?: {
    pipeline?: string
    required_extension?: string | null
    required_tools?: string[]
    ambiguity_score?: number
  }
  routing?: {
    source?: string
    required_tools?: string[]
    release_decision?: string
  }
}

export interface IntentAttributionNode {
  id: string
  label: string
  group: 'current_prompt' | 'conversation_context' | 'attachments' | 'routing'
  weight: number
  evidence: string
}

export interface IntentAttributionEdge {
  from: string
  to: string
  weight: number
  reason: string
}

export interface IntentAttributionGraph {
  nodes: IntentAttributionNode[]
  edges: IntentAttributionEdge[]
  supernodes: Record<string, string[]>
  inferredIntent: ChatIntent | null
  confidence: number
  needsClarification: boolean
  usedHistory: boolean
  rationale: string[]
}

/**
 * Universal 5-step execution skeleton applied to every capability before
 * the per-intent contract. Forces the model to do real analysis instead
 * of jumping straight to generation, which is the difference between
 * "professional" output and "first thing that came to mind".
 *
 * Skipped for the `ambiguous` contract because that contract's whole job
 * is to ask one question, not to execute a 5-step plan.
 */
export const PROFESSIONAL_EXECUTION_SKELETON = [
  'siraGPT execution skeleton — apply EVERY turn before producing the final answer:',
  '1. Analyze intent — restate in one short sentence what the user wants and what for.',
  '2. Identify constraints — provided data, required formats, language, audience, deadline, and any unconfirmed assumptions.',
  '3. State the plan — short list of concrete steps you will take, in order.',
  '4. Execute under the per-capability contract below.',
  '5. Cite sources, surface key computations, and list assumptions at the end — keep verified evidence visibly separated from assumptions.',
].join('\n')

export const PROFESSIONAL_CAPABILITY_CONTRACTS: Partial<Record<ChatIntent, string>> = {
  math: [
    'Render all formulas with LaTeX using $...$ inline and $$...$$ display blocks.',
    'Use Python-backed verification when the task is numeric, statistical, matrix-based, or data-heavy; prefer SymPy, NumPy, SciPy, and Pandas as appropriate.',
    'Show assumptions, units, sample size, formulas used, and a concise interpretation. Do not invent missing data.',
    'For psychometrics such as Cronbach alpha or Spearman, explain reliability/correlation conservatively and include the computation path.',
  ].join('\n'),
  viz: [
    'Choose the renderer professionally: Matplotlib/Seaborn for thesis-ready static figures, Plotly/Recharts for interactive dashboards, D3 for custom structures, Chart.js for clean simple charts, Mermaid for technical diagrams.',
    'Include title, labelled axes or labelled nodes, readable contrast, source/assumption note, and responsive layout.',
    'Use the user-provided data exactly. If data is missing, create clearly-labelled sample data and state that it is synthetic.',
    'For academic/market visuals, prefer sober palettes and export-ready composition over decorative effects.',
  ].join('\n'),
  doc: [
    'Generate a polished downloadable file using the document style bundle when available: APA 7 DOCX, corporate XLSX, thesis/pitch PPTX, letterheaded PDF, or clean SVG.',
    'Never fabricate citations, DOIs, journals, or current sources. If real sources are required but not provided, the request should be handled by the agentic research pipeline.',
    'For Excel analytics, include raw data, formulas/results, and an interpretation sheet. For PPTX, use agenda, section dividers, strong titles, concise bullets, and speaker notes when useful.',
    'When the user uploads Word, Excel, PowerPoint, or PDF and asks to modify/improve it, preserve the original as read-only and return a new edited file in the same format unless they ask otherwise. Preserve logos, images, tables, formulas, sheet names, headers, footers, and layout as far as the renderer allows.',
    'No Lorem ipsum, TODOs, empty placeholders, or unfinished sections.',
  ].join('\n'),
  artifact: [
    'Build a live React artifact that defines App and works inside a sandboxed iframe with no imports, no bundler, and no external network calls.',
    'Use available globals only: React, Recharts, d3, Plotly, mathjs, papaparse, SheetJS, lodash, Three.js, and async storage.get/set/delete/list.',
    'Make it accessible, responsive, keyboard-usable, validated, and stateful where relevant. Show empty states, errors, reset/export controls, and concise helper text.',
    'For Three.js, keep scenes lightweight and dispose renderer, geometries, and materials in cleanup. Never store secrets or API keys in artifact storage.',
  ].join('\n'),
  agent_task: [
    'Operate as a long-running autonomous agent: plan, retrieve/search, execute code, generate deliverables, verify artifacts, repair failures, then finalize.',
    'Use web search for real/current/academic/market sources; use private RAG when the user references uploaded or project files.',
    'For every file deliverable, verify row counts, sheet names, paragraph/page counts, headers, and non-empty content before finalizing.',
    'For uploaded document editing, never mutate the source file. Copy/reconstruct into a new artifact, apply only requested edits, and preserve document structure, logos, tables, formulas, sheet names, headers, footers, slide layouts, and visual hierarchy whenever possible.',
    'Separate verified evidence from assumptions and keep citations/DOIs/URLs/years intact.',
    'Audio y canciones: si el usuario ya dio el texto («créame un audio con lo siguiente: …»), genera el audio de inmediato con generate_speech — sin preguntar. Si pide una canción o audio SIN dar la letra/el texto, haz UNA sola pregunta corta antes de crear (por ejemplo: «¿Escribo yo la letra sobre ese tema, o me pasas el texto exacto? ¿Algún estilo o voz?») y luego créala.',
    'El entregable de voz es SIEMPRE un archivo MP3/WAV descargable. PROHIBIDO inventar una página HTML con speechSynthesis / Web Speech API o un reproductor en el navegador.',
    'Ediciones iterativas de audio/canción: cuando el usuario pida cambios («hazla más alegre», «cambia el final», «más corta»), edita la pieza ANTERIOR de esta conversación — conserva letra, voz y estilo salvo lo que pida cambiar — y vuelve a generar el audio con la versión revisada. Nunca respondas que no puedes generar audio: cada chat tiene generate_speech disponible.',
  ].join('\n'),
  web_search: [
    'Ground the answer in real sources. Prefer recent, authoritative, citable references when the user asks for academic, scientific, legal, market, or current information.',
    'When the user asks for articles/sources but does not explicitly request Word, Excel, PDF, PPTX, or another file, answer directly in the chat as a clean citation list: Authors. (Year). Title. Journal, volume(issue), pages. DOI URL.',
    'Return concise synthesis with source metadata: title, year/date, venue/publisher, DOI/URL when available, and limitations.',
    'Do not fabricate citations or overstate findings.',
  ].join('\n'),
  plan: [
    'Produce an architectural floor-plan deliverable with scaled walls, doors, windows, room labels, dimensions, north arrow, legend, and print-readable geometry.',
    'Keep assumptions explicit when dimensions or room counts are missing.',
  ].join('\n'),
  figma: [
    'Create a professional design/diagram artifact with clear hierarchy, labelled nodes, consistent spacing, and implementation-ready structure.',
    'Prefer accessible naming and clean information architecture over decorative complexity.',
  ].join('\n'),
  ppt: [
    'Create a professional presentation with coherent palette, agenda, section dividers, strong slide titles, concise bullets, visual hierarchy, and speaker notes when useful.',
    'Avoid text-heavy slides and unfinished placeholders.',
  ].join('\n'),
  webdev: [
    'Build production-grade responsive UI, not a generic template: clear visual direction, accessible semantics, working interactions, polished states, and mobile layout.',
    'Include realistic content, no Lorem ipsum, no broken buttons, no placeholder-only sections, and avoid reproducing the chat UI itself.',
  ].join('\n'),
  image: [
    'Preserve the user intent while improving composition, lighting, material detail, and professional visual direction.',
    'Avoid adding text unless the user explicitly requests typography.',
  ].join('\n'),
  video: [
    'Preserve the user intent while specifying cinematic motion, continuity, camera direction, lighting, and safe concise scene structure.',
  ].join('\n'),
  ambiguous: [
    'The user request is under-specified. Ask EXACTLY ONE short clarifying question instead of guessing.',
    'Pick the single most-critical missing field — usually one of: objective, scope, format, data source, audience, deadline.',
    'Phrase the question directly and concretely; max 2 sentences. Mirror the user language.',
    'Do not propose a tentative plan, do not list multiple options, do not assume a deliverable format, do not attempt the task before the user answers.',
    'Skip the question and proceed under the closest matching contract only if subsequent context (attachments, conversation history) already resolves the ambiguity.',
  ].join('\n'),
}

export function buildProfessionalCapabilityPrompt(intent: ChatIntent, prompt: string): string {
  const contract = PROFESSIONAL_CAPABILITY_CONTRACTS[intent]
  if (!contract) return prompt
  const sections: string[] = [prompt, '', '---']
  // Ambiguous contract is a clarification request — wrapping it in the
  // 5-step skeleton would push the model to fabricate a plan before
  // asking, which is exactly what the contract forbids.
  if (intent !== 'ambiguous') {
    sections.push(PROFESSIONAL_EXECUTION_SKELETON, '')
  }
  sections.push(
    `siraGPT professional execution contract for ${intent}:`,
    contract,
    '---',
  )
  return sections.join('\n')
}

const normalizePrompt = (prompt: string) =>
  (prompt || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const GOAL_COMMAND_RE = /(?:^|\s)\/goal\b|\b(?:modo\s+goal|goal\s+mode)\b/i

const EXISTING_DOCUMENT_REFERENCE_RE =
  /\b(?:del|de la|de el|en el|sobre el|este|esta|ese|esa|mi|el|la)\s+(?:word|documento|archivo|adjunto|docx?|pdf|excel|xlsx|power\s*point|powerpoint|pptx?)\b|\b(?:word|documento|archivo|adjunto|docx?|pdf|excel|xlsx|pptx?)\s+(?:adjunto|subido|cargado|anterior)\b/i

const DOCUMENT_UNDERSTANDING_RE =
  /\b(?:cual|cu[aá]l|que|qu[eé]|quien|qui[eé]n|cuando|cu[aá]ndo|donde|d[oó]nde|primera\s+palabra|primer\s+parrafo|primer\s+p[aá]rrafo|resume|resumen|resumir|analiza|analisis|an[aá]lisis|lee|leer|extrae|extraer|identifica|identificar|dime|segun|seg[uú]n|explica|explicar|contenido|menciona|dice)\b/i

// Clearly NON-document questions (date/time, weather, self/meta) that the
// assistant answers from world/self knowledge, never from an uploaded file.
// Distinguishing "¿cuál es el título de la investigación?" (a real document
// question) from "¿qué día es hoy?" via a positive doc-cue list is unreliable —
// both are bare question words — so instead we EXCLUDE this small, high-precision
// set. Used only for IMPLICIT reattachment (no explicit "del documento"
// reference): such a question must not drag a previously-uploaded file into an
// unrelated turn.
const NON_DOCUMENT_QUESTION_RE =
  /\b(?:qu[eé]\s+d[ií]a\b|qu[eé]\s+hora|qu[eé]\s+fecha|d[ií]a\s+es\s+hoy|hora\s+es|fecha\s+de\s+hoy|clima|temperatura|pron[oó]stico|weather|forecast|qui[eé]n\s+eres|c[oó]mo\s+te\s+llamas|qu[eé]\s+(?:puedes|sabes)\s+hacer)\b/i

const EXISTING_DOCUMENT_EDIT_RE =
  /\b(?:agrega(?:r|me|s)?|a[ñn]ad(?:e|ir|eme|as)?|inserta(?:r|me|s)?|incorpora(?:r|me|s)?|inclu(?:ye|ir|yeme|yas)?|completa(?:r|me|s)?|llen(?:a|ar|ame|as)?|rellena(?:r|me|s)?|desarrolla(?:r|me|s)?|modifica(?:r|me|s)?|edita(?:r|me|s)?|corrige(?:r|me|s)?|actualiza(?:r|me|s)?|reemplaza(?:r|me|s)?|cambia(?:r|me|s)?|pon(?:er|me)?|coloca(?:r|me|s)?)\b[^.?!]{0,180}\b(?:al\s+final|anexos?|ap[eé]ndice|secci[oó]n|apartado|cap[ií]tulo|portada|car[aá]tula|t[ií]tulo|encabezado|pie\s+de\s+p[aá]gina|tabla|hoja|celda|fila|columna|diapositiva|instrumentos?|intruemntos?|intrumentos?|instumentos?|intuemtno|cuestionario|encuesta|escala|tesis|mismo\s+word|mismo\s+documento|sin\s+cambiar|conserva(?:r)?|preserva(?:r)?)\b/i

// STRONG document-mutation verbs: an imperative command to change the file's
// content (delete / remove / insert / add / edit / replace / restructure). On
// an attachment turn these unambiguously mean "edit the attached document" even
// with NO structure keyword ("borra el jurado evaluador", "elimina los anexos",
// "agrega una conclusión") — so unlike EXISTING_DOCUMENT_EDIT_RE they need no
// target noun. They never appear in plain read-only Q&A ("¿qué dice?",
// "resume", "explica"). Used to route document EDITS to the durable
// /api/agent/task path, where the source-preserving Office editor verifies the
// downloaded artifact.
const DOCUMENT_MUTATION_STRONG_RE =
  /\b(?:borra\w*|borre\w*|elimin\w*|quita\w*|quite\w*|suprim\w*|remov\w*|remueve\w*|tach(?:a|e|ar)\w*|descart\w*|s[aá]ca\w*|agrega\w*|agr[eé]ga\w*|a[ñn]ad\w*|inserta\w*|insert\w*|incorpora\w*|edita\w*|edit[aá]\w*|modific\w*|corrig\w*|correg\w*|reemplaz\w*|sustitu\w*|renombr\w*|reescrib\w*|reorganiz\w*|reordena\w*|reformate\w*|reenumera\w*|delete\w*|remove\w*|erase\w*|append\w*|modify\w*|replace\w*|rewrite\w*|rename\w*)\b/i

const DOCUMENT_ATTACHMENT_REVISION_RE =
  /\b(?:corrig\w*|correg\w*|mejor\w*|modific\w*|edit\w*|actualiz\w*|formaliz\w*|ajust\w*|optim\w*)\b/i

const DOCUMENT_CORRECTION_NOUN_RE =
  /\b(?:correcci[oó]n(?:es)?|ortograf[ií]a|gram[aá]tica|redacci[oó]n|erratas?|errores?)\b/i

const DOCUMENT_CORRECTION_ACTION_RE =
  /\b(?:aplic\w*|haz|hacer|realiz\w*|corrig\w*|correg\w*|revis\w*|arregl\w*|ajust\w*|mejora\w*)\b/i

function isDocumentCorrectionEditRequest(normalizedPrompt: string): boolean {
  return DOCUMENT_CORRECTION_NOUN_RE.test(normalizedPrompt)
    && DOCUMENT_CORRECTION_ACTION_RE.test(normalizedPrompt)
}

// Whole-document transforms (translate / rewrite / summarize / rephrase)
// operate on the entire uploaded file, so unlike EXISTING_DOCUMENT_EDIT_RE
// they don't require a sub-region target keyword. When a document is
// attached, these verbs should route to the source-preserving editor.
// IMPORTANT: match VERB forms only — generic stems like `cambi\w*` / `resum\w*`
// also capture nouns ("cambio", "resumen", "traducción") and would hijack
// read-only prompts ("explica el cambio del documento") into a fake edit.
const WHOLE_DOCUMENT_TRANSFORM_RE =
  /\b(?:traduc(?:e\w*|ir\w*|iendo|id[oa])|traduzca\w*|reescrib(?:e\w*|ir\w*|iendo)|reescrit[oa]|reformul(?:e\w*|a|as|ar\w*|alo|ala|ame|ando|ad[oa])|parafrase\w*|sintetiz(?:a\w*|e\w*|ando|ad[oa])|sintetice\w*|resum(?:e|es|ir\w*|a|as|amos|elo|ela|elos|elas|eme|emelo|iendo|id[oa])|transcrib(?:e\w*|ir\w*|a\w*|iendo)|transcrit[oa]|cambi(?:a\w*|e\w*))\b/i

const OUTPUT_FORMAT_REQUEST_RE =
  /\b(?:en|como|a)\s+(?:un\s+|una\s+)?(?:word|docx|pdf|excel|xlsx|pptx|power\s*point|powerpoint|svg)\b|\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|exporta(?:r|me)?|descarga(?:r|me)?|prepara(?:r|me)?|elabora(?:r|me)?|redacta(?:r|me)?)\b.*\b(?:word|docx|pdf|excel|xlsx|pptx|power\s*point|powerpoint|svg|documento|archivo|informe|reporte|presentaci[oó]n)\b/i

const DOCUMENT_FILE_EXT_RE = /\.(?:docx?|pdf|xlsx?|csv|pptx?|txt|md)$/i
const SPREADSHEET_FILE_EXT_RE = /\.(?:xlsx?|csv)$/i

const DOCUMENT_MIME_RE =
  /(?:application\/(?:pdf|msword|vnd\.openxmlformats-officedocument|vnd\.ms-|vnd\.oasis\.opendocument)|text\/(?:plain|markdown|csv)|application\/csv)/i

const SPREADSHEET_MIME_RE = /(?:spreadsheet|excel|csv|ms-excel|sheet)/i

const MEDIA_CREATE_ACTION_RE_FRAGMENT =
  '(?:cr(?:ea|eame|ear)|gener(?:a|ame|ar|ate)|haz(?:me|melo|lo|la)?|dame|quiero|necesito|produce(?:me)?|compon(?:e|me|er)|prepara(?:me)?|convierte(?:lo)?|narra(?:me)?|lee(?:me)?|make|create|generate|compose|produce|turn|read)'

const MUSIC_OBJECT_RE_FRAGMENT =
  '(?:cancion(?:es)?|musica|music|melodi(?:a|as)|instrumental(?:es)?|soundtracks?|banda sonora|jingles?|tema musical|temas musicales|beats?|songs?|tune)'

const VOICE_OBJECT_RE_FRAGMENT =
  '(?:audios?|voz|voces|narracion(?:es)?|narra|locucion(?:es)?|podcasts?|voiceover|voice over|audiolibros?|dictado|tts|speech|doblaje|voz en off)'

const VIDEO_OBJECT_RE_FRAGMENT =
  '(?:videos?|clips?|animaci(?:o|ó)n(?:es)?|movies?|sora|veo\\s*3|veo3|text[- ]?to[- ]?video|image[- ]?to[- ]?video)'

const createMediaGenerationPattern = (objectPattern: string) =>
  new RegExp(
    `\\b${MEDIA_CREATE_ACTION_RE_FRAGMENT}\\b[^.?!]{0,120}\\b${objectPattern}\\b|\\b${objectPattern}\\b[^.?!]{0,120}\\b${MEDIA_CREATE_ACTION_RE_FRAGMENT}\\b`,
    'i'
  )

const DEFAULT_VIDEO_DURATION_SECONDS = Object.freeze([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30])
const VIDEO_DURATION_SECONDS_RE =
  /\b(30|2[0-9]|1[0-9]|[4-9])\s*(?:s|seg(?:undo)?s?|sec(?:ond)?s?)\b/i

export type RequestedVideoAspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9'
export type RequestedVideoResolution = '480p' | '720p' | '1080p'

const VIDEO_RATIO_TOKEN_RE =
  /\b(16:9|9:16|1:1|4:3|3:4|21:9|16x9|9x16|1x1|4x3|3x4|21x9)\b/i

const VIDEO_RESOLUTION_TOKEN_RE =
  /\b(480|720|1080)\s*p\b/i

export function extractRequestedVideoDurationSeconds(
  prompt: string,
  allowedDurations: readonly number[] = DEFAULT_VIDEO_DURATION_SECONDS,
): number | null {
  const normalized = normalizePrompt(prompt)
  const match = normalized.match(VIDEO_DURATION_SECONDS_RE)
  if (!match) return null
  const duration = Number(match[1])
  return allowedDurations.includes(duration) ? duration : null
}

export function extractRequestedVideoAspectRatio(prompt: string): RequestedVideoAspectRatio | null {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return null

  const ratio = normalized.match(VIDEO_RATIO_TOKEN_RE)
  if (ratio) return ratio[1].replace('x', ':') as RequestedVideoAspectRatio

  if (/\b(?:cuadrad[oa]s?|square|post de instagram|feed de instagram)\b/.test(normalized)) return '1:1'
  if (/\b(?:vertical(?:es)?|retrato|portrait|tiktok|reels?|historias?|story|stories|shorts?|para movil|formato movil|mas alto que ancho)\b/.test(normalized)) return '9:16'
  if (/\b(?:rectangular(?:es)?|horizontal(?:es)?|apaisad[oa]s?|panoramic[oa]s?|landscape|widescreen|youtube|miniatura|thumbnail|banner|portada|cover|cabecera|mas ancho que alto)\b/.test(normalized)) return '16:9'
  if (/\b(?:cinema|cinematico|cinematografico|ultrawide|panavision)\b/.test(normalized)) return '21:9'

  return null
}

export function extractRequestedVideoResolution(prompt: string): RequestedVideoResolution | null {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return null

  const match = normalized.match(VIDEO_RESOLUTION_TOKEN_RE)
  if (match?.[1] === '480') return '480p'
  if (match?.[1] === '720') return '720p'
  if (match?.[1] === '1080') return '1080p'

  if (/\b(?:sd|baja resolucion|resolucion baja|ligero|liviano)\b/.test(normalized)) return '480p'
  if (/\b(?:hd|alta resolucion|resolucion alta|calidad alta)\b/.test(normalized)) return '720p'

  return null
}

export function extractRequestedVideoAudio(prompt: string): boolean | null {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return null

  if (/\b(?:sin audio|sin sonido|sin musica|sin voz|mudo|silencioso|audio off|mute|muted|no audio|no sound)\b/.test(normalized)) return false
  if (/\b(?:con audio|con sonido|con musica|con voz|audio on|sonido activado|audio activado)\b/.test(normalized)) return true

  return null
}

const parseFilesFromMessage = (message: any): any[] => {
  const rawFiles = message?.files
  if (!rawFiles) return []
  if (Array.isArray(rawFiles)) return rawFiles
  if (typeof rawFiles === 'string') {
    try {
      const parsed = JSON.parse(rawFiles)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

const isDocumentLikeAttachment = (file: any) => {
  if (!file) return false
  if (typeof file === 'string') return DOCUMENT_FILE_EXT_RE.test(file)
  const name = String(file.name || file.originalName || file.filename || file.path || '')
  const mimeType = String(file.mimeType || file.type || file.contentType || '')
  if (mimeType.startsWith('image/') || file.type === 'image') return false
  return DOCUMENT_FILE_EXT_RE.test(name) || DOCUMENT_MIME_RE.test(mimeType)
}

const isSpreadsheetLikeAttachment = (file: any) => {
  if (!file) return false
  if (typeof file === 'string') return SPREADSHEET_FILE_EXT_RE.test(file)
  const name = String(file.name || file.originalName || file.filename || file.path || '')
  const mimeType = String(file.mimeType || file.type || file.contentType || '')
  return SPREADSHEET_FILE_EXT_RE.test(name) || SPREADSHEET_MIME_RE.test(mimeType)
}

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)$/i
const isImageLikeAttachment = (file: any) => {
  if (!file) return false
  if (typeof file === 'string') return IMAGE_FILE_EXT_RE.test(file)
  const name = String(file.name || file.originalName || file.filename || file.path || '')
  const mimeType = String(file.mimeType || file.type || file.contentType || '')
  return mimeType.toLowerCase().startsWith('image/') || file.type === 'image' || IMAGE_FILE_EXT_RE.test(name)
}

/**
 * True when EVERY attachment is an image (and there is at least one). Such
 * turns need VISION, which lives only in the plain /api/ai/generate path — the
 * queued agent-task / react-agent loop has no vision and stalls on the image.
 */
export function isImageOnlyAttachmentTurn(files: any[] = []): boolean {
  const list = Array.isArray(files) ? files : []
  return list.length > 0 && list.every(isImageLikeAttachment)
}

/**
 * Attachment-bearing 'doc' / 'ppt' / agentic turns queue the durable agent
 * task ONLY for real document attachments. Image-only turns must stay on the
 * /api/ai/generate vision path: the queued runner reads extracted text, and a
 * photo of a handwritten exercise has almost none (live 2026-09-25: «Recibí tu
 * archivo, pero no encontré texto suficiente…» for "(a+b)^2 =" + "resolver").
 */
export function shouldQueueAttachmentAgentTask(files: any[] = []): boolean {
  const list = Array.isArray(files) ? files.filter(Boolean) : []
  return list.length > 0 && !isImageOnlyAttachmentTurn(list)
}

export function hasDocumentAttachmentContext(conversationHistory: any[] = []): boolean {
  return (Array.isArray(conversationHistory) ? conversationHistory : []).some((item) => {
    if (isDocumentLikeAttachment(item)) return true
    return parseFilesFromMessage(item).some(isDocumentLikeAttachment)
  })
}

export function shouldEditExistingDocument(
  prompt: string,
  conversationHistory: any[] = []
): boolean {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return false
  if (isReadOnlyDocumentReview(normalized)) return false
  const hasDocumentContext = hasDocumentAttachmentContext(conversationHistory)
  if (
    hasDocumentContext
    && !OUTPUT_FORMAT_REQUEST_RE.test(normalized)
    && (
      (DOCUMENT_MUTATION_STRONG_RE.test(normalized) && !WHOLE_DOCUMENT_TRANSFORM_RE.test(normalized))
      || DOCUMENT_ATTACHMENT_REVISION_RE.test(normalized)
      || isDocumentCorrectionEditRequest(normalized)
    )
  ) {
    return true
  }
  const referencesExistingDocument =
    EXISTING_DOCUMENT_REFERENCE_RE.test(normalized) || hasDocumentContext
  if (EXISTING_DOCUMENT_EDIT_RE.test(normalized)) return referencesExistingDocument
  // Whole-document transforms (traduce / resume / reescribe / reformula) count
  // as edits only when the prompt explicitly references a document AND a file is
  // attached — so "traduce esta frase" / "cambia de tema" stay normal chat
  // answers, and pure format conversions ("pásalo a PDF") go to doc generation.
  if (
    WHOLE_DOCUMENT_TRANSFORM_RE.test(normalized)
    && EXISTING_DOCUMENT_REFERENCE_RE.test(normalized)
    && !OUTPUT_FORMAT_REQUEST_RE.test(normalized)
  ) {
    return hasDocumentContext
  }
  return false
}

export function shouldAnswerFromExistingDocument(
  prompt: string,
  conversationHistory: any[] = []
): boolean {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return false
  if (OUTPUT_FORMAT_REQUEST_RE.test(normalized)) return false
  if (shouldEditExistingDocument(prompt, conversationHistory)) return false
  const explicitReference = EXISTING_DOCUMENT_REFERENCE_RE.test(normalized)
  const historyHasDocument = hasDocumentAttachmentContext(conversationHistory)
  if (!explicitReference && !historyHasDocument) return false
  const review = (explicitReference && /\brevis(?:a|ar|ame)\b/.test(normalized)) ||
    (isReviewOnlyRequest(prompt) && (explicitReference || /\b(?:archivos?|documentos?|informes?|version(?:es)?|copias?|original(?:es)?|word|docx|adjuntos?|parrafos?|contradicciones)\b/.test(normalized)))
  if (!review && !DOCUMENT_UNDERSTANDING_RE.test(normalized) && !isReadingConfirmation(prompt)) return false

  // Implicit-reattachment guard: when the prompt does NOT explicitly name a
  // document ("del Word", "ese archivo"…) and we're only inferring intent from a
  // PRIOR attachment in the history, a clearly non-document question — "¿qué día
  // es hoy?", "¿qué clima hace?", "¿quién eres?" — must NOT drag the previously
  // uploaded file into an unrelated turn. (DOCUMENT_UNDERSTANDING_RE matches any
  // "qué/cuál/quién…", so it can't tell these apart on its own.)
  if (!explicitReference && NON_DOCUMENT_QUESTION_RE.test(normalized)) return false

  // Otherwise this is a question about an existing document ("del Word") or a
  // genuine follow-up over a prior attachment, not a request to create a new
  // file. History presence is used separately to reattach the previous file.
  return true
}

export function shouldUseExistingDocumentFileContext(
  prompt: string,
  conversationHistory: any[] = []
): boolean {
  // Generated download cards are resolved by the server using owner + chat.
  // Reattaching an older upload would hide the validated SAV/XLSX delivery.
  if (isGeneratedArtifactReadRequest(prompt)) return false
  // A delivered editing copy has an artifact ID, not an upload ID. Sending
  // the older upload as a fresh attachment hides the actual requested copy.
  const scope = wordReviewScope(prompt)
  if (scope === "latest" || scope === "compare" || scope === "ambiguous") return false
  if (scope && Array.isArray(conversationHistory)) {
    const hasDelivery = conversationHistory.some((message) => parseFilesFromMessage(message).some((file) =>
      (file?.artifactId || /\/api\/agent\/artifact\//.test(file?.url || "")) &&
      (file.format === "docx" || /\.docx$/i.test(file.name || file.filename || ""))))
    if (hasDelivery) return false
  }
  return shouldAnswerFromExistingDocument(prompt, conversationHistory)
    || shouldEditExistingDocument(prompt, conversationHistory)
}

export const ROUTING_PATTERNS = {
  gmail: /\b(gmail|e-?mail|correo(s)?|mail|inbox|bandeja de entrada|redacta(r)? (un )?correo|envia(r)? (un )?correo|responde(r)? (un )?correo|lee(r)? (mis )?correos)\b/i,
  googleServices: /\b(google (calendar|calendario|drive)|calendar|calendario|evento|event|meeting|reunion|agenda|drive|carpeta|folder)\b/i,
  urlReference: /\bhttps?:\/\/\S+|\bwww\.\S+/i,
  realtimeLookup: /\b(clima|tiempo actual|pron[oó]stico|temperatura|weather|forecast)\b|\b(resultados?|marcador|score|partidos?|fixture|estad[ií]sticas?)\b.*\b(nba|nfl|mlb|nhl|f[uú]tbol|soccer|epl|champions|liga|deporte|sports?)\b|\b(ofertas?|descuentos?|rebajas?|promociones?|precios?|cu[aá]nto cuesta|d[oó]nde comprar)\b|\b(restaurantes?|hoteles?|lugares?|atracciones?|direcci[oó]n|mapa|ruta|itinerario|cerca de mi|google places)\b/i,
  computerRequest: /\b(abre|abrir|usa|usar|enciende|prende|entra a|abre me)\b[\s\S]{0,40}\b(tu\s+)?(computadora|ordenador|pc|navegador|browser|escritorio virtual)\b|\btu computadora\b/i,
  externalResearch: /\b(investiga(r|cion)?|investigate|research|busca(r|me|nos)?|b[uú]sca(me|nos)|find|recopila(r)?|fuentes|citas|referencias|articulos?|papers?|literatura|academicos?|cientificos?|mercado|benchmark|competidores|estado del arte|revision sistematica|metaanalisis|meta analisis|scielo|redalyc|dialnet|openalex|crossref|pubmed|doi|semantic scholar|doaj|scopus|web of science|wos)\b/i,
  deliverableFile: /\b(docx|xlsx|pptx|word|excel|power\s*point|powerpoint|pdf\b|svg|informe|reporte|presentacion|diapositivas|slides|hoja de calculo|spreadsheet|archivo|documento|matriz narrativa|matriz de consistencia|base de datos)\b/i,
  dataWork: /\b(calcula(r)?|analiza(r)?|procesa(r)?|limpia(r)?|extrae(r)?|clasifica(r)?|regresion|estadistica|csv|datos|dataset|cronbach|spearman|anova|correlacion|likert)\b/i,
  codeWork: /\b(codigo|code|programa|script|web|website|landing|sitio|frontend|backend|software|app|aplicacion|aplicaci[oó]n|runtime|debug|bug|corrige(r)?|arregla(r)?|fix|prueba(s)?|test(s)?|autocorrige(r)?|auto corrige(r)?|revisando y corrigiendo)\b/i,
  implementationWork: /\b(implementa(r|me)?|mejora(r|s)?|optimiza(r)?|integra(r)?|aplica(r)?|añade|agrega(r)?|refactoriza(r)?|revisa(r)?|audita(r)?|haz(?:lo)?|build|ship|patch)\b/i,
  repoOperation: /\b(?:github\.com\/[\w.-]+\/[\w.-]+|git\s+clone|clona(?:r|me)?|clone(?:ar)?|fork|pull\s+request|pr\b|commit|push|sube(?:r)?\s+(?:a\s+)?(?:github|main)|repositorio|repo|checkout|branch|rama|main|ci\s+(?:verde|green)|actions?)\b/i,
  longRunningAgent: /\b(2 horas|dos horas|30 minutos|60 minutos|una hora|sin detenerse|sin parar|persistente|background|mientras salgo|aunque cierre|auto.?corrige|autonom(o|a)|verifica(r)?|self.?check|self.?supervision|modo\s+goal|goal\s+mode)\b|(?:^|\s)\/goal\b/i,
  architecturePlan: /\b(plano|planos|blueprint|floor[- ]?plan|planta (arquitect|baj|alt)|plano arquitectonico|dxf)\b|\b(casa|vivienda|departamento|oficina)\b.*\b(plano|planta|arquitectonico|distribucion|habitaciones|dormitorios|banos)\b/i,
  artifact: /\b(calculadora (interactiva|de|para|con)|simulador|quiz|cuestionario|widget|componente interactivo|artifact|artefacto|editor (apa|en tiempo real|de citas?)|dashboard (interactivo|con inputs|que (calcul|actualiz|responda))|herramienta (interactiva|para calcular)|interfaz interactiva|visualizador (interactivo|que recalcul)|mapa interactivo|animacion(?:es)?(?: en)? 3d|three\.?js|threejs|modelo 3d|visor 3d|evaluador de ensayos|grader|rubrica interactiva)\b/i,
  math: /\b(integral|integrar|derivada|derivar|d\/dx|ecuacion|cronbach|alpha de cronbach|autovalor|eigenval|matriz (inversa|transpuesta|determinante)|regresion|chi[- ]?cuadrado|anova|t[- ]?test|p[- ]?valor|probabilidad (de|binomial|normal|poisson)|varianza|desviacion estandar|media aritmetica|desviacion tipica|limite cuando|serie de fourier|transformada de laplace|sistema de ecuaciones|factorizar|simplifica (la )?expresion|despejar|funcion (derivada|continua|inversa)|examen de (matematicas|fisica|quimica|estadistica)|problemas de (matematicas|fisica|quimica|estadistica))\b/i,
  // doc — match ONLY when there is an explicit generation/export verb
  // paired with a document format/keyword, OR a specific instrument/
  // template name. Bare format keywords (word, excel, pdf, pptx) are
  // intentionally NOT included here: a question like "¿cuál es la
  // primera palabra del word?" is about an existing uploaded file, not
  // a request to generate a new document. Without this guard, every
  // mention of "word"/"excel" routed to the document pipeline.
  doc: /\b(?:(?:descargar?|genera(?:r|me)?|crea(?:me|r)?|exporta(?:r|me)?|haz(?:me)?|hazme|envia(?:me)?|elabora(?:me|r)?|redacta(?:me|r)?|prepara(?:me|r)?|arma(?:me)?|construye(?:me)?|necesito|quiero|dame)\s+(?:un[oa]?\s+|el\s+|la\s+|los\s+|las\s+)?(?:nuev[oa]\s+)?(?:documento|archivo|informe|reporte|tesis|monograf[ií]a|ensayo|memoria|presentaci[oó]n|hoja\s+de\s+c[aá]lculo|spreadsheet|ppt|pptx?|docx?|word|excel|powerpoint|power\s*point|pdf|xlsx|svg)|exporta(?:r|me)?\s+(?:a|en|como)\s+(?:pdf|word|excel|docx|xlsx|pptx|powerpoint|svg)|informe\s+(?:apa|word|pdf)|tesis\s+(?:formato|apa|word)|apa\s*7|apa\s+septima|plantilla\s+upn|instrumento\s+(?:bai|phq|gad|whoqol)|whoqol|phq-?9|gad-?7|escala\s+de\s+bai)\b/i,
  viz: /\b(graficos?|graficas?|plot|plotear|histogram(a|as)?|pareto|ishikawa|fishbone|espina de pescado|box[- ]?plot|diagrama de caja|scatter|dispersion|s[- ]?curve|curva s|earned value|gantt|sankey|treemap|mapa de arbol|heatmap|mapa de calor|flujo de (datos|procesos?)|diagrama (de )?(flujo|er|entidad[- ]relacion|clases?|secuencia|estados?|uml|jerarquia|jornada|journey)|dashboard (de|para|con)|visuali(c|z)a(r|cion)?|torta|pastel|barras apiladas?|mermaid|d3|plotly|recharts|chart\.?js)\b/i,
  image: /\b(imagen|image|photo|foto|picture|drawing|dibujo|logo|ilustracion|render)\b/i,
  video: createMediaGenerationPattern(VIDEO_OBJECT_RE_FRAGMENT),
  musicGeneration: createMediaGenerationPattern(MUSIC_OBJECT_RE_FRAGMENT),
  voiceGeneration: createMediaGenerationPattern(VOICE_OBJECT_RE_FRAGMENT),
  webdev: /\b(website|webpage|pagina web|sitio web|landing page|landing|portfolio|html|css|javascript|react|next\.?js|frontend|web app|tienda online|ecommerce|e-commerce|software|app|(?:una|un|mi)\s+web|web\s+(?:de|para|app))\b/i,
  webdevBuildAction: /\b(crea(r|me)?|build|make|design|disena(r|me)?|diseña(r|me)?|desarrolla(r)?|programa(r)?|genera(r)?|haz|construye|implementa(r)?|maqueta(r)?|quiero|necesito|arma(r|me)?)\b/i,
  figma: /\b(figma|wireframe|user flow|design system|diagrama de producto|prototipo navegable)\b/i,
}

export function shouldAutoActivateVideoGeneration(prompt: string): boolean {
  const normalized = normalizePrompt(prompt)
  return !!normalized && ROUTING_PATTERNS.video.test(normalized)
}

// Analysis/understanding questions ABOUT an image ("describe esta imagen",
// "¿qué ves?", "transcribe la foto", "what does it say"). These mention image
// words, so the bare `image` routing pattern misreads them as image
// GENERATION — which hijacked "describir que ves en esta imagen" + an attached
// photo into the image generator instead of the vision chat path. Inputs are
// matched after normalizePrompt (lowercase, accents stripped).
const IMAGE_ANALYSIS_PROMPT_RE = new RegExp(
  '(' + [
    // Spanish analysis verbs / question shapes
    '\\bdescrib',                                  // describe / describir / descríbeme
    '\\btranscrib',                                // transcribe / transcribir / transcríbela
    '\\bque\\s+(se\\s+)?ves?\\b',                  // qué ves / que se ve
    '\\bque\\s+dice\\b',
    '\\bque\\s+hay\\b',
    '\\bque\\s+observas\\b',
    '\\bocr\\b',
    '\\bextrae\\w*\\s+(el\\s+)?texto',
    '\\blee\\w*\\s+(la|el|esta|este)\\b',
    '\\b(analiza\\w*|explica\\w*|interpreta\\w*|identifica\\w*|reconoce\\w*|traduce\\w*|resume\\w*)\\s+(la\\s+|el\\s+|esta\\s+|este\\s+)?(imagen|foto|captura|screenshot|pantallazo)',
    '\\bdescripcion\\s+de\\s+(la|esta)\\s+(imagen|foto|captura)',
    // English
    '\\btranscribe\\b', '\\bcaption\\b',
    '\\bwhat\\s+do\\s+you\\s+see\\b',
    '\\bwhat\\s+does\\s+(it|this|the)\\s+\\w*\\s*say\\b',
    '\\bwhat.?s\\s+in\\s+(the|this)\\b',
    '\\bread\\s+(the|this)\\b',
    '\\bextract\\s+(the\\s+)?text',
    '\\b(analyze|explain|identify|translate|summarize)\\s+(the\\s+|this\\s+)?(image|photo|picture|screenshot)',
  ].join('|') + ')',
  'i',
)

/**
 * True when the prompt asks to ANALYSE / read / describe an image rather than
 * generate one. Used to keep "describe esta imagen" turns on the vision chat
 * path — the image generator must never hijack an understanding question.
 */
export function isImageAnalysisPrompt(prompt: string): boolean {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return false
  return IMAGE_ANALYSIS_PROMPT_RE.test(normalized)
}

// Direct visual-art creation requests without saying the word "imagen",
// e.g. "crea un burro", "dibuja un gato espacial", "hazme un dragón rojo",
// "pinta un atardecer en la playa". Strictly excludes documents, code/apps,
// web/software, audio/video, diagrams/charts, writing/copy, and abstract or
// ambiguous nouns so those stay on their proper pipelines or ask clarification.
const IMPLICIT_IMAGE_DRAW_VERB_RE =
  /^(?:por favor\s+)?(?:dibuja(?:me|r)?|pinta(?:me|r)?|ilustra(?:me|r)?|boceta(?:me|r)?|caricaturiza(?:me|r)?|renderiza(?:me|r)?|draw|paint|sketch|illustrate)\b/i

const IMPLICIT_IMAGE_CREATE_VERB_RE =
  /^(?:por favor\s+)?(?:crea(?:me|r)?|genera(?:me|r)?|haz(?:me)?|dise[nñ]a(?:me|r)?|create|generate|make\s+me)\s+(?:un|una|unos|unas|a|an)\s+[a-z0-9]/i

const IMPLICIT_IMAGE_NON_VISUAL_EXCLUSION_RE = new RegExp(
  '\\b(?:' + [
    // Documents & text deliverables
    'documento', 'archivo', 'word', 'docx?', 'pdf', 'excel', 'xlsx?', 'csv', 'ppt', 'pptx?',
    'powerpoint', 'presentacion(?:es)?', 'diapositiva(?:s)?', 'slides?', 'deck',
    'informe(?:s)?', 'reporte(?:s)?', 'ensayo(?:s)?', 'tesis', 'monografia(?:s)?',
    'resumen(?:es)?', 'carta(?:s)?', 'oficio(?:s)?', 'correo(?:s)?', 'e-?mail(?:s)?',
    'mensaje(?:s)?', 'nota(?:s)?', 'articulo(?:s)?', 'post(?:s)?', 'publicacion(?:es)?',
    'copy', 'guion(?:es)?', 'historia(?:s)?', 'cuento(?:s)?', 'fabula(?:s)?', 'novela(?:s)?',
    'poema(?:s)?', 'poesia', 'contrato(?:s)?', 'acta(?:s)?', 'curriculum', 'cv', 'hoja de vida',
    'lista(?:s)?', 'tabla(?:s)?', 'matriz', 'cuadro(?:s)?', 'esquema(?:s)?', 'indice(?:s)?',
    'bibliografia', 'referencia(?:s)?', 'cita(?:s)?', 'plan(?:es)?', 'roadmap(?:s)?',
    'cronograma(?:s)?', 'horario(?:s)?', 'calendario(?:s)?', 'presupuesto(?:s)?',
    'cotizacion(?:es)?', 'factura(?:s)?', 'recibo(?:s)?', 'propuesta(?:s)?',
    'estrategia(?:s)?', 'campana(?:s)?', 'manual(?:es)?', 'guia(?:s)?', 'tutorial(?:es)?',
    'curso(?:s)?', 'clase(?:s)?', 'examen(?:es)?', 'prueba(?:s)?', 'cuestionario(?:s)?',
    'encuesta(?:s)?', 'rubrica(?:s)?', 'ejercicio(?:s)?', 'problema(?:s)?',
    'pregunta(?:s)?', 'respuesta(?:s)?', 'ejemplo(?:s)?', 'explicacion(?:es)?',
    'comparacion(?:es)?', 'analisis', 'diagnostico(?:s)?', 'evaluacion(?:es)?',
    'auditoria(?:s)?', 'foda', 'dafo', 'canvas', 'pitch', 'discurso(?:s)?',
    'receta(?:s)?', 'menu(?:s)?', 'dieta(?:s)?', 'rutina(?:s)?', 'entrenamiento(?:s)?',
    'nombre(?:s)?', 'titulo(?:s)?', 'slogan(?:s)?', 'eslogan(?:es)?', 'frase(?:s)?',
    'hashtag(?:s)?', 'bio', 'prompt(?:s)?', 'regla(?:s)?', 'politica(?:s)?',
    'texto(?:s)?', 'parrafo(?:s)?', 'dialogo(?:s)?', 'entrevista(?:s)?', 'carta',
    // Code, software, web, games, technical specs
    'app(?:s)?', 'aplicacion(?:es)?', 'web', 'website', 'webpage', 'pagina(?:s)?',
    'sitio(?:s)?', 'landing', 'tienda', 'ecommerce', 'e-commerce', 'juego(?:s)?',
    'videojuego(?:s)?', 'bot(?:s)?', 'chatbot(?:s)?', 'agente(?:s)?', 'api(?:s)?',
    'backend', 'frontend', 'codigo', 'code', 'script(?:s)?', 'programa(?:s)?',
    'software', 'sistema(?:s)?', 'plataforma(?:s)?', 'crm', 'erp', 'cms',
    'dashboard(?:s)?', 'panel(?:es)?', 'calculadora(?:s)?', 'formulario(?:s)?',
    'componente(?:s)?', 'funcion(?:es)?', 'clase(?:s)?', 'metodo(?:s)?', 'modulo(?:s)?',
    'libreria(?:s)?', 'paquete(?:s)?', 'plugin(?:s)?', 'extension(?:es)?',
    'base de datos', 'db', 'sql', 'servidor(?:es)?', 'docker', 'repo(?:sitorio)?',
    'branch', 'rama', 'commit', 'test(?:s)?', 'algoritmo(?:s)?', 'regex',
    'html', 'css', 'javascript', 'typescript', 'python', 'react', 'next\\.?js', 'node',
    'json', 'yaml', 'xml', 'svg', 'mermaid',
    // Audio, video, music, charts, architectural plans
    'video(?:s)?', 'clip(?:s)?', 'reel(?:s)?', 'short(?:s)?', 'animacion(?:es)?',
    'pelicula(?:s)?', 'corto(?:s)?', 'audio(?:s)?', 'voz', 'narracion(?:es)?',
    'podcast(?:s)?', 'cancion(?:es)?', 'musica', 'pista(?:s)?', 'melodia(?:s)?',
    'ritmo(?:s)?', 'letra(?:s)?', 'sonido(?:s)?', 'grafic[ao]s?', 'chart(?:s)?',
    'plot', 'histograma(?:s)?', 'diagrama(?:s)?', 'flujo', 'flowchart', 'organigrama',
    'mapa conceptual', 'mapa mental', 'gantt', 'sankey', 'plano(?:s)?', 'wireframe',
    'prototipo(?:s)?', 'figma', 'ecuacion(?:es)?', 'integral(?:es)?', 'derivada(?:s)?',
    // Abstract / vague / underspecified nouns (must ask or chat, never generate random images)
    'algo', 'cosa(?:s)?', 'uno', 'una cosa', 'esto', 'eso', 'aquello',
    'proyecto(?:s)?', 'negocio(?:s)?', 'empresa(?:s)?', 'emprendimiento(?:s)?',
    'startup(?:s)?', 'marca(?:s)?', 'producto(?:s)?', 'servicio(?:s)?',
    'idea(?:s)?', 'solucion(?:es)?', 'concepto(?:s)?', 'oportunidad(?:es)?',
    'cuenta(?:s)?', 'usuario(?:s)?', 'perfil(?:es)?', 'grupo(?:s)?', 'equipo(?:s)?',
    'carpeta(?:s)?', 'tarea(?:s)?', 'recordatorio(?:s)?', 'evento(?:s)?',
    'reunion(?:es)?', 'objetivo(?:s)?', 'meta(?:s)?', 'kpi(?:s)?', 'metrica(?:s)?',
    'escenario(?:s)?', 'caso(?:s)?', 'simulacion(?:es)?', 'experimento(?:s)?',
    'actividad(?:es)?', 'dinamica(?:s)?', 'taller(?:es)?', 'charla(?:s)?',
    'oferta(?:s)?', 'descuento(?:s)?', 'promocion(?:es)?', 'anuncio(?:s)?',
    'material(?:es)?', 'contenido(?:s)?', 'recurso(?:s)?',
  ].join('|') + ')\\b',
  'i',
)

const IMAGE_FIGURATIVE_FALSE_POSITIVE_RE =
  /\b(?:imagen\s+(?:corporativa|mental|de\s+marca|publica|personal|profesional|institucional)|buena\s+imagen|mala\s+imagen)\b/i

export function isImplicitImageCreationPrompt(prompt: string): boolean {
  const normalized = normalizePrompt(prompt)
  if (!normalized || normalized.length < 7) return false
  if (/[?¿]/.test(normalized)) return false
  if (IMAGE_ANALYSIS_PROMPT_RE.test(normalized) || IMAGE_FIGURATIVE_FALSE_POSITIVE_RE.test(normalized)) return false
  const words = normalized.split(/\s+/).filter(Boolean)
  if (words.length < 2 || words.length > 22) return false
  if (IMPLICIT_IMAGE_NON_VISUAL_EXCLUSION_RE.test(normalized)) return false
  if (IMPLICIT_IMAGE_DRAW_VERB_RE.test(normalized)) return true
  if (IMPLICIT_IMAGE_CREATE_VERB_RE.test(normalized)) {
    // Require at least 3 words ("crea un burro") so bare "crea uno" stays ambiguous.
    return words.length >= 3
  }
  return false
}

const CONTEXT_FOLLOWUP_RE =
  /\b(?:eso|esto|aquello|lo anterior|anterior|mismo|misma|tambien|también|ahora|despues|después|luego|ademas|además|hazlo|hacelo|con eso|usa eso|usalo|úsalo|en base a eso|basado en eso|convierte(?:lo)?|pasalo|pásalo|exportalo|expórtalo)\b/i

const NON_CREATION_MEDIA_ADVICE_RE =
  /\b(?:qu[eé]|cu[aá]l(?:es)?|recomienda(?:s|me)?|sugiere(?:s|me)?|aconseja(?:s|me)?|mejor(?:es)?)\b[^.?!]{0,120}\b(?:videos?|m[uú]sica|canci[oó]n(?:es)?|audios?)\b|\b(?:videos?|m[uú]sica|canci[oó]n(?:es)?|audios?)\b[^.?!]{0,120}\b(?:recomienda(?:s|me)?|sugiere(?:s|me)?|aconseja(?:s|me)?|mejor(?:es)?)\b/i

const getMessageText = (message: any): string => {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part: any) => typeof part?.text === 'string' ? part.text : '')
      .filter(Boolean)
      .join(' ')
  }
  return ''
}

const addIntentNode = (
  nodes: IntentAttributionNode[],
  id: string,
  label: string,
  group: IntentAttributionNode['group'],
  weight: number,
  evidence: string
) => {
  if (!nodes.some((node) => node.id === id)) {
    nodes.push({ id, label, group, weight, evidence })
  }
}

const signalIntentFromText = (text: string): ChatIntent | null => {
  const normalized = normalizePrompt(text)
  if (!normalized) return null
  if (fileConversionTarget(text)) return 'agent_task'
  if (GOAL_COMMAND_RE.test(text)) return 'agent_task'

  const asksForUrlReference = ROUTING_PATTERNS.urlReference.test(normalized)
  const asksForExternalResearch = ROUTING_PATTERNS.externalResearch.test(normalized)
  const asksForRealtimeLookup = ROUTING_PATTERNS.realtimeLookup.test(normalized)
  const asksForDeliverableFile = ROUTING_PATTERNS.deliverableFile.test(normalized)
  const asksForDataWork = ROUTING_PATTERNS.dataWork.test(normalized)
  const asksForCodeWork = ROUTING_PATTERNS.codeWork.test(normalized)
  const asksForImplementationWork = ROUTING_PATTERNS.implementationWork.test(normalized)
  const asksForRepoOperation = ROUTING_PATTERNS.repoOperation.test(normalized)
  const asksForLongRunningAgent = ROUTING_PATTERNS.longRunningAgent.test(normalized)

  if (ROUTING_PATTERNS.gmail.test(normalized)) return 'gmail'
  if (isLiveComputerUsePrompt(text)) return 'agent_task'
  if (ROUTING_PATTERNS.googleServices.test(normalized)) return 'google_services'

  if (
    asksForRepoOperation
    || (asksForUrlReference && asksForImplementationWork && asksForCodeWork)
    || (asksForDeliverableFile && (asksForExternalResearch || asksForDataWork || asksForCodeWork))
    || (asksForLongRunningAgent && (asksForExternalResearch || asksForDeliverableFile || asksForDataWork || asksForCodeWork))
  ) {
    return 'agent_task'
  }

  if ((asksForExternalResearch || asksForRealtimeLookup || asksForUrlReference) && !declinesWebSearch(text)) return 'web_search'
  if (ROUTING_PATTERNS.architecturePlan.test(normalized)) return 'plan'
  if (ROUTING_PATTERNS.artifact.test(normalized)) return 'artifact'
  if (ROUTING_PATTERNS.math.test(normalized)) return 'math'
  if (ROUTING_PATTERNS.viz.test(normalized)) return 'viz'
  if (isSoftwareBuildRequest(normalized)
    || (ROUTING_PATTERNS.webdev.test(normalized) && ROUTING_PATTERNS.webdevBuildAction.test(normalized))) {
    return 'webdev'
  }
  if (ROUTING_PATTERNS.doc.test(normalized) || OUTPUT_FORMAT_REQUEST_RE.test(normalized)) return 'doc'
  if (ROUTING_PATTERNS.video.test(normalized)) return 'video'
  if (ROUTING_PATTERNS.musicGeneration.test(normalized) || ROUTING_PATTERNS.voiceGeneration.test(normalized)) return 'agent_task'
  // "describe esta imagen / ¿qué ves? / transcribe la foto" is image
  // ANALYSIS (vision chat), not generation — don't let the bare image-word
  // pattern hijack it into the image generator.
  if (
    (
      (ROUTING_PATTERNS.image.test(normalized) && !IMAGE_FIGURATIVE_FALSE_POSITIVE_RE.test(normalized))
      || isImplicitImageCreationPrompt(normalized)
    )
    && !IMAGE_ANALYSIS_PROMPT_RE.test(normalized)
  ) return 'image'
  if (ROUTING_PATTERNS.figma.test(normalized)) return 'figma'
  return null
}

const latestUserContextIntent = (conversationHistory: any[] = []): ChatIntent | null => {
  const recent = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .slice(-8)
    .reverse()

  for (const message of recent) {
    const role = String(message?.role || '').toLowerCase()
    if (role && role !== 'user') continue
    const intent = signalIntentFromText(getMessageText(message))
    if (intent && intent !== 'ambiguous') return normalizeRoutingIntent(intent)
  }

  return null
}

/**
 * A small, deterministic analogue of the attribution-graph idea from
 * interpretability work: expose which prompt/history/attachment features
 * caused a routing decision. This is not model-internal tracing; it is an
 * inspectable graph over our own routing signals so follow-up prompts can
 * inherit the user's actual goal instead of being classified from keywords
 * alone.
 */
export function buildIntentAttributionGraph(
  prompt: string,
  conversationHistory: any[] = [],
  files: any[] = []
): IntentAttributionGraph {
  const normalized = normalizePrompt(prompt)
  const nodes: IntentAttributionNode[] = []
  const edges: IntentAttributionEdge[] = []
  const supernodes: Record<string, string[]> = {
    user_goal: [],
    requested_output: [],
    context_source: [],
    execution_route: [],
  }
  const rationale: string[] = []
  const words = normalized.split(/\s+/).filter(Boolean)

  const currentIntent = signalIntentFromText(normalized)
  const historyIntent = latestUserContextIntent(conversationHistory)
  const allFiles = [
    ...(Array.isArray(files) ? files : []),
    ...(Array.isArray(conversationHistory) ? conversationHistory.flatMap(parseFilesFromMessage) : []),
  ]
  const hasDocumentContext = allFiles.some(isDocumentLikeAttachment)
  const hasSpreadsheetContext = allFiles.some(isSpreadsheetLikeAttachment)
  const editsExistingDocument = hasDocumentContext
    && !isReadOnlyDocumentReview(normalized)
    && !OUTPUT_FORMAT_REQUEST_RE.test(normalized)
    && (
      EXISTING_DOCUMENT_EDIT_RE.test(normalized)
      || (DOCUMENT_MUTATION_STRONG_RE.test(normalized) && !WHOLE_DOCUMENT_TRANSFORM_RE.test(normalized))
      || DOCUMENT_ATTACHMENT_REVISION_RE.test(normalized)
      || isDocumentCorrectionEditRequest(normalized)
      || (WHOLE_DOCUMENT_TRANSFORM_RE.test(normalized) && EXISTING_DOCUMENT_REFERENCE_RE.test(normalized))
    )
  const isShortContextualFragment =
    words.length <= 6
    && !!historyIntent
    && !isLightweightConversationalPrompt(normalized)
    && !/[?¿]/.test(normalized)
    && /^(?:en|con|para|sin|mas|más|otra|otro|hazlo|hacelo|pasalo|pásalo|tambien|también|ahora)\b/.test(normalized)
  const isFollowup = CONTEXT_FOLLOWUP_RE.test(normalized) || isShortContextualFragment

  if (currentIntent) {
    addIntentNode(nodes, `current:${currentIntent}`, `current prompt suggests ${currentIntent}`, 'current_prompt', 0.9, prompt)
    supernodes.user_goal.push(`current:${currentIntent}`)
  }
  if (ROUTING_PATTERNS.urlReference.test(normalized)) {
    addIntentNode(nodes, 'current:external-reference', 'external reference URL', 'current_prompt', 0.78, prompt)
    supernodes.context_source.push('current:external-reference')
  }
  if (ROUTING_PATTERNS.implementationWork.test(normalized)) {
    addIntentNode(nodes, 'current:implementation-action', 'implementation or improvement action', 'current_prompt', 0.8, prompt)
    supernodes.user_goal.push('current:implementation-action')
  }
  if (ROUTING_PATTERNS.codeWork.test(normalized)) {
    addIntentNode(nodes, 'current:software-target', 'software/code target', 'current_prompt', 0.78, prompt)
    supernodes.user_goal.push('current:software-target')
  }
  if (historyIntent) {
    addIntentNode(nodes, `history:${historyIntent}`, `recent context suggests ${historyIntent}`, 'conversation_context', 0.72, historyIntent)
    supernodes.context_source.push(`history:${historyIntent}`)
  }
  if (isFollowup) {
    addIntentNode(nodes, 'current:followup', 'context-dependent follow-up', 'current_prompt', 0.82, prompt)
    supernodes.context_source.push('current:followup')
  }
  if (hasDocumentContext) {
    addIntentNode(nodes, 'attachment:document', 'document attachment context', 'attachments', 0.68, 'document-like file')
    supernodes.context_source.push('attachment:document')
  }
  if (editsExistingDocument) {
    addIntentNode(nodes, 'current:document-edit', 'edits a specific part of an existing document', 'current_prompt', 0.88, prompt)
    supernodes.user_goal.push('current:document-edit')
  }
  if (hasSpreadsheetContext) {
    addIntentNode(nodes, 'attachment:spreadsheet', 'spreadsheet attachment context', 'attachments', 0.74, 'spreadsheet-like file')
    supernodes.context_source.push('attachment:spreadsheet')
  }
  if (ROUTING_PATTERNS.deliverableFile.test(normalized) || OUTPUT_FORMAT_REQUEST_RE.test(normalized)) {
    addIntentNode(nodes, 'current:deliverable', 'explicit output format', 'current_prompt', 0.85, prompt)
    supernodes.requested_output.push('current:deliverable')
  }

  let inferredIntent: ChatIntent | null = null
  let confidence = 0

  if (hasDocumentContext && shouldAnswerFromExistingDocument(prompt, conversationHistory)) {
    inferredIntent = 'agent_task'
    confidence = 0.9
    rationale.push('Uploaded-document question requires durable agent execution with private-context retrieval before answering.')
  } else if (isFollowup && currentIntent && historyIntent) {
    if (hasDocumentContext && shouldAnswerFromExistingDocument(prompt, conversationHistory)) {
      inferredIntent = 'agent_task'
      confidence = 0.9
      rationale.push('Follow-up asks about an uploaded document; durable agent must retrieve private context before answering.')
    } else if (currentIntent === 'doc' && ['web_search', 'math', 'viz', 'agent_task'].includes(historyIntent)) {
      inferredIntent = 'agent_task'
      confidence = 0.88
      rationale.push('Follow-up asks for a file while prior context contains research, computation, or visualization work.')
    } else if (currentIntent === 'viz' && ['math', 'web_search', 'agent_task'].includes(historyIntent)) {
      inferredIntent = 'viz'
      confidence = 0.84
      rationale.push('Follow-up asks to visualize the result from prior analytical context.')
    } else {
      inferredIntent = normalizeRoutingIntent(currentIntent)
      confidence = 0.76
      rationale.push('Current prompt has an explicit route and recent context only supplies the object.')
    }
  } else if (isFollowup && historyIntent && !currentIntent) {
    inferredIntent = normalizeRoutingIntent(historyIntent)
    confidence = words.length <= 4 ? 0.65 : 0.72
    rationale.push('Short follow-up inherits the latest concrete user goal from conversation history.')
  } else if (editsExistingDocument) {
    inferredIntent = 'agent_task'
    confidence = 0.9
    rationale.push('Existing document attachment plus edit wording requires the agentic source-preserving document editor.')
  } else if (!currentIntent && hasSpreadsheetContext && ROUTING_PATTERNS.dataWork.test(normalized)) {
    inferredIntent = 'math'
    confidence = 0.7
    rationale.push('Spreadsheet attachment plus data-work wording implies computation/analysis.')
  } else if (!currentIntent && hasDocumentContext && DOCUMENT_UNDERSTANDING_RE.test(normalized) && !OUTPUT_FORMAT_REQUEST_RE.test(normalized)) {
    inferredIntent = 'agent_task'
    confidence = 0.84
    rationale.push('Document attachment plus understanding wording implies agentic document chat with private-context retrieval.')
  } else if (currentIntent) {
    inferredIntent = normalizeRoutingIntent(currentIntent)
    confidence = currentIntent === 'agent_task' ? 0.86 : 0.8
    rationale.push('Current prompt has enough direct attribution support to choose a route before semantic fallback.')
  }

  if (inferredIntent) {
    addIntentNode(nodes, `route:${inferredIntent}`, `route to ${inferredIntent}`, 'routing', confidence, rationale.join(' '))
    supernodes.execution_route.push(`route:${inferredIntent}`)
    for (const node of nodes) {
      if (node.group !== 'routing') {
        edges.push({
          from: node.id,
          to: `route:${inferredIntent}`,
          weight: Math.min(node.weight, confidence),
          reason: 'signal contributes to contextual route',
        })
      }
    }
  }

  return {
    nodes,
    edges,
    supernodes,
    inferredIntent,
    confidence,
    needsClarification: !inferredIntent && isAmbiguousPrompt(prompt) && !historyIntent,
    usedHistory: !!inferredIntent && (isFollowup || !!historyIntent),
    rationale,
  }
}

const LIGHTWEIGHT_CHAT_RE =
  /^(hola|hello|hi|hey|buenas|buenos dias|buenos días|buenas tardes|buenas noches|que tal|qué tal|como estas|cómo estás|gracias|ok|okay|vale|si|sí|no)[\s.!?¿¡]*$/i

// Same bounded predicate as backend/services/media-link-context. The server
// resolves the actual source from user turns; the client must not disable tools
// merely because "Transcribir este enlace" contains only three words.
export function isLinkTranscriptionRequest(prompt: string): boolean {
  const text = String(prompt || '').slice(0, 8000).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  return /\b(?:transcri\w*|transcirb\w*|trascri\w*|trasncri\w*|subtitul\w*)\b/.test(text)
    && /\b(?:enlace|link|url|youtube|youtu)\b|https?:\/\//.test(text)
    && !/\b(?:como\s+(?:(?:puedo|se)\s+)?(?:transcri|trascri|subtitul)|no\s+(?:(?:quiero|lo|la)\s+)?(?:transcri|trascri|subtitul))/.test(text)
}

export function isLightweightConversationalPrompt(prompt: string): boolean {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return true
  if (isLinkTranscriptionRequest(prompt)) return false
  if (LIGHTWEIGHT_CHAT_RE.test(normalized)) return true

  const words = normalized.split(/\s+/).filter(Boolean)
  if (words.length <= 4 && !/[?¿]/.test(normalized)) {
    const hasWorkIntent = [
      ROUTING_PATTERNS.externalResearch,
      ROUTING_PATTERNS.urlReference,
      ROUTING_PATTERNS.realtimeLookup,
      ROUTING_PATTERNS.deliverableFile,
      ROUTING_PATTERNS.dataWork,
      ROUTING_PATTERNS.codeWork,
      ROUTING_PATTERNS.implementationWork,
      ROUTING_PATTERNS.repoOperation,
      ROUTING_PATTERNS.doc,
      ROUTING_PATTERNS.viz,
      ROUTING_PATTERNS.math,
      ROUTING_PATTERNS.artifact,
      ROUTING_PATTERNS.webdev,
      ROUTING_PATTERNS.image,
      ROUTING_PATTERNS.video,
      ROUTING_PATTERNS.musicGeneration,
      ROUTING_PATTERNS.voiceGeneration,
    ].some((pattern) => pattern.test(normalized)) || isImplicitImageCreationPrompt(normalized)
    return !hasWorkIntent
  }

  return false
}

/**
 * Explicit Trabajo mode mirrors the product split used by agent workspaces:
 * greetings stay fast and conversational, while substantive prompts and
 * document/data attachments enter the durable task runtime. Image-only turns
 * remain on the vision path because the queued agent does not receive pixels.
 */
export function shouldRouteWorkModePromptThroughAgentTask(prompt: string, files: any[] = []): boolean {
  const normalizedFiles = Array.isArray(files) ? files.filter(Boolean) : []
  if (normalizedFiles.length > 0) {
    return !isImageOnlyAttachmentTurn(normalizedFiles)
  }

  const normalized = normalizePrompt(prompt)
  if (!normalized) return false
  return !isLightweightConversationalPrompt(normalized)
}

export function shouldRouteTextPromptThroughAgenticRuntime(prompt: string, files: any[] = []): boolean {
  const normalized = normalizePrompt(prompt)
  if (fileConversionTarget(prompt)) return true
  // Editing a SAV/XLSX pair needs the durable agent task to keep both source
  // files together and validate both outputs, including prior chat artifacts.
  if (isSavXlsxPairEditRequest(prompt)) return true
  // Prior generated files are resolved by /api/ai/generate from this chat's
  // validated artifacts. A .xlsx mention here must not start a new doc job.
  if (files.length === 0 && isGeneratedArtifactReadRequest(prompt)) return false
  if (GOAL_COMMAND_RE.test(prompt)) return true
  if (files.length > 0) {
    const fileList = Array.isArray(files) ? files : []
    // Image-only analysis turns ("resolver", "¿qué dice?", "transcribe",
    // "resuelve esta derivada") need VISION, which lives ONLY in the plain
    // /api/ai/generate path (base64 image → vision model, with auto-routing to
    // a vision-capable model when the selected one is text-only). The queued
    // agent-task / react-agent loop has no vision: it never receives the image,
    // so the model spins blind until the 90s stale guard fires ("Sin
    // actualizaciones recientes"). Route pure image-analysis turns to the
    // vision path; keep the agentic loop only when the user explicitly asks to
    // CREATE a deliverable (image/video/diagram/doc/code) from the image.
    // An image-only turn can NEVER be served by the queued agent / react-agent
    // loop — that loop has no vision, so it receives no image and stalls blind
    // until the 90s stale guard. ALWAYS send image-only turns to the plain
    // /api/ai/generate vision path, which reads the image (auto-routing to a
    // vision-capable model when the selected one is text-only) and can analyse,
    // transcribe, solve, or describe-to-create from it.
    const everyFileIsImage = fileList.length > 0 && fileList.every(isImageLikeAttachment)
    if (everyFileIsImage) return false
    // Document EDIT requests ("borra el jurado evaluador", "elimina los anexos",
    // "agrega una conclusión", "cambia el título del informe") must run through
    // /api/agent/task. The backend source-preserving editor can load the actual
    // uploaded Office/PDF bytes, create a same-format artifact, emit a
    // downloadable file card, and run deterministic validation against the
    // generated DOCX/XLSX/PPTX/PDF. A STRONG mutation verb
    // (borra/elimina/agrega/edita/reemplaza…) is an edit of the attached file
    // REGARDLESS of any format mention — "borra el jurado evaluador y dámelo en
    // word" is still an edit, not a fresh generation.
    if (
      DOCUMENT_MUTATION_STRONG_RE.test(normalized)
      || isDocumentCorrectionEditRequest(normalized)
      || (
        !OUTPUT_FORMAT_REQUEST_RE.test(normalized)
        && (EXISTING_DOCUMENT_EDIT_RE.test(normalized) || WHOLE_DOCUMENT_TRANSFORM_RE.test(normalized))
      )
    ) {
      return true
    }
    const hasDocumentForSynthesis = fileList.some((file) =>
      isDocumentLikeAttachment(file) && !isSpreadsheetLikeAttachment(file)
    )
    if (
      hasDocumentForSynthesis
      && DOCUMENT_UNDERSTANDING_RE.test(normalized)
      && !OUTPUT_FORMAT_REQUEST_RE.test(normalized)
    ) {
      // Uploaded-document Q&A must run through the durable agent, not
      // simple chat. The agent is what can retrieve private context,
      // preserve the task id, recover from stream cuts, and finalize with
      // evidence instead of guessing from the model's memory.
      return true
    }
    return true
  }
  // Live computer-use (shop / book / DMV / "abre tu computadora") must run
  // the durable agent-task loop so F7 computer_* tools and the overlay fire.
  if (isLiveComputerUsePrompt(prompt)) return true

  if (isLightweightConversationalPrompt(normalized)) return false

  // Word / PPT / Excel creation must use the durable agent-task (BullMQ)
  // so the job survives leaving the page.
  if (OUTPUT_FORMAT_REQUEST_RE.test(normalized) || ROUTING_PATTERNS.doc.test(normalized)) {
    return true
  }

  // No-file interactive prompts (research, deliverables, code, data work,
  // long questions, etc.) run through the RELIABLE inline /generate agentic
  // loop — which already owns web_search/read_url + artifact tools, a
  // per-step timeout and a plain-stream fallback, and streams its reasoning
  // live. The durable QUEUED agent-task path is reserved for /goal (handled
  // at the top) and uploaded-document tasks (the files branch above): for
  // plain text prompts it could leave the chat stuck on
  // "stream_closed_without_done / 0 pasos" when the worker doesn't relay
  // events. Routing them inline is what makes the chat respond reliably.
  return false
}

export function shouldUseFastTextRoute(prompt: string): boolean {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return true
  if (GOAL_COMMAND_RE.test(prompt)) return false
  if (isLightweightConversationalPrompt(normalized)) return true
  if (
    NON_CREATION_MEDIA_ADVICE_RE.test(normalized)
    && !ROUTING_PATTERNS.video.test(normalized)
    && !ROUTING_PATTERNS.musicGeneration.test(normalized)
    && !ROUTING_PATTERNS.voiceGeneration.test(normalized)
  ) {
    return true
  }

  const hasExplicitWorkIntent = [
    ROUTING_PATTERNS.gmail,
    ROUTING_PATTERNS.googleServices,
    ROUTING_PATTERNS.urlReference,
    ROUTING_PATTERNS.realtimeLookup,
    ROUTING_PATTERNS.externalResearch,
    ROUTING_PATTERNS.deliverableFile,
    ROUTING_PATTERNS.dataWork,
    ROUTING_PATTERNS.codeWork,
    ROUTING_PATTERNS.implementationWork,
    ROUTING_PATTERNS.repoOperation,
    ROUTING_PATTERNS.longRunningAgent,
    ROUTING_PATTERNS.architecturePlan,
    ROUTING_PATTERNS.artifact,
    ROUTING_PATTERNS.math,
    ROUTING_PATTERNS.doc,
    ROUTING_PATTERNS.viz,
    ROUTING_PATTERNS.image,
    ROUTING_PATTERNS.video,
    ROUTING_PATTERNS.musicGeneration,
    ROUTING_PATTERNS.voiceGeneration,
    ROUTING_PATTERNS.webdev,
    ROUTING_PATTERNS.figma,
  ].some((pattern) => pattern.test(normalized)) || isImplicitImageCreationPrompt(normalized)

  if (hasExplicitWorkIntent) return false

  const words = normalized.split(/\s+/).filter(Boolean)
  return words.length <= 60
}

// Lead verbs that signal the user is asking for *something*, but on
// their own (or with only filler tokens) they convey no concrete object,
// scope, or deliverable. These are the prompts where guessing produces
// garbage and asking 1 question is dramatically better than risking it.
const AMBIGUOUS_LEAD_VERB_RE =
  /^(ayud(?:a|ame)|hazme?|haz(?:lo|elo)?|crea(?:me|lo)?|necesito|quiero|dame|prepara(?:me)?|exporta(?:me)?|envia(?:me)?|genera(?:me)?|sigueme|continua)$/

const AMBIGUOUS_DEICTIC_EDIT_RE =
  /^(?:arregl(?:a(?:lo|la)?|elo)|cambi(?:a(?:lo|la)?|elo)|modific(?:a(?:lo|la)?|alo)|edit(?:a(?:lo|la)?|alo)|mejor(?:a(?:lo|la)?|alo)|corrig(?:e(?:lo|la)?|elo)|rehaz(?:lo|la)?|pas(?:a(?:lo|la)?|alo)|mand(?:a(?:lo|la)?|alo))(?:\s+(?:esto|eso|aquello|mejor|bien|ya|ahora|por favor|porfa))?$/

const AMBIGUOUS_VAGUE_CREATE_RE =
  /^(?:por favor\s+)?(?:crea(?:me)?|genera(?:me)?|haz(?:me)?|prepara(?:me)?|arma(?:me)?|necesito|quiero)\s+(?:algo|una?\s+(?:cosa|material|contenido))\b/

const AMBIGUOUS_FILLER_TOKEN_RE =
  /^(con|de|por|para|en|a|al|del|la|el|los|las|un|una|uno|unos|unas|algo|alg[uú]n|alguna|esto|eso|aquello|ese|esa|este|esta|aquel|mi|tu|su|nuestro|favor|porfa|porfis|porfavor|ya|ahora|hoy|ayuda|cosas?|temas?)$/

function looksLikeUnintelligibleText(normalized: string): boolean {
  if (!normalized) return false
  if (/\d\s*[-+*/^%=]\s*\d/.test(normalized)) return false
  // Pure punctuation or symbols (e.g. "...", "???", "---")
  if (!/[a-z0-9]/i.test(normalized)) return true
  const words = normalized.split(/\s+/).filter(Boolean)
  if (words.length > 3) return false
  return words.every((w) => {
    const letters = w.replace(/[^a-z]/g, '')
    if (letters.length < 4) return false
    // Repeated single character ("jjjjj", "aaaaa")
    if (/^(.)\1{3,}$/.test(letters)) return true
    // Keyboard smash with zero core vowels ("qwrtyz", "xkcdz", "sdfgh")
    if (!/[aeiou]/.test(letters) && letters.length >= 5 && !/^(?:rhythm|myths?|crypts?|glyphs?|nymphs?|lynch|synths?|psych|trysts?)$/.test(letters)) return true
    // Classic QWERTY home-row smash ("asdfgh", "zxcvbn", "qwertyui")
    if (/^(?:asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|wert|erty|zxcv|xcvb|cvbn)/.test(letters)) return true
    return false
  })
}

export function isAmbiguousPrompt(prompt: string, options: { hasContext?: boolean } = {}): boolean {
  const normalized = normalizePrompt(prompt)
  if (!normalized) return false
  if (LIGHTWEIGHT_CHAT_RE.test(normalized)) return false
  if (looksLikeUnintelligibleText(normalized)) return true
  if (/[?¿]/.test(normalized)) return false

  const words = normalized.split(/\s+/).filter(Boolean)
  if (words.length === 0) return false

  // Bare deictic edit/action with no prior context ("arréglalo", "cámbialo", "modifícalo")
  if (!options.hasContext && words.length <= 3 && AMBIGUOUS_DEICTIC_EDIT_RE.test(normalized)) return true

  // Vague creation request ("crea algo de marketing", "hazme un material sobre ventas")
  // unless an explicit deliverable format or visual subject was specified.
  if (
    words.length <= 8
    && AMBIGUOUS_VAGUE_CREATE_RE.test(normalized)
    && !ROUTING_PATTERNS.deliverableFile.test(normalized)
    && !ROUTING_PATTERNS.image.test(normalized)
    && !ROUTING_PATTERNS.video.test(normalized)
    && !ROUTING_PATTERNS.webdev.test(normalized)
  ) {
    return true
  }

  // Single bare token that is itself a lead verb — "ayúdame", "hazlo",
  // "necesito" — is the textbook ambiguous case.
  if (words.length === 1 && AMBIGUOUS_LEAD_VERB_RE.test(words[0])) return true

  // Single bare content noun ("tesis", "informe") with no verb / no
  // qualifier — flag only when the noun is in the work-deliverable
  // vocabulary, otherwise it might be conversational.
  if (words.length === 1 && ROUTING_PATTERNS.deliverableFile.test(words[0])) return true

  // Lead-verb opener with only filler tokens behind it.
  if (words.length <= 4 && AMBIGUOUS_LEAD_VERB_RE.test(words[0])) {
    const rest = words.slice(1)
    if (rest.length === 0) return true
    if (rest.every(w => AMBIGUOUS_FILLER_TOKEN_RE.test(w))) return true
  }

  return false
}

/** True when the user explicitly asks the agent to use its computer/browser. */
export function isComputerRequestPrompt(prompt: string): boolean {
  return ROUTING_PATTERNS.computerRequest.test(permittedWebInstruction(prompt))
}

export function classifyIntentFastPath(prompt: string, options: { hasContext?: boolean } = {}): ChatIntent | null {
  const lc = normalizePrompt(prompt)
  if (fileConversionTarget(prompt)) return 'agent_task'

  if (isSavXlsxPairEditRequest(prompt)) return 'agent_task'
  if (isGeneratedArtifactReadRequest(prompt)) return 'agent_task'

  if (GOAL_COMMAND_RE.test(prompt)) return 'agent_task'
  if (isLinkTranscriptionRequest(prompt) && !declinesWebSearch(prompt)) return 'web_search'

  // Ambiguous comes first — under-specified prompts route to the
  // clarifying-question contract rather than being guessed at as 'text'.
  // Greetings ("hola") are filtered inside isAmbiguousPrompt and fall
  // through to the lightweight chat path below.
  if (isAmbiguousPrompt(prompt, options)) return 'ambiguous'

  // Live computer / overlay browser (shop, book, DMV, "abre tu computadora").
  // Must beat lightweight chat, google_services ("agenda") and web_search cop-outs.
  if (isLiveComputerUsePrompt(prompt)) return 'agent_task'

  if (isLightweightConversationalPrompt(lc)) return 'text'

  if (ROUTING_PATTERNS.gmail.test(lc)) return 'gmail'

  if (ROUTING_PATTERNS.googleServices.test(lc)) return 'google_services'

  // "Abre tu computadora y …" — the user is explicitly asking for the
  // agent computer. Route to the agentic runtime (tools + steps) instead
  // of the plain model, which would truthfully answer it has no browser.
  if (isComputerRequestPrompt(prompt)) return 'agent_task'

  // Media generation wins over research keywords: «créame un audio con lo
  // siguiente: Juan vende papas en el mercado» must create audio, not fall
  // into web_search because "mercado" smells like market research.
  if (ROUTING_PATTERNS.musicGeneration.test(lc) || ROUTING_PATTERNS.voiceGeneration.test(lc)) return 'agent_task'

  const asksForExternalResearch = ROUTING_PATTERNS.externalResearch.test(lc)
  const asksForUrlReference = ROUTING_PATTERNS.urlReference.test(lc)
  const asksForRealtimeLookup = ROUTING_PATTERNS.realtimeLookup.test(lc)
  const asksForDeliverableFile = ROUTING_PATTERNS.deliverableFile.test(lc)
  const asksForDataWork = ROUTING_PATTERNS.dataWork.test(lc)
  const asksForCodeWork = ROUTING_PATTERNS.codeWork.test(lc)
  const asksForImplementationWork = ROUTING_PATTERNS.implementationWork.test(lc)
  const asksForRepoOperation = ROUTING_PATTERNS.repoOperation.test(lc)
  const asksForLongRunningAgent = ROUTING_PATTERNS.longRunningAgent.test(lc)

  if (
    asksForRepoOperation
    || (asksForUrlReference && asksForImplementationWork && asksForCodeWork)
    || (asksForDeliverableFile && (asksForExternalResearch || asksForDataWork || asksForCodeWork))
    || (asksForLongRunningAgent && (asksForExternalResearch || asksForDeliverableFile || asksForDataWork || asksForCodeWork))
  ) {
    return 'agent_task'
  }

  if ((asksForExternalResearch || asksForRealtimeLookup || asksForUrlReference) && !declinesWebSearch(prompt)) return 'web_search'
  if (ROUTING_PATTERNS.architecturePlan.test(lc)) return 'plan'
  if (ROUTING_PATTERNS.artifact.test(lc)) return 'artifact'
  if (ROUTING_PATTERNS.math.test(lc)) return 'math'
  if (ROUTING_PATTERNS.viz.test(lc)) return 'viz'
  if (isSoftwareBuildRequest(lc)
    || (ROUTING_PATTERNS.webdev.test(lc) && ROUTING_PATTERNS.webdevBuildAction.test(lc))) {
    return 'webdev'
  }
  if (ROUTING_PATTERNS.doc.test(lc) || OUTPUT_FORMAT_REQUEST_RE.test(lc)) return 'doc'
  if (ROUTING_PATTERNS.video.test(lc)) return 'video'
  // Image ANALYSIS questions ("describe esta imagen") are vision chat, not
  // generation — same gate as signalIntentFromText.
  if (
    (
      (ROUTING_PATTERNS.image.test(lc) && !IMAGE_FIGURATIVE_FALSE_POSITIVE_RE.test(lc))
      || isImplicitImageCreationPrompt(lc)
    )
    && !IMAGE_ANALYSIS_PROMPT_RE.test(lc)
  ) return 'image'
  if (ROUTING_PATTERNS.figma.test(lc)) return 'figma'

  return null
}

// Enhanced AI Service
export class AIService {
  async analyzeIntent(prompt: string): Promise<ChatIntent> {
    return classifyIntentFastPath(prompt) || 'text'
  }

  private async classifyIntentViaSemanticRouter(
    prompt: string,
    conversationHistory: any[] = [],
    signal?: AbortSignal
  ): Promise<ChatIntent | null> {
    if (typeof window === 'undefined') return null
    if (!prompt?.trim()) return 'text'

    const controller = new AbortController()
    const timeout = window.setTimeout(
      () => controller.abort('semantic-router-timeout'),
      SEMANTIC_INTENT_BUDGET_MS,
    )
    const forwardAbort = () => controller.abort(signal?.reason || 'caller-aborted')
    signal?.addEventListener('abort', forwardAbort, { once: true })

    try {
      const response = await authenticatedFetch(
        `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api'}/ai/intent/semantic`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            conversationHistory: Array.isArray(conversationHistory) ? conversationHistory.slice(-8) : [],
          }),
          signal: controller.signal,
        }
      )

      if (!response.ok) return null
      const data = await response.json() as SemanticIntentResponse
      if (
        data?.ok
        && data.intent
        && VALID_CHAT_INTENTS.includes(data.intent)
        && typeof data.confidence === 'number'
        && data.confidence >= 0.55
      ) {
        const requiredExtension = String(data.contract?.required_extension || '').toLowerCase()
        const outputFormat = String(data.semanticProfile?.output_format || data.finalOutput || '').toLowerCase()
        const requiredTools = Array.isArray(data.contract?.required_tools) ? data.contract.required_tools : []
        const pipeline = String(data.contract?.pipeline || '')
        const routed = normalizeRoutingIntent(data.intent)
        // Code / website builds advertise `.html` on the contract. That is a
        // code artifact, not a Document Sandbox Word/PDF. Remapping to `doc`
        // produced Web_de_ventas.docx with "verificaciones técnicas".
        if (
          routed === 'webdev'
          || pipeline === 'CodePipeline'
          || outputFormat === 'web_artifact'
          || isSoftwareBuildRequest(prompt)
        ) {
          return routed === 'doc' ? 'webdev' : routed
        }
        const isDownloadableDocument =
          /\.(docx|xlsx|pptx|pdf|csv|svg)$/.test(requiredExtension)
          || /\b(docx|xlsx|pptx|pdf|csv|svg)_?(file|document)?\b/.test(outputFormat)
          || (requiredTools.includes('create_document') && /\.(docx|xlsx|pptx|pdf|csv|svg)$/.test(requiredExtension))
        if (isDownloadableDocument) return 'doc'
        return routed
      }
      return null
    } catch (error: any) {
      if (signal?.aborted) throw error
      return null
    } finally {
      window.clearTimeout(timeout)
      signal?.removeEventListener('abort', forwardAbort)
    }
  }

  async classifyIntent(
    prompt: string,
    conversationHistory: any[] = [],
    signal?: AbortSignal
  ): Promise<ChatIntent> {

    if (isSavXlsxPairEditRequest(prompt)) return 'agent_task';
    if (isGeneratedArtifactReadRequest(prompt)) return 'agent_task';

    if (isLiveComputerUsePrompt(prompt)) {
      return 'agent_task';
    }

    if (shouldEditExistingDocument(prompt, conversationHistory)) {
      return 'agent_task';
    }

    if (shouldAnswerFromExistingDocument(prompt, conversationHistory)) {
      return 'agent_task';
    }

    const attributionGraph = buildIntentAttributionGraph(prompt, conversationHistory)
    if (attributionGraph.inferredIntent && attributionGraph.confidence >= 0.65) {
      return normalizeRoutingIntent(attributionGraph.inferredIntent);
    }

    const hasPriorContext = Array.isArray(conversationHistory) && conversationHistory.some((m: any) => {
      const role = String(m?.role || '').toUpperCase()
      return role === 'ASSISTANT' && Boolean(String(getMessageText(m) || '').trim() || parseFilesFromMessage(m).length)
    })
    const deterministicIntent = classifyIntentFastPath(prompt, { hasContext: hasPriorContext });
    if (deterministicIntent) return normalizeRoutingIntent(deterministicIntent);

    if (shouldUseFastTextRoute(prompt)) {
      return 'text';
    }

    const semanticIntent = await this.classifyIntentViaSemanticRouter(prompt, conversationHistory, signal);
    if (semanticIntent) {
      if (semanticIntent === 'doc' && shouldAnswerFromExistingDocument(prompt, conversationHistory)) {
        return 'agent_task';
      }
      return normalizeRoutingIntent(semanticIntent);
    }

    // The deterministic classifier already handles explicit tools and files,
    // while the semantic endpoint covers ambiguous language. A second remote
    // LLM classifier here used to add another 1-3 seconds before generation
    // could begin. Fail open to ordinary chat after the bounded semantic pass;
    // the generation endpoint still receives the complete prompt and context.
    return 'text';
  }
}

export const aiService = new AIService()
