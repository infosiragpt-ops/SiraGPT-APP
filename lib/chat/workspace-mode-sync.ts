"use client"

import * as React from "react"
import type { WorkspaceMode } from "./use-workspace-mode"

export const WORKSPACE_MODE_SYNC_EVENT = "sira:workspace-mode-sync"
export const WORKSPACE_MODE_REQUEST_EVENT = "sira:workspace-mode-request"

let currentSyncedMode: WorkspaceMode = "chat"
const listeners = new Set<() => void>()

function notifyListeners() {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Never let one subscriber break others.
    }
  }
}

export function publishWorkspaceMode(mode: WorkspaceMode) {
  if (currentSyncedMode === mode) return
  currentSyncedMode = mode
  notifyListeners()
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<WorkspaceMode>(WORKSPACE_MODE_SYNC_EVENT, { detail: mode }))
  }
}

export function requestWorkspaceMode(mode: WorkspaceMode) {
  publishWorkspaceMode(mode)
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<WorkspaceMode>(WORKSPACE_MODE_REQUEST_EVENT, { detail: mode }))
  }
}

export function getSyncedWorkspaceMode(): WorkspaceMode {
  return currentSyncedMode
}

function subscribe(callback: () => void) {
  listeners.add(callback)
  const onSync = (event: Event) => {
    const next = (event as CustomEvent<WorkspaceMode>).detail
    if (next === "chat" || next === "coding") {
      currentSyncedMode = next
      callback()
    }
  }
  if (typeof window !== "undefined") {
    window.addEventListener(WORKSPACE_MODE_SYNC_EVENT, onSync)
  }
  return () => {
    listeners.delete(callback)
    if (typeof window !== "undefined") {
      window.removeEventListener(WORKSPACE_MODE_SYNC_EVENT, onSync)
    }
  }
}

export function useSyncedWorkspaceMode(): WorkspaceMode {
  return React.useSyncExternalStore(
    subscribe,
    getSyncedWorkspaceMode,
    () => "chat" as const,
  )
}
