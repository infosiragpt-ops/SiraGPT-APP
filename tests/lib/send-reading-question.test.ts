import { describe, expect, it, vi } from "vitest"
import type { Chat } from "@/lib/chat-context-integrated"
import { sendReadingQuestion } from "@/lib/chat/send-reading-question"

type Options = Parameters<typeof sendReadingQuestion>[0]

function fixture() {
  const chat = { id: "one", userId: "owner" } as Chat
  const selected = { id: null as string | null, current: true }
  const done = vi.fn()
  const create = vi.fn<Options["createNewChat"]>(async (_type, _title, _files, opts) => {
    await Promise.resolve()
    if (opts?.shouldSelect?.()) opts.onCreated?.(chat.id)
    return chat
  })
  const send = vi.fn<Options["addMessage"]>(async () => true)
  const options: Options = {
    chat: null, owner: "owner", selectedChatId: () => selected.id,
    key: "key", revision: "access", unboundChatId: "temp-chat-one", sending: new Set(), createNewChat: create, addMessage: send,
    request: { prompt: "body + evidence", excerpts: [], question: "question" },
    beginCreation: () => done, canSend: () => selected.current,
    onSelect: id => { selected.id = id },
  }
  return { options, chat, selected, done, send, create }
}

describe("reader question dispatch", () => {
  it("latches before a new chat resolves, creates one chat from the question and sends its evidence once", async () => {
    const { options, send, done, chat, create } = fixture()
    const first = sendReadingQuestion(options)
    expect(options.sending.has(options.unboundChatId)).toBe(true)
    expect(await sendReadingQuestion(options)).toBe("cancelled")
    expect(await first).toBe("sent")
    expect(create).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledWith("text", "question", [], expect.objectContaining({
      skipInitialProcessing: true, idempotencyKey: "key",
    }))
    expect(send).toHaveBeenCalledExactlyOnceWith("body + evidence", [], chat, false, "text", {
      answerOnly: true, readingExcerpts: true, workspaceMode: "chat", accessRevision: "access",
      preserveComposerAttachments: true, idempotencyKey: "key",
    })
    expect(options.sending.size).toBe(0)
    expect(done).toHaveBeenCalledOnce()
  })

  it("admits a fresh visit while another first turn is waiting for its server ID", async () => {
    const { options, create, send } = fixture()
    options.sending.add("temp-chat-previous")
    expect(await sendReadingQuestion(options)).toBe("sent")
    expect(create).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
    expect([...options.sending]).toEqual(["temp-chat-previous"])
  })

  it("preserves another chat, draft or account during creation", async () => {
    for (const change of ["navigation", "session", "draft"]) {
      const { options, selected, send, done } = fixture()
      const request = sendReadingQuestion(options)
      if (change === "navigation") selected.id = "two"
      else selected.current = false
      expect(await request).toBe("cancelled")
      expect(selected.id).toBe(change === "navigation" ? "two" : null)
      expect(send).not.toHaveBeenCalled()
      expect(options.sending.size).toBe(0)
      expect(done).toHaveBeenCalledOnce()
    }
  })

  it("never posts to an unselected, foreign or already busy destination", async () => {
    for (const change of ["mismatch", "busy", "foreign", "lost", "unconfirmed"]) {
      const { options, selected, send, create, chat } = fixture()
      if (change === "busy") options.sending.add(chat.id)
      create.mockImplementationOnce(async (_type, _title, _files, opts) => {
        if (change !== "unconfirmed") opts?.onCreated?.(chat.id)
        if (change === "lost") selected.id = "two"
        return { ...chat, ...(change === "foreign" && { userId: "different" }), ...(change === "mismatch" && { id: "other" }) }
      })
      expect(await sendReadingQuestion(options)).toBe("cancelled")
      expect(send).not.toHaveBeenCalled()
      expect([...options.sending]).toEqual(change === "busy" ? ["one"] : [])
    }
  })

  it("does not release a new request over the same target while the first is streaming", async () => {
    const { options, send, selected, chat, create } = fixture()
    selected.id = chat.id
    options.chat = chat
    let finish!: (ok: boolean) => void
    send.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const first = sendReadingQuestion(options)
    expect(await sendReadingQuestion(options)).toBe("cancelled")
    finish(false)
    expect(await first).toBe("failed")
    expect(send).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
    expect(options.sending.size).toBe(0)
  })

  it("cleans up both latches after a transport failure, without replaying anything", async () => {
    const { options, send, create } = fixture()
    send.mockRejectedValueOnce(new Error("connection"))
    await expect(sendReadingQuestion(options)).rejects.toThrow("connection")
    expect(send).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledOnce()
    expect(options.sending.size).toBe(0)
  })
})
