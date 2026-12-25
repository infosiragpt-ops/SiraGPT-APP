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
import { leavesOnItsOwn } from "../lib/chat/cloud-queue"

const componentPath = path.join(process.cwd(), "components", "chat-interface-enhanced.tsx")
const source = fs.readFileSync(componentPath, "utf8")
const sessionSource = fs.readFileSync(path.join(process.cwd(), "lib", "chat", "composer-queue-session.ts"), "utf8")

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
    const latchIndex = source.indexOf("const sendLatchKey = currentChat?.id ?? unboundComposerChatId;")
    assert.notEqual(latchIndex, -1)
    const parked = source.indexOf("pendingMsgQueueRef.current.push(queuedItem)", latchIndex)
    assert.ok(parked > latchIndex)
    const afterLatch = source.slice(latchIndex, parked)
    assert.doesNotMatch(
      afterLatch,
      /if \(sendInFlightChatsRef\.current\.has\(sendLatchKey\)\) return;/,
      "a second prompt must reach the busy-queue park, not no-op",
    )
    assert.match(afterLatch, /const isBusy = [^;]*sendInFlightChatsRef\.current\.has\(sendLatchKey\)/)
    assert.match(afterLatch, /if \(isBusy\) \{[\s\S]*createPersistedComposerQueueItem\(\{[\s\S]*chatId: activeQueueChatId,/)
    assert.match(source, /adoptUnboundComposerQueueItems\(\s*pendingMsgQueueRef\.current, nextChatId, previousChatId, queueOwnerId, false,?\s*\)/)
    // Background drain must skip unbound rows rather than head-of-line blocking resolved chats.
    const bgStart = source.indexOf("const bgIndex = pendingMsgQueueRef.current.findIndex")
    const bgEnd = source.indexOf("if (bgIndex < 0) return", bgStart)
    assert.ok(bgStart > 0 && bgEnd > bgStart)
    const background = source.slice(bgStart, bgEnd)
    assert.match(background, /if \(item\.ownerId !== queueOwnerId \|\| !item\.chatId \|\| isUnboundComposerQueueChatId\(item\.chatId\)\) return false;/)
    assert.match(background, /if \(isComposerQueueChatPaused\(pendingMsgQueueRef\.current, item\.chatId\)\) return false;/)
    assert.match(background, /return leavesOnItsOwn\(item\);/)
    const row = createPersistedComposerQueueItem({
      id: "queued-1", ownerId: "person", chatId: "chat", msg: "Cambia el título", files: [], idempotencyKey: "turn-1",
    })
    const target = { fileIds: ["file-1"], followLatest: false, attachmentIds: [] }
    assert.equal(leavesOnItsOwn(row), true)
    assert.equal(leavesOnItsOwn({ ...row, documentEditTarget: target }), false)
    assert.equal(leavesOnItsOwn({ ...row, replyTarget: { fileId: "file-1", intent: "edit" } }), false)
    // Navigating/reloading to an existing chat must not trigger blind null->real adoption.
    const navigation = source.slice(source.indexOf("const previousQueueScope ="), source.indexOf("function bindCreatedChat("))
    assert.match(navigation, /if \(previous\.owner !== queueOwnerId \|\| \(previous\.chat !== null && currentChatId === null\)\) \{\s*rotateUnboundComposerChatId\(\)/)
    assert.doesNotMatch(navigation, /adoptUnbound|bindCreatedChat/)
    // The storage listener belongs to the owner-scoped session. Hydration
    // must use that listener and detach it on logout or unmount.
    assert.match(source, /const session = openComposerQueueSession\(\{\s*ownerId: queueOwnerId,/)
    assert.match(source, /queueSessionRef\.current = session\s*return \(\) => \{\s*session\.close\(\)/)
    assert.match(sessionSource, /function onStorage\([^)]*\) \{[^}]*event\.key !== storage[^}]*void recover\(\)/)
    assert.match(sessionSource, /window\.addEventListener\("storage", onStorage\)/)
    assert.match(sessionSource, /window\.removeEventListener\("storage", onStorage\)/)
  })
})
