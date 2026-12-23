"use client"

import * as React from "react"
import { authenticatedFetch } from "@/lib/authenticated-fetch"
import {
  parseAgentIndex, ProjectError, readAgentRun, requireProjectResponse, validSession, verifiedArchive,
  type AgentIndex, type AgentMode, type AgentProgress,
} from "@/lib/enterprise-agent-stream"

type Activity = "run" | "list" | "zip"
type RunState = "idle" | "running" | "stopped" | "complete" | "review" | "unchanged" | "incomplete"
type Task = { agent: string; prompt: string; mode: AgentMode }
type Active = { kind: Activity; controller: AbortController }

function post(path: "run" | "files", body: object, signal: AbortSignal) {
  return authenticatedFetch("/api/agents/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal, redirect: "error", cache: "no-store",
  }, { retryCsrfInvalid: false, retryTransient: false })
}

function projectFailure(e: unknown) {
  return e instanceof ProjectError ? e.code : "unavailable"
}

// The pointer is tab-local and scoped to the signed-in account. A reload
// queries the project index only. Prompts, tokens and files stay out of storage.
function remember(key: string, id?: string) {
  try {
    if (id) sessionStorage.setItem(key, id)
    else sessionStorage.removeItem(key)
  } catch { /* Session storage is optional. */ }
}

export function useAgentProject(userId: string) {
  const storageKey = "sira.apps.project.v1." + encodeURIComponent(userId)
  const active = React.useRef<Active | null>(null)
  const pointer = React.useRef<string | undefined>(undefined)
  const [session, setSession] = React.useState<string>()
  const [index, setIndex] = React.useState<AgentIndex>()
  const [activity, setActivity] = React.useState<Activity>()
  const [error, setError] = React.useState<ProjectError["code"]>()
  const [progress, setProgress] = React.useState<AgentProgress>()
  const [state, setState] = React.useState<RunState>("idle")
  const [task, setTask] = React.useState<Task>()
  const [needsRefresh, setNeedsRefresh] = React.useState(false)

  const begin = React.useCallback((kind: Activity) => {
    if (active.current) return
    const op = { kind, controller: new AbortController() }
    active.current = op
    setActivity(kind)
    setError(undefined)
    return op
  }, [])

  const finish = React.useCallback((op: Active) => {
    if (active.current === op) {
      active.current = null
      setActivity(undefined)
    }
  }, [])

  const refresh = React.useCallback(async () => {
    const id = pointer.current
    if (!id) return
    const op = begin("list")
    if (!op) return
    try {
      const response = await post("files", { action: "list", session_id: id },
        AbortSignal.any([op.controller.signal, AbortSignal.timeout(15_000)]))
      await requireProjectResponse(response, "application/json")
      const snapshot = parseAgentIndex(await response.json(), id)
      if (active.current !== op) return
      setIndex(snapshot)
      setNeedsRefresh(false)
    } catch (e) {
      if (active.current !== op) return
      setNeedsRefresh(true)
      setError(projectFailure(e))
    } finally {
      finish(op)
    }
  }, [begin, finish])

  React.useEffect(() => {
    let saved: string | null = null
    try { saved = sessionStorage.getItem(storageKey) } catch { /* private tab */ }
    if (validSession(saved)) {
      pointer.current = saved
      setSession(saved)
      setNeedsRefresh(true)
      void refresh()
    }
    return () => {
      const previous = active.current
      active.current = null
      previous?.controller.abort()
    }
  }, [refresh, storageKey])

  function reset() {
    if (active.current) return
    pointer.current = undefined
    remember(storageKey)
    setSession(undefined)
    setIndex(undefined)
    setTask(undefined)
    setError(undefined)
    setProgress(undefined)
    setNeedsRefresh(false)
    setState("idle")
  }

  function stop() {
    const op = active.current
    if (!op || op.kind !== "run") return
    active.current = null
    op.controller.abort()
    setActivity(undefined)
    setState("stopped")
    if (pointer.current) {
      setNeedsRefresh(true)
      void refresh()
    }
  }

  async function run(next: Task) {
    if (!next.prompt.trim() || needsRefresh || (pointer.current && pointer.current !== index?.session_id)) return
    const op = begin("run")
    if (!op) return
    const prior = pointer.current
    setTask(next)
    setState("running")
    setProgress(undefined)
    let frame: number | undefined
    let latest: AgentProgress | undefined
    try {
      const signal = op.controller.signal
      const response = await post("run", {
        ...next, ...(prior ? { session_id: prior, expected_revision: index?.revision } : {}),
      }, signal)
      const result = await readAgentRun(response, { ...next, session: prior }, signal, update => {
        if (active.current !== op) return
        if (pointer.current !== update.session) {
          pointer.current = update.session
          setSession(update.session)
          remember(storageKey, update.session)
        }
        latest = update
        if (frame === undefined) frame = requestAnimationFrame(() => {
          frame = undefined
          if (active.current === op) setProgress(latest)
        })
      })
      if (active.current !== op) return
      setProgress(result)
      setIndex(result.index)
      const changed = index ? index.revision !== result.index.revision : result.index.files.length > 0
      setState(result.failures ? "review" : next.mode === "build" && !changed ? "unchanged" : "complete")
      setNeedsRefresh(false)
      return true
    } catch (e) {
      if (active.current !== op) return
      const code = projectFailure(e)
      const stale = Boolean(pointer.current && (latest || code.startsWith("workspace_")))
      if (latest) setProgress(latest)
      setNeedsRefresh(stale)
      setState("incomplete")
      setError(code)
    } finally {
      if (frame !== undefined) cancelAnimationFrame(frame)
      finish(op)
    }
  }

  async function download() {
    if (!index?.files.length || needsRefresh) return
    const op = begin("zip")
    if (!op) return
    try {
      const response = await post("files", { session_id: index.session_id, revision: index.revision },
        AbortSignal.any([op.controller.signal, AbortSignal.timeout(30_000)]))
      const blob = await verifiedArchive(response, index.revision)
      if (active.current !== op) return
      const url = URL.createObjectURL(blob)
      try {
        const anchor = document.createElement("a")
        anchor.href = url
        anchor.download = "sira-proyecto-" + index.revision.slice(0, 10) + ".zip"
        document.body.appendChild(anchor)
        try { anchor.click() } finally { anchor.remove() }
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
      }
    } catch (e) {
      if (active.current !== op) return
      const code = projectFailure(e)
      if (code.startsWith("workspace_")) setNeedsRefresh(true)
      setError(code)
    } finally {
      finish(op)
    }
  }

  return { activity, download, error, index, needsRefresh, progress, refresh, reset, run, session, state, stop, task }
}
