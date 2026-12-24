import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  initialAgentState,
  isFreshAgentTaskSnapshot,
  isInFlightAgentTaskStatus,
  isRecoverableAgentTaskStreamDrop,
  normalizeAgentTaskErrorMessage,
  reduceEvent,
  resolveRecoveredTerminalError,
  runStream,
} from "../lib/agent-task-service"

describe("agent-task-service · reducer", () => {
  it("interprets stop reasons even when the final frame says done", () => {
    for (const code of ["model_error", "no_message", "verification_failed", "finalized_guard_breaker",
      "tool_outcome_unknown", "queue_outcome_unknown", "tool_unavailable", "budget_exceeded", "run_failed"]) {
      for (const type of ["run.succeeded", "done"] as const) {
        const result = reduceEvent(initialAgentState,
          { type, stoppedReason: code + ": private note", stats: { steps: 1, artifacts: 0 } })
        assert.ok(result.done)
        assert.ok(result.error, code)
        assert.doesNotMatch(result.error, /private note|modelo desconocido/i)
      }
    }
    for (const code of ["done", "finalized", "media_delivery_handoff", "completed", undefined]) {
      const result = reduceEvent(initialAgentState, { type: "run.succeeded", stoppedReason: code })
      assert.equal(result.done, true)
      assert.equal(result.error, undefined)
    }
    assert.equal(reduceEvent(initialAgentState, { type: "run.succeeded", stoppedReason: "cancelled_by_user" }).error, "aborted")
  })

  it("correlates overlapping phases by the active event id without losing the visible row", () => {
    let state = reduceEvent(initialAgentState, { type: "step_start", id: "s1", label: "Preparando respuesta final" })
    state = reduceEvent(state, { type: "step.started", id: "s2", label: "Sintetizando evidencia" })
    assert.equal(state.steps.length, 1)
    assert.equal(state.steps[0].id, "s1")
    state = reduceEvent(state, { type: "step_done", id: "s1", ok: true })
    assert.equal(state.steps[0].status, "running")
    for (const id of ["s1", "s2"]) state = reduceEvent(state, { type: "tool_call", stepId: id, tool: "web_search", preview: id })
    state = reduceEvent(state, { type: "step.updated", stepId: "s2", reasoning: "Comprobando el informe" })
    for (const id of ["s1", "s2"]) state = reduceEvent(state, { type: "tool_output", stepId: id, tool: "web_search", ok: true, preview: id + " result" })
    state = reduceEvent(state, { type: "step.finished", id: "s2", ok: true })
    assert.equal(state.steps.length, 1)
    assert.equal(state.steps[0].status, "done")
    assert.equal(state.steps[0].reasoning, "Comprobando el informe")
    assert.deepEqual(state.steps[0].toolCalls.map(call => [call.preview, call.output?.preview]),
      [["s1", "s1 result"], ["s2", "s2 result"]])
  })

  it("does not lose previous actions when the next step is in the same or an earlier phase", () => {
    for (const label of ["Preparando respuesta final", "Sintetizando evidencia"]) {
      const first = { type: "step_start", id: "s1", label: "Preparando respuesta final" } as const
      let state = reduceEvent(initialAgentState, first)
      state = reduceEvent(state, { type: "tool_call", stepId: "s1", tool: "web_search" })
      state = reduceEvent(state, first)
      state = reduceEvent(state, { type: "step_start", id: "s2", label })
      state = reduceEvent(state, { type: "step_done", id: "s2", ok: false })
      state = reduceEvent(state, { type: "tool_output", stepId: "s1", tool: "web_search", ok: true, preview: "Fuente local" })
      state = reduceEvent(state, { type: "step_done", id: "s1", ok: true })
      assert.deepEqual(state.steps.map(step => [step.id, step.status]), [["s1", "done"], ["s2", "error"]])
      assert.equal(state.steps[0].toolCalls[0].output?.preview, "Fuente local")
    }
  })

  it("retains the completed step when a later phase returns to research", () => {
    let state = reduceEvent(initialAgentState, { type: "step_start", id: "s1", label: "Preparando respuesta final" })
    state = reduceEvent(state, { type: "step_done", id: "s1", ok: true })
    state = reduceEvent(state, { type: "step_start", id: "s2", label: "Sintetizando evidencia" })
    state = reduceEvent(state, { type: "step_done", id: "s2", ok: true })
    assert.deepEqual(state.steps.map(step => [step.id, step.status]), [["s1", "done"], ["s2", "done"]])
  })

  it("keeps tool events under their matching step", () => {
    let state = reduceEvent(initialAgentState, {
      type: "meta",
      taskId: "task-frontend",
      goal: "Busca fuentes",
      model: "gpt-4o",
      tools: ["web_search"],
      intentAlignmentProfile: { groundingMode: "source_verification_required" },
      taskPlan: { phases: [{ id: "source_research" }] },
    })
    state = reduceEvent(state, {
      type: "step_start",
      id: "s1",
      label: "Buscar fuentes",
      icon: "search",
    })
    state = reduceEvent(state, {
      type: "tool_call",
      stepId: "s1",
      tool: "web_search",
      preview: "diabetes prevention papers",
    })
    state = reduceEvent(state, {
      type: "tool_output",
      stepId: "s1",
      tool: "web_search",
      ok: true,
      preview: "25 fuentes",
    })

    assert.equal(state.meta?.taskId, "task-frontend")
    assert.equal(state.meta?.model, "gpt-4o")
    assert.deepEqual(state.meta?.tools, ["web_search"])
    assert.equal(state.steps.length, 1)
    assert.equal(state.steps[0].toolCalls.length, 1)
    // Claude-style research trace (commit afaf6fc06): the call keeps its
    // preview (the search query) as the visible line for the tool call,
    // and the output carries its own preview text.
    assert.equal(state.steps[0].toolCalls[0].preview, "diabetes prevention papers")
    assert.equal(state.steps[0].toolCalls[0].output?.ok, true)
    assert.equal(state.steps[0].toolCalls[0].output?.preview, "25 fuentes")
  })

  it("preserves taskId from early queue_status events before meta arrives", () => {
    const state = reduceEvent(initialAgentState, {
      type: "queue_status",
      taskId: "task-from-queue",
      status: "queued",
      queue: "agent-task",
      jobId: "job-1",
      position: 0,
      estimatedWaitMs: 0,
      ts: "2026-05-31T23:00:00Z",
    })

    assert.equal(state.meta?.taskId, "task-from-queue")
    assert.equal(state.queue?.status, "queued")
  })

  it("does not drop tool events if a stale stream emits them before step_start", () => {
    const state = reduceEvent(initialAgentState, {
      type: "tool_call",
      stepId: "s-late",
      tool: "python_exec",
      preview: "print('ok')",
      language: "python",
    })

    assert.equal(state.steps.length, 1)
    assert.equal(state.steps[0].id, "s-late")
    assert.equal(state.steps[0].toolCalls[0].tool, "python_exec")
  })
})

