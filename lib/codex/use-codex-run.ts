"use client"

// codex/use-codex-run — owns a run's live timeline (feature 10): opens the SSE
// stream (replay from seq 0 on mount, so a reload reconstructs the full
// timeline), folds events through the pure reducer, and exposes the state +
// current status. Stream lives in the hook (not a tab), so navigating tabs
// (feature 13) doesn't drop it.

import { useEffect, useState } from "react"
import { authSessionSignal } from "../authenticated-fetch"
import { codexApi } from "./codex-api"
import { openRunStream } from "./run-stream"
import { reduceEvents, initialTimelineState, markPlanApproved, type CodexEventEnvelope } from "./timeline-reducer"

const MAX_BATCH = 128

type StreamIssue = "checking" | "uncertain" | "unavailable"

function blank(runId: string | null, projectId: string | null, attempt: number, issue: StreamIssue | null = null) {
  return { runId, projectId, attempt, issue, state: initialTimelineState(), connected: false, continuationId: null as string | null }
}

function inaccessible(error: unknown) {
  return [401, 403, 404, 410].includes(Number((error as { status?: number })?.status))
}

export function useCodexRun(runId: string | null, projectId: string | null = null, mode?: string) {
  const [attempt, setAttempt] = useState(0)
  const [feed, setFeed] = useState(() => blank(runId, projectId, attempt))
  // Keep a closed stream's final event out of the next run, including the
  // render before React can execute cleanup and start the new subscription.
  const view = feed.runId === runId && feed.projectId === projectId && feed.attempt === attempt
    ? feed : blank(runId, projectId, attempt)
  useEffect(() => {
    setFeed(blank(runId, projectId, attempt))
    if (!runId) return
    const session = authSessionSignal()
    const controller = new AbortController()
    const update = (change: (previous: typeof feed) => typeof feed) => {
      if (session.aborted || controller.signal.aborted) return
      setFeed(prev => prev.runId === runId && prev.projectId === projectId && prev.attempt === attempt
        && !session.aborted && !controller.signal.aborted ? change(prev) : prev)
    }
    const connection = (connected: boolean) => {
      update(prev => ({ ...prev, connected }))
    }
    const recover = async (error: unknown) => {
      if (session.aborted || controller.signal.aborted) return
      const unavailable = () => update(() => blank(runId, projectId, attempt, "unavailable"))
      if (inaccessible(error)) return unavailable()
      // The run status and terminal event can commit independently. Confirm
      // against this exact project once, without restarting or approving work.
      if (projectId) {
        update(prev => ({ ...prev, connected: false, issue: "checking" }))
        try {
          const row = await codexApi.getRun(projectId, runId, controller.signal)
          if (row?.id === runId && row.projectId === projectId && (!mode || row.mode === mode)
            && ["done", "cancelled", "error"].includes(row.status)) {
            update(prev => ({ ...prev, issue: null, state: { ...prev.state, status: row.status } }))
            return
          }
        } catch (cause) {
          if (inaccessible(cause)) return unavailable()
        }
      }
      update(prev => ({ ...prev, connected: false, issue: "uncertain" }))
    }
    // A read can contain many adjacent text or file fragments. Coalesce
    // only this delivery turn. Status and permission changes flush at once.
    let pending: CodexEventEnvelope[] = []
    let scheduled = false
    const flush = () => {
      if (!pending.length) return
      const batch = pending
      pending = []
      const last = batch[batch.length - 1]
      const next = last.type === "run_status" && last.data?.status === "done" ? last.data.continuationRunId : null
      update(prev => {
        const state = reduceEvents(batch, prev.state)
        if (state === prev.state) return prev
        const fresh = last.seq === undefined || !prev.state.seen.has(last.seq)
        return { ...prev, state, continuationId: fresh && typeof next === "string" && next ? next : prev.continuationId }
      })
    }
    const handle = openRunStream({
      runId, afterSeq: 0,
      onEvent(event) {
        if (session.aborted || controller.signal.aborted || (event.runId !== undefined && event.runId !== runId)) return
        const previous = pending[pending.length - 1]?.seq
        if (previous !== undefined && event.seq !== previous + 1) flush()
        pending.push(event)
        const fragment = event.type === "narrative_delta" || event.type === "reasoning_delta" || event.type === "file_delta"
        if (!fragment || !Number.isSafeInteger(event.seq) || pending.length >= MAX_BATCH) return flush()
        if (scheduled) return
        scheduled = true
        queueMicrotask(() => { scheduled = false; flush() })
      },
      onOpen: () => connection(true),
      onReconnect: () => connection(false),
      onError: () => connection(false),
    })
    const stop = () => {
      if (controller.signal.aborted) return
      pending = []
      controller.abort()
      handle.close()
    }
    session.addEventListener("abort", stop, { once: true })
    handle.done.then(() => connection(false), recover)
    return () => { session.removeEventListener("abort", stop); stop() }
  }, [runId, projectId, mode, attempt])

  const { state, connected, continuationId } = view
  const status = view.issue ? null : state.status
  const active = status != null && !["done", "error", "cancelled"].includes(status)
  return {
    state, status, connected, active, continuationId, issue: view.issue,
    replay: () => setAttempt(n => n + 1),
    markApproved: () => setFeed(prev => prev.runId === runId && prev.projectId === projectId && prev.attempt === attempt
      ? { ...prev, state: markPlanApproved(prev.state) } : prev),
  }
}
