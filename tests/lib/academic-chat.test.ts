// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"

const transport = vi.hoisted(() => vi.fn())
vi.mock("@/lib/authenticated-fetch", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/authenticated-fetch")>()), authenticatedFetch: transport,
}))
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import type { Chat } from "@/lib/chat-context-integrated"
import { advanceSearch, failSearch, newAcademicSearch } from "@/lib/chat/academic-search"
import { archivedResearch } from "@/lib/chat/academic-history"
import { placeSearch } from "@/lib/chat/use-academic-search"
import { researchLink, researchReferences } from "@/lib/chat/research-links"
import { AGENTIC_SEARCH_TIMEOUT_MS, runStream } from "@/lib/agentic-search-service"

const question = { query: "Artículos sobre energía solar", chatId: "alpha", idempotencyKey: "turn-a" }
const stats = { totalCollected: 2, dedupedCount: 1, selectedCount: 1 }
const report = { type: "summary", markdown: "Resumen de la selección" }
const done = { type: "done", stats }
const saved = { type: "saved" as const, dbMessage: {
  id: "answer", chatId: question.chatId, role: "ASSISTANT" as const, content: report.markdown,
  metadata: { idempotencyKey: question.idempotencyKey, questionId: "prompt" },
} }
const frame = (value: unknown) => new TextEncoder().encode("data: " + JSON.stringify(value) + "\n\n")
const listener = () => ({ onEvent: vi.fn(), onError: vi.fn(), onSummary: vi.fn(), onDone: vi.fn() })
function open() {
  let sink!: ReadableStreamDefaultController<Uint8Array>
  const cancel = vi.fn()
  const stream = new ReadableStream<Uint8Array>({ start(controller) { sink = controller }, cancel })
  transport.mockResolvedValueOnce(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }))
  return { push: (data: unknown) => sink.enqueue(frame(data)), end: () => sink.close(), cancel }
}

afterEach(() => {
  transport.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("academic SSE turn lifetime", () => {
  it("keeps the visible report separate from the receipt and never reuses another search cursor", async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => "old-chat", setItem: vi.fn() })
    const stream = open()
    const callbacks = listener()
    const pending = runStream(question, callbacks)
    stream.push(report)
    stream.push(done)
    await vi.waitFor(() => expect(callbacks.onEvent).toHaveBeenCalledTimes(2))
    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(callbacks.onSummary).toHaveBeenCalledWith(report.markdown)
    stream.push(saved)
    stream.end()
    await pending
    expect(callbacks.onError).not.toHaveBeenCalled()
    expect(callbacks.onDone).toHaveBeenCalledExactlyOnceWith(stats)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(new Headers(transport.mock.calls[0][1].headers).has("Last-Event-ID")).toBe(false)
  })
  it.each([
    ["ended", [report]], ["missing receipt", [report, done]],
    ["foreign receipt", [report, done, { ...saved, dbMessage: { ...saved.dbMessage, chatId: "other" } }]],
    ["missing pair", [report, done, { type: "saved", dbMessage: null }]],
    ["different turn", [report, done, { ...saved, dbMessage: { ...saved.dbMessage, metadata: { idempotencyKey: "other" } } }]],
    ["write failure", [report, done, { type: "persist_error", error: "private-message" }, saved]],
    ["server cancellation", [{ type: "aborted", reason: "provider" }, report, done, saved]],
    ["provider error", [{ type: "error", message: "private-message" }, report, done, saved]],
  ] as const)("settles %s once without another POST", async (_label, events) => {
    const stream = open()
    for (const event of events) stream.push(event)
    stream.end()
    const callbacks = listener()
    await runStream(question, callbacks)
    expect(callbacks.onError).toHaveBeenCalledTimes(1)
    expect(String(callbacks.onError.mock.calls[0]?.[0])).not.toMatch(/private-message/)
    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(transport).toHaveBeenCalledTimes(1)
  })
  it.each(["logout", "stop", "idle"])("cancels the pending HTTP body on %s after headers arrive", async mode => {
    vi.useFakeTimers()
    const stream = open()
    const callbacks = listener()
    const control = new AbortController()
    const pending = runStream({ ...question, signal: control.signal }, callbacks)
    stream.push(report)
    await vi.advanceTimersByTimeAsync(1)
    expect(callbacks.onSummary).toHaveBeenCalledTimes(1)
    if (mode === "logout") invalidateAuthSession()
    if (mode === "stop") control.abort()
    if (mode === "idle") await vi.advanceTimersByTimeAsync(AGENTIC_SEARCH_TIMEOUT_MS + 5)
    await vi.advanceTimersByTimeAsync(1)
    const aborted = transport.mock.calls[0][1].signal.aborted
    if (!stream.cancel.mock.calls.length) stream.end()
    await pending
    expect(aborted).toBe(true)
    expect(stream.cancel).toHaveBeenCalledTimes(1)
    expect(callbacks.onDone).not.toHaveBeenCalled()
    expect(callbacks.onError).toHaveBeenCalledTimes(1)
  })
})

