"use client"

import { authenticatedFetch, authSessionSignal } from "./authenticated-fetch"
import { streamSseJson } from "./sse-client"
import { getNormalizedApiBaseUrl } from "./api-base-url"

/**
 * agentic-search-service — client adapter for POST /api/search/agentic.
 *
 * The endpoint is SSE: every batch / status / final-summary event
 * is a `data: {...}\n\n` frame. We expose:
 *
 *   - `runStream` — fire-and-forget callbacks (batch / status / done)
 *     for the chat-interface integration that just wants to keep a
 *     single message bubble in sync.
 *   - `runIterator` — async generator for any caller that wants to
 *     `for await` the events directly (e.g. a dedicated UI panel).
 *
 * Why a stand-alone service (instead of folding into web-search-service):
 * the existing /api/search/web flow is the legacy AI-search path; the
 * agentic flow has a different event vocabulary and lifecycle. Mixing
 * them under one service-level type would force every caller to pay
 * for the union — easier to keep them independent.
 */

const API_ROOT = getNormalizedApiBaseUrl()

export interface AgenticSource {
  source: string
  title: string
  authors?: string[]
  year?: number
  journal?: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
  url?: string
  pdfUrl?: string
  abstract?: string
  citationCount?: number
  openAccess?: boolean
  rerankScore?: number
  retrievalScore?: number
  qualityScore?: number
  evidenceScore?: number
  evidenceLevel?: "high" | "moderate" | "low"
  sources?: string[]
  sourceCount?: number
  doiStatus?: "missing" | "format_valid" | "format_invalid"
  publicationStage?: "preprint" | "published_article" | "conference_paper" | "thesis" | "dataset" | "unknown"
  peerReviewStatus?: "confirmed" | "likely_peer_reviewed" | "not_peer_reviewed" | "unknown"
  studyType?: string
  integrityStatus?: "clear" | "corrected" | "expression_of_concern" | "withdrawn" | "retracted" | "unknown"
  integrityAlerts?: string[]
  doiResolutionStatus?: "resolved" | "not_found" | "timeout" | "unavailable" | "aborted" | "invalid" | "missing"
  doiResolvedUrl?: string
  doiResolutionHttpStatus?: number
  doiCheckedAt?: string
  doiResolutionCacheHit?: boolean
  editorialStatus?: string
  screening?: { decision: "include" | "exclude" | "uncertain"; reasons: string[]; stage: string }
  riskOfBias?: { level: "high" | "some_concerns" | "unknown"; basis: string; recommendedTool: string; requiresFullTextAssessment: boolean }
  sampleSizes?: Array<number | string>
  keyFinding?: string | null
  findingDirection?: "positive" | "negative" | "mixed" | "neutral" | null
  methodology?: string
  limitations?: string
}

export interface AgenticSynthesis {
  overview: string
  stats: {
    count: number
    yearRange: { from: number; to: number } | null
    medianYear: number | null
    byYear: Record<string, number>
    openAccess: number
    openAccessRate: number
    withDoi: number
    totalCitations: number
    studyTypes: Record<string, number>
  }
  themes: Array<{ keyword: string; label: string; count: number; paperIndexes: number[] }>
  consensus: string[]
  contradictions: string[]
  gaps: string[]
  keyFindings: Array<{ paperIndex: number; title: string; year?: number | null; sentence: string; direction?: string }>
  qualityBreakdown: { high: number; moderate: number; low: number }
}

export interface AgenticSystematicReview {
  protocol: {
    active: boolean
    framework?: "pico" | "spider" | null
    fields: Record<string, string>
    missingFields: string[]
    searchExpression: string
    inclusionCriteria: { automatic: string[]; manual: string[] }
    exclusionCriteria: { automatic: string[]; manual: string[] }
    scope: string
    fullTextReviewRequired: boolean
  }
  prisma: {
    scope: string
    identification: { recordsIdentified: number }
    deduplication: { uniqueRecords: number; duplicatesRemoved: number }
    screening: { recordsScreened: number; recordsExcluded: number; recordsUncertain: number; exclusionReasons: Record<string, number> }
    retrieval: { reportsSought: number; fullTextAssessmentPending: number }
    eligibility: { fullTextReportsAssessed: number; fullTextReportsExcluded: number }
    included: { studiesInPreliminarySynthesis: number }
  }
  certainty: { level: string; basis: string; reasons: string[]; requiresFullTextAssessment: boolean }
  screeningDecisions: Array<{ source: string; title: string; doi?: string | null; year?: number | null; screening: AgenticSource["screening"] }>
}

