import { describe, expect, it, vi } from "vitest"
import { createAgentTraceHandlers, extractAgentTrace, settledTrace } from "@/lib/chat/agent-trace-events"
import type { Chat, Message } from "@/lib/chat-context-integrated"

const start = (id: string, seq: number, blockIndex: number, name = "write_file") =>
  ({ type: "tool_call_start" as const, id, seq, blockIndex, name })
const ask = (id: string, seq: number, blockIndex: number, name = "write_file") =>
  ({ type: "permission_request" as const, id, seq, blockIndex, name, permissionId: "permit-" + id })
const allow = (id: string, seq: number, blockIndex: number) =>
  ({ type: "permission_resolved" as const, id, seq, blockIndex, decision: "allow", permissionId: "permit-" + id })
const execute = (id: string, seq: number, blockIndex: number) =>
  ({ type: "tool_executing" as const, id, seq, blockIndex })
const result = (id: string, seq: number, blockIndex: number) =>
  ({ type: "tool_result" as const, id, seq, blockIndex })
const done = (seq: number) => ({ type: "agent_done" as const, seq, toolCalls: 2, durationMs: 540 })

function setup(onMemoryChange?: () => void) {
  const original: Message = { id: "msg", chatId: "chat", content: "Respuesta", role: "ASSISTANT", timestamp: "" }
  let chat: Chat | null = { id: "chat", messages: [{ ...original, id: "other" }, original] } as Chat
  let cancelled = false
  const onNavigate = vi.fn()
  const setChat = vi.fn((updater: (prev: Chat | null) => Chat | null) => {
    const prior = chat
    chat = updater(prior)
    expect(updater(prior)).toEqual(chat)
    expect(chat?.messages[0]?.agentSteps).toBeUndefined()
  })
  const handlers = createAgentTraceHandlers({
    setChat, onMemoryChange, conversationId: "chat", messageId: "msg", onNavigate, isCancelled: () => cancelled,
  })
  return { event: handlers.onAgentEvent, finish: handlers.onAgentEnd, cancel: () => { cancelled = true },
    message: () => chat!.messages[1], writes: setChat, onNavigate,
    switchChat: () => { chat = { ...chat!, id: "another" } } }
}

