// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Chat } from "@/lib/chat-context-integrated"
import type { AgenticEvent } from "@/lib/agentic-search"
import { academicSearchSize, advanceSearch, followSearch, newAcademicSearch } from "@/lib/chat/academic-search"
import { academicSearches } from "@/lib/chat/academic-history"
import { localTaskCard } from "@/lib/chat/cloud-task"
import { researchLink, researchReferences } from "@/lib/chat/research-links"

const question = "Artículos sobre energía solar"
const article = { source: "demo", title: "Informe", url: "https://example.org/solar" }
const stats = { totalCollected: 2, dedupedCount: 1, selectedCount: 1, elapsedMs: 1200 }
const report = "Resumen de la selección"
const batch = (batchN: number, totalCollected = batchN): AgenticEvent => ({
  type: "batch", batchN, target: 1_000, round: 1, totalCollected, sources: [article], unique: 1, received: 1, duplicates: 0, provider: "demo", requested: 1,
})
const steps: AgenticEvent[] = [
  { type: "start", query: question, target: 50, batchSize: 8, topK: 1, providers: ["demo"], startedAt: Date.parse("2026-01-02T00:00:00Z") },
  batch(1),
  { type: "selected", topK: 1, rerankerWasUsed: false, sources: [article] },
  { type: "summary" },
]
/** The events of a task, numbered as its store numbers them. */
const told = (events: AgenticEvent[], from = 1) => events.map((step, index) => ({ type: "research" as const, step, seq: from + index }))

const chat: Chat = { id: "alpha", title: "Laboratorio", userId: "owner", model: "local", createdAt: "2026-01-02", updatedAt: "2026-01-02", messages: [] }
const prompt = { id: "q1", chatId: chat.id, role: "USER" as const, content: question, timestamp: "2026-01-02T00:00:00Z" }
const task = { source: "agent-task", kind: "research", taskId: "t1", request: { topK: 25, target: 50, batchSize: 20 } }
const answer = (content: string, metadata: Record<string, unknown> = {}) => ({
  id: "a1", chatId: chat.id, role: "ASSISTANT" as const, content, timestamp: "2026-01-02T00:00:01Z", metadata: JSON.stringify({ ...task, ...metadata }),
})
const working = { ...chat, messages: [prompt, answer(localTaskCard("Buscando en índices académicos"))] }
const finished = { ...chat, messages: [prompt, answer(report, { displayGoal: question, selectedSources: [article], stats })] }