export interface AgenticDiscipline {
  id: string
  label: string
  confidence: "explicit" | "high" | "medium" | "low" | "default"
  score: number
  matchedTerms: string[]
  controlledVocabulary: string[]
  providerPriority: string[]
  explicit: boolean
}

export interface AgenticSearchLimits {
  requestedTarget: number
  batchSize: number
  maxCandidates: number
  maxRounds: number
  queryVariants: number
  providerCount: number
}

export interface AgenticProviderStats {
  contributed: number
  confirmations?: number
  errors: number
  exhausted: boolean
  offset: number
  calls: number
  durationMs: number
  received: number
  filtered: number
  selected: number
  meanSelectedQuality: number | null
}

export type AgenticEvent =
  | { type: "start"; query: string; target: number; batchSize: number; topK: number; providers: string[]; queries?: string[]; filters?: Record<string, unknown>; language?: string; discipline?: AgenticDiscipline; limits?: AgenticSearchLimits; protocol?: AgenticSystematicReview["protocol"]; startedAt: number }
  | { type: "batch"; batchN: number; round: number; provider: string; query?: string; requested: number; received: number; unique: number; duplicates: number; confirmations?: number; filtered?: number; totalCollected: number; target: number; sources: AgenticSource[] }
  | { type: "batch_error"; batchN: number; provider: string; error: string; totalCollected: number }
  | { type: "provider_done"; provider: string; contributed: number; reason: string; calls?: number; received?: number; filtered?: number; errors?: number; durationMs?: number }
  | { type: "collection_done"; totalCollected: number; totalMatches?: number; deduped: number; filtered?: number; integrityFiltered?: number; queries?: string[]; filters?: Record<string, unknown>; discipline?: AgenticDiscipline; stopReason?: string; roundsExecuted?: number; limits?: AgenticSearchLimits; requestedCalls: number; providerStats: Record<string, AgenticProviderStats>; elapsedMs: number }
  | { type: "ranking_start"; message: string; pool: number; candidatePool?: number; topK: number }
  | { type: "rerank_error"; error: string }
  | { type: "validation_start"; message: string; candidates: number }
  | { type: "validation_done"; resolved: number; notFound: number; unavailable: number }
  | { type: "validation_error"; error: string }
  | ({ type: "systematic_review" } & AgenticSystematicReview)
  | { type: "selected"; topK: number; rerankerWasUsed: boolean; sources: AgenticSource[] }
  | ({ type: "synthesis" } & AgenticSynthesis)
  | { type: "summary"; markdown: string }
  | { type: "done"; stats: { totalCollected: number; totalMatches?: number; dedupedCount: number; selectedCount: number; validatedCount?: number; validDoiCount?: number; resolvedDoiCount?: number; unresolvedDoiCount?: number; preprintCount?: number; integrityFilteredCount?: number; systematicReview?: boolean; screeningExcludedCount?: number; screeningUncertainCount?: number; elapsedMs?: number; rerankerWasUsed?: boolean; discipline?: AgenticDiscipline; synthesis?: AgenticSynthesis | null; searchAudit?: { stopReason: string; target: number; targetReached: boolean; roundsExecuted: number; requestedCalls: number; returnedMatches: number; uniqueCandidates: number; filtered: number; integrityFiltered: number; limits: AgenticSearchLimits; discipline: AgenticDiscipline; providers: Record<string, AgenticProviderStats> } } }
  | { type: "saved"; dbMessage: SavedResearch | null }
  | { type: "persist_error"; error: string }
  | { type: "aborted"; reason: string; provider?: string; round?: number }
  | { type: "error"; message: string }

export interface AgenticRunArgs {
  query: string
  chatId?: string
  idempotencyKey?: string
  target?: number          // 10..1000, default 500
  batchSize?: number       // 5..50, default 10
  topK?: number            // 1..100, default 25
  providers?: string[]     // subset of the worldwide scientific provider registry
  language?: string
  discipline?: string
  resolveDois?: boolean
  signal?: AbortSignal
}

export interface SavedResearch {
  id: string
  chatId: string
  role: "ASSISTANT"
  content: string
  timestamp?: string
  metadata?: { source?: string; idempotencyKey?: string; questionId?: string; selectedSources?: AgenticSource[] }
}

