import type {
  AgenticDiscipline,
  AgenticEvent,
  AgenticSource,
  AgenticSynthesis,
  AgenticSystematicReview,
  SavedResearch,
  AcademicSearchError,
} from "../agentic-search-service"

type SearchActivityStatus = "running" | "complete" | "error" | "aborted"
type SearchActivityEntryStatus = "running" | "complete" | "warning" | "error"
export type SearchPipelineStage = "preparing" | "collecting" | "ranking" | "validating" | "synthesizing" | "saving" | "complete" | "aborted" | "error"

export type ProviderProgressState = {
  state: "active" | "done" | "error"
  contributed: number
  confirmations: number
  durationMs?: number
  reason?: string
}

export type DoiValidationSummary = {
  candidates?: number
  resolved: number
  notFound: number
  unavailable: number
}

type SearchActivityEntry = {
  id: string
  title: string
  body?: string
  meta?: string
  at: number
  status: SearchActivityEntryStatus
  sources?: AgenticSource[]
}

export type SearchActivityState = {
  archived?: false
  ownerId: string
  chatId: string
  turn: string
  label: string
  percent: number
  stage: SearchPipelineStage
  warning?: string
  report: string
  receipt?: SavedResearch
  messageId: string
  query: string
  queries?: string[]
  discipline?: AgenticDiscipline
  target: number
  batchSize: number
  topK: number
  providers: string[]
  providerProgress: Record<string, ProviderProgressState>
  recentDiscoveries: AgenticSource[]
  corroboratedCount: number
  doiSummary?: DoiValidationSummary
  synthesis?: AgenticSynthesis
  systematicReview?: AgenticSystematicReview
  rerankerWasUsed?: boolean
  startedAt: number
  updatedAt: number
  status: SearchActivityStatus
  totalCollected: number
  dedupedCount?: number
  selectedCount?: number
  selectedSources?: AgenticSource[]
  elapsedMs?: number
  count: number
  entries: SearchActivityEntry[]
}

const SEARCH_ACTIVITY_MAX_ENTRIES = 140
const ACADEMIC_DEFAULT_TOP_K = 10

const SPANISH_SMALL_NUMBERS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  veinte: 20,
}

export function inferAcademicSearchCount(query: string, fallback = ACADEMIC_DEFAULT_TOP_K) {
  const normalized = (query || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()

  const numeric = normalized.match(/\b(?:dame|busca|encuentra|selecciona|incluye|necesito|quiero)?\s*(\d{1,3})\s+(?:articulos?|fuentes|referencias|papers?|estudios|documentos)\b/)
    || normalized.match(/\b(?:articulos?|fuentes|referencias|papers?|estudios|documentos)\s+(\d{1,3})\b/)
  if (numeric) {
    const count = Number(numeric[1])
    if (Number.isFinite(count)) return Math.min(Math.max(count, 1), 100)
  }

  const words = Object.keys(SPANISH_SMALL_NUMBERS).join("|")
  const wordPattern = new RegExp(`\\b(${words})\\s+(?:articulos?|fuentes|referencias|papers?|estudios|documentos)\\b`, "i")
  const wordMatch = normalized.match(wordPattern)
  if (wordMatch) return SPANISH_SMALL_NUMBERS[wordMatch[1]] || ACADEMIC_DEFAULT_TOP_K

  return fallback
}

function targetForAcademicSearch(topK: number) {
  // Focused requests ("búscame 2 artículos") get a rigorous yet fast 12× pool
  // (~24 unique records across top indexes) instead of blocking on 50+, while
  // broad reviews still scale up to 500 records.
  if (topK <= 5) return Math.max(24, topK * 12)
  return Math.min(500, Math.max(50, topK * 15))
}

export function formatActivityDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}

