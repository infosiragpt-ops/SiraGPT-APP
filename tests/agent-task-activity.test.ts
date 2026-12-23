import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { initialAgentState, reduceEvent, type AgentTaskState } from "../lib/agent-task-service"
import { publicStepLabel } from "../backend/src/services/agents/public-step-labels"
import { recordedTaskActivity } from "../lib/agent-task-activity"

const step = {
  id: "step",
  status: "done" as const,
  label: "Procesando solicitud…",
  toolCalls: [],
}
const completed: AgentTaskState = { ...initialAgentState, steps: [step], done: true,
  meta: { taskId: "local-task" }, stoppedReason: "finalized" }

describe("public summary of a saved task", () => {
  it("has no synthetic step, including cancelled, running, detached and legacy failures", () => {
    for (const patch of [{ done: false }, { meta: {} }, { steps: [] }, { stoppedReason: "cancelled" },
      { stoppedReason: "model_error: unknown" }, { error: "not confirmed" },
      { steps: [{ ...step, status: "running" as const }] }]) {
      assert.deepEqual(recordedTaskActivity({ ...completed, ...patch }), [])
    }
    assert.deepEqual(recordedTaskActivity(), [])
  })

  it("only reuses a saved search category on the resume event and never its payload", () => {
    const feed = { type: "checkpoint" as const, label: "hidden", resumedWebSearch: true, payload: { raw: "hidden" } }
    const saved = reduceEvent(initialAgentState, { ...feed, status: "saved" })
    const pending = reduceEvent(saved, { ...feed, status: "resumed" })
    assert.equal(saved.checkpoints[0]?.resumedWebSearch, undefined)
    assert.deepEqual(recordedTaskActivity({ ...completed, checkpoints: pending.checkpoints }), [
      { label: "resumeSearch", failed: false, count: 1 }, { label: "start", failed: false, count: 1 },
    ])
    const old = reduceEvent(initialAgentState, { ...feed, resumedWebSearch: undefined, status: "resumed" })
    assert.equal(recordedTaskActivity({ ...completed, checkpoints: old.checkpoints })[0].label, "resume")
  })

  it("restores the public label without needing a private tool call or its arguments", () => {
    const categories = {
      web_search: "search", web_fetch: "read", read_file: "read", xlsx: "prepare", pptx: "prepare",
      edit_document: "edit", document: "prepare", image: "prepare", memory: "memory", python: "analysis",
      finalize: "answer", "": "analysis",
    }
    for (const [tool, expected] of Object.entries(categories)) {
      const state = { ...completed, steps: [{ ...step, label: publicStepLabel(tool), reasoning: "hidden" }] }
      assert.deepEqual(recordedTaskActivity(state), [{ label: expected, failed: false, count: 1 }], tool)
    }
    for (const label of ["Redacción de la respuesta", "Redactando respuesta..."]) {
      assert.deepEqual(recordedTaskActivity({ ...completed, steps: [{ ...step, label }] }),
        [{ label: "answer", failed: false, count: 1 }])
    }
    const changed = { ...step, label: "Redacción de la respuesta · hidden" }
    assert.deepEqual(recordedTaskActivity({ ...completed, steps: [changed] }),
      [{ label: "work", failed: false, count: 1 }])
  })

  it("groups adjacent actions without exposing a private query, note, output or technical error", () => {
    const rows = recordedTaskActivity({ ...completed, steps: [
      { ...step, label: "hidden", reasoning: "hidden", toolCalls: [
        { tool: "web_search", output: { ok: true, preview: "hidden" } },
        { tool: "web_search", preview: "hidden" },
        { tool: "read_file", output: { ok: false, preview: "hidden" } },
      ] },
      { ...step, label: "hidden", status: "error", toolCalls: [{ tool: "internal_token_hidden" }] },
      { ...step, label: "finalize" },
    ] })
    assert.deepEqual(rows, [
      { label: "search", failed: false, count: 2 },
      { label: "read", failed: true, count: 1 },
      { label: "work", failed: true, count: 1 },
      { label: "answer", failed: false, count: 1 },
    ])
    assert.doesNotMatch(JSON.stringify(rows), /hidden|local-task/)
  })
})
