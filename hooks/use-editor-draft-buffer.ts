"use client"

import * as React from "react"
import { readDraft, removeDraft, storeDraft, type EditorDraft } from "@/lib/agentes-coding/editor-files"
import { pinScope } from "@/lib/agentes-coding/editor-pins"

const tab = { readDraft, removeDraft, storeDraft, hasTemporary: () => false, subscribe: () => () => {} }

function createBuffer(scope: string) {
  // Keep the latest unsaved snapshot per file in this mounted chat. This
  // fallback never serializes excluded content or sends it to another tab.
  const pending = new Map<string, EditorDraft>()
  const listeners = new Set<() => void>()
  function update(key: string, value?: EditorDraft) {
    const hadDrafts = pending.size > 0
    if (value) pending.set(key, value)
    else pending.delete(key)
    if (hadDrafts !== (pending.size > 0)) listeners.forEach(notify => notify())
  }
  return {
    scope,
    hasTemporary: () => pending.size > 0,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
    clear() { pending.clear() },
    readDraft(key: string | null) {
      return key ? pending.get(key) ?? readDraft(key) : null
    },
    removeDraft(key: string | null) {
      removeDraft(key)
      if (key) update(key)
    },
    storeDraft(key: string | null, snapshot: EditorDraft) {
      const saved = storeDraft(key, snapshot)
      if (key) update(key, saved ? undefined : snapshot)
      return saved
    },
  }
}

export type EditorDraftBuffer = ReturnType<typeof createBuffer>

// The chat owns the buffer. Closing a side panel unmounts Monaco without
// leaving the page. A different account, chat or project gets a fresh buffer.
export function useEditorDraftBuffer(userId?: string, chatId?: string, projectId?: string) {
  const scope = pinScope(userId, chatId, projectId)
  const buffer = React.useMemo(() => scope ? createBuffer(scope) : undefined, [scope])
  React.useEffect(() => {
    if (!buffer) return
    const warn = (event: BeforeUnloadEvent) => {
      if (!buffer.hasTemporary()) return
      event.preventDefault()
      event.returnValue = ""
    }
    const listen = () => {
      if (buffer.hasTemporary()) window.addEventListener("beforeunload", warn)
      else window.removeEventListener("beforeunload", warn)
    }
    const stop = buffer.subscribe(listen)
    listen()
    return () => {
      stop()
      window.removeEventListener("beforeunload", warn)
      buffer.clear()
    }
  }, [buffer])
  return buffer
}

export function useEditorDrafts(scope: string | null, buffer?: EditorDraftBuffer) {
  const files = buffer && buffer.scope === scope ? buffer : tab
  const temporary = React.useSyncExternalStore(files.subscribe, files.hasTemporary, tab.hasTemporary)
  return { files, temporary }
}
