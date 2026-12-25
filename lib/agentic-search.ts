/**
 * What an academic search tells while it runs, as steps of the task of its chat
 * (backend/src/services/searchBrain/chat-task.js), and the sources it leaves.
 */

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

/** The sources of a step carry only what its line shows; all of them come with the report. */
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
  | { type: "summary" }
  // The task ends with its own state (agent-task-service).
  | { type: "aborted" | "error" }
