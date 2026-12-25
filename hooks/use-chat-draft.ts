"use client"

import * as React from "react"
import { clearComposerPrefill } from "@/lib/chat/chat-actions"

const STORAGE_PREFIX = "sira:chat-draft:"
const NEW_CHAT_SCOPE = "__new__"
const SAVE_DEBOUNCE_MS = 350
export const MAX_DRAFT_CHARS = 64 * 1024
const discardPending = new Set<() => void>()

export function storageKey(
  userId: string | null | undefined,
  chatId: string | null | undefined,
): string | null {
  if (!userId || typeof userId !== "string") return null
  const scope = chatId && typeof chatId === "string" ? chatId : NEW_CHAT_SCOPE
  return `${STORAGE_PREFIX}${userId}:${scope}`
}

// null means absent. A blocked read (undefined) never authorizes a write.
function safeGet(key: string): string | null | undefined {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return undefined
  }
}

function safeSet(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

function safeRemove(key: string): boolean {
  try {
    window.localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

type ProjectChat = { id: string; userId: string; projectId?: string | null }

function projectDraftKey(owner: string, project: string, chat: ProjectChat): string | null {
  if (!owner || !project || chat?.userId !== owner || chat.projectId !== project) return null
  if (typeof chat.id !== "string" || !chat.id.trim() || chat.id !== chat.id.trim() || chat.id.length > 255 ||
      chat.id === NEW_CHAT_SCOPE || chat.id.startsWith("temp-chat-") || /[:/?#%\\\p{Cc}\p{Cs}]/u.test(chat.id)) return null
  return storageKey(owner, chat.id)
}

/** A project launch only seeds an empty, server-confirmed destination. Read
 * the write back before leaving the page, without relying on a debounce. */
export function saveProjectDraft(owner: string, project: string, chat: ProjectChat, text: string) {
  const key = projectDraftKey(owner, project, chat)
  if (!key) return "identity"
  if (!text.trim() || text.length > MAX_DRAFT_CHARS) return "unavailable"
  try {
    const existing = window.localStorage.getItem(key)
    if (existing && existing !== text) return "conflict"
    if (!existing && !safeSet(key, text)) return "unavailable"
    return window.localStorage.getItem(key) === text ? "saved" : "unavailable"
  } catch { return "unavailable" }
}

// Older launchers stored an unscoped text and a project hint. Read text
// only after the authenticated chat and project agree with that hint.
export function recoverLegacyProjectDraft(
  owner: string, chat: ProjectChat & { project?: { id: string } | null; messages: readonly unknown[] }, occupied: boolean,
) {
  const project = chat?.project?.id
  if (!project || !projectDraftKey(owner, project, chat)) return null
  const hintKey = `project-prefill-context:${chat.id}`
  const textKey = `project-prefill:${chat.id}`
  try {
    const raw = window.sessionStorage.getItem(hintKey)
    if (!raw) return null
    let matched = false
    try { matched = JSON.parse(raw)?.projectId === project } catch { /* unusable hint */ }
    window.sessionStorage.removeItem(hintKey)
    if (!matched || !Array.isArray(chat.messages) || chat.messages.length) return null
    if (occupied) return null
    const text = window.sessionStorage.getItem(textKey)
    if (!text?.trim()) return null
    const result = saveProjectDraft(owner, project, chat, text)
    if (result === "conflict" || result === "identity") return null
    if (result === "saved") window.sessionStorage.removeItem(textKey)
    return { text, saved: result === "saved" }
  } catch { return null }
}

/**
 * Wipe every saved composer draft from localStorage. Call this from
 * the sign-out flow so a different account on the same device cannot
 * see the previous user's in-progress chat text.
 */
export function clearAllChatDrafts(): void {
  if (typeof window === "undefined") return
  clearComposerPrefill()
  // An unmount or visibility change can flush a debounced write after logout.
  for (const discard of discardPending) discard()
  try {
    const toRemove: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k && k.startsWith(STORAGE_PREFIX)) toRemove.push(k)
    }
    for (const k of toRemove) safeRemove(k)
  } catch {
    /* enumeration blocked — best-effort only */
  }
}

export interface ChatDraftApi {
  loadInitial: () => string | null
  save: (value: string) => void
  clear: () => void
  webSearch: boolean
  setWebSearch: (selected: boolean) => void
  startTemporary: (temporary: string) => void
  /** Whether the confirmed chat accepted this draft, including local-only handoff. */
  adoptTemporary: (temporary: string | null, confirmed: string) => boolean
}

/**
 * useChatDraft — debounced, per-(user, chat) draft persistence for the
 * composer.
 *
 * Drafts are scoped to BOTH the signed-in userId AND the chatId so:
 *   - Each conversation keeps its own in-progress text across reloads.
 *   - A different account on a shared device cannot see another user's
 *     unsent message (the key namespace doesn't overlap, and
 *     `clearAllChatDrafts()` should also be called on sign-out as a
 *     belt-and-suspenders cleanup).
 *
 * The "new chat" surface uses one per-user `__new__` scope. It is cleared
 * synchronously when the user sends the first turn, so a reload before send
 * restores the prompt without leaking it into the conversation that is later
 * created by the backend.
 *
 * Race-safety contract:
 *   - The storage key is snapshotted at `save()` time, not at flush
 *     time. If the user types in chat A and switches to chat B before
 *     the 350ms debounce flushes, A's text still lands under A's key.
 *   - Multiple pending writes for different keys all flush; pending
 *     writes for the same key are coalesced against their original value.
 *
 * Failure modes (private browsing, quota, disabled storage) are
 * swallowed silently — the composer must keep working either way.
 */
export function useChatDraft(
  chatId: string | null | undefined,
  userId: string | null | undefined,
  onUnavailable?: () => void,
): ChatDraftApi {
  const key = storageKey(userId, chatId)
  const session = React.useMemo(() => ({ owner: userId }), [userId])
  const scope = React.useMemo(() => ({ key, session }), [key, session])
  const active = React.useRef(scope)
  const warn = React.useRef(onUnavailable)
  const mounted = React.useRef(false)
  React.useLayoutEffect(() => { warn.current = onUnavailable }, [onUnavailable])
  React.useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  // A web selection is deliberately tab-local. It is never restored from
  // saved text or a previous login, even if the draft contains a URL.
  const [webKeys, setWebKeys] = React.useState<ReadonlySet<string>>(() => new Set())
  React.useLayoutEffect(() => {
    if (active.current.session !== scope.session) setWebKeys(new Set())
    active.current = scope
  }, [scope])

  const setWebSearch = React.useCallback((selected: boolean) => {
    const target = active.current.key
    if (!target) return
    setWebKeys(previous => {
      if (previous.has(target) === selected) return previous
      const next = new Set(previous)
      if (selected) next.add(target)
      else next.delete(target)
      if (next.size > 64) next.delete(next.values().next().value!)
      return next
    })
  }, [])

  const moveSearch = React.useCallback((from: string, to: string) => {
    setWebKeys(previous => {
      if (!previous.has(from)) return previous
      const next = new Set(previous)
      next.delete(from)
      next.add(to)
      return next
    })
  }, [])

  const startTemporary = React.useCallback((temporary: string) => {
    if (!temporary.startsWith("temp-chat-") || chatId || active.current !== scope) return
    const target = storageKey(userId, temporary)
    if (key && target) moveSearch(key, target)
  }, [scope, chatId, userId, key, moveSearch])

  // Keep the baseline for each coalesced edit. Another tab may edit or
  // clear the same draft while our timer is suspended.
  type Baseline = ReturnType<typeof safeGet>
  type Write = { value: string; expected: Baseline }
  const pendingByKeyRef = React.useRef(new Map<string, Write>())
  const observed = React.useRef<{ scope: typeof scope; value: Baseline } | null>(null)
  const flushTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const commit = React.useCallback((key: string, { value, expected }: Write) => {
    const current = safeGet(key)
    const next = value ? value.slice(0, MAX_DRAFT_CHARS) : null
    if (current !== next && (current === undefined || current !== expected ||
        !(next === null ? safeRemove(key) : safeSet(key, next)))) {
      if (mounted.current && active.current.key === key) warn.current?.()
      return
    }
    if (active.current.key === key) observed.current = { scope: active.current, value: next }
  }, [])

  const flush = React.useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    const pending = pendingByKeyRef.current
    if (pending.size === 0) return
    pendingByKeyRef.current = new Map()
    for (const [key, write] of pending) commit(key, write)
  }, [commit])

  const baseline = React.useCallback((key: string) => {
    const previous = pendingByKeyRef.current.get(key)
    if (previous) return previous.expected
    if (observed.current?.scope === scope) return observed.current.value
    const value = safeGet(key)
    observed.current = { scope, value }
    return value
  }, [scope])

  const save = React.useCallback((value: string) => {
    if (!mounted.current || active.current !== scope || !scope.key) return
    pendingByKeyRef.current.set(scope.key, { value, expected: baseline(scope.key) })
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current)
    flushTimerRef.current = setTimeout(flush, SAVE_DEBOUNCE_MS)
  }, [flush, scope, baseline])

  const clear = React.useCallback(() => {
    if (!mounted.current || active.current !== scope || !scope.key) return
    const expected = baseline(scope.key)
    // Drop any pending write for this key so it doesn't race the clear,
    // but leave pending writes for OTHER keys (e.g. a different chat the
    // user already switched into) intact.
    pendingByKeyRef.current.delete(scope.key)
    commit(scope.key, { value: "", expected })
  }, [scope, baseline, commit])

  const loadInitial = React.useCallback((): string | null => {
    if (typeof window === "undefined") return null
    const key = active.current.key
    if (!key) return null
    const current = safeGet(key)
    observed.current = { scope: active.current, value: current }
    const pending = pendingByKeyRef.current.get(key)
    if (pending) {
      if (current === undefined || pending.expected === current) return pending.value || null
      pendingByKeyRef.current.delete(key)
    }
    return current ?? null
  }, [])

  // Only a confirmed first send may transfer a follow-up. Some creation
  // flows use the home composer until confirmation, without a temporary ID.
  const adoptTemporary = React.useCallback((temporary: string | null, confirmed: string) => {
    if (!mounted.current || active.current.session !== scope.session) return false
    if (temporary === null ? active.current !== scope : !temporary.startsWith("temp-chat-")) return false
    if (!confirmed.trim() || confirmed === NEW_CHAT_SCOPE ||
        confirmed.startsWith("temp-chat-")) return false
    const source = storageKey(userId, temporary)
    const target = storageKey(userId, confirmed)
    if (!source || !target || source !== active.current.key) return false
    const pending = pendingByKeyRef.current
    const saved = safeGet(source)
    const write = pending.get(source)
    if (saved === undefined || (write && write.expected !== saved)) return false
    const value = write?.value ?? saved
    if (pending.has(target) || safeGet(target) !== null) return false
    moveSearch(source, target)
    if (value == null) return true
    if (value && !safeSet(target, value.slice(0, MAX_DRAFT_CHARS))) {
      // Keep the original durable copy if storage rejected the handoff.
      pending.set(target, { value, expected: null })
      return true
    }
    pending.delete(source)
    if (safeGet(source) === saved) safeRemove(source)
    return true
  }, [userId, scope, moveSearch])

  // Flush pending writes on tab hide / unload so unsaved keystrokes
  // survive the inevitable race with `beforeunload`.
  React.useEffect(() => {
    if (typeof window === "undefined") return
    const onHide = () => flush()
    const discard = () => {
      pendingByKeyRef.current.clear()
      observed.current = null
      setWebKeys(previous => previous.size ? new Set() : previous)
    }
    discardPending.add(discard)
    window.addEventListener("beforeunload", onHide)
    document.addEventListener("visibilitychange", onHide)
    return () => {
      discardPending.delete(discard)
      window.removeEventListener("beforeunload", onHide)
      document.removeEventListener("visibilitychange", onHide)
      flush()
    }
  }, [flush])

  return { loadInitial, save, clear, adoptTemporary, startTemporary,
    webSearch: Boolean(key && webKeys.has(key)), setWebSearch }
}
