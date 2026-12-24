/**
 * Compact work-state for a conversation row.
 *
 * working     — the agent is still doing the job
 * done        — that job just finished
 * needs_reply — a decision panel is waiting for the human (HITL)
 * error       — the job failed
 * idle        — nothing in flight
 *
 * `needs_reply` is only for a structured pause (permission, approval, or
 * clarifying questions). A greeting like "¿en qué te ayudo hoy?" is not HITL.
 */

import { agentOutcome } from "./chat/agent-outcome"
import { publicLink } from "./chat/browser-reader"
import { projectReviewDescriptor, type ProjectReview } from "./codex/project-review"

export type ChatWorkStatus = "idle" | "working" | "done" | "needs_reply" | "error"

export type ChatDecisionKind = "permission" | "approval" | "clarification"

export type ChatDecisionOption = {
  id: string
  label: string
  description?: string
  recommended?: boolean
  replyText?: string
}

export type ChatDecisionQuestion = {
  id: string
  text: string
  options: ChatDecisionOption[]
}

export type BrowserPoint = { x: number; y: number; width: number; height: number; tabId: string }

export type ChatDecisionRequest = {
  kind: ChatDecisionKind
  questions: ChatDecisionQuestion[]
  allowCustomReply: boolean
  allowSkip: boolean
  permissionId?: string
  permissionTarget?: string
  projectReview?: ProjectReview
  memoryPreview?: string
  browserPreview?: string
  browserPoint?: BrowserPoint
  browserInput?: boolean
  runId?: string
}

export type ChatAssistantRef = {
  id?: unknown
  chatId?: unknown
  content?: unknown
  metadata?: unknown
  agentPermission?: unknown
  agentMetadata?: unknown
  agentRun?: { status?: string; id?: string } | null
}

const WORKING_TASK_STATUSES = new Set([
  "queued",
  "running",
  "planning",
  "executing",
  "verifying",
  "shipping",
  "in_progress",
  "streaming",
])

const WAITING_TASK_STATUSES = new Set([
  "waiting_approval",
  "paused",
  "blocked",
  "needs_input",
  "awaiting_user",
  "waiting",
  "pending_approval",
  "approval",
])

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value !== "string") return null
  const raw = value.trim()
  if (!raw.startsWith("{") || !raw.endsWith("}")) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    /* not JSON */
  }
  return null
}

function asText(value: unknown): string {
  if (typeof value === "string") return value.trim()
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return ""
}

// Only project an explicit destination from the server's redacted preview.
// Never expose command bodies, query strings, arbitrary JSON or signed URLs.
function permissionTarget(args: unknown): string | undefined {
  const values = asRecord(args)
  if (!values) return
  if (typeof values.url === "string") {
    const url = publicLink(values.url)
    return url ? new URL(url).hostname : undefined
  }
  const path = values.path ?? values.filePath ?? values.filename
  if (typeof path !== "string" || !path.trim() || path.length > 200 ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069?#@:]/u.test(path) ||
      /(?:token|secret|password|api[-_]?key|bearer|sk-|AKIA|\.env\b)/i.test(path)) return
  return path.trim()
}

function memoryReview(name: string, args: unknown) {
  const action = name === "memory_write" ? "guardar este recuerdo"
    : name === "memory_forget" ? "olvidar este recuerdo"
    : name === "workspace_memory" ? "recordar esto en el proyecto" : null
  if (!action) return undefined
  const text = asRecord(args)?.text
  // Approve only an intact plain-text preview. Never display arbitrary
  // model fields, render Markdown, or offer a blind approval after truncation.
  if (typeof text !== "string" || !text.trim() || text.length > 400 ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text)) {
    return { action, text: null }
  }
  return { action, text }
}

type BrowserReview = {
  question: string
  description: string
  site: string
  point?: BrowserPoint
  text?: string
}

