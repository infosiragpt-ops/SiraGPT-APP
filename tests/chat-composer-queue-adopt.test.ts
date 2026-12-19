import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

import {
  adoptUnboundComposerQueueItems,
  createPersistedComposerQueueItem,
  createUnboundComposerQueueChatId,
  isUnboundComposerQueueChatId,
} from "../lib/chat/composer-queue"

const componentPath = path.join(process.cwd(), "components", "chat-interface-enhanced.tsx")
const source = fs.readFileSync(componentPath, "utf8")

describe("composer queue new-chat adoption", () => {
  it("treats missing and temp chat ids as unbound", () => {
    assert.equal(isUnboundComposerQueueChatId(null), true)
    assert.equal(isUnboundComposerQueueChatId("temp-chat-1"), true)
    assert.equal(isUnboundComposerQueueChatId("clxyzreal"), false)
  })

  it("rewrites parked new-chat items onto the real chat id", () => {
    const parked = createPersistedComposerQueueItem({
      id: "queued-1",
      ownerId: "user-1",
      chatId: null,
      msg: "segunda pregunta",
      files: [{ id: "file-1", name: "deck.pptx" }],
      idempotencyKey: "key-1",
    })
    const adopted = adoptUnboundComposerQueueItems([parked], "chat-real", null)
    assert.equal(adopted.changed, true)
    assert.equal(adopted.items[0].chatId, "chat-real")
  })

  it("keeps two independent new chats and unresolved rows isolated during id assignment", () => {
    const draftA = createUnboundComposerQueueChatId("chat-a")
    const draftB = createUnboundComposerQueueChatId("chat-b")
    const parkedA = createPersistedComposerQueueItem({
      id: "queued-a",
      ownerId: "user-1",
      chatId: draftA,
      msg: "consulta A",
      files: [{ id: "file-a", name: "Anexo_A.docx" }],
      idempotencyKey: "key-a",
    })
    const parkedB = createPersistedComposerQueueItem({
      id: "queued-b",
      ownerId: "user-1",
      chatId: draftB,
      msg: "consulta B",
      files: [{ id: "file-b", name: "Anexo_B.docx" }],
      idempotencyKey: "key-b",
    })
    const unresolvedNull = createPersistedComposerQueueItem({
      id: "queued-null",
      ownerId: "user-1",
      chatId: null,
      msg: "pendiente sin resolver",
      files: [{ id: "file-null", name: "Pendiente.docx" }],
      idempotencyKey: "key-null",
    })

    const afterA = adoptUnboundComposerQueueItems([parkedA, parkedB, unresolvedNull], "chat-real-a", draftA)
    assert.equal(afterA.changed, true)
    assert.deepEqual(
      afterA.items.map((item) => [item.id, item.chatId]),
      [
        ["queued-a", "chat-real-a"],
        ["queued-b", draftB],
        ["queued-null", null],
      ],
    )

    // Negative control: real -> real transition must never adopt unbound rows
    const negReal = adoptUnboundComposerQueueItems(afterA.items, "chat-existing-z", "chat-real-a")
    assert.equal(negReal.changed, false)
    assert.deepEqual(
      negReal.items.map((item) => [item.id, item.chatId]),
      [
        ["queued-a", "chat-real-a"],
        ["queued-b", draftB],
        ["queued-null", null],
      ],
    )

    const afterB = adoptUnboundComposerQueueItems(afterA.items, "chat-real-b", draftB)
    assert.equal(afterB.changed, true)
    assert.deepEqual(
      afterB.items.map((item) => [item.id, item.chatId]),
      [
        ["queued-a", "chat-real-a"],
        ["queued-b", "chat-real-b"],
        ["queued-null", null],
      ],
    )
  })

  it("parks a second send instead of silently returning while the chat latch is held and never hijacks unresolved rows on navigation/reload", () => {
    const latchIndex = source.indexOf("const sendLatchKey = currentChat?.id ?? '__new__';")
    assert.notEqual(latchIndex, -1)
    const afterLatch = source.slice(latchIndex, latchIndex + 260)
    assert.doesNotMatch(
      afterLatch,
      /if \(sendInFlightChatsRef\.current\.has\(sendLatchKey\)\) return;/,
      "a second prompt must reach the busy-queue park, not no-op",
    )
    assert.match(source, /adoptUnboundComposerQueueItems\(/)
    assert.match(
      source,
      /sendInFlightChatsRef\.current\.has\(sendLatchKey\)/,
      "the per-chat latch must still park later messages",
    )
    // Background drain must skip unbound rows rather than head-of-line blocking resolved chats.
    const bgStart = source.indexOf("const bgIndex = pendingMsgQueueRef.current.findIndex")
    const bgEnd = source.indexOf("if (bgIndex < 0) return", bgStart)
    assert.ok(bgStart > 0 && bgEnd > bgStart)
    assert.match(source.slice(bgStart, bgEnd), /if \(isUnboundComposerQueueChatId\(item\.chatId\)\) return false;/)
    // Navigating/reloading to an existing chat must not trigger blind null->real adoption.
    assert.match(source, /if \(previousChatId != null && nextChatId == null\) \{\s*rotateUnboundComposerChatId\(\)/)
    assert.match(source, /window\.addEventListener\("storage", onStorage\)/)
  })
})
