import test from "node:test"
import assert from "node:assert/strict"
import { dedupeMessages, mergeMessagesPreservingUserContent, type ChatMessageLike } from "../lib/message-preservation"

const content = "Analiza los archivos adjuntos."
const time = "2026-01-01T00:00:00.000Z"
function send(id: string, key?: string, files?: unknown): ChatMessageLike {
  return { id, role: "USER", content, files, timestamp: time,
    ...(key ? { metadata: { idempotencyKey: key } } : {}) }
}
function reply(id: string, key?: string, text = "Listo."): ChatMessageLike {
  return { id, role: "ASSISTANT", content: text, timestamp: time,
    ...(key ? { metadata: JSON.stringify({ idempotencyKey: key }) } : {}) }
}

test("a completed repeat is visible even when both prompts, answers and timestamps are identical", () => {
  for (const keys of [["uno", "dos"], ["uno", undefined], [undefined, "dos"]]) {
    const rows = [send("u1", keys[0]), reply("a1", keys[0]), send("u2", keys[1]), reply("a2", keys[1])]
    assert.equal(dedupeMessages(rows), rows)
  }
})

test("different answers and incomplete repeats are not evidence of duplicate delivery", () => {
  for (const text of ["Otra conclusión.", "", "[GENERATING_IMAGE]"]) {
    const rows = [send("u1"), reply("a1"), send("u2"), reply("a2", undefined, text)]
    assert.equal(dedupeMessages(rows), rows)
  }
})

test("the answer alone can distinguish two persisted turns", () => {
  const rows = [send("u1"), reply("a1", "uno"), send("u2"), reply("a2", "dos")]
  assert.equal(dedupeMessages(rows), rows)
  const copies = [send("u1"), reply("a1"), send("u2"), reply("a2")]
  assert.deepEqual(dedupeMessages(copies), copies.slice(0, 2))
})

test("adjacent receipts override repeated text on optimistic, server and answer rows", () => {
  for (const first of ["u0", "msg-user-local"]) {
    const rows = [send(first, "uno"), send("u1", "dos")]
    assert.equal(dedupeMessages(rows), rows)
  }
  const rows = [reply("a1", "uno"), reply("a2", "dos")]
  assert.equal(dedupeMessages(rows), rows)
  assert.deepEqual(dedupeMessages([send("msg-user-local", "uno"), send("u1", "uno")]), [send("u1", "uno")])
})

test("two sends that overlap in only one attachment must keep both complete file sets", () => {
  for (const first of ["u1", "msg-user-local"]) {
    const rows = [send(first, undefined, ["shared", "uno"]), send("u2", undefined, ["shared", "dos"])]
    assert.equal(dedupeMessages(rows), rows)
  }
  for (const other of [["otro"], undefined]) {
    const rows = [send("u1", undefined, ["uno"]), reply("a1"), send("u2", undefined, other), reply("a2")]
    assert.equal(dedupeMessages(rows), rows)
  }
  const twins = [send("u1", undefined, ["uno", "dos"]), send("u2", undefined, [{ id: "dos" }, { fileId: "uno" }])]
  assert.equal(dedupeMessages(twins).length, 1)
})

test("a lagging refresh cannot consume the second copy of an identical prompt or its attachments", () => {
  const first = send("u1", "uno", ["file-a"])
  const second = send("msg-user-2", "dos", [{ id: "file-b", name: "Segunda.pdf" }])
  const answer = reply("a1", "uno")
  const result = mergeMessagesPreservingUserContent([first, answer], [first, answer, second])
  assert.deepEqual(result.map(m => m.id), ["u1", "a1", second.id])
  assert.deepEqual(result[2].files, second.files)
  assert.deepEqual(result[0].files, first.files)
})

test("a partial refresh grafts local file information onto the matching receipt only", () => {
  const left = send("msg-user-norte", "norte", [{ id: "first", name: "Norte.docx" }])
  const right = send("msg-user-sur", "sur", [{ id: "second", name: "Sur.docx" }])
  const server = { ...send("server-sur", "sur", ["second"]), metadata: JSON.stringify({ idempotencyKey: "sur" }) }
  const rows = mergeMessagesPreservingUserContent([server], [left, right])
  assert.deepEqual(rows.map(row => row.id), [left.id, server.id])
  assert.deepEqual(rows[1].files, right.files)
  assert.deepEqual(rows[0].files, left.files)
})