export class AcademicSearchError extends Error {
  constructor(readonly code: "interrupted" | "unconfirmed" | "save" | "cancelled" | "conflict" | "rejected" | "quota" | "invalid" | "timeout") {
    super(code)
    this.name = "AcademicSearchError"
  }
}

function matches(args: AgenticRunArgs, receipt: SavedResearch | null, report: string) {
  if (!args.chatId) return !receipt
  if (!receipt?.id || receipt.chatId !== args.chatId || receipt.role !== "ASSISTANT" || receipt.content !== report) return false
  const metadata = receipt.metadata
  return !args.idempotencyKey || (metadata?.idempotencyKey === args.idempotencyKey && !!metadata.questionId)
}

/** Search is not a resumable stream. A transport cut can leave a visible
 * result whose save status is unknown. Never repeat the POST implicitly. */
export async function* runIterator(args: AgenticRunArgs): AsyncGenerator<AgenticEvent> {
  const { signal, ...body } = args
  const request = agenticSearchFetchInit(signal)
  let done = false
  let report = ""
  try {
    request.signal.throwIfAborted()
    const response = await authenticatedFetch(`${API_ROOT}/search/agentic`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...request.headers },
      body: JSON.stringify(body),
      signal: request.signal,
      cache: request.cache,
    })
    if (!response.ok) {
      const status = response.status
      await response.body?.cancel().catch(() => {})
      throw new AcademicSearchError(status === 409 ? "conflict" : status === 402 ? "quota" :
        status === 400 ? "invalid" : "rejected")
    }
    if (!response.body) throw new AcademicSearchError("interrupted")
    for await (const event of streamSseJson<AgenticEvent>(response.body, {
      signal: request.signal, onChunk: request.refresh,
    })) {
      request.signal.throwIfAborted()
      if (event.type === "error") throw new AcademicSearchError("rejected")
      if (event.type === "aborted") throw new AcademicSearchError("cancelled")
      if (event.type === "persist_error") throw new AcademicSearchError("save")
      if (event.type === "saved") {
        if (!done || !matches(args, event.dbMessage, report)) throw new AcademicSearchError("unconfirmed")
        yield event
        return
      }
      if (done) throw new AcademicSearchError("unconfirmed")
      if (event.type === "summary" && typeof event.markdown === "string") report = event.markdown
      if (event.type === "done") {
        if (!report.trim() || !event.stats) throw new AcademicSearchError("interrupted")
        done = true
      }
      yield event
      if (done && !args.chatId) return
    }
    throw new AcademicSearchError(done ? "unconfirmed" : "interrupted")
  } catch (error) {
    if (request.signal.aborted) throw new AcademicSearchError(request.timedOut() ? "timeout" : "cancelled")
    if (error instanceof AcademicSearchError) throw error
    throw new AcademicSearchError(done ? "unconfirmed" : "interrupted")
  } finally {
    request.cancel()
  }
}

/**
 * Callback wrapper. The chat-interface uses this — single
 * mutate-the-message-bubble callback so the UI doesn't need to
 * understand every event type.
 */
