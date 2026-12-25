import { beforeEach, describe, expect, it } from "vitest"

import {
  adoptPersistedComposerQueueItems,
  adoptUnboundComposerQueueItems,
  appendPersistedComposerQueueItem,
  clearPersistedComposerQueues,
  composerQueueStorageKey,
  editableQueueIndex,
  createPersistedComposerQueueItem,
  createUnboundComposerQueueChatId,
  isUnboundComposerQueueChatId,
  pausePersistedComposerQueueItem,
  readPersistedComposerQueue,
  removePersistedComposerQueueItem,
  projectQueuedComposerMessages,
  isComposerQueueChatPaused,
  sanitizePersistedAttachmentUrl,
  serializeComposerQueueFiles,
  writePersistedComposerQueue,
} from "@/lib/chat/composer-queue"

const queueItem = (overrides: Partial<Parameters<typeof createPersistedComposerQueueItem>[0]> = {}) =>
  createPersistedComposerQueueItem({
    id: "queue-1",
    ownerId: "user-a",
    chatId: "chat-a",
    msg: "continúa con el informe",
    files: [],
    idempotencyKey: "send-1",
    createdAt: "2026-08-09T12:00:00.000Z",
    ...overrides,
  })

describe("durable composer queue", () => {
  beforeEach(() => window.localStorage.clear())

  it("persists only attachments with a stable backend upload id", () => {
    const serialized = serializeComposerQueueFiles([
      { tempId: "temporary-only", name: "todavía-subiendo.docx" },
      { artifactId: "artifact-only", name: "preview.docx" },
      {
        fileId: "upload-123",
        tempId: "temporary-copy",
        name: "informe.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ignoredSecret: "must-not-leak",
        editRegion: { page: 1, start: 8, end: 19 },
      },
    ])

    expect(serialized).toHaveLength(1)
    expect(serialized[0]).toMatchObject({
      fileId: "upload-123",
      name: "informe.docx",
      editRegion: { page: 1, start: 8, end: 19 },
    })
    expect(serialized[0]).not.toHaveProperty("tempId")
    expect(serialized[0]).not.toHaveProperty("ignoredSecret")
  })

  it("never keeps only a part of a pasted text, which «Restaurar» would put back without the rest", () => {
    const pasted = (text: string) => ({ id: "p", name: "texto.txt", longPasteMeta: {
      kind: "long_paste_document", title: "Texto", preview: text.slice(0, 20), originalCharCount: text.length, text } })
    const short = pasted("corto ".repeat(100)), long = pasted("largo ".repeat(4000))
    expect(serializeComposerQueueFiles([short])[0].longPasteMeta).toEqual(short.longPasteMeta)
    const [saved] = serializeComposerQueueFiles([long])
    expect(saved.longPasteMeta).toEqual({ ...long.longPasteMeta, text: "" })
    expect(serializeComposerQueueFiles([saved])).toEqual([saved])
  })

  it("bounds the number of durable attachments per queued task", () => {
    const serialized = serializeComposerQueueFiles(
      Array.from({ length: 60 }, (_, index) => ({ fileId: `upload-${index}`, name: `file-${index}.txt` })),
    )

    expect(serialized).toHaveLength(50)
    expect(serialized.at(-1)?.fileId).toBe("upload-49")
  })

  it("restores all 50 recording IDs and failures after a reload", () => {
    const files = Array.from({ length: 50 }, (_, index) => ({ id: `audio-${index}`, name: `${index}.mp3`, mimeType: "audio/mpeg", processingStage: index === 23 ? "failed" : "extracting" }))
    expect(writePersistedComposerQueue("user-a", [queueItem({ msg: "transcribe y analiza", files })])).toBe(true)
    const restored = readPersistedComposerQueue("user-a")[0]
    expect(restored.files.map((f) => f.id)).toEqual(files.map((f) => f.id))
    expect(restored.files[23].processingStage).toBe("failed")
  })

  it("preserves every character up to the chat input limit including the final instruction", () => {
    const msg = "Finaliza con una tabla de resultados.".padStart(100_000, "字")
    const row = queueItem({ msg })
    expect(row.msg.length).toBe(msg.length)
    expect(writePersistedComposerQueue("user-a", [row])).toBe(true)
    const [saved] = readPersistedComposerQueue("user-a")
    expect(saved.msg).toBe(msg)
    expect(saved.paused).toBeUndefined()
  })

  it("keeps oversize or incomplete legacy work paused if any input cannot be restored", () => {
    const item = queueItem()
    const key = "sira:chat-composer-queue:v1:user-a"
    for (const mismatched of [
      { ...item, msg: "R".repeat(100_001) },
      { ...item, files: [{ tempId: "missing-attachment" }] },
      { ...item, files: [{ id: "accepted" }, { blob: "expired" }] },
    ]) {
      localStorage.setItem(key, JSON.stringify([mismatched]))
      expect(readPersistedComposerQueue("user-a")[0].paused).toBe(true)
    }
  })

  it("preserves FIFO order and idempotency keys per account", () => {
    const first = queueItem()
    const second = queueItem({ id: "queue-2", msg: "segunda tarea", idempotencyKey: "send-2" })

    expect(writePersistedComposerQueue("user-a", [first, second])).toBe(true)

    expect(readPersistedComposerQueue("user-a")).toEqual([first, second])
    expect(readPersistedComposerQueue("user-b")).toEqual([])
  })

  it("rejects queue records owned by another account", () => {
    window.localStorage.setItem(
      "sira:chat-composer-queue:v1:user-a",
      JSON.stringify([queueItem({ ownerId: "user-b" })]),
    )

    expect(readPersistedComposerQueue("user-a")).toEqual([])
  })

  it("refuses excess storage without deleting older accepted tasks", () => {
    const items = Array.from({ length: 50 }, (_, index) => queueItem({
      id: `queue-${index}`,
      msg: `${index}:`.padEnd(64 * 1024, "x"),
      idempotencyKey: `send-${index}`,
    }))

    const accepted = queueItem()
    expect(writePersistedComposerQueue("user-a", [accepted])).toBe(true)
    expect(writePersistedComposerQueue("user-a", items)).toBe(false)
    const raw = window.localStorage.getItem("sira:chat-composer-queue:v1:user-a") || ""
    const restored = readPersistedComposerQueue("user-a")

    expect(raw.length).toBeLessThanOrEqual(512 * 1024)
    expect(restored).toEqual([accepted])
  })

  it("clears every account queue on logout cleanup", () => {
    writePersistedComposerQueue("user-a", [queueItem()])
    writePersistedComposerQueue("user-b", [queueItem({ ownerId: "user-b" })])
    window.localStorage.setItem("unrelated-setting", "keep")

    clearPersistedComposerQueues()

    expect(readPersistedComposerQueue("user-a")).toEqual([])
    expect(readPersistedComposerQueue("user-b")).toEqual([])
    expect(window.localStorage.getItem("unrelated-setting")).toBe("keep")
  })
})


