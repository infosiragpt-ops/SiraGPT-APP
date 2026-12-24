"use client"

import { useEffect, useRef, useState } from "react"
import { apiClient } from "@/lib/api"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { readerError, sameReaderRequest, type ReaderRequest, type ReaderEntry, type ReaderResponse } from "@/lib/chat/browser-reader"
import {
  activateTab, appendTab, newReaderSession, removeTab, resumeReading, updateTab,
  stillOpen, type OpenArticle, type ReaderSession, type ReaderUpdate,
} from "@/lib/chat/reader-tabs"

// Share only concurrent reads of the exact URL in this reader. Each tab or
// comparison owns a separate signal. The last cancellation stops the POST.
function createReaderRequests() {
  const pages = new Map<string, { controller: AbortController; response: Promise<ReaderResponse>; readers: number }>()
  return function readWeb(input: ReaderRequest, signal: AbortSignal, refresh = false) {
    const session = authSessionSignal()
    if (signal.aborted) return Promise.reject(signal.reason)
    // Searches are metered per tab and coalesced at the provider boundary.
    const url = input.kind === "page" ? input.value : null
    let request = url ? pages.get(url) : undefined
    if (!request) {
      const controller = new AbortController()
      const response = refresh && input.kind === "search"
        ? apiClient.readWeb(input, controller.signal, true)
        : apiClient.readWeb(input, controller.signal)
      request = { controller, response, readers: 0 }
      if (url) pages.set(url, request)
    }
    const shared = request
    shared.readers++
    return new Promise<ReaderResponse>((resolve, reject) => {
      function leave() {
        signal.removeEventListener("abort", stop)
        session.removeEventListener("abort", stop)
        shared.readers--
        if (url && !shared.readers) pages.delete(url)
      }
      function stop() {
        leave()
        if (!shared.readers) shared.controller.abort()
        reject(signal.aborted ? signal.reason : Object.assign(new Error("session_changed"), { status: 401 }))
      }
      signal.addEventListener("abort", stop, { once: true })
      session.addEventListener("abort", stop, { once: true })
      shared.response.then(
        value => { if (!signal.aborted && !session.aborted) { leave(); resolve(value) } },
        error => { if (!signal.aborted && !session.aborted) { leave(); reject(error) } },
      )
    })
  }
}

export type ReaderRecovery = "retry" | "refresh"

export function useReaderTabs(paused?: ReaderSession) {
  const [session, render] = useState(() => paused ?? newReaderSession())
  const [readWeb] = useState(createReaderRequests)
  const latest = useRef(session)
  const requests = useRef(new Map<number, AbortController>())
  const tab = session.tabs.find(item => item.id === session.active)!

  useEffect(() => {
    const controllers = requests.current
    return () => {
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
    }
  }, [])

  // Initiate requests only from user events. Reserve the tab and version
  // synchronously so rapid clicks and deferred renders cannot reuse either.
  function commit(next: ReaderSession) {
    if (next === latest.current) return false
    latest.current = next
    render(next)
    return true
  }
  function update(action: ReaderUpdate, id = tab.id) {
    return commit(updateTab(latest.current, id, action))
  }
  function abort(id: number) {
    requests.current.get(id)?.abort()
    requests.current.delete(id)
  }
  function readPage(url: string, signal: AbortSignal) {
    return readWeb({ kind: "page", value: url }, signal)
  }
  async function open(request: ReaderRequest | null, id = tab.id, recovery?: ReaderRecovery) {
    const pending = latest.current.tabs.find(item => item.id === id)?.pending
    if (pending && request && sameReaderRequest(pending, request)) return
    abort(id)
    if (!update({ type: "open", request, recover: Boolean(recovery) }, id) || !request) return
    // The reducer also distinguishes a page reload from a new navigation.
    // Only searches set the transport's cache-bypass flag in readWeb.
    const refresh = recovery === "refresh"
    const revision = latest.current.tabs.find(item => item.id === id)!.revision
    const controller = new AbortController()
    requests.current.set(id, controller)
    try {
      const response = await readWeb(request, controller.signal, refresh)
      if (!controller.signal.aborted) update({ type: "received", revision, response, readAt: Date.now(), refresh }, id)
    } catch (cause) {
      if (!controller.signal.aborted) update({ type: "failed", revision, key: readerError(cause), refresh }, id)
    } finally {
      if (requests.current.get(id) === controller) requests.current.delete(id)
    }
  }
  function add(request?: ReaderRequest) {
    if (!commit(appendTab(latest.current))) return false
    if (request) void open(request, latest.current.active)
    return true
  }
  function remove(id: number) {
    if (!commit(removeTab(latest.current, id))) return false
    abort(id)
    return true
  }
  function select(id: number) {
    return commit(activateTab(latest.current, id))
  }
  function jump(item: OpenArticle) {
    if (!stillOpen(latest.current, item)) return false
    select(item.id)
    return true
  }
  function stop(discardDraft = false) {
    abort(tab.id)
    update({ type: "stop", discardDraft })
  }
  function visit(index: number) {
    if (update({ type: "visit", index })) abort(tab.id)
  }
  // A background read may have committed a result before the next render.
  function changedSinceRender() {
    return latest.current !== session
  }
  function restore(entries: ReaderEntry[], active: number) {
    const next = resumeReading(latest.current, entries, active)
    if (next === latest.current) return false
    for (const id of requests.current.keys()) abort(id)
    return commit(next)
  }
  return { session, tab, changedSinceRender, restore, open, readPage, update, stop, add, select, jump, remove, visit }
}
