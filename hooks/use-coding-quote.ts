"use client"

import * as React from "react"
import { authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import { quoteBelongs, type CodeQuote, type QuoteScope } from "@/lib/agentes-coding/editor-quote"

type Draft = { quote: CodeQuote; session: ReturnType<typeof captureAuthSession> }

/** An excerpt lives only in this editor/chat. A stale selection must not
 * turn into an ordinary unscoped question on a second click. */
export function useCodingQuote(workspace: QuoteScope | null, owner?: string, chat?: string | null) {
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const current = React.useRef<Draft | null>(null)
  const remove = React.useCallback(() => {
    current.current = null
    setDraft(null)
  }, [])
  const active = workspace && workspace.userId === owner && workspace.chatId === chat ? workspace : null
  const quote = draft && quoteBelongs(draft.quote, active) ? draft.quote : null
  React.useEffect(() => {
    if (draft && (!quote || !isAuthSessionCurrent(draft.session))) {
      if (current.current === draft) remove()
      return
    }
    if (!draft) return
    const signal = authSessionSignal()
    signal.addEventListener("abort", remove, { once: true })
    return () => signal.removeEventListener("abort", remove)
  }, [draft, quote, remove])
  function include(item: CodeQuote) {
    if (!quoteBelongs(item, active)) return "changed" as const
    if (current.current) return "already" as const
    const next = { quote: item, session: captureAuthSession() }
    current.current = next
    setDraft(next)
  }
  function take() {
    if (!draft || !quote || current.current !== draft || !isAuthSessionCurrent(draft.session)) return false
    remove()
    return true
  }
  return { quote, include, remove, take }
}