describe("academic activity and transcript", () => {
  const state = newAcademicSearch("owner", question.chatId, question.idempotencyKey, "msg-ai-x", question.query)
  const chat: Chat = { id: question.chatId, title: "Laboratorio", userId: "owner",
    messages: [], model: "local", createdAt: "2026-01-02", updatedAt: "2026-01-02" }

  it("uses a stable turn, separates live controls from the report, and adopts the exact saved IDs", () => {
    const first = placeSearch(chat, state, "owner")!
    expect(first.messages.map(row => row.content)).toEqual([question.query, ""])
    const preview = advanceSearch(state, { type: "summary", markdown: report.markdown })
    const writing = advanceSearch(preview, { type: "done", stats })
    expect(writing.status).toBe("running")
    const painted = placeSearch(first, writing, "owner")!
    expect(painted.messages).toHaveLength(2)
    expect(painted.messages[1]).toMatchObject({ content: report.markdown, academic: { status: "running" } })
    const completed = advanceSearch(writing, saved)
    const after = placeSearch(painted, completed, "owner")!
    expect(after.messages.map(row => row.id)).toEqual(["prompt", "answer"])
    expect(after.messages[1].content).toBe(report.markdown)
    expect(after.messages[1].academic?.status).toBe("complete")
    expect(placeSearch(after, completed, "owner")?.messages).toHaveLength(2)
    const again = newAcademicSearch("owner", question.chatId, "turn-b", "msg-ai-y", question.query)
    expect(placeSearch(after, again, "owner")!.messages.map(row => row.content)).toEqual([
      question.query, report.markdown, question.query, "",
    ])
    expect(advanceSearch(completed, { type: "error", message: "late" })).toBe(completed)
    expect(failSearch(completed, "interrupted")).toBe(completed)
  })
  it("ignores another chat and a different owner even if the chat id matches", () => {
    expect(placeSearch(chat, state, "other")).toBe(chat)
    const foreign = { ...chat, userId: "other" }
    expect(placeSearch(foreign, state, "owner")).toBe(foreign)
    const sibling = { ...chat, id: "other" }
    expect(placeSearch(sibling, state, "owner")).toBe(sibling)
    expect(placeSearch(null, state, "owner")).toBeNull()
    expect(chat.messages).toHaveLength(0)
  })
  it("retains the report and distinguishes a failed write from a lost confirmation", () => {
    const pending = advanceSearch(state, { type: "summary", markdown: report.markdown })
    const rejected = failSearch(pending, "save")
    const missing = failSearch(pending, "unconfirmed")
    expect(rejected.warning).toMatch(/no se guardó/)
    expect(missing.warning).toMatch(/No se pudo confirmar/)
    for (const snapshot of [missing, rejected]) {
      expect(snapshot.report).toBe(report.markdown)
      expect(advanceSearch(snapshot, saved)).toBe(snapshot)
      expect(placeSearch(chat, snapshot, "owner")?.messages[1].content).toBe(report.markdown)
    }
  })

  const token = "9176".repeat(16)
  const origin = { source: "agentic-search", idempotencyKey: question.idempotencyKey }
  const prompt = { id: "research-q-" + token, chatId: chat.id, role: "USER" as const, content: question.query,
    metadata: JSON.stringify(origin), timestamp: "2026-01-02" }
  const article = { source: "demo", title: "Informe", url: "https://example.org/solar" }
  const answer = { ...prompt, id: "research-a-" + token, content: report.markdown, role: "ASSISTANT" as const,
    metadata: { ...origin, questionId: prompt.id, selectedSources: [article], stats } }
  const stored = { ...chat, messages: [prompt, answer] }

  it("reopens a complete pair from JSON metadata without synthesizing any live timeline", () => {
    const data = archivedResearch(stored, "owner")
    expect(data.size).toBe(1)
    expect(data.get(answer.id)).toMatchObject({
      archived: true, selectedSources: [article], selectedCount: 1, status: "complete", query: question.query,
    })
    expect(data.get(answer.id)).not.toHaveProperty("entries")
    expect(data.get(answer.id)).not.toHaveProperty("target")
    expect(archivedResearch(stored, "different").size).toBe(0)
    expect(archivedResearch(stored, "").size).toBe(0)
    expect(archivedResearch(null, "owner").size).toBe(0)
  })

  it.each([
    ["a missing question", [answer]],
    ["a repeated question in another turn", [{ ...prompt, metadata: { ...origin, idempotencyKey: "other" } }, answer]],
    ["a foreign chat", [prompt, { ...answer, chatId: "other" }]],
    ["a copied row", [prompt, { ...answer, id: "clone" }]],
    ["malformed JSON", [prompt, { ...answer, metadata: "{bad" }]],
    ["an unexpected source", [prompt, { ...answer, metadata: { ...answer.metadata, source: "files" } }]],
    ["corrupt selections", [prompt, { ...answer, metadata: { ...answer.metadata, selectedSources: [{ title: {} }] } }]],
    ["a truncated selection", [prompt, { ...answer, metadata: { ...answer.metadata, stats: { ...stats, selectedCount: 2 } } }]],
  ] as [string, Chat["messages"]][])("does not restore activity for %s", (_, messages) => {
    expect(archivedResearch({ ...chat, messages }, "owner").size).toBe(0)
  })

  it("bounds the review log, preserves stable identifiers and never regresses progress", () => {
    let pending = advanceSearch(state, { type: "ranking_start", message: "", pool: 4, topK: 1 })
    for (let i = 0; i < 350; i++) {
      pending = advanceSearch(pending, { type: "batch", batchN: i, target: 1_000, round: 1,
        totalCollected: i, sources: [], unique: 1, received: 1, duplicates: 0, provider: "test", requested: 1 })
    }
    expect(pending.entries).toHaveLength(140)
    expect(new Set(pending.entries.map(entry => entry.id)).size).toBe(140)
    expect(pending.percent).toBe(75)
    expect(state.entries).toEqual([])
  })
  it("only projects unique public references and never forwards raw result metadata to the export", () => {
    expect(researchLink({ doi: "https://doi.org/10.1234/solar" })).toBe("https://doi.org/10.1234/solar")
    expect(researchLink({ doi: "not_an_identifier" })).toBeNull()
    const result = researchReferences([
      { url: "http://127.0.0.1/private" }, { url: "data:text/plain,test" },
      { url: "https://papers.example.org/solar?token=fixture" },
      { title: "Artículo 2025", url: "https://papers.example.org/solar#top", abstract: "private-text" },
      { title: "Duplicado", pdfUrl: "https://papers.example.org/solar" },
      { title: "Otro", doi: "10.1234/solar" },
    ])
    expect(result).toEqual([
      { title: "Artículo 2025", url: "https://papers.example.org/solar", domain: "papers.example.org" },
      { title: "Otro", url: "https://doi.org/10.1234/solar", domain: "doi.org" },
    ])
  })
})