// The server binds the one-time decision to the observed renderer. A legacy
// unbound action or truncated payload can be declined, never blindly approved.
function browserReview(name: string, args: unknown): BrowserReview | null | undefined {
  if (!["computer_click", "computer_type", "computer_keypress"].includes(name)) return
  const fields = asRecord(args)
  if (!fields || typeof fields.site !== "string") return null
  const site = fields.site
  const url = publicLink(site)
  if (!url || new URL(url).origin !== site) return null
  if (name === "computer_type") {
    const { text } = fields
    if (typeof text !== "string" || !text.trim() || text.length > 2000 ||
        /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(text)) return null
    return { question: "¿Permites escribir este texto en el campo seleccionado?", site, text,
      description: "Solo en este campo. Si cambias de página o de campo, la acción se cancela." }
  }
  if (name === "computer_keypress") {
    const { keys } = fields
    if (!Array.isArray(keys) || keys.length < 1 || keys.length > 5 ||
        keys.some(key => typeof key !== "string" || !/^(?: |[A-Za-z0-9]{1,25}|[^\p{C}\s])$/u.test(key))) return null
    const shortcut = keys.map(key => key === " " ? "Espacio" : key).join(" + ")
    return { question: "¿Permites pulsar " + shortcut + " en esta página?", site,
      description: keys.includes("Enter") ? "Esta tecla puede enviar el formulario." : "Solo se permite esta pulsación." }
  }
  const { x, y, width, height, tabId, button } = fields
  const integer = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n)
  if (!integer(x) || !integer(y) || !integer(width) || !integer(height) || x < 0 || x >= width ||
      y < 0 || y >= height || width > 16384 || height > 16384 ||
      typeof tabId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(tabId)) return null
  const label = button === "left" ? "clic" : button === "right" ? "clic derecho" : button === "middle" ? "clic central" : null
  if (!label) return null
  return { question: "¿Permites hacer " + label + " en el punto (" + x + ", " + y + ")?", site,
    description: "Comprueba el destino en la pestaña activa antes de aceptar.", point: { x, y, width, height, tabId } }
}

function projectQuestion(review: ProjectReview) {
  if ("path" in review) return review.revision === null ? "¿Quieres crear este archivo?" : "¿Quieres guardar estos cambios?"
  switch (review.action) {
    case "project_exec": return "¿Permites ejecutar este comando en el proyecto?"
    case "project_preview_start": return "¿Quieres iniciar la vista previa del proyecto?"
    case "project_preview_stop": return "¿Quieres detener la vista previa del proyecto?"
    case "project_open_pull_request": return "¿Quieres publicar los cambios y abrir un pull request?"
  }
}

function readPermission(value: unknown, chatId?: unknown) {
  const record = asRecord(value)
  if (!record) return null
  // Tool-call ids identify steps. Only the separately issued permission id
  // can authorize a decision.
  const permissionId = asText(record.permissionId)
  if (!permissionId) return null
  const name = asText(record.name) || "herramienta"
  const humanDescription = asText(record.humanDescription) || undefined
  const browser = browserReview(name, record.args)
  const project = projectReviewDescriptor(permissionId, name, asRecord(record.args), chatId)
  return { permissionId, name, humanDescription, browser, project, review: memoryReview(name, record.args),
    target: project !== undefined ? undefined : browser === undefined ? permissionTarget(record.args) : browser?.site,
    allowChatScope: record.allowChatScope === true && (name === "web_fetch" || name === "web_search") }
}

function normalizeOption(raw: unknown, index: number, recommendedIndex: number): ChatDecisionOption | null {
  if (typeof raw === "string") {
    const label = raw.trim()
    if (!label) return null
    return {
      id: `opt-${index}`,
      label,
      recommended: index === recommendedIndex,
      replyText: label,
    }
  }
  const record = asRecord(raw)
  if (!record) return null
  const label = asText(record.label || record.text || record.value || record.answer)
  if (!label) return null
  const recommended = record.recommended === true || index === recommendedIndex
  return {
    id: asText(record.id) || `opt-${index}`,
    label,
    description: asText(record.description) || undefined,
    recommended,
    replyText: asText(record.replyText) || label,
  }
}

function defaultContinueOptions(): ChatDecisionOption[] {
  return [{
    id: "continue",
    label: "Continuar con el criterio del agente",
    description: "El agente toma la mejor decisión y sigue trabajando.",
    recommended: true,
    replyText: "Continúa con tu mejor criterio y toma la decisión por mí.",
  }]
}

function optionsFromList(raw: unknown): ChatDecisionOption[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const recommendedIndex = raw.findIndex((item) => asRecord(item)?.recommended === true)
  const fallbackIndex = recommendedIndex >= 0 ? recommendedIndex : 0
  const options = raw
    .map((item, index) => normalizeOption(item, index, fallbackIndex))
    .filter((item): item is ChatDecisionOption => Boolean(item))
  if (options.length && !options.some((option) => option.recommended)) options[0].recommended = true
  return options
}

function collectQuestionCards(payload: Record<string, unknown>): ChatDecisionQuestion[] {
  const sharedOptions = collectOptionsFromPayload(payload)
  const raw = payload.clarifying_questions || payload.questions || payload.prompts
  if (!Array.isArray(raw) || raw.length === 0) {
    const heading = asText(payload.text || payload.question)
    if (!heading && !sharedOptions.length) return []
    return [{
      id: "q0",
      text: heading || "¿Cómo quieres que continúe?",
      options: sharedOptions.length ? sharedOptions : defaultContinueOptions(),
    }]
  }
  const cards: ChatDecisionQuestion[] = []
  raw.forEach((item, index) => {
    if (typeof item === "string") {
      const text = item.trim()
      if (!text) return
      cards.push({
        id: `q${index}`,
        text,
        options: sharedOptions.length ? sharedOptions : defaultContinueOptions(),
      })
      return
    }
    const record = asRecord(item)
    if (!record) return
    const text = asText(record.question || record.text || record.prompt || record.title)
    const options = optionsFromList(record.options)
    if (!text) return
    cards.push({
      id: asText(record.id) || `q${index}`,
      text,
      options: options.length ? options : (sharedOptions.length ? sharedOptions : defaultContinueOptions()),
    })
  })
  return cards
}