describe("queued message display projection", () => {
  it("shows pending prompts with files and stable identity without changing canonical history", () => {
    const current = [{ id: "answer", role: "ASSISTANT", content: "Trabajando", metadata: {} }]
    const pending = queueItem({ files: [{ id: "file-1", name: "informe.docx" }] })
    const original = JSON.stringify(current)
    const messages = projectQueuedComposerMessages({ items: [pending], ownerId: "user-a", chatId: "chat-a", messages: current })
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ id: pending.id, role: "USER", content: pending.msg, timestamp: pending.createdAt, queued: true, files: pending.files })
    expect(JSON.parse(messages[0].metadata)).toMatchObject({ idempotencyKey: pending.idempotencyKey })
    expect(JSON.stringify(current)).toBe(original)
  })

  it("filters by owner and chat and keeps separate turns with identical text", () => {
    const first = queueItem()
    const second = queueItem({ id: "queue-2", idempotencyKey: "send-2" })
    const items = [first, queueItem({ id: "other-user", ownerId: "user-b" }), second, queueItem({ id: "other-chat", chatId: "chat-b" })]
    expect(projectQueuedComposerMessages({ items, ownerId: "user-a", chatId: "chat-a", messages: [] }).map(message => message.id)).toEqual([first.id, second.id])
    expect(projectQueuedComposerMessages({ items, ownerId: "", chatId: "chat-a", messages: [] })).toEqual([])
  })

  it("reconciles accepted USER turns only by exact identity, not similar text or assistant placeholders", () => {
    const first = queueItem()
    const second = queueItem({ id: "queue-2", idempotencyKey: "send-2" })
    const third = queueItem({ id: "queue-3", idempotencyKey: "send-3" })
    const accepted = [
      { role: "user", content: "edited server text", metadata: JSON.stringify({ idempotencyKey: "send-1" }) },
      { role: "USER", content: "edited server text", metadata: { idempotencyKey: "send-2" } },
      { role: "ASSISTANT", metadata: { idempotencyKey: "send-3" } },
      { role: "USER", content: third.msg, metadata: "not-json" },
    ]
    expect(projectQueuedComposerMessages({ items: [first, second, third], ownerId: "user-a", chatId: "chat-a", messages: accepted }).map(message => message.id)).toEqual([third.id])
  })

  it("never binds a paused message recovered from an earlier session", () => {
    const pending = queueItem({ chatId: null, paused: true })
    const fresh = queueItem({ chatId: "temp-chat-1", id: "new-message" })
    expect(adoptUnboundComposerQueueItems([pending, fresh], "new", "temp-chat-1", "user-a")).toEqual({
      changed: true, items: [pending, { ...fresh, chatId: "new" }],
    })
  })

  it("shows an unbound prompt only in its matching new conversation", () => {
    const pending = queueItem({ chatId: null })
    expect(projectQueuedComposerMessages({ items: [pending], ownerId: "user-a", chatId: null, messages: [] })).toHaveLength(1)
    expect(projectQueuedComposerMessages({ items: [pending], ownerId: "user-a", chatId: "chat-a", messages: [] })).toEqual([])
  })
})

