"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Dispatch, SetStateAction } from "react"
import type { Chat, Message } from "@/lib/chat-context-integrated"
import { AcademicSearchError, runIterator } from "@/lib/agentic-search-service"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { safeUUID } from "@/lib/safe-uuid"
import { advanceSearch, failSearch, newAcademicSearch, type SearchActivityState } from "./academic-search"
import { archivedResearch, researchMetadata, type ResearchBadge, type ResearchDetail } from "./academic-history"

function turnOf(row: Message) {
  if (!row.academic && !row.id?.startsWith("research-") && !row.id?.startsWith("msg-user-msg-ai-")) return null
  const meta = researchMetadata(row)
  return meta.source === "agentic-search" ? meta.idempotencyKey : null
}

/** Reconcile this pair only. Never replace a neighbor, use prompt text as an
 * identity, or make an inactive chat current as a side effect of completion. */
export function placeSearch(chat: Chat | null, state: SearchActivityState, owner: string): Chat | null {
  if (!chat || owner !== state.ownerId || chat.id !== state.chatId || (chat.userId && chat.userId !== owner)) return chat
  const { turn, chatId, messageId, status, report, receipt, warning, label, percent, totalCollected, selectedCount, target } = state
  const base = { chatId, metadata: { source: "agentic-search", idempotencyKey: turn } }
  const messages = [...(chat.messages || [])]
  const questionId = receipt?.metadata?.questionId || "msg-user-" + messageId
  const question = messages.findIndex(m => m.role === "USER" && (m.id === questionId || turnOf(m) === turn))
  if (question === -1) {
    messages.push({ ...base, id: questionId, role: "USER", content: state.query, timestamp: new Date(state.startedAt).toISOString() })
  } else if (receipt && messages[question].id !== questionId) {
    messages[question] = { ...messages[question], id: questionId }
  }

  const index = messages.findIndex(m => m.role === "ASSISTANT" &&
    (m.id === messageId || m.id === receipt?.id || turnOf(m) === turn))
  const academic: ResearchBadge = { messageId, label, percent, warning, totalCollected, selectedCount, status, target }
  const row: Message = {
    ...base, id: receipt?.id || messageId, role: "ASSISTANT", content: report,
    timestamp: receipt?.timestamp || new Date(state.startedAt + 1).toISOString(),
    metadata: receipt?.metadata || { ...base.metadata, selectedSources: state.selectedSources }, academic,
  }
  if (index !== -1) messages[index] = { ...messages[index], ...row }
  else if (question >= 0) messages.splice(question + 1, 0, row)
  else messages.push(row)
  return { ...chat, messages }
}

type Launch = {
  chatId: string
  query: string
  turn: string
  controller: AbortController
  catalog?: boolean
}

export function useAcademicSearch(ownerId: string, chat: Chat | null, setCurrentChat: Dispatch<SetStateAction<Chat | null>>) {
  const chatId = chat?.id ?? null
  const [activities, setActivities] = useState<SearchActivityState[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const owner = useRef(ownerId)
  owner.current = ownerId
  const live = useRef(new Map<string, AbortController>())

  useEffect(() => {
    const pending = live.current
    setActivities([])
    return () => {
      for (const controller of pending.values()) controller.abort()
      pending.clear()
    }
  }, [ownerId])
  useEffect(() => { setSelected(null) }, [ownerId, chatId])

  const publish = useCallback((snapshot: SearchActivityState) => {
    if (owner.current !== snapshot.ownerId) return
    setActivities(items => {
      const rest = items.filter(item => item.ownerId === snapshot.ownerId && item.messageId !== snapshot.messageId)
      let complete = 0
      return [snapshot, ...rest.filter(item => item.status === "running" || ++complete <= 7)]
    })
    setCurrentChat(chat => placeSearch(chat, snapshot, owner.current))
  }, [setCurrentChat])

  const run = useCallback(async ({ chatId: target, query, turn, controller, catalog }: Launch) => {
    const session = authSessionSignal()
    const current = () => owner.current === ownerId && !session.aborted && live.current.get(target) === controller
    if (!ownerId || owner.current !== ownerId || controller.signal.aborted || live.current.has(target)) return false
    live.current.set(target, controller)
    let state = newAcademicSearch(ownerId, target, turn, "msg-ai-" + safeUUID(), query, catalog)
    try {
      publish(state)
      for await (const event of runIterator({
        query, chatId: target, idempotencyKey: turn, signal: controller.signal,
        target: state.target, batchSize: state.batchSize, topK: state.topK,
      })) {
        if (!current()) return false
        state = advanceSearch(state, event)
        publish(state)
      }
    } catch (error) {
      if (!current()) return false
      state = failSearch(state, error instanceof AcademicSearchError ? error.code : "interrupted")
      publish(state)
    } finally {
      if (live.current.get(target) === controller) live.current.delete(target)
    }
    // The turn has a visible outcome. A failed save must not turn into
    // another provider call by the automatic follow-up queue.
    return true
  }, [ownerId, publish])

  // History loaded while the search was in another tab of the workspace
  // cannot yet contain the pending pair. Reattach it locally, without a POST.
  const pending = activities.find(activity => activity.ownerId === ownerId && activity.chatId === chatId && activity.status === "running")
  useEffect(() => {
    if (!pending || !chat || (chat.userId && chat.userId !== ownerId)) return
    if (chat.messages?.some(row => row.academic?.messageId === pending.messageId ||
        (row.role === "ASSISTANT" && turnOf(row) === pending.turn))) return
    setCurrentChat(current => placeSearch(current, pending, owner.current))
  }, [pending, chat, ownerId, setCurrentChat])

  const saved = useMemo(() => archivedResearch(chat, ownerId), [chat, ownerId])
  const cards = useMemo(() => {
    const map = new Map<string, ResearchDetail>(saved)
    if (!chatId || (chat?.userId && chat.userId !== ownerId)) return map
    for (const activity of activities) {
      if (activity.ownerId !== ownerId || activity.chatId !== chatId) continue
      map.set(activity.receipt?.id || activity.messageId, activity)
    }
    return map
  }, [activities, ownerId, chatId, chat?.userId, saved])
  return {
    run,
    cards,
    active: selected ? Array.from(cards.values()).find(item => item.messageId === selected) : undefined,
    busy: !!pending,
    setActive: setSelected,
  }
}