function collectOptionsFromPayload(payload: Record<string, unknown>): ChatDecisionOption[] {
  const buckets = [payload.options, payload.answers, payload.choices, payload.suggested_answers]
  for (const bucket of buckets) {
    if (!Array.isArray(bucket) || bucket.length === 0) continue
    const recommendedIndex = bucket.findIndex((item) => asRecord(item)?.recommended === true)
    const fallbackIndex = recommendedIndex >= 0 ? recommendedIndex : 0
    const options = bucket
      .map((item, index) => normalizeOption(item, index, fallbackIndex))
      .filter((item): item is ChatDecisionOption => Boolean(item))
    if (options.length) {
      if (!options.some((option) => option.recommended)) options[0].recommended = true
      return options
    }
  }
  if (Array.isArray(payload.questions)) {
    for (const question of payload.questions) {
      const record = asRecord(question)
      if (!record || !Array.isArray(record.options) || record.options.length === 0) continue
      const recommendedIndex = record.options.findIndex((item) => asRecord(item)?.recommended === true)
      const fallbackIndex = recommendedIndex >= 0 ? recommendedIndex : 0
      const options = record.options
        .map((item, index) => normalizeOption(item, index, fallbackIndex))
        .filter((item): item is ChatDecisionOption => Boolean(item))
      if (options.length) {
        if (!options.some((option) => option.recommended)) options[0].recommended = true
        return options
      }
    }
  }
  return []
}

function clarificationPayload(assistant: ChatAssistantRef | null | undefined): Record<string, unknown> | null {
  if (!assistant) return null
  const fromContent = asRecord(assistant.content)
  const fromMetadata = asRecord(assistant.metadata)
  const nestedContent = fromContent
    ? asRecord(fromContent.content) || asRecord(fromContent.message)
    : null
  const candidates = [fromContent, nestedContent, fromMetadata].filter(Boolean) as Record<string, unknown>[]
  for (const candidate of candidates) {
    if (
      Array.isArray(candidate.clarifying_questions)
      || Array.isArray(candidate.questions)
      || candidate.needs_clarification === true
      || candidate.ask_user === true
      || candidate.kind === "clarification"
      || candidate.stage === "needs_clarification"
    ) {
      return candidate
    }
  }
  return null
}

export function recommendedOption(question: ChatDecisionQuestion | undefined): ChatDecisionOption | null {
  if (!question || question.options.length === 0) return null
  return question.options.find((option) => option.recommended) || question.options[0]
}

export function formatDecisionAnswers(
  questions: ChatDecisionQuestion[],
  answers: Record<string, ChatDecisionOption | { label: string; replyText?: string }>,
): string {
  const lines: string[] = []
  for (const question of questions) {
    const answer = answers[question.id]
    if (!answer) continue
    const reply = asText((answer as ChatDecisionOption).replyText) || asText(answer.label)
    if (!reply) continue
    if (questions.length === 1) return reply
    lines.push(`${question.text}\n${reply}`)
  }
  return lines.join("\n\n")
}

