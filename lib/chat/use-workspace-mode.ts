"use client"

import { useCallback, useState } from "react"
import { isUnboundComposerQueueChatId } from "./composer-queue"

export type WorkspaceMode = "chat" | "coding"
type Draft = { mode: WorkspaceMode; temporary: string | null }
type Preferences = {
  owner: string
  bound: ReadonlyMap<string, WorkspaceMode>
  draft: Draft | null
}

const limit = 64

function fresh(owner: string): Preferences {
  return { owner, bound: new Map(), draft: null }
}

function remember(previous: Preferences, id: string, mode: WorkspaceMode): Preferences {
  const bound = new Map(previous.bound)
  bound.delete(id)
  bound.set(id, mode)
  if (bound.size > limit) bound.delete(bound.keys().next().value!)
  return { ...previous, bound }
}

// A tab-local preference is never a tool grant. No inference, account data or
// drafts are persisted. Only a confirmed creation can transfer a draft mode.
export function useWorkspaceMode(owner: string, chatId: string | null) {
  const [preferences, setPreferences] = useState(() => fresh(owner))
  if (preferences.owner !== owner) setPreferences(fresh(owner))
  const bound = chatId && !isUnboundComposerQueueChatId(chatId) ? chatId : null
  const draft = !bound && preferences.owner === owner && (!preferences.draft?.temporary || preferences.draft.temporary === chatId)
    ? preferences.draft : null
  const choice = preferences.owner !== owner ? null :
    bound ? preferences.bound.get(bound) ?? null : draft?.mode ?? null

  const selectMode = useCallback((mode: WorkspaceMode) => {
    setPreferences(previous => {
      if (previous.owner !== owner) return previous
      return bound ? remember(previous, bound, mode) : { ...previous, draft: { mode, temporary: chatId } }
    })
  }, [owner, bound, chatId])

  const bindChat = useCallback((id: string, temporary?: string | null) => {
    if (!owner || isUnboundComposerQueueChatId(id)) return
    setPreferences(previous => {
      if (previous.owner !== owner || !previous.draft) return previous
      // A new selection after submit belongs to the confirmed conversation
      // only if made on that exact optimistic chat. Keep the first turn frozen.
      const latest = previous.draft
      if (latest !== draft && !(temporary?.startsWith("temp-chat-") && latest.temporary === temporary)) return previous
      if (latest.temporary && temporary && latest.temporary !== temporary) return previous
      const cleared = { ...previous, draft: null }
      return previous.bound.has(id) ? cleared : remember(cleared, id, latest.mode)
    })
  }, [owner, draft])
  return { choice, selectMode, bindChat }
}