function buildSearchActivityEntry(evt: AgenticEvent, index: number, at: number): SearchActivityEntry | null {
  switch (evt.type) {
    case "start":
      return {
        id: `${evt.type}-${at}-${index}`,
        title: "Preparando búsqueda profesional",
        body: `Consulta: ${evt.query}`,
        meta: `Objetivo ${evt.target} · lotes de ${evt.batchSize} · top ${evt.topK}` +
          (evt.discipline && evt.discipline.id !== "general" ? ` · ${evt.discipline.label}` : "") +
          ` · ${evt.providers.join(", ")}`,
        at,
        status: "running",
      }
    case "batch":
      return {
        id: `${evt.type}-${evt.batchN}-${at}`,
        title: `${evt.provider} · lote ${evt.batchN}`,
        body: `${evt.unique} fuentes nuevas, ${evt.received} recibidas, ${evt.duplicates} duplicadas.`,
        meta: `${evt.totalCollected}/${evt.target} recopiladas`,
        at,
        status: "running",
        sources: evt.sources.slice(0, 3),
      }
    case "batch_error":
      return {
        id: `${evt.type}-${evt.batchN}-${at}`,
        title: `${evt.provider} tuvo un error parcial`,
        body: evt.error,
        meta: `${evt.totalCollected} fuentes conservadas`,
        at,
        status: "warning",
      }
    case "provider_done":
      return {
        id: `${evt.type}-${evt.provider}-${at}`,
        title: `${evt.provider} completado`,
        body: `${evt.contributed} fuentes aportadas.`,
        meta: `${evt.reason}` + (typeof evt.durationMs === "number" ? ` · ${formatActivityDuration(evt.durationMs)}` : ""),
        at,
        status: "complete",
      }
    case "collection_done":
      return {
        id: `${evt.type}-${at}`,
        title: "Recopilación completada",
        body: `${evt.totalCollected} fuentes encontradas, ${evt.deduped} únicas.`,
        meta: `${evt.requestedCalls} llamadas · ${evt.stopReason || "completo"} · ${formatActivityDuration(evt.elapsedMs)}`,
        at,
        status: "complete",
      }
    case "ranking_start":
      return {
        id: `${evt.type}-${at}`,
        title: "Seleccionando fuentes de mayor calidad",
        body: evt.message,
        meta: `${evt.pool} candidatas · top ${evt.topK}`,
        at,
        status: "running",
      }
    case "rerank_error":
      return {
        id: `${evt.type}-${at}`,
        title: "Reranking parcial",
        body: evt.error,
        meta: "Se continúa con orden heurístico.",
        at,
        status: "warning",
      }
    case "validation_start":
      return {
        id: `${evt.type}-${at}`,
        title: "Comprobando identificadores DOI",
        body: evt.message,
        meta: `${evt.candidates} DOI candidatos`,
        at,
        status: "running",
      }
    case "validation_done":
      return {
        id: `${evt.type}-${at}`,
        title: "Comprobación DOI completada",
        body: `${evt.resolved} resueltos, ${evt.notFound} no localizados.`,
        meta: `${evt.unavailable} no disponibles`,
        at,
        status: evt.notFound > 0 ? "warning" : "complete",
      }
    case "validation_error":
      return {
        id: `${evt.type}-${at}`,
        title: "Comprobación DOI parcial",
        body: evt.error,
        meta: "La búsqueda conserva los resultados y evita afirmar resolución.",
        at,
        status: "warning",
      }
    case "systematic_review":
      return {
        id: `${evt.type}-${at}`,
        title: "Cribado sistemático completado",
        body: `${evt.prisma.screening.recordsScreened} registros revisados, ${evt.prisma.screening.recordsExcluded} excluidos y ${evt.prisma.screening.recordsUncertain} en duda.`,
        meta: `${evt.protocol.framework?.toUpperCase() || "Protocolo"} · certeza preliminar ${evt.certainty.level}`,
        at,
        status: "complete",
      }
    case "selected":
      return {
        id: `${evt.type}-${at}`,
        title: `Top ${evt.topK} seleccionado`,
        body: evt.rerankerWasUsed ? "Selección ordenada con puntuaciones de relevancia." : "Selección heurística por relevancia y metadatos.",
        meta: `${evt.sources.length} fuentes listas para síntesis`,
        at,
        status: "complete",
        sources: evt.sources.slice(0, 5),
      }
    case "synthesis":
      return {
        id: `${evt.type}-${at}`,
        title: "Síntesis de evidencia completada",
        body: evt.overview,
        meta: `${evt.themes.length} ejes temáticos · ${evt.keyFindings.length} hallazgos clave`,
        at,
        status: "complete",
      }
    case "summary":
      return {
        id: `${evt.type}-${at}`,
        title: "Guardando el informe",
        body: "El texto ya está disponible.",
        at,
        status: "running",
      }
    case "done":
      return {
        id: `${evt.type}-${at}`,
        title: "Búsqueda lista",
        body: `${evt.stats.selectedCount} fuentes seleccionadas de ${evt.stats.dedupedCount} únicas.`,
        meta: evt.stats.elapsedMs ? formatActivityDuration(evt.stats.elapsedMs) : undefined,
        at,
        status: "complete",
      }
    case "saved":
      return {
        id: `${evt.type}-${at}`,
        title: "Resultado guardado en el chat",
        body: "El informe ya está en el historial.",
        at,
        status: "complete",
      }
    case "persist_error":
      return {
        id: `${evt.type}-${at}`,
        title: "No se pudo guardar el resultado",
        body: evt.error,
        at,
        status: "warning",
      }
    case "aborted":
      return {
        id: `${evt.type}-${at}`,
        title: "Búsqueda detenida",
        body: evt.reason,
        meta: evt.provider ? `${evt.provider}${evt.round ? ` · ronda ${evt.round}` : ""}` : undefined,
        at,
        status: "warning",
      }
    case "error":
      return {
        id: `${evt.type}-${at}`,
        title: "Error en la búsqueda",
        body: evt.message,
        at,
        status: "error",
      }
    default:
      return null
  }
}

