"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import type { AgentTaskEvent } from "@/lib/agent-task-service"
import type { Chat } from "@/lib/chat-context-integrated"
import { followSearch, type SearchActivityState, type SearchStep } from "./academic-search"
import { academicSearches } from "./academic-history"

const KEPT = 8

/** The searches of the open chat, and the one whose activity is open beside it. */
export function useAcademicSearch(ownerId: string, chat: Chat | null) {
  const chatId = chat?.id ?? null
  const [live, setLive] = useState<ReadonlyMap<string, SearchActivityState>>(() => new Map())
  const [selected, setSelected] = useState<string | null>(null)
  useEffect(() => { setLive(new Map()) }, [ownerId])
  useEffect(() => { setSelected(null) }, [ownerId, chatId])

  /** What the task of a chat has told since the last time it was read. */
  const follow = useCallback((taskId: string, events: readonly AgentTaskEvent[]) => {
    const steps = events.filter((event): event is SearchStep => event.type === "research")
    if (!steps.length) return
    setLive(known => new Map([
      ...[...known].filter(([id]) => id !== taskId).slice(1 - KEPT),
      [taskId, followSearch(known.get(taskId), steps)],
    ]))
  }, [])

  const cards = useMemo(() => academicSearches(chat, ownerId, live), [chat, ownerId, live])
  // The card painted at Send gives its place to the one the server saved.
  const active = selected ? cards.get(selected) ?? [...cards.values()].find(card => card.status === "running") : undefined
  return { cards, active, setActive: setSelected, follow }
}
