import { describe, expect, it } from "vitest"
import { adoptCloudTask, cloudTaskReceipt, localTaskCard } from "@/lib/chat/cloud-task"
import { findRecoveredAgentAssistantIndex } from "@/lib/agent-task-message-recovery"

const receipt = { taskId: "t1", chatId: "c1", userMessageId: "u1", assistantMessageId: "a1", content: localTaskCard("Generando audio") }
const row = (id: string, role: string, content = id) => ({ id, role, content })

describe("cloud task", () => {
  it("reads a receipt only when the server saved the task", () => {
    expect(cloudTaskReceipt(receipt)).toEqual(receipt)
    for (const other of [null, undefined, {}, { content: "```x" }, { ...receipt, assistantMessageId: null }]) expect(cloudTaskReceipt(other)).toBeNull()
  })

  it("turns the painted pair into the saved one and leaves the rest alone", () => {
    const old = [row("q0", "USER"), row("a0", "ASSISTANT")]
    const messages = adoptCloudTask([...old, row("msg-user-1", "USER", "Hola"), row("msg-ai-2", "ASSISTANT")], receipt, "msg-ai-2")
    expect(messages.map((message) => message.id)).toEqual(["q0", "a0", "u1", "a1"])
    expect(messages[0]).toBe(old[0])
    expect(messages[2].content).toBe("Hola")
    // The chat finds its task in the card, as it does after a reload.
    expect(findRecoveredAgentAssistantIndex(messages, { chatId: "c1", taskId: "t1" })).toBe(3)
  })

  it("never repeats a message the chat has already read from the server", () => {
    const messages = [row("u1", "USER", "Hola"), row("a1", "ASSISTANT"), row("msg-user-1", "USER", "Hola"), row("msg-ai-2", "ASSISTANT")]
    expect(adoptCloudTask(messages, receipt, "msg-ai-2").map((message) => message.id)).toEqual(["u1", "a1"])
    expect(adoptCloudTask(messages, receipt, "gone")).toBe(messages)
  })

  it("closes the card with its reason when the work could not start", () => {
    const card = (text: string) => JSON.parse(text.split("\n")[1])
    expect(card(localTaskCard("Componiendo música"))).toMatchObject({ done: false, steps: [{ label: "Componiendo música", status: "running" }] })
    expect(card(localTaskCard("Componiendo música", "Sin plan"))).toMatchObject({ done: true, error: "Sin plan", steps: [{ status: "error" }] })
  })
})