function makeSseResponse(events: any[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.close()
    },
  })
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
}

function makeJsonResponse(payload: any, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function makeDroppingSseResponse(events: any[]): Response {
  const encoder = new TextEncoder()
  let index = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < events.length) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(events[index])}\n\n`))
        index += 1
        return
      }
      controller.error(new TypeError("Failed to fetch"))
    },
  })
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
}

function makeHangingSseResponse(events: any[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
    },
  })
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })
}

describe("agent-task-service · closed-stream recovery", () => {
  it("polls durable task events and returns the final answer when POST+SSE closes before done", async () => {
    const originalFetch = globalThis.fetch
    const seenUrls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      seenUrls.push(url)
      if (url.includes("/agent/task/") && url.includes("/events")) {
        return makeJsonResponse({
          ok: true,
          taskId: "task-doc-followup",
          status: "completed",
          events: [
            { type: "final_text", markdown: "El título de la investigación es: Estrategias de marketing digital para Yopo S.A.C.", seq: 3 },
            { type: "done", stoppedReason: "completed", stats: { steps: 1, artifacts: 0 }, seq: 4 },
          ],
        })
      }
      if (url.endsWith("/agent/task")) {
        return makeSseResponse([
          { type: "queue_status", taskId: "task-doc-followup", status: "running", queue: "agent-task", jobId: "job-1", seq: 1 },
          { type: "step_start", id: "s1", label: "Consultando documentación", icon: "doc", seq: 2 },
        ])
      }
      throw new Error(`Unexpected fetch ${url}`)
    }) as typeof fetch

    try {
      const state = await runStream({
        goal: "cual es el titulo de la investigación?",
        files: ["file-docx"],
        chatId: "chat-1",
        model: "gpt-4o",
      })

      assert.equal(state.done, true)
      assert.equal(state.error, undefined)
      assert.match(state.finalText, /El título de la investigación/i)
      assert.ok(
        seenUrls.some(url => /\/agent\/task\/task-doc-followup\/events\?after=2/.test(url)),
        "expected the client to poll durable task events from the last seen seq",
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it("resumes from the durable log when the SSE socket throws mid-run", async () => {
    const originalFetch = globalThis.fetch
    const seenUrls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      seenUrls.push(url)
      if (url.includes("/agent/task/") && url.includes("/events")) {
        return makeJsonResponse({
          ok: true,
          taskId: "task-drop",
          status: "completed",
          lastError: null,
          updatedAt: new Date().toISOString(),
          events: [
            { type: "final_text", markdown: "Informe listo tras la caída del SSE.", seq: 3 },
            { type: "done", stoppedReason: "completed", stats: { steps: 1, artifacts: 0 }, seq: 4 },
          ],
        })
      }
      if (url.endsWith("/agent/task")) {
        return makeDroppingSseResponse([
          { type: "queue_status", taskId: "task-drop", status: "running", queue: "agent-task", jobId: "job-drop", seq: 1 },
          { type: "step_start", id: "s1", label: "Redactando", icon: "doc", seq: 2 },
        ])
      }
      throw new Error(`Unexpected fetch ${url}`)
    }) as typeof fetch

    try {
      const state = await runStream({
        goal: "sigue el informe",
        chatId: "chat-drop",
        model: "gpt-4o",
        closedStreamRecoveryMs: 400,
      })

      assert.equal(state.done, true)
      assert.equal(state.error, undefined)
      assert.match(state.finalText, /Informe listo tras la caída/i)
      assert.ok(seenUrls.some(url => /\/agent\/task\/task-drop\/events\?after=2/.test(url)))
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  for (const mode of ["temporary failure", "live", "stale", "live at the hard deadline"] as const) {
    it("bounds GET recovery after a closed stream · " + mode, async t => {
      const originalFetch = globalThis.fetch
      const start = Date.UTC(2026, 0, 5)
      t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start })
      const polls: number[] = []
      const writes: string[] = []
      const flush = () => new Promise<void>(resolve => setImmediate(resolve))
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes("/agent/task/") && url.includes("/events")) {
          polls.push(Date.now() - start)
          if (polls.length === 1 && mode === "temporary failure") {
            return makeJsonResponse({ error: "temporary" }, 503)
          }
          if (polls.length === 1 || mode === "live at the hard deadline") {
            // Consume most of the original 400 ms while reading the snapshot.
            // Only a live one buys enough time to poll again at 500 ms.
            if (polls.length === 1) t.mock.timers.tick(300)
            const age = mode === "stale" ? 100_000 : 0
            return makeJsonResponse({
              ok: true, taskId: "task-fresh", status: "running",
              updatedAt: new Date(Date.now() - age).toISOString(), events: [],
            })
          }
          return makeJsonResponse({
            ok: true, taskId: "task-fresh", status: "completed",
            updatedAt: new Date().toISOString(),
            events: [
              { type: "final_text", markdown: "Recuperado al segundo poll.", seq: 3 },
              { type: "done", stoppedReason: "completed", stats: { steps: 1, artifacts: 0 }, seq: 4 },
            ],
          })
        }
        if (url.endsWith("/agent/task")) {
          writes.push(init?.method || "GET")
          return makeSseResponse([
            { type: "queue_status", taskId: "task-fresh", status: "running", seq: 1 },
            { type: "step_start", id: "s1", label: "Trabajando", seq: 2 },
          ])
        }
        throw new Error(`Unexpected fetch ${url}`)
      }) as typeof fetch

      try {
        const run = runStream({
          goal: "recupera la tarea", model: "gpt-4o",
          closedStreamRecoveryMs: 400, inFlightRecoveryMaxMs: 2_000,
        })
        await flush()
        assert.deepEqual(polls, [0])
        for (let i = 0; i < 12; i++) {
          t.mock.timers.tick(200)
          await flush()
        }
        const state = await run
        assert.equal(state.done, true)
        assert.deepEqual(writes, ["POST"])
        if (mode === "stale" || mode === "live at the hard deadline") {
          assert.equal(state.error, "stream_closed_without_done")
          if (mode === "stale") assert.deepEqual(polls, [0])
          else {
            assert.ok(polls.length > 2)
            assert.ok(polls.every(ms => ms <= 2_000))
            assert.ok(polls[polls.length - 1] >= 1_800)
          }
        } else {
          assert.equal(state.error, undefined)
          assert.match(state.finalText, /Recuperado al segundo poll/)
          assert.equal(polls.length, 2)
          if (mode === "live") assert.equal(polls[1], 500)
          // A transient HTTP failure can also be retried by the auth client.
          else assert.ok(polls[1] > 0 && polls[1] <= 400)
        }
      } finally {
        globalThis.fetch = originalFetch
      }
    })
  }

  it("surfaces the watchdog worker_stalled terminal instead of stream_closed_without_done", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/agent/task/") && url.includes("/events")) {
        return makeJsonResponse({
          ok: true,
          taskId: "task-stalled",
          status: "error",
          lastError: "El worker dejó de responder. La tarea se cerró para que no quede en progreso infinito. Puedes reintentar.",
          updatedAt: new Date().toISOString(),
          events: [],
        })
      }
      if (url.endsWith("/agent/task")) {
        return makeSseResponse([
          { type: "queue_status", taskId: "task-stalled", status: "running", seq: 1 },
        ])
      }
      throw new Error(`Unexpected fetch ${url}`)
    }) as typeof fetch

    try {
      const state = await runStream({
        goal: "tarea colgada",
        model: "gpt-4o",
        closedStreamRecoveryMs: 200,
      })
      assert.equal(state.done, true)
      assert.match(String(state.error), /worker dejó de responder/i)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it("does not resume after an explicit user abort", async () => {
    const originalFetch = globalThis.fetch
    const seenUrls: string[] = []
    const ac = new AbortController()
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      seenUrls.push(url)
      if (url.endsWith("/agent/task")) {
        const signal = init?.signal
        if (signal) {
          signal.addEventListener("abort", () => ac.abort(), { once: true })
        }
        return makeHangingSseResponse([
          { type: "queue_status", taskId: "task-user-stop", status: "running", seq: 1 },
        ])
      }
      throw new Error(`Unexpected fetch ${url}`)
    }) as typeof fetch

    try {
      const run = runStream({
        goal: "stop now",
        model: "gpt-4o",
        signal: ac.signal,
        closedStreamRecoveryMs: 2_000,
        idleTimeoutMs: 5_000,
      })
      await new Promise(resolve => setTimeout(resolve, 20))
      ac.abort()
      const state = await run
      assert.equal(state.done, true)
      assert.equal(state.error, "aborted")
      assert.equal(seenUrls.some(url => url.includes("/events")), false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe("agent-task-service · resume helpers", () => {
  it("classifies transport drops and idle timeouts as recoverable", () => {
    assert.equal(isRecoverableAgentTaskStreamDrop(new TypeError("Failed to fetch")), true)
    assert.equal(isRecoverableAgentTaskStreamDrop(new Error("socket hang up")), true)
    assert.equal(isRecoverableAgentTaskStreamDrop(new Error("boom"), { timedOut: true }), true)
    assert.equal(isRecoverableAgentTaskStreamDrop(new Error("invalid token")), false)
    assert.equal(isInFlightAgentTaskStatus("running"), true)
    assert.equal(isFreshAgentTaskSnapshot(new Date().toISOString()), true)
    assert.equal(
      resolveRecoveredTerminalError({
        status: "error",
        lastError: "El worker dejó de responder. La tarea se cerró para que no quede en progreso infinito. Puedes reintentar.",
      }),
      "El worker dejó de responder. La tarea se cerró para que no quede en progreso infinito. Puedes reintentar.",
    )
  })
})

describe("agent-task-service · error messages", () => {
  it("directs the reader to check an uncertain network result before repeating it", () => {
    const message = normalizeAgentTaskErrorMessage(new TypeError("Failed to fetch"))

    assert.equal(
      message,
      "Se perdió la conexión. Comprueba el estado de la tarea antes de repetirla.",
    )
  })

  it("keeps known stream failures user-facing", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("idle_timeout")),
      "No hay actualizaciones recientes. Comprueba si la tarea sigue en curso.",
    )
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("worker_stalled")),
      "No hay actualizaciones recientes. Comprueba si la tarea sigue en curso.",
    )
  })

  it("maps 401 / unauthorized to session-expired copy", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("Request failed with status code 401")),
      "Tu sesión expiró. Inicia sesión de nuevo para continuar.",
    )
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("jwt expired")),
      "Tu sesión expiró. Inicia sesión de nuevo para continuar.",
    )
  })

  it("does not infer a plan limit from HTTP 429", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("429 Too Many Requests")),
      "Hay demasiadas solicitudes. Espera antes de consultar el estado de la tarea.",
    )
  })

  it("maps 5xx to server-problem copy", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("502 Bad Gateway")),
      "El servidor no confirmó el resultado. Comprueba el estado de la tarea.",
    )
  })

  it("maps context-length and missing-model errors to actionable copy", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("This model's maximum context length is 8192 tokens")),
      "El mensaje superó el contexto del modelo. Acórtalo o divide la consulta.",
    )
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("Model gpt-foo not found")),
      "El modelo seleccionado no está disponible. Cámbialo desde el selector y reintenta.",
    )
  })

  it("does not suggest replaying an action when the queue lost its receipt", () => {
    const message = normalizeAgentTaskErrorMessage({ code: "E_ATTEMPT_UNCONFIRMED", message: "reintenta ahora" })
    assert.match(message, /Revisa el resultado/)
    assert.doesNotMatch(message, /reintenta ahora/)
  })

  it("downgrades aborted errors to a quiet status line", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("aborted")),
      "Tarea detenida.",
    )
  })

  it("handles undefined / null / empty input without throwing", () => {
    for (const value of [undefined, null, "", {}, { message: {} }, "sk-fake-private", "Bearer synthetic", "Error at /tmp/example"]) {
      assert.equal(normalizeAgentTaskErrorMessage(value), "No se pudo completar la tarea. Comprueba su estado antes de continuar.")
    }
  })

  it("gives unknown outcomes precedence over stale errors and provider details", () => {
    for (const code of ["tool_outcome_unknown", "queue_outcome_unknown", "write_hash_mismatch", "retry_outcome_unknown"]) {
      assert.equal(normalizeAgentTaskErrorMessage({ code, message: "503 stale" }),
        "Se perdió la confirmación de la acción. Revisa el resultado antes de volver a intentarlo.")
    }
  })

  it("passes through unknown error strings verbatim", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("OCR pipeline could not detect text")),
      "OCR pipeline could not detect text",
    )
  })

  it("is case-insensitive for the friendly-remap patterns", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("FAILED TO FETCH")),
      "Se perdió la conexión. Comprueba el estado de la tarea antes de repetirla.",
    )
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("REDIS connection refused")),
      "La cola de tareas no está disponible. Comprueba el estado de la tarea.",
    )
  })

  it("an empty response cannot prove that an operation did not run", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("empty_stream")),
      "La respuesta terminó sin texto. Comprueba el resultado de la tarea.",
    )
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("AgentTaskEmptyStreamError")),
      "La respuesta terminó sin texto. Comprueba el resultado de la tarea.",
    )
  })

  it("distinguishes quota from context overflow", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("insufficient_quota")),
      "No hay cuota disponible para esta operación. Comprueba el estado de la tarea.",
    )
  })

  it("treats Error objects whose name is 'AbortError' as cancelled (not the message text)", () => {
    const err = new Error("Some long stack")
    ;(err as any).name = "AbortError"
    assert.equal(normalizeAgentTaskErrorMessage(err), "Tarea detenida.")
    assert.equal(
      normalizeAgentTaskErrorMessage({ message: "AbortError: stream cancelled" }),
      "Tarea detenida.",
    )
  })

  it("maps 503 Service Unavailable to the server-problem copy", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("503 service unavailable")),
      "El servidor no confirmó el resultado. Comprueba el estado de la tarea.",
    )
  })

  it("maps 'invalid_model' verbatim to the model-not-available copy", () => {
    assert.equal(
      normalizeAgentTaskErrorMessage(new Error("invalid_model: gpt-deprecated")),
      "El modelo seleccionado no está disponible. Cámbialo desde el selector y reintenta.",
    )
  })
})

describe("task identity before the first SSE frame", () => {
  const args = {
    chatId: "test-chat",
    idempotencyKey: "chat-send-private-01",
    goal: "Revisa la información del proyecto Ñandú",
    files: ["archivo-privado"],
    fileMetadata: [{ id: "archivo-privado", name: "cuadro.xlsx" }],
    closedStreamRecoveryMs: 1200,
  }

  for (const mode of ["network", "blank", "gateway", "pending"] as const) {
    it("recovers with only GETs after " + mode + " without putting the input in a URL", async () => {
      const original = globalThis.fetch
      const requests: string[] = []
      let lookups = 0
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith("/auth/csrf-token")) return makeJsonResponse({})
        const method = init?.method || "GET"
        requests.push(method + " " + url.pathname)
        if (url.pathname.endsWith("/agent/task")) {
          const body = JSON.parse(String(init?.body))
          assert.equal(body.idempotencyKey, args.idempotencyKey)
          if (mode === "gateway") return makeJsonResponse({ error: "upstream timeout" }, 504)
          if (mode === "blank") return new Response(null)
          throw new TypeError("Failed to fetch")
        }
        if (url.pathname.endsWith("/agent/task-launch")) {
          lookups++
          assert.equal(init?.cache, "no-store")
          assert.equal(url.searchParams.get("chatId"), args.chatId)
          assert.equal(url.searchParams.get("kind"), "task")
          assert.match(url.searchParams.get("keyHash") || "", /^[a-f0-9]{64}$/)
          assert.match(url.searchParams.get("requestHash") || "", /^[a-f0-9]{64}$/)
          assert.doesNotMatch(decodeURIComponent(url.search), /Revisa|private|archivo|xlsx/)
          if (mode === "pending" && lookups === 1) return makeJsonResponse({ ok: false }, 202)
          return makeJsonResponse({ ok: true, taskId: "task-1" })
        }
        if (url.pathname.endsWith("/task/task-1/events")) {
          assert.equal(url.searchParams.get("after"), "0")
          return makeJsonResponse({ ok: true, status: "completed", events: [
            { type: "queue_status", taskId: "task-1", status: "running", seq: 1 },
            { type: "final_text", markdown: "Recuperado", seq: 2 }, { type: "done", seq: 3 },
          ] })
        }
        throw new Error("Unexpected request")
      }
      try {
        const state = await runStream(args)
        assert.equal(state.finalText, "Recuperado", state.error)
        assert.equal(state.done, true)
        assert.equal(state.meta?.taskId, "task-1")
        assert.equal(lookups, mode === "pending" ? 2 : 1)
        assert.equal(requests.filter(r => r.startsWith("POST ")).length, 1)
        assert.ok(requests.slice(1).every(r => r.startsWith("GET ")))
      } finally { globalThis.fetch = original }
    })
  }

  it("never replays a rejected request or polls after an explicit stop", async () => {
    const original = globalThis.fetch
    try {
      for (const scenario of ["conflict", "forbidden", "stop", "stale", "abort-lookup"] as const) {
        const controller = new AbortController()
        let lookups = 0
        let posts = 0
        globalThis.fetch = async (input, init) => {
          const url = new URL(String(input))
          if (url.pathname.endsWith("/agent/task")) {
            posts++
            if (scenario === "stop") controller.abort()
            if (scenario === "conflict") return makeJsonResponse({ error: "network changed" }, 409)
            if (scenario === "forbidden") return makeJsonResponse({ error: "blocked" }, 403)
            throw new TypeError("Failed to fetch")
          }
          if (!url.pathname.endsWith("/agent/task-launch")) return makeJsonResponse({})
          lookups++
          if (scenario === "abort-lookup") {
            controller.abort()
            assert.ok(init?.signal?.aborted)
            return makeJsonResponse({ ok: false }, 202)
          }
          return makeJsonResponse({ ok: false }, 410)
        }
        const result = await runStream({ ...args, signal: controller.signal })
        assert.equal(posts, 1)
        assert.equal(lookups, ["abort-lookup", "stale"].includes(scenario) ? 1 : 0, scenario)
        assert.equal(result.done, true)
        assert.ok(result.error)
        assert.equal(result.finalText, "")
        if (controller.signal.aborted) assert.equal(result.error, "aborted")
      }
    } finally { globalThis.fetch = original }
  })
})
