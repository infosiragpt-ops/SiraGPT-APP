import { describe, expect, it } from "vitest"
import { currentReview, recoverReviewedTurn, reviewForFailure } from "@/lib/chat/turn-review"

const owner = "alice"
const receipt = { owner, chatId: "this-chat", key: "original", prompt: "Crea una tabla." }
const ticket = reviewForFailure("unconfirmed", {}, receipt)!
const question = { id: "q", chatId: receipt.chatId, role: "USER", content: receipt.prompt, metadata: { idempotencyKey: receipt.key } }
const answer = { ...question, id: "a", role: "ASSISTANT", content: "Lista.", metadata: JSON.stringify(question.metadata) }
const failed = { ...answer, id: "pending", error: "Sin confirmar", turnReview: ticket, content: " parcial " }
const server = { id: receipt.chatId, userId: owner, messages: [question, answer] }
const chat = { ...server, messages: [{ ...question, id: "pending-q", files: [{ id: "local" }] }, failed] }

describe("read-only history check for an unconfirmed turn", () => {
  it("keeps local attachment previews and restores only the exact pair", () => {
    const other = { ...question, id: "before", metadata: { idempotencyKey: "another-key" } }
    const result = recoverReviewedTurn(ticket, owner, chat, { ...server, messages: [other, question, answer] })
    expect(result?.messages).toEqual([{ ...question, files: [{ id: "local" }] }, answer])
    expect(chat.messages[1]).toBe(failed)
    expect(currentReview(ticket, owner, result)).toBeUndefined()
  })

  it("requires a live ticket, the current owner and the original failed question", () => {
    expect(currentReview({ ...ticket }, owner, chat)).toBeUndefined()
    expect(currentReview(ticket, "bob", chat)).toBeUndefined()
    expect(currentReview(ticket, owner, { ...chat, userId: "bob" })).toBeUndefined()
    expect(currentReview(ticket, owner, { ...chat, messages: [{ ...question, content: "otra" }, failed] })).toBeUndefined()
    expect(currentReview(ticket, owner, { ...chat, messages: [question, { ...failed, error: undefined }] })).toBeUndefined()
  })

  it.each([
    ["chat", { ...server, id: "other" }],
    ["actor", { ...server, userId: "bob" }],
    ["anonymous", { ...server, userId: undefined }],
    ["deleted", { ...server, deletedAt: 1 }],
    ["response in a different conversation", { ...server, messages: [question, { ...answer, chatId: "other" }] }],
    ["altered body", { ...server, messages: [{ ...question, content: receipt.prompt + " " }, answer] }],
    ["missing key", { ...server, messages: [question, { ...answer, metadata: {} }] }],
    ["duplicate", { ...server, messages: [question, answer, answer] }],
    ["alternate", { ...server, messages: [question, { ...answer, metadata: { idempotencyKey: "other" } }, answer] }],
    ["deleted response", { ...server, messages: [question, { ...answer, deletedAt: 1 }] }],
    ["same id", { ...server, messages: [question, { ...answer, id: question.id }] }],
    ["malformed", { ...server, messages: [question, { ...answer, metadata: "{" }] }],
    ["empty", { ...server, messages: [question, { ...answer, content: " " }] }],
    ["error", { ...server, messages: [question, failed] }],
    ["streaming", { ...server, messages: [question, { ...answer, isStreaming: true }] }],
    ["live error", { ...server, messages: [question, { ...answer, isError: true }] }],
    ["failed harness", { ...server, messages: [question, { ...answer, agentMetadata: { status: "failed" } }] }],
    ["interrupted harness", { ...server, messages: [question, { ...answer, agentMetadata: '{"status":"interrupted"}' }] }],
    ["active harness", { ...server, messages: [question, { ...answer, agentMetadata: { status: "running" } }] }],
    ["malformed harness", { ...server, messages: [question, { ...answer, agentMetadata: "{" }] }],
    ["stopped question", { ...server, messages: [{ ...question, metadata: { ...question.metadata, stoppedByUser: true } }, answer] }],
    ["stopped answer", { ...server, messages: [question, { ...answer, metadata: { ...question.metadata, stoppedByUser: true } }] }],
    ["provider error", { ...server, messages: [question, { ...answer, metadata: { ...question.metadata, modelError: true } }] }],
    ["metadata error", { ...server, messages: [question, { ...answer, metadata: { ...question.metadata, error: "interrupted" } }] }],
    ["document call", { ...server, messages: [question, { ...answer, metadata: { ...question.metadata, source: "document-editor" } }] }],
    ["partial document", { ...server, messages: [question, { ...answer, metadata: { ...question.metadata, documentResult: { ok: false } } }] }],
    ["agent task", { ...server, messages: [question, { ...answer, metadata: { ...question.metadata, source: "agent-task" } }] }],
    ["key mismatch", { ...server, messages: [
      { ...question, metadata: { ...question.metadata, idempotencyRequestHash: "first" } },
      { ...answer, metadata: { ...question.metadata, idempotencyRequestHash: "different" } },
    ] }],
  ] as const)("rejects an incompatible response (%s)", (_, loaded) => {
    expect(recoverReviewedTurn(ticket, owner, chat, { ...loaded, messages: [...loaded.messages] })).toBeUndefined()
  })

  it("accepts a new document once its question closed with a reply, never while it is made or after a stop", () => {
    const pair = (state: string, result = {}) => ({ ...server, messages: [
      { ...question, metadata: { ...question.metadata, source: "doc.generate", documentEdit: { state } } },
      { ...answer, metadata: { ...question.metadata, source: "doc.generate", outcome: "final", documentResult: { ok: true, ...result } } },
    ] })
    expect(recoverReviewedTurn(ticket, owner, chat, pair("closed"))?.messages[1].content).toBe(answer.content)
    expect(recoverReviewedTurn(ticket, owner, chat, pair("active"))).toBeUndefined()
    expect(recoverReviewedTurn(ticket, owner, chat, pair("interrupted", { ok: false, code: "CANCELLED" }))).toBeUndefined()
  })

  it("a question that the server knows as failed says why, and can be sent again unless it had done something", () => {
    const saved = (failure: object) => ({ ...server, messages: [{ ...question, metadata: { ...question.metadata, turnFailure: failure } }] })
    const why = "GPT 6 Luna no pudo responder: su proveedor no está respondiendo ahora."
    const reply = recoverReviewedTurn(ticket, owner, chat, saved({ code: "provider_unavailable", message: why }))?.messages[1]
    expect(reply).toMatchObject({ role: "ASSISTANT", content: "", error: why })
    expect(reply?.turnReview).toBeUndefined()
    expect(recoverReviewedTurn(ticket, owner, chat, saved({ message: why, acted: true }))?.messages[1].turnReview).toEqual({ mode: "blocked" })
    expect(recoverReviewedTurn(ticket, owner, chat, { ...saved({ message: why }), userId: "bob" })).toBeUndefined()
    expect(recoverReviewedTurn(ticket, owner, chat, { ...server, messages: [question] })).toBeUndefined()
  })

  it("does not overwrite an unrelated message id", () => {
    const before = { ...question, id: answer.id, metadata: { idempotencyKey: "before" } }
    expect(recoverReviewedTurn(ticket, owner, { ...chat, messages: [before, ...chat.messages] }, server)).toBeUndefined()
  })
})
