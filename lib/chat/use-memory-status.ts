"use client"

import { useEffect, useSyncExternalStore } from "react"
import { apiClient } from "@/lib/api"

export type MemoryStatus = { active: boolean; count: number; loaded: boolean; unavailable?: true }
export const MEMORY_STATUS_EVENT = "sira:memory-status"

const empty: MemoryStatus = { active: false, count: 0, loaded: false }
type Snapshot = { status: MemoryStatus; updated: number; flight?: Promise<MemoryStatus> }
// A status is just a count. Never cache memory text, tokens or the API response.
// Object identity invalidates old reads, including reads superseded by an edit.
const owners = new Map<string, Snapshot>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function remember(owner: string, snapshot: Snapshot) {
  owners.delete(owner)
  if (owners.size >= 8) {
    const oldest = owners.keys().next()
    if (!oldest.done) owners.delete(oldest.value)
  }
  owners.set(owner, snapshot)
}

function publish(owner: string, count: number, unavailable = false) {
  if (!owner?.trim()) return empty
  const total = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  const status: MemoryStatus = { active: !unavailable && total > 0, count: total, loaded: true,
    ...(unavailable ? { unavailable: true } : {}) }
  remember(owner, { status, updated: unavailable ? 0 : Date.now() })
  for (const listener of listeners) listener()
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MEMORY_STATUS_EVENT))
  return status
}

export function refreshMemoryStatus(owner: string | null, options?: { invalidate?: boolean }): Promise<MemoryStatus> {
  // During sign-in or account switches, never fetch or share a session-wide count.
  if (!owner?.trim()) return Promise.resolve(empty)
  const previous = owners.get(owner)
  if (previous?.flight && !options?.invalidate) return previous.flight
  const current: Snapshot = { status: previous?.status ?? empty, updated: 0 }
  remember(owner, current)
  current.flight = (async () => {
    try {
      const data = await apiClient.getMemoryStatus(owner)
      const total = data?.stats?.total
      if (!Number.isInteger(total) || total < 0) throw new Error("invalid_memory_status")
      if (owners.get(owner) === current) return publish(owner, total)
    } catch {
      // A transient outage does not erase a previously confirmed count.
      if (owners.get(owner) === current) {
        return publish(owner, current.status.count, true)
      }
    }
    return owners.get(owner)?.status ?? empty
  })()
  return current.flight
}

export function markMemoryStatusUnavailable(owner: string) {
  publish(owner, owners.get(owner)?.status.count ?? 0, true)
}

export function setMemoryStatusCount(count: number, owner: string): void {
  publish(owner, count)
}

export function useMemoryStatus(enabled: boolean, owner: string | null): MemoryStatus {
  const status = useSyncExternalStore(subscribe, () => owner ? owners.get(owner)?.status ?? empty : empty, () => empty)
  useEffect(() => {
    if (!enabled || !owner) return
    const snapshot = owners.get(owner)
    if (!snapshot || Date.now() - snapshot.updated > 60_000) void refreshMemoryStatus(owner)
  }, [enabled, owner])
  return status
}

export function _resetMemoryStatusForTests(): void {
  owners.clear()
}
