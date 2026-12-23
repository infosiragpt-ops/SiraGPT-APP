import { describe, expect, it } from "vitest"
import { extractAgentTrace } from "@/lib/chat/agent-trace-events"
import { actionKind, actionScope, verifyActivity } from "@/lib/chat/agent-activity"
import { humanizeToolDetail, humanToolLabel } from "@/lib/run-trace"
import { sanitizeAgentText } from "@/lib/agent-task-presentation"

const scope = { traceId: "fixture-agent-trace", messageId: "m-test", chatId: "c-test" }
const sample = {
  version: 1, traceId: scope.traceId, stepsOmitted: 3, toolCalls: 4, status: "completed",
  steps: [
    { stepIndex: 0, type: "reasoning", resultPreview: "private" },
    { stepIndex: 1, type: "tool_call", toolName: "search", status: "completed" },
    { stepIndex: 2, type: "tool_call", toolName: "read_file", status: "interrupted", isError: true },
  ],
}
const response = {
  ...scope, stepCount: 6,
  actions: [
    { stepIndex: 1, kind: "search", status: "completed" },
    { stepIndex: 2, kind: "read", status: "interrupted" },
    { stepIndex: 4, kind: "memory", status: "denied" },
    { stepIndex: 5, kind: "edit", status: "completed", durationMs: 300 },
  ],
}
const loaded = extractAgentTrace({ agentMetadata: sample })
const check = (input: unknown) => verifyActivity(input, scope, loaded.run!, loaded.steps)

describe("terminal activity for one saved response", () => {
  it("classifies native operations without swallowing arbitrary connector names", () => {
    expect(["project_read", "inspect_document", "sandbox_read", "ws_read"].map(actionKind)).toEqual(Array(4).fill("read"))
    expect(["project_edit", "project_write", "office_edit", "ws_edit"].map(actionKind)).toEqual(Array(4).fill("edit"))
    expect(actionKind("project_exec")).toBe("compute")
    expect(actionKind("project_changes")).toBe("verify")
    expect(actionKind("browse_page")).toBe("browse")
    for (const name of ["__proto__", "constructor", "mcp__private_project_write", "", undefined]) {
      expect(actionKind(name)).toBe("action")
    }
    const variant = (kind: string) => response.actions.map(item => item.stepIndex === 2 ? { ...item, kind } : item)
    expect(check({ ...response, actions: variant("edit") })).toBeNull()
    expect(check({ ...response, actions: variant("action") })).toEqual(response.actions.slice(2))
  })

  it("identifies a clipped history and keeps interrupted calls distinct from failures", () => {
    expect(loaded.run?.history).toEqual({ traceId: scope.traceId, visible: 3, total: 6 })
    expect(loaded.steps.map(step => step.status)).toEqual(["completed", "interrupted"])
    expect(actionScope(loaded.run, scope.messageId, scope.chatId)).toEqual(scope)
    expect(actionScope(loaded.run, "other/../message", "c")).toBeNull()
    expect(actionScope(loaded.run, "m", "")).toBeNull()
    for (const patch of [{ traceId: "../other-user" }, { stepsOmitted: 0 }, { stepsOmitted: -2 },
      { stepsOmitted: 999 }, { stepsOmitted: 1.2 }, { version: 2 }]) {
      const { run } = extractAgentTrace({ agentMetadata: { ...sample, ...patch } })
      expect(actionScope(run, "m", "c")).toBeNull()
    }
  })

  it("returns only the validated suffix and discards any provider payload", () => {
    const actions = response.actions.map(row => ({ ...row, args: "private", result: "private", label: "untrusted" }))
    expect(check({ ...response, actions })).toEqual(response.actions.slice(2))
    expect(JSON.stringify(loaded)).not.toContain("private")
  })

  it("rejects a mismatched scope, stale summary, corrupted sequence or replacement", () => {
    const { actions } = response
    const tail = actions[3]
    for (const patch of [
      { traceId: "another-id" }, { messageId: "other" }, { chatId: "mismatch" }, { stepCount: 8 },
      { actions: "malformed" }, { actions: actions.slice(1) }, { actions: actions.concat(tail) },
      { actions: [...actions].reverse() }, { actions: [{ ...actions[0], status: "error" }, ...actions.slice(1)] },
      { actions: [{ ...actions[0], stepIndex: 0 }, ...actions.slice(1)] },
      ...[null, { ...tail, kind: "__proto__" }, { ...tail, kind: "constructor" }, { ...tail, status: "waiting" },
        { ...tail, stepIndex: 6 }, { ...tail, stepIndex: 4 }, { ...tail, durationMs: -300 }].map(item =>
        ({ actions: [...actions.slice(0, 3), item] })),
    ]) expect(check({ ...response, ...patch })).toBeNull()
  })

  it("does not look up inherited values as tool labels", () => {
    for (const name of ["constructor", "__proto__", "toString"]) {
      expect(humanToolLabel(name, "Acción")).toBe("Acción")
      expect(humanizeToolDetail(name) || "").not.toMatch(/native code|function Object/)
      expect(typeof sanitizeAgentText(name)).toBe("string")
    }
  })
})
