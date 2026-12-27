import assert from "node:assert/strict"
import { test } from "node:test"

import { showUnanswered, turnFailureOf } from "../lib/chat/unanswered-turns"
import { mergeChatPreservingUserMessages } from "../lib/message-preservation"

// A message that nothing answered stays in its chat with the reason. Opened
// again, here or on another device, it is shown once, like the failure that was
// on screen: why, and «Reintentar» when it is safe.

const WHY = "GPT 6 Luna no pudo responder: su proveedor no está respondiendo ahora."
type Bubble = { id: string; role: string; content: string; error?: string; turnReview?: { mode: string }; metadata?: unknown; isStreaming?: boolean }
const asked = (id: string, key: string, more: object = {}) => ({ id, chatId: "chat-1", role: "USER", content: `Pregunta ${id}`, metadata: { idempotencyKey: key, streamId: `s-${key}`, ...more } })
const failed = (id: string, key: string, failure: object = {}) => asked(id, key, { turnFailure: { code: "provider_unavailable", message: WHY, at: "2026-12-27T03:22:57.000Z", ...failure } })
const answered = (id: string, key: string) => ({ id, chatId: "chat-1", role: "ASSISTANT", content: `Respuesta ${id}`, metadata: { idempotencyKey: key } })
const chat = (...messages: object[]) => ({ id: "chat-1", messages }) as { id: string; messages: Bubble[] }
const told = ({ messages }: { messages?: Bubble[] }) => (messages || []).map(({ role, error }) => (error ? `${role}: ${error}` : role))

test("the failure is shown under its message, with what a retry needs", () => {
  for (const question of [failed("q1", "k1"), { ...failed("q1", "k1"), metadata: JSON.stringify(failed("q1", "k1").metadata) }]) {
    const { messages } = showUnanswered(chat(answered("a0", "k0"), question))
    assert.deepEqual(told({ messages }), ["ASSISTANT", "USER", `ASSISTANT: ${WHY}`])
    assert.equal(messages[2].turnReview, undefined, "it can be sent again")
    assert.deepEqual(messages[2].metadata, { idempotencyKey: "k1", streamId: "s-k1" })
  }
})

test("nothing is added to a chat that has nothing to tell", () => {
  for (const same of [
    chat(asked("q1", "k1"), answered("a1", "k1")),
    chat(failed("q1", "k1"), answered("a1", "k1")),
    chat(asked("q1", "k1")),
    chat({ ...asked("q1", "k1"), metadata: "{" }),
    chat({ ...answered("a1", "k1"), metadata: failed("q", "k1").metadata }),
  ]) {
    assert.equal(showUnanswered(same), same)
  }
  const shown = showUnanswered(chat(failed("q1", "k1")))
  assert.equal(showUnanswered(shown), shown, "told once")
  assert.equal(turnFailureOf(undefined), null)
})

test("it cannot be sent again from here when it had done something, or when the chat went on", () => {
  assert.deepEqual(showUnanswered(chat(failed("q1", "k1", { acted: true }))).messages[1].turnReview, { mode: "blocked" })
  const { messages } = showUnanswered(chat(failed("q1", "k1"), asked("q2", "k2"), answered("a2", "k2")))
  assert.deepEqual(told({ messages }), ["USER", `ASSISTANT: ${WHY}`, "USER", "ASSISTANT"])
  assert.deepEqual(messages[1].turnReview, { mode: "blocked" })
})

test("the failure on screen and the one of the server are one", () => {
  const live = chat(
    { id: "msg-user-1", role: "USER", content: "Pregunta q1", metadata: { idempotencyKey: "k1", streamId: "s-k1" } },
    { id: "msg-ai-1", role: "ASSISTANT", content: "", error: "No se pudo completar la respuesta.", metadata: { idempotencyKey: "k1", streamId: "s-k1" } },
  )
  const merged = mergeChatPreservingUserMessages(chat(failed("q1", "k1")), live)
  assert.deepEqual(told(merged), ["USER", `ASSISTANT: ${WHY}`])
  assert.deepEqual(told(mergeChatPreservingUserMessages(chat(failed("q1", "k1")), merged)), ["USER", `ASSISTANT: ${WHY}`], "read again, it stays one")
})

test("while it is being answered again, the old failure does not come back", () => {
  const again = { id: "ai-regen-1", role: "ASSISTANT", content: "Las tasas son", isStreaming: true, metadata: { idempotencyKey: "k9" } }
  const live = chat(failed("q1", "k1"), again)
  // As the server gives it, and with the failure already under it.
  for (const read of [chat(failed("q1", "k1")), showUnanswered(chat(failed("q1", "k1")))]) {
    const merged = mergeChatPreservingUserMessages(read, live)
    assert.deepEqual(merged.messages.map(({ id, error }) => [id, error]), [["q1", undefined], ["ai-regen-1", undefined]])
  }
})

test("once it is answered, the failure is gone", () => {
  const before = showUnanswered(chat(failed("q1", "k1")))
  const merged = mergeChatPreservingUserMessages(chat(failed("q1", "k1"), answered("a1", "k1")), before)
  assert.deepEqual(merged.messages.map(({ id }) => id), ["q1", "a1"])
})
