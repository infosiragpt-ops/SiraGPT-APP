"use client"

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { confirmBrowserSource, type ComputerBrowserTab } from "@/lib/computer-navigate-client"
import { browserSourceAddress, type SourceLink } from "./browser-reader"
import { MAX_SAVED_LINK_CHARS, saveBrowserLink } from "./save-browser-link"

export type BrowserWorkspace = {
  owner: string
  onUse: (urls: readonly string[]) => string | undefined
}

type SourceOptions = {
  workspace?: BrowserWorkspace
  conversationId?: string | null
  sessionId?: string | null
  tab?: ComputerBrowserTab
  ready: boolean
}

type Save = { url: string; confirmed: boolean }
const emptySaves = { entries: new Map<string, Save>(), version: 0 }
// At most one page of receipts. Never evict an outstanding write.
const SAVE_LIMIT = 100

// State belongs to the browser, not the transient dropdown. A late response
// cannot append to a different draft or authorize a different address.
export function useBrowserSource({ workspace, conversationId, sessionId, tab, ready }: SourceOptions) {
  const t = useTranslations("reader")
  const [checking, setChecking] = useState(false)
  const [saves, setSaves] = useState(emptySaves)
  const active = useRef<AbortController | null>(null)
  const current = useRef(workspace)
  current.current = workspace
  const owner = workspace?.owner
  const url = tab && browserSourceAddress(tab.url)
  const chat = conversationId?.trim() || null
  const identity = JSON.stringify([owner, chat, sessionId, tab?.id, tab?.url])
  const session = authSessionSignal()

  useLayoutEffect(() => {
    setSaves(emptySaves)
    const forget = () => {
      active.current?.abort()
      active.current = null
      setChecking(false)
      setSaves(emptySaves)
    }
    session.addEventListener("abort", forget, { once: true })
    return () => session.removeEventListener("abort", forget)
  }, [owner, chat, sessionId, session])
  const reconcileBookmarks = useCallback((account: string, links: readonly SourceLink[]) => {
    if (account !== owner || !saves.entries.size) return
    const present = new Set(links.map(link => link.url))
    // An earlier list cannot supersede a newer receipt or cancel a pending save.
    setSaves(previous => {
      if (previous !== saves) return previous
      const entries = new Map(previous.entries)
      for (const [key, item] of entries) if (item.confirmed && !present.has(item.url)) entries.delete(key)
      return entries.size === previous.entries.size ? previous : { ...previous, entries }
    })
  }, [owner, saves])

  useLayoutEffect(() => {
    setChecking(false)
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [identity, ready, session])

  // The same URL can be open in multiple tabs. Share the pending-write
  // guard, but show a receipt only on the exact tab and address it came from.
  const writing = useMemo(() => {
    const urls = new Set<string>()
    for (const item of saves.entries.values()) if (!item.confirmed) urls.add(item.url)
    return urls
  }, [saves.entries])
  if (!workspace || !owner) return undefined
  const receipt = saves.entries.get(identity)
  const pending = checking || receipt?.confirmed === false
  const enabled = Boolean(ready && url && sessionId && !pending)
  const stored = receipt?.confirmed === true
  const canSave = enabled && !stored && writing.size < SAVE_LIMIT &&
    Boolean(url && url.length <= MAX_SAVED_LINK_CHARS && !writing.has(url))
  async function apply(kind: "add" | "save", clean: () => boolean) {
    if (!enabled || session.aborted || active.current || !clean() || !url || !owner || !sessionId || !tab) return
    const save = kind === "save"
    if (save && (!canSave || !window.confirm(t("memoryPrompt") + "\n\n" + url))) return
    const controller = new AbortController()
    active.current = controller
    setChecking(true)
    const valid = () => active.current === controller && !controller.signal.aborted && !session.aborted &&
      current.current?.owner === owner && clean()
    let dispatched: Save | undefined
    let confirmed = false
    try {
      const matches = await confirmBrowserSource({
        userId: owner, conversationId: chat, sessionId, tabId: tab.id, url,
      }, controller.signal)
      if (!valid()) return
      if (!matches) return toast.error(t("noPageSource"))
      if (!save) {
        const message = current.current!.onUse([url])
        if (message) toast.error(message)
        else toast.success(t("addedLink"))
        return
      }
      // Changing tabs cancels validation and notices, not a POST already sent.
      // The record itself identifies this dispatch, even after leaving and
      // returning to the same owner, chat, browser session and tab IDs.
      const ticket = { url, confirmed: false }
      dispatched = ticket
      setSaves(previous => {
        const entries = new Map(previous.entries)
        if (entries.size >= SAVE_LIMIT) {
          for (const [key, item] of entries) {
            if (item.confirmed) { entries.delete(key); break }
          }
        }
        entries.set(identity, ticket)
        return { ...previous, entries }
      })
      await saveBrowserLink(owner, url)
      confirmed = true
      if (valid()) toast.success(t("saved"))
    } catch {
      if (valid()) toast.error(t(dispatched ? "saveFailed" : "noPageSource"))
    } finally {
      if (dispatched && !session.aborted) setSaves(previous => {
        if (previous.entries.get(identity) !== dispatched) return previous
        const entries = new Map(previous.entries)
        if (confirmed) entries.set(identity, { url, confirmed: true })
        else entries.delete(identity)
        return { entries, version: previous.version + Number(confirmed) }
      })
      if (active.current === controller) {
        active.current = null
        setChecking(false)
      }
    }
  }
  return {
    addLabel: t("add"), saveLabel: t(stored ? "saved" : "remember"),
    canAdd: enabled, canSave, pending, stored, apply, bookmarkVersion: saves.version, reconcileBookmarks,
  }
}
