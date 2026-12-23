"use client"

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import type { ReviewedReadings } from "@/components/chat/reader-excerpts"
import type { PauseReader, ReaderReturn } from "@/components/chat/workspace-browser"
import type { BrowserVisitSession } from "@/components/code/department-computer-pane"

type Session = ReturnType<typeof captureAuthSession>
type Held = { readings: ReaderReturn; owner: string; chatId: string | null; session: Session; provisional?: boolean; projectScope?: string }
type Included = { selected: ReviewedReadings["selected"]; owner: string; session: Session }
export type ReaderProjectIds = {
  projectId?: string | null
  relatedProjectId?: string | null
  workspaceId?: string | null
}

// Chat records can omit the nested project. When both representations
// exist they must agree before a paused view can be captured or restored.
function pausedViewScope({ projectId, relatedProjectId, workspaceId }: ReaderProjectIds) {
  if (projectId != null && relatedProjectId != null && projectId !== relatedProjectId) return null
  return JSON.stringify([projectId ?? relatedProjectId ?? null, workspaceId ?? null])
}

function sameLinks(selected: Included["selected"], links: readonly string[]) {
  return links.length > 0 && selected.length === links.length && selected.every((row, i) => row.url === links[i])
}

// A return from Interactive is part of this reader visit. Closing either
// panel or selecting another account/chat ends it. Bind the auth signal at
// the start, so a login change cannot silently acquire a replacement.
export function useReaderBrowserSession(owner: string, chatId: string | null, open: boolean) {
  return useMemo<BrowserVisitSession | undefined>(() => open && owner
    ? { started: { auth: authSessionSignal(), chatId: chatId ?? "" }, current: null }
    : undefined, [owner, chatId, open])
}

/** One in-memory handoff, consumed when the reader reopens. No page
 * content is written to local storage or attached to the chat by this hook. */
export function useReviewedReadings(owner: string, chatId: string | null, projects: ReaderProjectIds = {}) {
  const projectScope = pausedViewScope(projects)
  const pauseRef = useRef<PauseReader | null>(null)
  const included = useRef<Included | null>(null)
  useLayoutEffect(() => {
    if (!owner || chatId !== null) return
    const clear = () => { included.current = null }
    const signal = authSessionSignal()
    signal.addEventListener("abort", clear, { once: true })
    return () => { signal.removeEventListener("abort", clear); clear() }
  }, [owner, chatId])
  const [held, setHeld] = useState<Held | null>(null)
  // A paused view includes browsing history and must stay in its projects.
  // A first-turn handoff carries only the explicitly selected notebook.
  const current = Boolean(owner && held && held.owner === owner && held.chatId === chatId &&
    (held.projectScope === undefined || held.projectScope === projectScope) && isAuthSessionCurrent(held.session))
  const consume = useCallback(() => {
    if (held) setHeld(previous => previous === held ? null : previous)
  }, [held])
  useEffect(() => {
    if (!held) return
    if (!current || !isAuthSessionCurrent(held.session)) { consume(); return }
    const signal = authSessionSignal()
    signal.addEventListener("abort", consume, { once: true })
    return () => signal.removeEventListener("abort", consume)
  }, [current, held, consume])
  return {
    readings: current && !held?.provisional ? held?.readings : undefined,
    pauseRef,
    pause() {
      if (projectScope === null) { consume(); return }
      const readings = pauseRef.current?.(owner, chatId)
      if (readings) setHeld({ readings, owner, chatId, session: captureAuthSession(), projectScope })
    },
    consume,
    // A matching URL typed into the composer is not consent to move notes.
    // Remember the exact selection explicitly inserted from this reader.
    include(links: readonly string[]) {
      const selected = owner && chatId === null && links.length ? pauseRef.current?.(owner, chatId)?.selected : undefined
      included.current = selected && sameLinks(selected, links) ? { selected, owner, session: captureAuthSession() } : null
    },
    startTemporary(temporary: string, links: readonly string[]) {
      const mark = included.current
      included.current = null
      if (!mark || mark.owner !== owner || chatId !== null || !temporary.startsWith("temp-chat-") ||
          !isAuthSessionCurrent(mark.session) || !sameLinks(mark.selected, links)) return
      // On mobile the reader has already paused. Recheck the selection by
      // identity, so removing and re-adding the same URL voids the handoff.
      const latest = pauseRef.current ? pauseRef.current(owner, chatId) : current ? held?.readings : undefined
      if (!latest || latest.selected !== mark.selected) return
      setHeld({ owner, chatId: temporary, session: mark.session, provisional: true,
        readings: { selected: latest.selected, book: latest.book } })
    },
    confirmTemporary(temporary: string, target: string) {
      if (!target.trim() || target.startsWith("temp-chat-")) return
      setHeld(previous => previous?.provisional && previous.owner === owner && previous.chatId === temporary
        ? { ...previous, chatId: target, provisional: false } : previous)
    },
    // A question creating its own chat may carry the selected notebook.
    // Other open tabs and browsing history belong to the original scope.
    hold(readings: ReviewedReadings, target: string | null) {
      const { selected, book } = readings
      setHeld({ readings: { selected, book }, owner, chatId: target, session: captureAuthSession() })
    },
  }
}