describe("queue loss prevention", () => {
  beforeEach(() => window.localStorage.clear())

  it("refuses more than fifty items instead of replacing the earliest turn", () => {
    const accepted = Array.from({ length: 50 }, (_, index) => queueItem({ id: `queue-${index}`, idempotencyKey: `send-${index}` }))
    expect(writePersistedComposerQueue("user-a", accepted)).toBe(true)
    expect(writePersistedComposerQueue("user-a", [...accepted, queueItem({ id: "excess" })])).toBe(false)
    expect(readPersistedComposerQueue("user-a")).toEqual(accepted)
  })

  it("keeps safe folder paths across queue persistence without retaining local paths", () => {
    const pending = queueItem({ files: [
      { id: "legal", name: "informe.docx", relativePath: "Documentos/Legal/informe.docx" },
      { id: "admin", name: "informe.docx", relativePath: "Documentos/Administracion/informe.docx" },
      { id: "invalid", name: "informe.docx", relativePath: "../informe.docx" },
      { id: "local", name: "informe.docx", relativePath: "/Users/luis/informe.docx" },
    ] })
    expect(writePersistedComposerQueue("user-a", [pending])).toBe(true)
    const files = readPersistedComposerQueue("user-a")[0].files
    expect(files.map(file => file.relativePath)).toEqual(["Documentos/Legal/informe.docx", "Documentos/Administracion/informe.docx", undefined, undefined])
  })
})


describe("failed queued turns", () => {
  beforeEach(() => window.localStorage.clear())

  it("preserves the failed turn's pause through reload, without blocking other chats", () => {
    const failed = queueItem({ paused: true })
    const next = queueItem({ id: "queue-2", idempotencyKey: "send-2" })
    const elsewhere = queueItem({ id: "queue-b", chatId: "chat-b", idempotencyKey: "send-b" })
    expect(writePersistedComposerQueue("user-a", [failed, next, elsewhere])).toBe(true)
    const restored = readPersistedComposerQueue("user-a")
    expect(restored).toEqual([failed, next, elsewhere])
    expect(isComposerQueueChatPaused(restored, "chat-a")).toBe(true)
    expect(isComposerQueueChatPaused(restored, "chat-b")).toBe(false)
  })

  it("does not resume the failed first turn when a later pending turn is edited or removed", () => {
    const failed = queueItem({ paused: true })
    const later = queueItem({ id: "queue-2", idempotencyKey: "send-2" })
    const items = [failed, later]
    expect(isComposerQueueChatPaused(items.filter(item => item.id !== later.id), "chat-a")).toBe(true)
    expect(isComposerQueueChatPaused(items.filter(item => item.id !== failed.id), "chat-a")).toBe(false)
  })
})