describe("a search followed as the task of its chat", () => {
  it("draws the question at once, and then what its task tells", () => {
    const [unread] = academicSearches(working, "owner").values()
    expect(unread).toMatchObject({ messageId: "a1", query: question, status: "running", stage: "preparing", topK: 25, startedAt: Date.parse(prompt.timestamp) + 1000 })
    const live = new Map([["t1", followSearch(undefined, told(steps.slice(0, 2)))]])
    const [read] = academicSearches(working, "owner", live).values()
    expect(read).toMatchObject({ messageId: "a1", query: question, stage: "collecting", totalCollected: 1, startedAt: Date.parse("2026-01-02T00:00:00Z") })
    expect(read.recentDiscoveries).toEqual([article])
    // The card painted at Send has no task yet.
    const painted = { ...working.messages[1], metadata: JSON.stringify({ kind: "research", request: task.request }) }
    expect(academicSearches({ ...chat, messages: [prompt, painted] }, "owner", live).get("a1")).toMatchObject({ query: question, stage: "preparing" })
  })

  it("reads each step once, also when the chat is opened again and all of them are read", () => {
    const first = followSearch(undefined, told(steps.slice(0, 2)))
    expect(followSearch(first, told(steps.slice(0, 2)))).toBe(first)
    const again = followSearch(first, told(steps))
    expect(again.entries.map((entry) => entry.title)).toEqual(followSearch(undefined, told(steps)).entries.map((entry) => entry.title))
    expect(again).toMatchObject({ seq: 4, stage: "saving", totalCollected: 1, selectedCount: 1 })
  })

  it("keeps its steps beside the report when it was followed to its end, and only the report otherwise", () => {
    const whole = academicSearches(finished, "owner", new Map([["t1", followSearch(undefined, told(steps))]])).get("a1")!
    expect(whole).toMatchObject({ label: "Investigación completada", status: "complete", selectedSources: [article], elapsedMs: 1200 })
    expect(whole).toHaveProperty("entries.length", 4)
    for (const live of [new Map(), new Map([["t1", followSearch(undefined, told(steps.slice(0, 2)))]])]) {
      const saved = academicSearches(finished, "owner", live).get("a1")!
      expect(saved).toMatchObject({ archived: true, label: "Investigación guardada", query: question, selectedCount: 1 })
      expect(saved).not.toHaveProperty("entries")
    }
  })

  it("is an ordinary answer when it failed or was stopped, or when what was saved is not whole", () => {
    const one = (row: ReturnType<typeof answer>) => academicSearches({ ...chat, messages: [prompt, row] }, "owner").size
    expect(one(answer(localTaskCard("Buscando", "aborted")))).toBe(0)
    expect(one(answer(report))).toBe(0)
    expect(one(answer(report, { kind: "viz", selectedSources: [article], stats }))).toBe(0)
    expect(one(answer(report, { selectedSources: [article], stats: { ...stats, selectedCount: 2 } }))).toBe(0)
    expect(one({ ...answer(report, { selectedSources: [article], stats }), chatId: "other" })).toBe(0)
  })

  it("belongs to the account and the chat that are open", () => {
    expect(academicSearches(finished, "different").size).toBe(0)
    expect(academicSearches(finished, "").size).toBe(0)
    expect(academicSearches(null, "owner").size).toBe(0)
  })

  it("bounds the review log, preserves stable identifiers and never regresses progress", () => {
    const state = newAcademicSearch(question)
    let pending = advanceSearch(state, { type: "ranking_start", message: "", pool: 4, topK: 1 })
    for (let i = 0; i < 350; i++) pending = advanceSearch(pending, batch(i))
    expect(pending.entries).toHaveLength(140)
    expect(new Set(pending.entries.map(entry => entry.id)).size).toBe(140)
    expect(pending.percent).toBe(75)
    expect(state.entries).toEqual([])
  })

  it("asks for as much as the question says, or what is usual for it", () => {
    expect(academicSearchSize("tema")).toEqual({ topK: 10, target: expect.any(Number), batchSize: 20 })
    expect(academicSearchSize("tema", 25).topK).toBe(25)
    expect(academicSearchSize("tres estudios", 25)).toMatchObject({ topK: 3, batchSize: 9 })
  })
})

describe("a search saved before it was a task", () => {
  const token = "9176".repeat(16)
  const origin = { source: "agentic-search", idempotencyKey: "turn-a" }
  const asked = { ...prompt, id: "research-q-" + token, metadata: JSON.stringify(origin) }
  const reply = { ...asked, id: "research-a-" + token, content: report, role: "ASSISTANT" as const,
    metadata: { ...origin, questionId: asked.id, selectedSources: [article], stats } }

  it("reopens a complete pair from JSON metadata without synthesizing any live timeline", () => {
    const data = academicSearches({ ...chat, messages: [asked, reply] }, "owner")
    expect(data.size).toBe(1)
    expect(data.get(reply.id)).toMatchObject({
      archived: true, selectedSources: [article], selectedCount: 1, status: "complete", query: question,
    })
    expect(data.get(reply.id)).not.toHaveProperty("entries")
    expect(data.get(reply.id)).not.toHaveProperty("target")
  })

  it.each([
    ["a missing question", [reply]],
    ["a repeated question in another turn", [{ ...asked, metadata: { ...origin, idempotencyKey: "other" } }, reply]],
    ["a foreign chat", [asked, { ...reply, chatId: "other" }]],
    ["a copied row", [asked, { ...reply, id: "clone" }]],
    ["malformed JSON", [asked, { ...reply, metadata: "{bad" }]],
    ["an unexpected source", [asked, { ...reply, metadata: { ...reply.metadata, source: "files" } }]],
    ["corrupt selections", [asked, { ...reply, metadata: { ...reply.metadata, selectedSources: [{ title: {} }] } }]],
    ["a truncated selection", [asked, { ...reply, metadata: { ...reply.metadata, stats: { ...stats, selectedCount: 2 } } }]],
  ] as [string, Chat["messages"]][])("does not restore activity for %s", (_, messages) => {
    expect(academicSearches({ ...chat, messages }, "owner").size).toBe(0)
  })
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
