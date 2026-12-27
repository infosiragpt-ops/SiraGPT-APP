import { afterEach, describe, expect, it } from "vitest"
import { createPersistedComposerQueueItem, type PersistedComposerQueueItem as Row } from "@/lib/chat/composer-queue"
import { clearComposerSessions, writeComposerPermission } from "@/lib/chat/composer-session"
import { composeTurn, waitingTurn, type TurnPicker } from "@/lib/chat/turn-request"

const catalog = [
  { name: "gpt-6-luna", provider: "OpenAI", type: "TEXT", isActive: true },
  { name: "deepseek-v4-flash", provider: "DeepSeek", type: "TEXT", isActive: true },
]
const picker: TurnPicker = { model: "gpt-6-luna", provider: "OpenAI", effort: "medium", catalog }
const talk = [{ role: "USER", content: "Explica la célula" }, { role: "ASSISTANT", content: "Es la unidad de la vida." }]
const row = (msg: string, more: Partial<Row> = {}) => createPersistedComposerQueueItem({
  id: "queued-1", ownerId: "ana", chatId: "chat", msg, files: [], idempotencyKey: "turn-1", ...more,
})
const word = { id: "file-1", name: "tesis.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }

describe("the request of a message that waits", () => {
  afterEach(() => { clearComposerSessions(); localStorage.clear() })

  it("keeps the model, the effort and the tools it was written with", async () => {
    const item = row("¿Y qué es el núcleo celular?", { choices: {
      model: "deepseek-v4-flash", effort: "high", webSearchMode: "dedicated", skills: ["resumen"], pinnedAppIds: ["gmail"], workspaceMode: "chat",
    } })
    expect(await waitingTurn(item, talk, picker)).toEqual({ to: "answer", request: expect.objectContaining({
      prompt: item.msg, chatId: "chat", idempotencyKey: "turn-1", streamId: "queued-1",
      model: "deepseek-v4-flash", provider: "DeepSeek", reasoningEffort: "high",
      webSearchMode: "dedicated", skills: ["resumen"], pinnedAppIds: ["gmail"], workspaceMode: "chat",
      // Nobody read it: the picked model says if it wants a picture.
      pictureIntent: "ask",
    }) })
  })

  it("one written with a model that is no longer active leaves with the picker's", async () => {
    const turn = await waitingTurn(row("¿Y el núcleo?", { choices: { model: "retired", effort: "high" } }), talk, picker)
    expect(turn?.request).toMatchObject({ model: "gpt-6-luna", provider: "OpenAI", reasoningEffort: "medium" })
  })

  it("is the one its page would make", async () => {
    writeComposerPermission("read", "ana")
    const item = row("¿Qué conclusiones saca este informe sobre la célula?", { files: [word] })
    const turn = await waitingTurn(item, talk, picker)
    const { envelope, fileIds } = composeTurn({
      content: item.msg, files: item.files, messages: talk, owner: "ana", picker, choices: { pictureIntent: "ask" },
    })
    expect(turn?.request).toMatchObject({ ...envelope, files: fileIds })
    expect(fileIds).toEqual(["file-1"])
  })

  it("asks for a new document where its page would, and for a change of one in the chat that has it", async () => {
    const asked = await waitingTurn(row("crea un word con un resumen de la célula", { files: [word], choices: { skills: ["docx"] } }), talk, picker)
    expect(asked).toMatchObject({ to: "document", request: {
      chatId: "chat", idempotencyKey: "turn-1", streamId: "queued-1", model: "gpt-6-luna", skills: ["docx"], attachmentIds: ["file-1"],
    } })
    expect(String((asked?.request as { prompt?: string }).prompt)).toContain("crea un word con un resumen de la célula")
    for (const prompt of ["cámbialo a color rosado", "la misma ppt pero más corta", "edita la presentación y agrega una lámina de costos"]) {
      expect(await waitingTurn(row(prompt), talk, picker)).toMatchObject({ to: "answer", request: { prompt } })
    }
  })

  // «en rosado» after a presentation changes it: the server has the conversation and says what a short message needs.
  it("leaves with its tools however short it is, unless the person chose an answer only", async () => {
    for (const prompt of ["en rosado", "sí", "los dos", "Ejecútalo", "ahora en inglés", "gracias"]) {
      expect(composeTurn({ content: prompt, messages: talk, owner: "ana", picker }).envelope).not.toHaveProperty("disableAgentic")
      expect((await waitingTurn(row(prompt), talk, picker))?.request).not.toHaveProperty("disableAgentic")
    }
    expect(composeTurn({ content: "en rosado", messages: talk, owner: "ana", picker, choices: { answerOnly: true } }).envelope).toMatchObject({ disableAgentic: true })
  })

  it("«resúmelo» after a document brings that document", async () => {
    const messages = [{ role: "USER", content: "Mira este informe", files: [word] }, { role: "ASSISTANT", content: "Listo." }]
    const { fileIds, attachedIds } = composeTurn({ content: "Resume el documento", messages, owner: "ana", picker })
    expect({ fileIds, attachedIds }).toEqual({ fileIds: ["file-1"], attachedIds: [] })
    expect(composeTurn({ content: "Resume el documento", messages, owner: "ana", picker, ownFilesOnly: true }).fileIds).toEqual([])
  })
})