describe("attachment path, url, and downloadUrl sanitization in durable composer queue", () => {
  beforeEach(() => window.localStorage.clear())

  it("positive: preserves canonical app-relative asset URLs, normalizes same-origin asset URLs, and retains upload identity for resume", () => {
    const sameOriginUpload = `${window.location.origin}/uploads/user-qa/foto_ficticia.png`
    const item = queueItem({
      files: [
        {
          id: "upload-word-1",
          name: "Informe_Ficticio.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          size: 4096,
          url: "/uploads/user-qa/Informe_Ficticio.docx",
          relativePath: "Proyectos/Boreal/Informe_Ficticio.docx",
        },
        {
          id: "artifact:abcdef123456",
          name: "Informe_Ficticio.docx",
          url: "/api/agent/artifact/abcdef123456",
        },
        {
          id: "upload-img-1",
          name: "foto_ficticia.png",
          mimeType: "image/png",
          url: sameOriginUpload,
        },
        {
          id: "upload-img-2",
          name: "captura.png",
          url: "/api/images/img-ficticia-2",
        },
        {
          id: "upload-file-3",
          name: "anexo.docx",
          url: "/api/files/upload-file-3/content",
        },
        {
          id: "upload-job-4",
          name: "salida.docx",
          url: "/api/docs/jobs/job-qa-1/artifacts/art-qa-1",
        },
      ],
      documentEditTarget: {
        fileIds: ["upload-word-1"],
        followLatest: false,
        attachmentIds: ["upload-word-1"],
      },
    })

    expect(writePersistedComposerQueue("user-a", [item])).toBe(true)
    const restored = readPersistedComposerQueue("user-a")[0]
    expect(restored.files.map((f) => ({ id: f.id, url: f.url, relativePath: f.relativePath }))).toEqual([
      { id: "upload-word-1", url: "/uploads/user-qa/Informe_Ficticio.docx", relativePath: "Proyectos/Boreal/Informe_Ficticio.docx" },
      { id: "artifact:abcdef123456", url: "/api/agent/artifact/abcdef123456", relativePath: undefined },
      { id: "upload-img-1", url: "/uploads/user-qa/foto_ficticia.png", relativePath: undefined },
      { id: "upload-img-2", url: "/api/images/img-ficticia-2", relativePath: undefined },
      { id: "upload-file-3", url: "/api/files/upload-file-3/content", relativePath: undefined },
      { id: "upload-job-4", url: "/api/docs/jobs/job-qa-1/artifacts/art-qa-1", relativePath: undefined },
    ])
    expect(restored.documentEditTarget).toEqual({
      fileIds: ["upload-word-1"],
      followLatest: false,
      attachmentIds: ["upload-word-1"],
    })
  })

  it("negative: discards path, downloadUrl, and URLs with query/fragment, external origins, or unsafe schemes while keeping uploadFileId to resume", () => {
    const item = queueItem({
      files: [
        {
          fileId: "upload-qa-1",
          name: "Acta_Ficticia.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          size: 4180,
          path: "/Users/qa/Documents/Privado/Acta_Ficticia.docx",
          relativePath: "/Users/qa/Documents/Privado/Acta_Ficticia.docx",
          url: "/uploads/user-qa/Acta_Ficticia.docx?token=ficticio#frag",
          downloadUrl: "https://storage.ficticio.test/Acta_Ficticia.docx?X-Amz-Signature=deadbeef#top",
        },
        {
          id: "upload-qa-2",
          name: "Win_Ficticio.docx",
          path: "C:\\Users\\qa\\Privado\\Win_Ficticio.docx",
          url: `${window.location.origin}/uploads/user-qa/Win_Ficticio.docx?sig=123`,
          downloadUrl: "/api/agent/artifact/abcdef123456",
        },
        {
          id: "upload-qa-3",
          name: "Server_Ficticio.docx",
          path: "/srv/app/uploads/user-qa/Server_Ficticio.docx",
          url: `${window.location.origin}/uploads/user-qa/Server_Ficticio.docx#section`,
        },
      ],
    })

    expect(writePersistedComposerQueue("user-a", [item])).toBe(true)
    const rawStorage = window.localStorage.getItem("sira:chat-composer-queue:v1:user-a") || ""
    expect(rawStorage).not.toContain("/Users/qa")
    expect(rawStorage).not.toContain("C:\\\\Users")
    expect(rawStorage).not.toContain("/srv/app")
    expect(rawStorage).not.toContain("token=ficticio")
    expect(rawStorage).not.toContain("#frag")
    expect(rawStorage).not.toContain("deadbeef")
    expect(rawStorage).not.toContain("storage.ficticio.test")
    expect(rawStorage).not.toContain("downloadUrl")
    expect(rawStorage).not.toContain("\"path\"")

    const restored = readPersistedComposerQueue("user-a")[0]
    expect(restored.files).toHaveLength(3)
    for (const file of restored.files) {
      expect(file).not.toHaveProperty("path")
      expect(file).not.toHaveProperty("downloadUrl")
      expect(file).not.toHaveProperty("url")
      expect(file).not.toHaveProperty("relativePath")
    }
    // Durable backend identity and display metadata survive so resume keeps working.
    expect(restored.files[0]).toMatchObject({
      fileId: "upload-qa-1",
      name: "Acta_Ficticia.docx",
      size: 4180,
    })
  })

  it("negative: strips legacy/tampered path, downloadUrl, and unsafe url already present in localStorage on read", () => {
    window.localStorage.setItem(
      "sira:chat-composer-queue:v1:user-a",
      JSON.stringify([
        {
          id: "queue-tampered",
          ownerId: "user-a",
          chatId: "chat-a",
          msg: "edita el informe",
          idempotencyKey: "send-tampered",
          createdAt: "2026-12-18T00:00:00.000Z",
          files: [
            {
              id: "upload-legacy-1",
              name: "Informe.docx",
              path: "/Users/qa/secret.docx",
              url: "javascript:alert(1)",
              downloadUrl: "/uploads/user-qa/Informe.docx?token=leaked#hash",
            },
          ],
        },
      ]),
    )

    const restored = readPersistedComposerQueue("user-a")
    expect(restored).toHaveLength(1)
    expect(restored[0].files).toEqual([
      {
        id: "upload-legacy-1",
        name: "Informe.docx",
      },
    ])
  })

  it("negative: sanitizePersistedAttachmentUrl rejects external origins, traversal, control chars, and non-app schemes", () => {
    const rejected = [
      "",
      "   ",
      "/Users/qa/informe.docx",
      "C:\\Users\\qa\\informe.docx",
      "file:///Users/qa/informe.docx",
      "data:text/html,<script>alert(1)</script>",
      "blob:http://localhost:3000/1234-5678",
      "javascript:alert(1)",
      "//evil.example/uploads/user-a/informe.docx",
      "https://evil.example/uploads/user-a/informe.docx",
      "https://evil.example/api/agent/artifact/abcdef123456",
      "/uploads/user-a/../../etc/passwd",
      "/uploads/user-a/%2e%2e/secret.docx",
      "/uploads/user-a/foo%2fbar.docx",
      "/uploads/user-a/foo\\bar.docx",
      "/uploads/user-a/informe.docx?token=abc",
      "/uploads/user-a/informe.docx#frag",
      "/uploads/single-segment-only",
      "/api/agent/artifact/not-hex-id!",
      "/admin/internal/config",
      "/uploads/user-a/con espacio.docx",
      "/uploads/user-a/con\nlinea.docx",
    ]
    for (const candidate of rejected) {
      expect(sanitizePersistedAttachmentUrl(candidate), candidate).toBeUndefined()
    }
    expect(sanitizePersistedAttachmentUrl("/uploads/user-a/Informe%20Ficticio.docx")).toBe("/uploads/user-a/Informe%20Ficticio.docx")
    expect(sanitizePersistedAttachmentUrl("/api/agent/artifact/abcdef123456")).toBe("/api/agent/artifact/abcdef123456")
  })
})