export function newAcademicSearch(ownerId: string, chatId: string, turn: string, messageId: string, query: string, catalog = false): SearchActivityState {
  const topK = inferAcademicSearchCount(query, catalog ? 25 : ACADEMIC_DEFAULT_TOP_K)
  const now = Date.now()
  return {
    ownerId, chatId, turn, messageId, query, topK, target: targetForAcademicSearch(topK),
    batchSize: Math.min(20, Math.max(8, topK * 3)), startedAt: now, updatedAt: now,
    providers: [], providerProgress: {}, recentDiscoveries: [], corroboratedCount: 0,
    entries: [], count: 0, totalCollected: 0, report: "", status: "running",
    stage: "preparing", label: "Preparando la búsqueda", percent: 5,
  }
}

/** One immutable snapshot per event. Only a verified save receipt marks a
 * chat-bound search as complete. Terminal states ignore late stream frames. */
export function advanceSearch(current: SearchActivityState, event: AgenticEvent): SearchActivityState {
  if (current.status !== "running") return current
  const at = Date.now()
  const entry = buildSearchActivityEntry(event, current.count, at)
  const next: SearchActivityState = { ...current, updatedAt: at }
  if (entry) {
    next.entries = [...current.entries, { ...entry, id: String(current.count) }].slice(-SEARCH_ACTIVITY_MAX_ENTRIES)
    next.count++
  }
  function phase(label: string, percent: number, stage?: SearchPipelineStage) {
    next.label = label
    next.percent = Math.max(current.percent, Math.min(100, percent))
    if (stage) next.stage = stage
  }
  switch (event.type) {
    case "start": {
      next.providers = event.providers
      next.queries = event.queries
      next.discipline = event.discipline
      next.target = event.target
      next.batchSize = event.batchSize
      next.topK = event.topK
      const progress: Record<string, ProviderProgressState> = {}
      for (const provider of event.providers) {
        progress[provider] = { state: "active", contributed: 0, confirmations: 0 }
      }
      next.providerProgress = progress
      phase("Buscando en índices académicos", 10, "collecting")
      break
    }
    case "batch": {
      next.totalCollected = event.totalCollected
      next.target = event.target
      next.corroboratedCount = current.corroboratedCount + (event.confirmations || 0)
      const prevProvider = current.providerProgress[event.provider] || { state: "active", contributed: 0, confirmations: 0 }
      next.providerProgress = {
        ...current.providerProgress,
        [event.provider]: {
          ...prevProvider,
          state: "active",
          contributed: prevProvider.contributed + event.unique,
          confirmations: prevProvider.confirmations + (event.confirmations || 0),
        },
      }
      if (Array.isArray(event.sources) && event.sources.length > 0) {
        const incoming = event.sources.filter((s) => s?.title)
        const existingKeys = new Set(current.recentDiscoveries.map((s) => s.doi || s.title))
        const merged = [...incoming.filter((s) => !existingKeys.has(s.doi || s.title)), ...current.recentDiscoveries]
        next.recentDiscoveries = merged.slice(0, 6)
      }
      phase("Recopilando fuentes", 10 + Math.round(50 * Math.min(1, event.totalCollected / Math.max(1, event.target))), "collecting")
      break
    }
    case "batch_error": {
      const prevProvider = current.providerProgress[event.provider] || { state: "active", contributed: 0, confirmations: 0 }
      next.providerProgress = {
        ...current.providerProgress,
        [event.provider]: { ...prevProvider, state: prevProvider.contributed > 0 ? "done" : "error" },
      }
      break
    }
    case "provider_done": {
      const prevProvider = current.providerProgress[event.provider] || { state: "done", contributed: 0, confirmations: 0 }
      next.providerProgress = {
        ...current.providerProgress,
        [event.provider]: {
          ...prevProvider,
          state: event.reason === "errors" && event.contributed === 0 ? "error" : "done",
          contributed: Math.max(prevProvider.contributed, event.contributed),
          durationMs: event.durationMs ?? prevProvider.durationMs,
          reason: event.reason,
        },
      }
      break
    }
    case "collection_done": {
      next.totalCollected = event.totalCollected
      next.dedupedCount = event.deduped
      if (event.discipline) next.discipline = event.discipline
      if (event.queries) next.queries = event.queries
      const finalized: Record<string, ProviderProgressState> = { ...current.providerProgress }
      for (const [key, value] of Object.entries(finalized)) {
        if (value.state === "active") finalized[key] = { ...value, state: "done" }
      }
      next.providerProgress = finalized
      phase("Revisando los resultados", 65, "ranking")
      break
    }
    case "ranking_start":
      next.topK = event.topK
      phase("Ordenando las fuentes", 75, "ranking")
      break
    case "validation_start":
      next.doiSummary = { candidates: event.candidates, resolved: 0, notFound: 0, unavailable: 0 }
      phase("Comprobando identificadores DOI", 82, "validating")
      break
    case "validation_done":
      next.doiSummary = {
        candidates: current.doiSummary?.candidates,
        resolved: event.resolved,
        notFound: event.notFound,
        unavailable: event.unavailable,
      }
      phase("Comprobación de DOI terminada", 86, "validating")
      break
    case "validation_error":
      phase("Comprobación de DOI parcial", 86, "validating")
      break
    case "systematic_review":
      next.systematicReview = event
      phase("Revisando criterios de selección", 87, "synthesizing")
      break
    case "selected":
      next.selectedSources = event.sources.slice(0, 100)
      next.selectedCount = next.selectedSources.length
      next.rerankerWasUsed = event.rerankerWasUsed
      phase("Preparando el informe", 90, "synthesizing")
      break
    case "synthesis":
      next.synthesis = event
      phase("Sintetizando evidencia científica", 93, "synthesizing")
      break
    case "summary":
      next.report = event.markdown
      phase("Guardando el informe", 95, "saving")
      break
    case "done":
      next.totalCollected = event.stats.totalCollected
      next.dedupedCount = event.stats.dedupedCount
      next.selectedCount = event.stats.selectedCount
      next.elapsedMs = event.stats.elapsedMs
      if (event.stats.discipline) next.discipline = event.stats.discipline
      if (event.stats.synthesis) next.synthesis = event.stats.synthesis
      if (typeof event.stats.resolvedDoiCount === "number") {
        next.doiSummary = {
          candidates: current.doiSummary?.candidates ?? event.stats.validDoiCount,
          resolved: event.stats.resolvedDoiCount,
          notFound: current.doiSummary?.notFound ?? 0,
          unavailable: current.doiSummary?.unavailable ?? (event.stats.unresolvedDoiCount || 0),
        }
      }
      phase("Confirmando el guardado", 98, "saving")
      break
    case "saved":
      if (!event.dbMessage) return failSearch(current, "save")
      next.receipt = event.dbMessage
      next.status = "complete"
      phase("Investigación completada", 100, "complete")
      break
    case "aborted":
      next.status = "aborted"
      next.stage = "aborted"
      next.label = "Búsqueda detenida"
      break
    case "error":
    case "persist_error":
      next.status = "error"
      next.stage = "error"
      next.label = next.report ? "Informe disponible" : "Búsqueda incompleta"
      break
  }
  return next
}