describe("per-turn agent events", () => {
  it("keeps the approval text out of steps and refreshes only once after a successful memory tool", () => {
    const onChange = vi.fn()
    const { event, message } = setup(onChange)
    const args = JSON.stringify({ text: "Dato privado simulado" })
    event({ ...start("a", 1, 1, "memory_write"), args })
    event({ ...ask("a", 2, 1, "memory_write"), args })
    expect(message().agentPermission?.args).toBe(args)
    expect(JSON.stringify(message().agentSteps)).not.toContain("privado")
    event(allow("a", 3, 1))
    event(execute("a", 4, 1))
    expect(onChange).not.toHaveBeenCalled()
    event(result("a", 5, 1))
    event(result("a", 6, 1))
    event(start("b", 7, 2, "memory_forget"))
    event({ ...result("b", 8, 2), isError: true })
    event(start("c", 9, 3, "memory_read_topic"))
    event(result("c", 10, 3))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(message())).not.toContain("privado")
  })

  it.each(["computer_screenshot", "computer_type", "computer_keypress", "computer_click", "computer_scroll",
    "browser_click", "browser_type", "browser_scroll", "project_read", "project_write", "project_edit", "project_exec",
    "project_preview_start", "project_open_pull_request"])("keeps %s arguments in the unresolved review only", name => {
    const { event, message } = setup()
    const args = JSON.stringify({ text: "Ciudad Ficticia 71" })
    event({ ...start("a", 1, 1, name), args })
    event({ ...ask("a", 2, 1, name), args })
    expect(message().agentPermission?.args).toBe(args)
    expect(JSON.stringify(message().agentSteps)).not.toContain("Ficticia")
    event(allow("a", 3, 1))
    event(execute("a", 4, 1))
    event(result("a", 5, 1))
    event(done(6))
    expect(JSON.stringify(message())).not.toContain("Ficticia")
  })

  it("keeps independent pending permissions, presents oldest first, and orders steps by block", () => {
    const { event, message } = setup()
    event(start("b", 1, 2))
    event(start("a", 2, 1))
    event(ask("b", 4, 2))
    event(ask("a", 3, 1))
    expect(message().agentPermission?.permissionId).toBe("permit-a")
    expect(message().agentRun?.status).toBe("waiting_approval")
    expect(message().agentSteps?.map(s => s.id)).toEqual(["a", "b"])
    const first = message()
    event({ ...allow("a", 55, 1), permissionId: "permit-b" })
    event(allow("a", 45, 2))
    event(allow("a", 2, 1))
    expect(message()).toBe(first)
    event(allow("a", 5, 1))
    event(execute("a", 6, 1))
    event(result("a", 7, 1))
    expect(message().agentPermission?.permissionId).toBe("permit-b")
    expect(message().agentRun?.status).toBe("waiting_approval")
    expect(first.agentPermission?.permissionId).toBe("permit-a")
    event({ ...allow("b", 8, 2), decision: "deny" })
    expect(message().agentPermission).toBeNull()
    expect(message().agentSteps?.map(s => s.status)).toEqual(["completed", "denied"])
    expect(message().agentRun?.status).toBe("running")
    expect(message().content).toBe("Respuesta")
  })

  it("does not dismiss the visible request if its sibling finishes or resolves", () => {
    const { event, message } = setup()
    event(ask("a", 1, 1))
    event(ask("b", 2, 2))
    event(allow("b", 3, 2))
    event(result("b", 4, 2))
    event(ask("b", 5, 2))
    expect(message().agentPermission?.permissionId).toBe("permit-a")
    event(result("a", 6, 1))
    expect(message().agentPermission).toBeNull()
    expect(message().agentRun?.status).toBe("running")
  })

  it("never regresses a step, replays a decision or mixes late frames into a closed run", () => {
    const { event, message, finish } = setup()
    event({ ...result("a", 4, 1), name: "read_file", isError: true })
    event(start("a", 1, 1))
    event(ask("a", 7, 1))
    event(execute("a", 8, 1))
    event(done(3))
    expect(message().agentSteps?.[0].status).toBe("error")
    expect(message().agentRun?.status).toBe("running")
    event(ask("b", 9, 2))
    event({ ...done(10), status: "failed", stoppedReason: "max_steps" })
    const failed = message()
    expect(failed.agentPermission).toBeNull()
    expect(failed.agentSteps?.[1].status).toBe("interrupted")
    expect(failed.agentRun?.status).toBe("failed")
    event(done(11))
    event(ask("c", 12, 3))
    event({ type: "cowork_checklist", runId: "stale", checklist: [] })
    finish()
    expect(message()).toBe(failed)
    expect(settledTrace(failed, "cancelled")).toBe(failed)
  })

  it("merges the correct workspace summary without changing failure to success", () => {
    const { message, event } = setup()
    const run = { id: "r", workspaceId: "w", maxSteps: 5, currentStep: 1, status: "completed" }
    event({ type: "cowork_run_started", run: { ...run, status: "running" } })
    event({ type: "cowork_checklist", runId: "r", checklist: [{ text: "Preparar", status: "completed" }] })
    event({ ...done(5), stoppedReason: "token_budget" })
    const failed = message()
    event({ type: "cowork_run_finished", run: { ...run, id: "other" } })
    expect(message()).toBe(failed)
    event({ type: "cowork_run_finished", run })
    expect(message().agentRun).toMatchObject({ id: "r", currentStep: 1, durationMs: 540,
      status: "failed", stoppedReason: "token_budget", checklist: [{ text: "Preparar", status: "completed" }] })
  })

  it.each([true, false])("clears a pending permission exactly once when the stream ends, stop=%s", stop => {
    const { message, event, finish, cancel } = setup()
    event(ask("a", 3, 1))
    if (stop) cancel()
    finish()
    const closed = message()
    event(allow("a", 4, 1))
    event(done(8))
    finish()
    expect(message()).toBe(closed)
    expect(closed.agentPermission).toBeNull()
    expect(closed.agentRun).toMatchObject({ status: "interrupted", stoppedReason: stop ? "cancelled" : "transport_closed" })
    expect(closed.agentSteps?.[0].status).toBe("interrupted")
  })

  it("does not affect ordinary text and never writes to the same message ID in a different chat", () => {
    const { message, event, finish, switchChat, writes } = setup()
    switchChat()
    const before = message()
    event(start("a", 1, 1))
    event(done(2))
    finish()
    expect(writes).toHaveBeenCalled()
    expect(message()).toBe(before)
    const plain = setup()
    plain.finish()
    expect(plain.writes).not.toHaveBeenCalled()
  })

  it("mirrors navigation exactly once on execution, never on preview, request, allowance or a denied attempt", () => {
    const { event, onNavigate, message } = setup()
    const name = "computer_navigate"
    const args = JSON.stringify({ url: "https://example.org/lectura" })
    event({ ...start("a", 1, 1, name), args })
    expect(JSON.stringify(message())).not.toContain("lectura")
    event(ask("a", 2, 1, name))
    event(allow("a", 3, 1))
    expect(onNavigate).not.toHaveBeenCalled()
    event(execute("a", 4, 1))
    event(execute("a", 5, 1))
    event({ ...start("b", 6, 2, name), args })
    event(ask("b", 7, 2, name))
    event({ ...allow("b", 8, 2), decision: "deny" })
    event(execute("b", 9, 2))
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith({ conversationId: "chat", tool: name, url: "https://example.org/lectura" })
  })

  it.each(['{"url":"partial', '{"url":"https://127.0.0.1/"}', '{"url":"https://example.org/?token=demo"}'])(
    "keeps malformed, private or sensitive addresses out of the browser (%s)", args => {
      const { event, onNavigate } = setup()
      event({ ...start("a", 1, 1, "browser_navigate"), args })
      event(execute("a", 2, 1))
      expect(onNavigate).not.toHaveBeenCalled()
    })

  it.each([
    ["failed", undefined, "failed"], ["completed", "max_steps", "failed"], ["completed", "finalized", "completed"],
    ["completed", "tool_outcome_unknown", "failed"], ["completed", "queue_outcome_unknown", "failed"],
    ["completed", "finalized_guard_breaker", "failed"], ["completed", "finalized_last_step_guard_override", "failed"],
    ["completed", "finalized_future_fallback", "failed"], [undefined, "cancelled_by_user", "interrupted"],
    ["cancelled", "cancelled", "cancelled"], ["running", undefined, "interrupted"], [undefined, "aborted", "interrupted"],
  ])("hydrates status %s / %s without retaining old inputs or authorizations", (status, stoppedReason, expected) => {
    const view = extractAgentTrace({ agentMetadata: JSON.stringify({ version: 1, status, stoppedReason,
      steps: [{ type: "reasoning", text: "private" },
        { type: "tool_call", stepIndex: 1, toolName: "write_file", status: "running", argsPreview: "private", resultPreview: "private" }] }) })
    expect(view.run?.status).toBe(expected)
    expect(view.steps).toHaveLength(1)
    expect(view.steps[0].status).toBe("interrupted")
    expect(view.permission).toBeNull()
    expect(JSON.stringify(view)).not.toContain("private")
  })
})