export function extractChatDecisionRequest(assistant: ChatAssistantRef | null | undefined, chatId?: string): ChatDecisionRequest | null {
  if (!assistant) return null

  const permission = readPermission(assistant.agentPermission, chatId ?? assistant.chatId)
  if (permission) {
    const review = permission.review
    const browser = permission.browser
    const project = permission.project
    const incomplete = review?.text === null || browser === null || project === null
    return {
      kind: "permission",
      allowCustomReply: false,
      allowSkip: false,
      permissionId: permission.permissionId,
      ...(project ? { projectReview: project } : {}),
      ...(permission.target && !review ? { permissionTarget: permission.target } : {}),
      ...(review?.text ? { memoryPreview: review.text } : {}),
      ...(browser !== undefined ? { browserInput: true } : {}),
      ...(browser?.text ? { browserPreview: browser.text } : {}),
      ...(browser?.point ? { browserPoint: browser.point } : {}),
      questions: [{
        id: "permission",
        text: project === null ? "No se pudo verificar el proyecto. Deniega la acción y vuelve a intentarlo."
          : project ? projectQuestion(project)
          : browser === null ? "Faltan datos para verificar la acción. Deniega y revisa la página."
          : browser ? browser.question
          : incomplete ? "Falta el texto completo. Deniega y vuelve a intentarlo."
          : review ? `¿Quieres ${review.action}?` : `El agente quiere usar ${permission.name}. ¿Lo permites?`,
        options: [
          ...(incomplete ? [] : [{
            id: "allow",
            label: "Permitir ahora",
            description: project ? "Solo para esta acción en el proyecto." : browser ? browser.description : review ? "Solo se aplica al texto mostrado." : permission.humanDescription || "El agente ejecuta esta acción y sigue trabajando.",
            replyText: "Permitir",
          }]),
          ...(permission.allowChatScope ? [{
            id: "always_allow_in_chat",
            label: "Permitir siempre en este chat",
            description: "Permitir otras consultas de este tipo durante la sesión. Una acción de riesgo requiere otra confirmación.",
            replyText: "Permitir siempre en este chat",
          }] : []),
          {
            id: "deny",
            label: "Denegar",
            description: project !== undefined ? "Detiene el trabajo y conserva los cambios anteriores." : "El agente no ejecuta esta acción y busca otra vía.",
            replyText: "Denegar",
          },
        ],
      }],
    }
  }

  const runStatus = String(assistant.agentRun?.status || "").toLowerCase()
  if (WAITING_TASK_STATUSES.has(runStatus)) {
    const runId = asText(assistant.agentRun?.id)
    if (!runId) return null
    return {
      kind: "approval",
      allowCustomReply: false,
      allowSkip: false,
      runId,
      questions: [{
        id: "approval",
        text: "El agente no puede continuar hasta que apruebes el siguiente paso. ¿Cómo sigo?",
        options: [
          {
            id: "approve",
            label: "Aprobar y continuar",
            description: "El agente sigue con el plan propuesto.",
            replyText: "Aprobado, continúa.",
          },
          {
            id: "reject",
            label: "Rechazar",
            description: "Detén este paso. El agente no continúa por esta vía.",
            replyText: "Rechazado. No continúes.",
          },
        ],
      }],
    }
  }

  const payload = clarificationPayload(assistant)
  if (!payload) return null
  const questions = collectQuestionCards(payload)
  if (!questions.length) return null
  return {
    kind: "clarification",
    questions,
    allowCustomReply: true,
    allowSkip: true,
  }
}

export function lastMessageRole(messages: unknown): string {
  if (!Array.isArray(messages) || messages.length === 0) return ""
  const last = messages[messages.length - 1] as { role?: unknown }
  return String(last?.role || "").toLowerCase()
}

export function lastAssistantMessage(messages: unknown): ChatAssistantRef | null {
  if (!Array.isArray(messages) || messages.length === 0) return null
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as { role?: unknown }
    const role = String(message?.role || "").toLowerCase()
    if (role === "assistant" || role === "ai") {
      return messages[i] as ChatAssistantRef
    }
  }
  return null
}

export function extractChatDecisionRequestFromMessages(messages: unknown, chatId?: string): ChatDecisionRequest | null {
  const assistant = lastAssistantMessage(messages)
  const request = extractChatDecisionRequest(assistant, chatId)
  if (!request) return null
  const role = lastMessageRole(messages)
  if ((role === "user" || role === "human") && request.kind === "clarification") return null
  return request
}

export function resolveChatWorkStatus(input: {
  streamStatus?: string | null
  streamContent?: string | null
  activeTaskStatus?: string | null
  lastMessageRole?: string | null
  lastAssistant?: ChatAssistantRef | null
}): ChatWorkStatus {
  const stream = String(input.streamStatus || "").toLowerCase()
  const task = String(input.activeTaskStatus || "").toLowerCase()
  const last = input.lastAssistant
  const runStatus = String(last?.agentRun?.status || "").toLowerCase()
  const waitingHitl =
    Boolean(readPermission(last?.agentPermission))
    || WAITING_TASK_STATUSES.has(runStatus)
    || WAITING_TASK_STATUSES.has(task)
  const decision = extractChatDecisionRequest(last)
  const lastRole = String(input.lastMessageRole || "").toLowerCase()
  const userAlreadyReplied = lastRole === "user" || lastRole === "human"

  if (stream === "streaming" && !waitingHitl && !decision) return "working"
  if (WORKING_TASK_STATUSES.has(task) && !waitingHitl) return "working"
  if (waitingHitl) return "needs_reply"
  if (decision && !userAlreadyReplied) return "needs_reply"
  if (stream === "error") return "error"
  // The network closing successfully does not imply that the task succeeded.
  if (!userAlreadyReplied) {
    const meta = asRecord(last?.agentMetadata)
    const outcome = runStatus || (meta?.version === 1 && Array.isArray(meta.steps) ? agentOutcome(meta) : "")
    if (outcome === "failed" || task === "failed") return "error"
    if (outcome === "cancelled" || outcome === "interrupted" || task === "cancelled") return "idle"
  }
  if (stream === "done") return "done"
  return "idle"
}
