import { describe, expect, it } from "vitest"
import { checkContextRetry, contextRetry } from "../../lib/chat/context-retry"
import { type PendingMessage, TERMINAL_DRAFT_TTL_MS } from "../../lib/pending-messages"

function state() {
  const metadata = { idempotencyKey: "ask-a" }
  const attempt = {
    owner: "actor", chatId: "thread", streamId: "stream-a", revision: "rev1",
    fileIds: ["first", "second"],
    envelope: { model: "example", provider: "qa", permission: "read", disableAgentic: true,
      skills: ["s-a"], webSearchMode: "dedicated", fileMetadata: [{ id: "first", relativePath: "folder/a.txt" }] },
  }
  const ticket = contextRetry(metadata.idempotencyKey, attempt)
  const draft: PendingMessage = {
    id: "draft", ...metadata, ownerId: attempt.owner, chatId: attempt.chatId, streamId: attempt.streamId,
    content: "Explica este texto", fileIds: attempt.fileIds, requestEnvelope: attempt.envelope,
    attempts: 1, maxAttempts: 5, terminalKind: "context", retryPolicy: "manual", createdAt: new Date().toISOString(),
  }
  const question = { role: "USER", content: draft.content, metadata: JSON.stringify(metadata) }
  const reply = { role: "ASSISTANT", error: "example", content: "", metadata, contextRetry: ticket }
  const current = { owner: "actor", chatId: "thread", revision: "rev1", messages: [question, reply] }
  return { ticket, attempt, current, question, reply, draft }
}

describe("retry a context lookup in place", () => {
  it("keeps a private snapshot outside serialized chat rows", () => {
    const { ticket, current, attempt, draft } = state()
    expect(checkContextRetry(ticket, JSON.parse(JSON.stringify(draft)), current)).toEqual(attempt)
    expect(JSON.stringify(current.messages)).not.toMatch(/a\.txt|stream-a|example.*permission|dedicated/)
    expect(checkContextRetry({ ...ticket }, draft, current)).toBeNull()
    expect(checkContextRetry(ticket, draft, structuredClone(current))).toBeNull()
  })

  it("requires the same owner, revision, stream, draft and file order", () => {
    const { ticket, current, draft, attempt } = state()
    for (const patch of [{ owner: "" }, { owner: "other" }, { revision: "new" }, { chatId: "new" }]) {
      expect(checkContextRetry(ticket, draft, { ...current, ...patch })).toBeNull()
    }
    expect(checkContextRetry(ticket, undefined, current)).toBeNull()
    const changes: Partial<PendingMessage>[] = [
      { streamId: "old" }, { chatId: "elsewhere" }, { ownerId: "guest" }, { idempotencyKey: "other" },
      { content: "Cambio" }, { terminalKind: "provider" }, { retryPolicy: "automatic" },
      { requestEnvelope: undefined }, { fileIds: ["second", "first"] }, { fileIds: [] },
      { createdAt: "bogus" }, { createdAt: new Date(Date.now() - TERMINAL_DRAFT_TTL_MS - 1).toISOString() },
    ]
    for (const patch of changes) expect(checkContextRetry(ticket, { ...draft, ...patch }, current)).toBeNull()
    attempt.envelope.skills.push("new-skill")
    expect(checkContextRetry(ticket, draft, current)).toBeNull()
  })

  it("refuses to delete or replace any subsequent messages, even a repeated question", () => {
    const { ticket, current, question, reply, draft } = state()
    for (const messages of [[], [reply], [question], [question, { ...reply, content: "Already answered" }],
      [question, reply, { ...question }], [question, reply, { ...question }, reply],
      [question, { role: "ASSISTANT", content: "Other answer" }, reply]]) {
      expect(checkContextRetry(ticket, draft, { ...current, messages })).toBeNull()
    }
  })
})