const problems: Record<AcademicSearchError["code"], string> = {
  cancelled: "Búsqueda detenida.",
  unconfirmed: "No se pudo confirmar el guardado. Revisa el historial antes de repetir esta búsqueda.",
  save: "El informe no se guardó en el historial. Puedes copiarlo o descargarlo desde este chat.",
  invalid: "Usa una consulta de entre 2 y 500 caracteres.",
  rejected: "No se pudo completar la búsqueda. Revisa el chat y vuelve a intentarlo.",
  interrupted: "Se interrumpió la búsqueda. Revisa el historial antes de volver a enviarla.",
  timeout: "La búsqueda tardó demasiado. Revisa el historial antes de volver a enviarla.",
  quota: "Tu plan alcanzó el límite de búsquedas.",
  conflict: "Esta búsqueda ya se inició. Revisa el historial de este chat.",
}

export function failSearch(current: SearchActivityState, code: AcademicSearchError["code"]): SearchActivityState {
  if (current.status !== "running") return current
  const note = problems[code]
  const next = advanceSearch(current, code === "cancelled" ? { type: "aborted", reason: note } :
    code === "save" ? { type: "persist_error", error: note } : { type: "error", message: note })
  next.warning = note + (current.report && code !== "save" && code !== "unconfirmed" ? " No se confirmó el guardado del informe." : "")
  return next
}
