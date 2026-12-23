"use client"

import * as React from "react"
import {
  clearComposerPrefill, COMPOSER_PREFILL_EVENT, consumeComposerPrefill,
  newChatPrefill, type ComposerPrefill,
} from "@/lib/chat/chat-actions"
import type { ChatDraftApi } from "./use-chat-draft"

type Options = {
  ownerId?: string | null
  chatId: string | null
  draft: Pick<ChatDraftApi, "loadInitial" | "save">
  inputRef: { current: string }
  setInput: (value: string) => void
  onOccupied: () => void
  onCreateSkill: (accepted: boolean) => void
}

/** «Convertir en habilidad» belongs to the next new-chat transition,
 * never to the source chat or a composer that happens to be live later. */
export function useComposerPrefill({ ownerId, chatId, draft, inputRef, setInput, onOccupied, onCreateSkill }: Options) {
  const pending = React.useRef<ComposerPrefill | null>(null)
  const mounted = React.useRef(false)
  const accept = React.useRef<(text: string, creator?: boolean) => void>(() => {})
  React.useLayoutEffect(() => {
    accept.current = (text, creator) => {
      if (inputRef.current || draft.loadInitial()) {
        if (creator) onCreateSkill(false)
        onOccupied()
        return
      }
      inputRef.current = text
      setInput(text)
      draft.save(text)
      if (creator) onCreateSkill(true)
    }
  })

  React.useLayoutEffect(() => {
    const request = pending.current
    pending.current = null
    // An already mounted composer must have witnessed the correct source.
    // Session storage is a fallback only when navigation remounts the page.
    const remount = !mounted.current
    mounted.current = true
    if (!ownerId || chatId !== null || (!request && !remount)) {
      clearComposerPrefill()
    } else {
      const stored = consumeComposerPrefill(ownerId)
      const brief = request ? newChatPrefill(request, ownerId) : stored
      if (brief) accept.current(brief.text, brief.skill === "skill-creator")
    }
    if (!ownerId || !chatId) return
    function onPrefill(event: Event) {
      const brief = (event as CustomEvent<ComposerPrefill>).detail
      if (brief?.kind === "current" && typeof brief.text === "string" && brief.text.trim()) {
        accept.current(brief.text)
      } else if (brief?.kind === "new") {
        if (brief.sourceChatId === chatId && newChatPrefill(brief, ownerId)) pending.current = brief
        else clearComposerPrefill()
      }
    }
    window.addEventListener(COMPOSER_PREFILL_EVENT, onPrefill)
    return () => window.removeEventListener(COMPOSER_PREFILL_EVENT, onPrefill)
  }, [ownerId, chatId])
}
