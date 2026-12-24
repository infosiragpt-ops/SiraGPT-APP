"use client"

import { useSyncExternalStore } from "react"
import type { WorkspaceMode } from "./use-workspace-mode"

// The chat page owns the mode of each conversation. The sidebar shows it and
// asks for another one. A request made from another page waits for the chat.
let shown: WorkspaceMode = "chat"
let waiting: WorkspaceMode | null = null
let page: ((mode: WorkspaceMode) => void) | null = null
const listeners = new Set<() => void>()

export function publishWorkspaceMode(mode: WorkspaceMode) {
  if (shown === mode) return
  shown = mode
  for (const notify of listeners) notify()
}

export function requestWorkspaceMode(mode: WorkspaceMode) {
  if (page) page(mode)
  else waiting = mode
}

/** The open chat page. It receives at once a request that was waiting for it. */
export function onWorkspaceModeRequest(select: (mode: WorkspaceMode) => void) {
  page = select
  const mode = waiting
  waiting = null
  if (mode) select(mode)
  return () => { if (page === select) page = null }
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

export function useSyncedWorkspaceMode(): WorkspaceMode {
  return useSyncExternalStore(subscribe, () => shown, () => "chat")
}
