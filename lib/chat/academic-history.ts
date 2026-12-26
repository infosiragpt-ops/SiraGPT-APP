import type { Chat, Message } from "@/lib/chat-context-integrated"
import type { AgenticDiscipline, AgenticSource, AgenticSynthesis } from "@/lib/agentic-search"
import { newAcademicSearch, type DoiValidationSummary, type ProviderProgressState, type SearchActivityState, type SearchPipelineStage } from "./academic-search"
import { stateInProgress } from "./cloud-task"

export type ResearchBadge = Pick<SearchActivityState,
  "messageId" | "label" | "percent" | "totalCollected" | "selectedCount" | "status"> & {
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

// The chat changes with every piece of a streamed answer, and its rows can hold
// large file and citation metadata: each one is parsed once. Message metadata
// is replaced, never mutated, when the chat is refreshed.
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

/** What was saved with a report: null when it is incomplete, or is not one. */
function savedSearch({ selectedSources, stats }: Record<string, unknown>) {
  if (!Array.isArray(selectedSources) || !selectedSources.length || selectedSources.length > 100 ||
    !selectedSources.every(validArticle) || !stats || typeof stats !== "object") return null
  const { totalCollected, selectedCount, elapsedMs, discipline, synthesis, resolvedDoiCount, validDoiCount, unresolvedDoiCount } = stats as Record<string, unknown>
  if (typeof totalCollected !== "number" || !Number.isSafeInteger(totalCollected) ||
    selectedCount !== selectedSources.length || selectedCount > totalCollected) return null
  return {
    percent: 100, status: "complete" as const, stage: "complete" as const,
    totalCollected, selectedCount, selectedSources: selectedSources as AgenticSource[],
    discipline: discipline && typeof discipline === "object" && typeof (discipline as Record<string, unknown>).label === "string"
      ? discipline as AgenticDiscipline : undefined,
    synthesis: synthesis && typeof synthesis === "object" && typeof (synthesis as Record<string, unknown>).overview === "string"
      ? synthesis as AgenticSynthesis : undefined,
    doiSummary: typeof resolvedDoiCount === "number" ? {
      candidates: typeof validDoiCount === "number" ? validDoiCount : resolvedDoiCount,
      resolved: resolvedDoiCount,
      notFound: 0,
      unavailable: typeof unresolvedDoiCount === "number" ? unresolvedDoiCount : 0,
    } : undefined,
    elapsedMs: typeof elapsedMs === "number" && Number.isFinite(elapsedMs) && elapsedMs >= 0 ? elapsedMs : undefined,
  }
}

/** The question of a search made before it was a task: a pair of rows with their own ids. */
function questionOf(row: Message, data: Record<string, unknown>, questions: ReadonlyMap<string, Message>) {
  const { source, idempotencyKey, questionId } = data
  if (source !== "agentic-search" || typeof idempotencyKey !== "string" || !idempotencyKey ||
    questionId !== row.id.replace("research-a-", "research-q-")) return
  const question = questions.get(questionId)
  const origin = question && researchMetadata(question)
  if (origin?.source === source && origin.idempotencyKey === idempotencyKey) return question?.content
}

/** The searches of a chat, by the message of each one: what was saved with its
 * report, or what its task has told this page while it works. A search is
 * never run again to rebuild its steps. One that failed is an ordinary answer. */
export function academicSearches(chat: Chat | null, owner: string, live: ReadonlyMap<string, SearchActivityState> = new Map()) {
  const cards = new Map<string, ResearchDetail>()
  if (!owner || !chat?.id || (chat.userId && chat.userId !== owner)) return cards
  const questions = new Map<string, Message>()
  let asked = ""
  for (const row of chat.messages || []) {
    if (row.chatId !== chat.id || !row.id || typeof row.content !== "string" || !row.content.trim()) continue
    if (row.role === "USER") {
      asked = row.content
      if (row.id.startsWith("research-q-")) questions.set(row.id, row)
      continue
    }
    const data = researchMetadata(row)
    const isTask = data.kind === "research"
    const query = isTask ? String(data.displayGoal || asked) : /^research-a-[a-f0-9]{64}$/.test(row.id) && questionOf(row, data, questions)
    if (!isTask && !query) continue
    const activity = isTask ? live.get(String(data.taskId)) : undefined
    const search = { messageId: row.id, query: query || "" }
    if (isTask && stateInProgress(row.content)) {
      const unread = { ...newAcademicSearch(search.query, Date.parse(row.timestamp)), ...(data.request as Partial<SearchActivityState>) }
      cards.set(row.id, { ...(activity ?? unread), ...search })
      continue
    }
    const saved = savedSearch(data)
    if (!saved) continue
    // One followed to its end in this page keeps its steps.
    if (activity?.stage === "saving") cards.set(row.id, { ...activity, ...saved, ...search, label: "Investigación completada" })
    else cards.set(row.id, { ...saved, ...search, archived: true, label: "Investigación guardada" })
  }
  return cards
}