describe("two independent new chats queue isolation across id assignment, reload, and send", () => {
  beforeEach(() => window.localStorage.clear())

  it("isolates two independent new chats with fictitious attachments through id assignment, reload, and delivery while conserving unresolved rows", () => {
    const ownerId = "user-qa-ficticio"
    const draftAlpha = createUnboundComposerQueueChatId("alpha-01")
    const draftBeta = createUnboundComposerQueueChatId("beta-02")
    const draftUnresolved = createUnboundComposerQueueChatId("unresolved-03")
    expect(isUnboundComposerQueueChatId(draftAlpha)).toBe(true)
    expect(isUnboundComposerQueueChatId(draftBeta)).toBe(true)
    expect(draftAlpha).not.toBe(draftBeta)

    const itemAlpha = createPersistedComposerQueueItem({
      id: "q-alpha-1",
      ownerId,
      chatId: draftAlpha,
      msg: "Edita el anexo Alpha ficticio",
      files: [{ id: "upload-alpha-1", name: "Anexo_Alpha_Ficticio.docx", url: "/uploads/user-qa/Anexo_Alpha_Ficticio.docx" }],
      idempotencyKey: "idem-alpha-1",
    })
    const itemBeta = createPersistedComposerQueueItem({
      id: "q-beta-1",
      ownerId,
      chatId: draftBeta,
      msg: "Edita el anexo Beta ficticio",
      files: [{ id: "upload-beta-1", name: "Anexo_Beta_Ficticio.docx", url: "/uploads/user-qa/Anexo_Beta_Ficticio.docx" }],
      idempotencyKey: "idem-beta-1",
    })
    const itemUnresolvedTemp = createPersistedComposerQueueItem({
      id: "q-unresolved-temp",
      ownerId,
      chatId: draftUnresolved,
      msg: "Borrador sin ID asignado",
      files: [{ id: "upload-gamma-1", name: "Borrador_Gamma_Ficticio.docx", url: "/uploads/user-qa/Borrador_Gamma_Ficticio.docx" }],
      idempotencyKey: "idem-unresolved-temp",
    })
    const itemUnresolvedNull = createPersistedComposerQueueItem({
      id: "q-unresolved-null",
      ownerId,
      chatId: null,
      msg: "Fila legacy nula sin resolver",
      files: [{ id: "upload-delta-1", name: "Legacy_Delta_Ficticio.docx" }],
      idempotencyKey: "idem-unresolved-null",
    })

    // Simulate two independent tabs appending concurrently without clobbering each other
    expect(appendPersistedComposerQueueItem(ownerId, itemAlpha, []).persisted).toBe(true)
    expect(appendPersistedComposerQueueItem(ownerId, itemBeta, []).persisted).toBe(true)
    expect(appendPersistedComposerQueueItem(ownerId, itemUnresolvedTemp, []).persisted).toBe(true)
    expect(appendPersistedComposerQueueItem(ownerId, itemUnresolvedNull, []).persisted).toBe(true)

    // Assign real ID to Chat Alpha only
    const afterAlphaId = adoptPersistedComposerQueueItems(ownerId, "chat-real-alpha", draftAlpha, [])
    expect(afterAlphaId.changed).toBe(true)
    expect(afterAlphaId.persisted).toBe(true)

    // Reload from localStorage: Alpha bound, Beta and unresolved rows conserved
    const afterReload1 = readPersistedComposerQueue(ownerId)
    expect(afterReload1.map((i) => [i.id, i.chatId, i.files[0]?.id])).toEqual([
      ["q-alpha-1", "chat-real-alpha", "upload-alpha-1"],
      ["q-beta-1", draftBeta, "upload-beta-1"],
      ["q-unresolved-temp", draftUnresolved, "upload-gamma-1"],
      ["q-unresolved-null", null, "upload-delta-1"],
    ])
    expect(projectQueuedComposerMessages({ items: afterReload1, ownerId, chatId: "chat-real-alpha", messages: [] }).map((m) => m.id)).toEqual(["q-alpha-1"])
    expect(projectQueuedComposerMessages({ items: afterReload1, ownerId, chatId: draftBeta, messages: [] }).map((m) => m.id)).toEqual(["q-beta-1"])

    // Assign real ID to Chat Beta without disturbing Alpha or unresolved rows
    const afterBetaId = adoptPersistedComposerQueueItems(ownerId, "chat-real-beta", draftBeta, [])
    expect(afterBetaId.changed).toBe(true)

    // Reload again from localStorage before delivery
    const afterReload2 = readPersistedComposerQueue(ownerId)
    const deliveriesByChat = new Map<string, Array<{ id: string; fileIds: unknown[] }>>()
    for (const chatId of ["chat-real-alpha", "chat-real-beta"]) {
      const due = afterReload2.filter((item) => item.chatId === chatId)
      for (const item of due) {
        const list = deliveriesByChat.get(chatId) || []
        list.push({ id: item.id, fileIds: item.files.map((f) => f.id) })
        deliveriesByChat.set(chatId, list)
        removePersistedComposerQueueItem(ownerId, item.id, [])
      }
    }

    expect(deliveriesByChat.get("chat-real-alpha")).toEqual([{ id: "q-alpha-1", fileIds: ["upload-alpha-1"] }])
    expect(deliveriesByChat.get("chat-real-beta")).toEqual([{ id: "q-beta-1", fileIds: ["upload-beta-1"] }])

    // Unresolved rows remain conserved after both resolved chats send and reload
    const remaining = readPersistedComposerQueue(ownerId)
    expect(remaining.map((i) => [i.id, i.chatId, i.files[0]?.id])).toEqual([
      ["q-unresolved-temp", draftUnresolved, "upload-gamma-1"],
      ["q-unresolved-null", null, "upload-delta-1"],
    ])
  })

  it("negative: never adopts across real chats, temp targets, mismatched draft ids, or empty storage resurrection", () => {
    const ownerId = "user-qa-ficticio"
    const draftA = createUnboundComposerQueueChatId("neg-a")
    const draftB = createUnboundComposerQueueChatId("neg-b")
    const itemA = createPersistedComposerQueueItem({
      id: "neg-q-a",
      ownerId,
      chatId: draftA,
      msg: "Prompt A",
      files: [{ id: "file-neg-a", name: "A.docx" }],
      idempotencyKey: "idem-neg-a",
    })
    const itemB = createPersistedComposerQueueItem({
      id: "neg-q-b",
      ownerId,
      chatId: draftB,
      msg: "Prompt B",
      files: [{ id: "file-neg-b", name: "B.docx" }],
      idempotencyKey: "idem-neg-b",
    })
    const itemExisting = createPersistedComposerQueueItem({
      id: "neg-q-existing",
      ownerId,
      chatId: "chat-existing-1",
      msg: "Prompt Existing",
      files: [{ id: "file-neg-ex", name: "Ex.docx" }],
      idempotencyKey: "idem-neg-ex",
    })
    const itemNull = createPersistedComposerQueueItem({
      id: "neg-q-null",
      ownerId,
      chatId: null,
      msg: "Prompt Null",
      files: [{ id: "file-neg-null", name: "Null.docx" }],
      idempotencyKey: "idem-neg-null",
    })

    // 1. Real -> Real must NEVER adopt any item (neither real nor unbound)
    const realToReal = adoptUnboundComposerQueueItems([itemA, itemB, itemExisting, itemNull], "chat-existing-2", "chat-existing-1")
    expect(realToReal.changed).toBe(false)
    expect(realToReal.items.map((i) => i.chatId)).toEqual([draftA, draftB, "chat-existing-1", null])

    // 2. Target that is itself unbound/empty must NEVER adopt
    expect(adoptUnboundComposerQueueItems([itemA], "temp-chat-target", draftA).changed).toBe(false)
    expect(adoptUnboundComposerQueueItems([itemA], "   ", draftA).changed).toBe(false)

    // 3. Adopting null must NEVER hijack temp-chat-* items
    const nullOnly = adoptUnboundComposerQueueItems([itemA, itemB, itemNull], "chat-real-null", null)
    expect(nullOnly.changed).toBe(true)
    expect(nullOnly.items.map((i) => [i.id, i.chatId])).toEqual([
      ["neg-q-a", draftA],
      ["neg-q-b", draftB],
      ["neg-q-null", "chat-real-null"],
    ])

    // 4. Pausing Chat A in storage must not pause Chat B or drop Chat B
    writePersistedComposerQueue(ownerId, [itemA, itemB])
    const paused = pausePersistedComposerQueueItem(ownerId, itemA.id, [itemA])
    expect(paused.persisted).toBe(true)
    const restoredAfterPause = readPersistedComposerQueue(ownerId)
    expect(isComposerQueueChatPaused(restoredAfterPause, draftA)).toBe(true)
    expect(isComposerQueueChatPaused(restoredAfterPause, draftB)).toBe(false)
    expect(restoredAfterPause).toHaveLength(2)

    // 5. Removing itemA and itemB leaves localStorage empty; appending a brand-new item
    // from a tab with stale in-memory fallback must NOT resurrect delivered items.
    removePersistedComposerQueueItem(ownerId, itemA.id, [itemA, itemB])
    removePersistedComposerQueueItem(ownerId, itemB.id, [itemB])
    expect(window.localStorage.getItem(composerQueueStorageKey(ownerId)!)).toBeNull()
    const fresh = createPersistedComposerQueueItem({
      id: "neg-q-fresh",
      ownerId,
      chatId: "chat-real-fresh",
      msg: "Nuevo turno limpio",
      files: [],
      idempotencyKey: "idem-fresh",
    })
    const appended = appendPersistedComposerQueueItem(ownerId, fresh, [itemA, itemB])
    expect(appended.persisted).toBe(true)
    expect(readPersistedComposerQueue(ownerId).map((i) => i.id)).toEqual(["neg-q-fresh"])
  })
})