export async function runStream(
  args: AgenticRunArgs,
  callbacks: {
    onEvent?: (evt: AgenticEvent) => void
    onProgressText?: (text: string) => void   // appendable progress lines
    onSummary?: (markdown: string) => void    // final markdown report
    onSelected?: (sources: AgenticSource[]) => void
    onDone?: (stats: { totalCollected: number; dedupedCount: number; selectedCount: number; elapsedMs?: number }) => void
    onError?: (err: Error) => void
  } = {},
): Promise<void> {
  try {
    let finished: Extract<AgenticEvent, { type: "done" }>["stats"] | undefined
    for await (const evt of runIterator(args)) {
      callbacks.onEvent?.(evt)
      switch (evt.type) {
        case "start":
          callbacks.onProgressText?.(
            `🤖 **Iniciando búsqueda agéntica:** "${evt.query}"\n` +
            `   Objetivo: ${evt.target} fuentes · Lote: ${evt.batchSize} · Top final: ${evt.topK}\n` +
            (evt.discipline && evt.discipline.id !== "general" ? `   Área: ${evt.discipline.label} · vocabulario controlado: ${evt.discipline.controlledVocabulary.length}\n` : "") +
            `   Proveedores: ${evt.providers.join(", ")}\n\n`
          )
          break
        case "batch":
          callbacks.onProgressText?.(
            `🟡 \`[${String(evt.batchN).padStart(2, "0")}]\` **${evt.provider}** → +${evt.unique} nuevas` +
            (evt.duplicates > 0 ? ` (·${evt.duplicates} dup)` : "") +
            ` · ${evt.totalCollected}/${evt.target}\n`
          )
          break
        case "batch_error":
          callbacks.onProgressText?.(`⚠️ \`[${evt.batchN}]\` ${evt.provider} falló: ${evt.error}\n`)
          break
        case "provider_done":
          callbacks.onProgressText?.(`✓ **${evt.provider}** agotado (${evt.contributed} contribuidas, ${evt.reason})\n`)
          break
        case "collection_done":
          callbacks.onProgressText?.(
            `\n✅ **Recopilación completa:** ${evt.totalCollected} fuentes ` +
            `(${evt.deduped} únicas) en ${(evt.elapsedMs / 1000).toFixed(1)}s\n\n`
          )
          break
        case "ranking_start":
          callbacks.onProgressText?.(`🧠 ${evt.message}\n\n`)
          break
        case "rerank_error":
          callbacks.onProgressText?.(`⚠️ Reranking parcial: ${evt.error} (se usa orden heurístico)\n`)
          break
        case "validation_start":
          callbacks.onProgressText?.(`🔎 ${evt.message}\n`)
          break
        case "validation_done":
          callbacks.onProgressText?.(`✓ DOI comprobados: ${evt.resolved} resueltos, ${evt.notFound} no localizados, ${evt.unavailable} no disponibles.\n\n`)
          break
        case "validation_error":
          callbacks.onProgressText?.(`⚠️ La comprobación DOI no pudo completarse: ${evt.error}\n`)
          break
        case "systematic_review":
          callbacks.onProgressText?.(
            `📋 **Cribado sistemático:** ${evt.prisma.screening.recordsScreened} registros · ` +
            `${evt.prisma.screening.recordsExcluded} excluidos · ${evt.prisma.screening.recordsUncertain} en duda.\n\n`
          )
          break
        case "selected":
          callbacks.onSelected?.(evt.sources)
          callbacks.onProgressText?.(`✨ **Top ${evt.topK} seleccionado**${evt.rerankerWasUsed ? " con reranker LLM" : " (heurístico)"}.\n\n---\n\n`)
          break
        case "synthesis":
          if (evt.overview) callbacks.onProgressText?.(`📊 **Síntesis de evidencia:** ${evt.overview}\n\n`)
          break
        case "summary":
          callbacks.onSummary?.(evt.markdown)
          break
        case "done":
          finished = evt.stats
          break
        default:
          break
      }
    }
    if (finished) callbacks.onDone?.(finished)
  } catch (err: any) {
    callbacks.onError?.(err instanceof Error ? err : new Error(String(err?.message || err)))
  }
}

export const agenticSearchService = { runStream, runIterator }


// Keep the deadline and both cancellation sources attached through body
// consumption. Heartbeats reset inactivity, never the overall time budget.
export const AGENTIC_SEARCH_TIMEOUT_MS = 90_000
export function agenticSearchFetchInit(signal?: AbortSignal, timeoutMs = AGENTIC_SEARCH_TIMEOUT_MS) {
  const ctrl = new AbortController()
  const owner = authSessionSignal()
  const stop = () => ctrl.abort()
  const expire = () => { if (!ctrl.signal.aborted) { timeout = true; stop() } }
  let timeout = false
  let idle: ReturnType<typeof setTimeout>
  const limit = setTimeout(expire, 6 * 60_000)
  const refresh = () => {
    clearTimeout(idle)
    if (!ctrl.signal.aborted) idle = setTimeout(expire, Math.max(1_000, timeoutMs))
  }
  if (signal?.aborted || owner.aborted) stop()
  else {
    signal?.addEventListener("abort", stop, { once: true })
    owner.addEventListener("abort", stop, { once: true })
    refresh()
  }
  return {
    signal: ctrl.signal, cache: "no-store" as const, headers: { "Cache-Control": "no-store" },
    refresh, timedOut: () => timeout,
    cancel() {
      clearTimeout(limit)
      clearTimeout(idle)
      signal?.removeEventListener("abort", stop)
      owner.removeEventListener("abort", stop)
      stop()
    },
  }
}

export const runIteratorWithTimeout = runIterator
