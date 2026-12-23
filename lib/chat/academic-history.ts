import type { Chat, Message } from "@/lib/chat-context-integrated"
import type { AgenticDiscipline, AgenticSource, AgenticSynthesis } from "@/lib/agentic-search-service"
import type { DoiValidationSummary, ProviderProgressState, SearchActivityState, SearchPipelineStage } from "./academic-search"

export type ResearchBadge = Pick<SearchActivityState,
  "messageId" | "label" | "percent" | "warning" | "totalCollected" | "selectedCount" | "status"> & {
  target?: number
  query?: string
  stage?: SearchPipelineStage
  discipline?: AgenticDiscipline
  queries?: string[]
  providers?: string[]
  providerProgress?: Record<string, ProviderProgressState>
  recentDiscoveries?: AgenticSource[]
  corroboratedCount?: number
  doiSummary?: DoiValidationSummary
  synthesis?: AgenticSynthesis
  selectedSources?: AgenticSource[]
  startedAt?: number
  updatedAt?: number
  elapsedMs?: number
  archived?: boolean
}

type ArchivedSearch = ResearchBadge & {
  archived: true
  query: string
  selectedSources: AgenticSource[]
  elapsedMs?: number
}

export type ResearchDetail = SearchActivityState | ArchivedSearch

// An ordinary chat might include thousands of messages with large file and
// citation metadata. Parse only the research pair. Message metadata is
// replaced, never mutated, when the chat is refreshed.
const parsed = new WeakMap<Message, { raw: Message["metadata"]; data: Record<string, unknown> }>()

export function researchMetadata(row: Message): Record<string, unknown> {
  const raw = row.metadata
  if (typeof raw !== "string") return raw ?? {}
  const cached = parsed.get(row)
  if (cached?.raw === raw) return cached.data
  try {
    const data = JSON.parse(raw)
    if (data && typeof data === "object" && !Array.isArray(data)) {
      parsed.set(row, { raw, data })
      return data
    }
  } catch { /* Plain chat rows and legacy metadata have no research controls. */ }
  return {}
}

function validArticle(value: unknown): value is AgenticSource {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  if (typeof row.title !== "string" || !row.title.trim()) return false
  for (const field of ["source", "abstract", "studyType", "peerReviewStatus", "integrityStatus",
    "doi", "url", "pdfUrl", "journal", "venue", "publicationStage", "doiResolutionStatus"]) {
    if (row[field] != null && typeof row[field] !== "string") return false
  }
  return (!row.sources || (Array.isArray(row.sources) && row.sources.every(v => typeof v === "string"))) &&
    (!row.authors || (Array.isArray(row.authors) && row.authors.every(v =>
      typeof v === "string" || (v && typeof v.name === "string"))))
}

/** Only data actually persisted with the answer is available after reload.
 * There is no history of intermediate steps in the chat row. Never re-run
 * a search to reconstruct it or match a question by its text. */
export function archivedResearch(chat: Chat | null, owner: string) {
  const archive = new Map<string, ArchivedSearch>()
  if (!owner || !chat?.id || (chat.userId && chat.userId !== owner)) return archive
  const questions = new Map<string, Message>()
  for (const row of chat.messages || []) {
    if (row.chatId !== chat.id || !row.id?.startsWith("research-") || typeof row.content !== "string" || !row.content.trim()) continue
    if (row.role === "USER" && row.id.startsWith("research-q-")) {
      questions.set(row.id, row)
      continue
    }
    if (row.role !== "ASSISTANT" || !/^research-a-[a-f0-9]{64}$/.test(row.id)) continue
    const { source, idempotencyKey, questionId, selectedSources, stats } = researchMetadata(row)
    if (source !== "agentic-search" || typeof idempotencyKey !== "string" || !idempotencyKey ||
      questionId !== row.id.replace("research-a-", "research-q-")) continue
    const prompt = questions.get(questionId)
    if (!prompt) continue
    const origin = researchMetadata(prompt)
    if (origin.source !== source || origin.idempotencyKey !== idempotencyKey) continue
    if (!Array.isArray(selectedSources) || !selectedSources.length || selectedSources.length > 100 ||
      !selectedSources.every(validArticle) || !stats || typeof stats !== "object") continue
    const { totalCollected, selectedCount, elapsedMs, discipline, synthesis, resolvedDoiCount, validDoiCount, unresolvedDoiCount } = stats as Record<string, unknown>
    if (typeof totalCollected !== "number" || !Number.isSafeInteger(totalCollected) ||
      selectedCount !== selectedSources.length || selectedCount > totalCollected) continue
    const parsedDiscipline = discipline && typeof discipline === "object" && typeof (discipline as Record<string, unknown>).label === "string"
      ? (discipline as AgenticDiscipline)
      : undefined
    const parsedSynthesis = synthesis && typeof synthesis === "object" && typeof (synthesis as Record<string, unknown>).overview === "string"
      ? (synthesis as AgenticSynthesis)
      : undefined
    const parsedDoiSummary = typeof resolvedDoiCount === "number"
      ? {
          candidates: typeof validDoiCount === "number" ? validDoiCount : resolvedDoiCount,
          resolved: resolvedDoiCount,
          notFound: 0,
          unavailable: typeof unresolvedDoiCount === "number" ? unresolvedDoiCount : 0,
        }
      : undefined
    archive.set(row.id, {
      archived: true, messageId: row.academic?.messageId || row.id, query: prompt.content,
      label: "Investigación guardada", percent: 100, status: "complete", stage: "complete",
      totalCollected, selectedCount, selectedSources,
      discipline: parsedDiscipline,
      synthesis: parsedSynthesis,
      doiSummary: parsedDoiSummary,
      elapsedMs: typeof elapsedMs === "number" && Number.isFinite(elapsedMs) && elapsedMs >= 0 ? elapsedMs : undefined,
    })
  }
  return archive
}
