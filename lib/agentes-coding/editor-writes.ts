"use client"

import { useSyncExternalStore } from "react"

// A mounted editor can disappear and return while its PUT is still in
// flight. Keep only the scoped file key until that request settles. A page
// reload or a different tab must still consult the persisted draft receipt.
const pending = new Map<string, symbol>()
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function isEditorWriting(key: string | null): boolean {
  return key !== null && pending.has(key)
}

export function useEditorWriting(key: string | null): boolean {
  return useSyncExternalStore(subscribe, () => isEditorWriting(key), () => false)
}

export function beginEditorWrite(key: string | null) {
  if (!key) return () => {} // No shared identity for standalone sessions.
  if (pending.has(key)) return null
  const flight = Symbol()
  pending.set(key, flight)
  notify()
  return () => {
    if (pending.get(key) !== flight) return
    pending.delete(key)
    notify()
  }
}