describe("queued workspace choices", () => {
  beforeEach(() => window.localStorage.clear())

  it("retains the selected version, sender choices and original key together on reload", () => {
    const documentEditTarget = { fileIds: ["artifact:abcd1234"], attachmentIds: [], followLatest: false }
    const choices = { workspaceMode: "chat" as const, skills: ["docx"] }
    const task = queueItem({ chatId: "temp-chat-1", documentEditTarget, choices })
    const home = queueItem({ chatId: null, id: "home", idempotencyKey: "home-key" })
    expect(writePersistedComposerQueue("user-a", [task, home])).toBe(true)
    const { items } = adoptPersistedComposerQueueItems("user-a", "new", task.chatId)
    expect(items).toEqual([{ ...task, chatId: "new" }, home])
    expect(readPersistedComposerQueue("user-a")).toEqual(items)
  })

  it("pauses a partial or missing document target instead of silently using the current file", () => {
    const good = { fileIds: ["first"], attachmentIds: [], followLatest: true }
    for (const documentEditTarget of [null, {}, { ...good, fileIds: ["first", "bad id"] },
      { ...good, attachmentIds: ["discard me"] }, { ...good, fileIds: ["bad id"] }]) {
      localStorage.setItem(composerQueueStorageKey("user-a")!, JSON.stringify([{ ...queueItem(), documentEditTarget }]))
      const [row] = readPersistedComposerQueue("user-a")
      expect(row.paused).toBe(true)
      expect(row.idempotencyKey).toBe("send-1")
    }
  })

  it("does not replace unreadable history or revive an already removed draft during legacy adoption", () => {
    const key = composerQueueStorageKey("user-a")!
    const old = queueItem({ chatId: "temp-chat-alpha" })
    const fresh = queueItem({ id: "new", idempotencyKey: "different" })
    localStorage.setItem(key, "{")
    expect(appendPersistedComposerQueueItem("user-a", fresh).persisted).toBe(false)
    expect(localStorage.getItem(key)).toBe("{")
    localStorage.removeItem(key)
    expect(adoptPersistedComposerQueueItems("user-a", "chat-a", old.chatId, [old]).changed).toBe(false)
    expect(pausePersistedComposerQueueItem("user-a", old.id, [old]).items).toEqual([])
    expect(localStorage.getItem(key)).toBeNull()
  })

  it("retains only known unsaved follow-ups when the legacy writer regains storage", () => {
    const key = composerQueueStorageKey("user-a")!
    const alpha = queueItem({ chatId: "temp-chat-alpha" })
    const beta = queueItem({ id: "beta", chatId: "temp-chat-beta", idempotencyKey: "beta-key" })
    const stale = queueItem({ id: "gone", chatId: alpha.chatId, idempotencyKey: "gone-key" })
    localStorage.setItem(key, "{")
    const first = appendPersistedComposerQueueItem("user-a", alpha)
    expect(first.persisted).toBe(false)
    localStorage.removeItem(key)
    const next = appendPersistedComposerQueueItem("user-a", beta, [...first.items, stale])
    expect(next.items).toEqual([alpha, beta])
    expect(next.persisted).toBe(true)
    const confirmed = adoptPersistedComposerQueueItems("user-a", "confirmed", alpha.chatId, next.items)
    expect(confirmed.items).toEqual([{ ...alpha, chatId: "confirmed" }, beta])
    expect(removePersistedComposerQueueItem("user-a", alpha.id, confirmed.items).persisted).toBe(true)
    expect(adoptPersistedComposerQueueItems("user-a", "other", alpha.chatId, first.items).changed).toBe(false)
    expect(readPersistedComposerQueue("user-a")).toEqual([beta])
  })

  it("does not let a legacy writer adopt a peer's lease or remove a turn awaiting delivery", () => {
    const leased = { ...queueItem({ chatId: "temp-chat-alpha" }), tabLease: "11111111-1111-4111-8111-111111111111" }
    const waiting = { ...queueItem({ id: "waiting", idempotencyKey: "wait" }), dispatching: true as const }
    expect(writePersistedComposerQueue("user-a", [leased, waiting])).toBe(true)
    expect(adoptPersistedComposerQueueItems("user-a", "other", leased.chatId).changed).toBe(false)
    expect(removePersistedComposerQueueItem("user-a", leased.id).persisted).toBe(false)
    expect(removePersistedComposerQueueItem("user-a", waiting.id).persisted).toBe(false)
    expect(pausePersistedComposerQueueItem("user-a", leased.id).persisted).toBe(false)
    expect(readPersistedComposerQueue("user-a")).toEqual([leased, waiting])
  })

  it("keeps turn choices across reload without persisting permissions or arbitrary state", () => {
    const options = {
      model: "claude-opus-5", effort: "high",
      workspaceMode: "chat" as const, webSearchMode: "dedicated" as const,
      skills: ["docx", "docx", "report-2026", "pptx", "xlsx"], pinnedAppIds: ["pin1", "pin2"],
      permission: "full", fabricated: "not-for-storage", connections: ["never"],
    }
    const task = queueItem({ choices: options })
    options.skills[0] = "never"
    expect(writePersistedComposerQueue("user-a", [task])).toBe(true)
    const [again] = readPersistedComposerQueue("user-a")
    expect(again.choices).toEqual({
      model: "claude-opus-5", effort: "high", workspaceMode: "chat", webSearchMode: "dedicated", skills: ["docx", "report-2026", "pptx"], pinnedAppIds: ["pin1", "pin2"],
    })
    expect(readPersistedComposerQueue("user-b")).toEqual([])
    expect(again.idempotencyKey).toBe("send-1")
  })

  it("saves only an equality token and pauses a corrupted setting instead of replaying it", () => {
    const version = "361b93e6-d62b-40fc-aad9-7b984c557ec5"
    const first = queueItem({ choices: { accessRevision: version } })
    const invalid = queueItem({ id: "queue-2", choices: { accessRevision: "full" } })
    expect(writePersistedComposerQueue("user-a", [first, invalid])).toBe(true)
    const [stored, blocked] = readPersistedComposerQueue("user-a")
    expect(stored.choices).toEqual({ accessRevision: version })
    expect(blocked.choices).toEqual({})
    expect(blocked.paused).toBe(true)
    expect(JSON.stringify(blocked)).not.toContain("full")
  })

  it("offers the first blocked item before any later entry and never offers other owners or claims", () => {
    const items = [
      queueItem({ id: "b", ownerId: "user-b", paused: true }),
      queueItem({ id: "b2", chatId: "chat-b", paused: true }),
      queueItem({ id: "block", paused: true }),
      queueItem({ id: "third" }), queueItem({ id: "last" }),
    ]
    expect(editableQueueIndex(items, "user-a", "chat-a", new Set())).toBe(2)
    expect(editableQueueIndex(items, "user-a", "chat-a", new Set(["block"]))).toBe(4)
    expect(editableQueueIndex(items, "user-a", "chat-a", new Set(["block", "last"]))).toBe(3)
    expect(editableQueueIndex(items, "user-a", "other", new Set())).toBe(-1)
    expect(editableQueueIndex(items, "other", "chat-a", new Set())).toBe(-1)
  })

  it("drops malformed turn settings and rejects inline data as a skill or app id", () => {
    const item = queueItem({ choices: {
      workspaceMode: "other", webSearchMode: "anything", skills: ["../hidden", "https://example.test", 1, "a".repeat(129)],
      workMode: "true", pinnedAppIds: [null, ""], model: { name: "x" }, effort: "x".repeat(201) } as any })
    expect(item.choices).toEqual({})
  })

  it("does not attach a different account's pending work or another temporary conversation", () => {
    const items = [queueItem({ chatId: "temp-chat-1" }), queueItem({ chatId: "temp-chat-2", id: "2" }),
      queueItem({ chatId: null, id: "3", ownerId: "user-b" }), queueItem({ chatId: "real", id: "4" })]
    const { items: bound } = adoptUnboundComposerQueueItems(items, "new", "temp-chat-1", "user-a")
    expect(bound.map(item => item.chatId)).toEqual(["new", "temp-chat-2", null, "real"])
  })

  it("binds just the exact temporary follow-ups after navigation, keeping order and queued skills", () => {
    const temporary = "temp-chat-123"
    const items = [temporary, null, temporary, "temp-chat-2", temporary, temporary].map((chatId, index) =>
      queueItem({
        id: "q" + index, chatId, idempotencyKey: "key-" + index, ownerId: index === 4 ? "user-b" : "user-a",
        paused: index === 5 ? true : undefined, choices: { skills: [index === 1 ? "agua" : "solar"] },
      }))
    const { items: bound } = adoptUnboundComposerQueueItems(items, "real", temporary, "user-a", false)
    expect(bound).toEqual(items.map((item, index) => [0, 2].includes(index) ? { ...item, chatId: "real" } : item))
    const normal = adoptUnboundComposerQueueItems(items, "real", temporary, "user-a")
    expect(normal.items[1]).toEqual({ ...items[1], chatId: "real" })
  })
})
