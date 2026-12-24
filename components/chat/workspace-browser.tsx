"use client"

import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type Ref } from "react"
import { useLocale, useTranslations } from "next-intl"
import { BrowserViews } from "./browser-views"
import { ReaderBody } from "./reader-body"
import { ReaderChanges } from "./reader-changes"
import { ReaderLocalSearch } from "./reader-local-search"
import "./workspace-reader.css"
import {
  ArrowLeft, ArrowRight, Bookmark, BookmarkPlus, Check, CornerDownRight,
  ExternalLink, Globe, ListChecks, Plus, Search, SquarePlus, RotateCw, SlidersHorizontal, TextSearch, Square, X,
} from "lucide-react"
import { READER_SELECTION_MAX, toggleSource } from "@/lib/chat/reader-sources"
import { comparisonHistory, hasReaderEdits, MAX_READER_TABS, openArticles, pauseReaderSession, type OpenArticle, type ReaderSession } from "@/lib/chat/reader-tabs"
import { authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import { useReaderTabs, type ReaderRecovery } from "./use-reader-tabs"
import { ReaderTabs } from "./reader-tabs"
import { ReaderSessionCopy, ReadingAge } from "./reader-session-copy"
import { encodeReaderCopy, type ReaderCopy } from "@/lib/chat/reader-snapshot"
import { ReaderSaved } from "./reader-saved"
import { ReaderAppliedFilters, ReaderFilterEditor } from "./reader-filters"
import { ReaderFind, type FindTarget } from "./reader-find"
import type { AskAboutReading, ReviewedReadings } from "./reader-excerpts"
import { ReaderComparison, type ComparisonStates } from "./reader-comparison"
import { captureReading, forgetReading, freshNotebook, readingFor, storeReading } from "@/lib/chat/reader-notebook"
import type { ReadingDraft } from "@/lib/documents/reader-report"
import { PensandoBars } from "@/components/pensando-bars"
import { browserUrlFromPrompt } from "@/lib/computer-navigate"
import { MAX_SAVED_LINK_CHARS, saveBrowserLink } from "@/lib/chat/save-browser-link"
import {
  parseReaderAddress, publicLink, readerFilters, readerSite, readWithFilters,
  type ReaderEntry, type ReaderRequest, type SourceLink, type ReaderFilters,
} from "@/lib/chat/browser-reader"

export type ReaderReturn = ReviewedReadings & {
  view?: {
    session: ReaderSession
    review: boolean
    comparisonStates: ComparisonStates
    scroll: WeakMap<ReaderEntry, number>
    saves?: ReturnType<typeof createSaveVisit>
  }
}
export type PauseReader = (owner: string, chatId: string | null) => ReaderReturn | undefined
export type FindInReader = (owner: string, chatId: string | null, query: string) => boolean

type Props = {
  owner: string
  chatId?: string | null
  onClose: () => void
  reviewed?: ReaderReturn
  pauseRef?: Ref<PauseReader>
  findRef?: Ref<FindInReader>
  onReviewedOpen?: () => void
  onAsk?: AskAboutReading
  onUse: (links: readonly string[]) => string | undefined
  onInteractive: (url: string) => void
  onProject?: () => void
  onEdit?: (draft: ReadingDraft) => void
}

// A visit can pause while Interactive is visible. Keep only its in-memory
// receipts, never the request or a replay function. Only a mounted reader
// in that visit may display a completion or invalidate an open list.
type SaveState = "saving" | "saved" | "failed"
function createSaveVisit(owner: string, chatId: string | null, session: AbortSignal) {
  const empty = { states: new Map<string, SaveState>(), version: 0 }
  let current = empty
  const listeners = new Set<() => void>()
  return {
    owner, chatId, session,
    snapshot: () => session.aborted ? empty : current,
    subscribe(notify: () => void) {
      listeners.add(notify)
      session.addEventListener("abort", notify, { once: true })
      return () => {
        listeners.delete(notify)
        session.removeEventListener("abort", notify)
      }
    },
    publish(states: Map<string, SaveState>, saved = false) {
      if (session.aborted) return
      current = { states, version: current.version + (saved ? 1 : 0) }
      for (const notify of listeners) notify()
    },
  }
}
function useReaderSaves(owner: string, chatId: string | null, previous?: ReturnType<typeof createSaveVisit>) {
  const t = useTranslations("reader")
  const [visit] = useState(() => {
    const session = authSessionSignal()
    return previous && previous.owner === owner && previous.chatId === chatId && previous.session === session
      ? previous : createSaveVisit(owner, chatId, session)
  })
  const { states, version } = useSyncExternalStore(visit.subscribe, visit.snapshot, visit.snapshot)

  function mark(url: string, state: SaveState) {
    if (visit.session.aborted) return
    const next = new Map(visit.snapshot().states)
    next.delete(url)
    next.set(url, state)
    // Retain at most one page of receipts besides in-flight requests.
    for (const [key, value] of next) {
      if (next.size <= 100) break
      if (value !== "saving") next.delete(key)
    }
    visit.publish(next, state === "saved")
  }

  async function save(url: string) {
    if (!owner || visit.session.aborted || visit.owner !== owner || visit.chatId !== chatId) return
    const state = visit.snapshot().states.get(url)
    if (state === "saving" || state === "saved" || !window.confirm(t("memoryPrompt") + "\n\n" + url)) return
    mark(url, "saving")
    try {
      await saveBrowserLink(owner, url)
      mark(url, "saved")
    } catch {
      mark(url, "failed")
    }
  }
  const reconcile = useCallback((links: readonly SourceLink[]) => {
    const current = visit.snapshot()
    if (current.version !== version) return
    const present = new Set(links.map(link => link.url))
    const keep = [...current.states].filter(([key, state]) => state !== "saved" || present.has(key))
    if (keep.length !== current.states.size) visit.publish(new Map(keep))
  }, [visit, version])
  return { states, save, reconcile, visit, version }
}

type PageActions = {
  owner: string
  saves: ReturnType<typeof useReaderSaves>
  onAdd: (links: readonly string[]) => void
  onToggle: (item: SourceLink) => void
  selectedOrigin?: SourceLink
  selected: readonly SourceLink[]
  onTab?: (url: string) => void
  tabLimit: boolean
}

function SourceActions({ source, owner, saves, onAdd, onToggle, selected, selectedOrigin, onTab, tabLimit }: { source: SourceLink } & PageActions) {
  const t = useTranslations("reader")
  const url = publicLink(source.url)
  if (!url) return null
  const state = owner && saves.states.get(url)
  const chosen = Boolean(selectedOrigin) || selected.some(item => item.url === url)
  const full = !chosen && selected.length >= READER_SELECTION_MAX

  return (
    <div className="reader-actions">
      <button type="button" onClick={() => onAdd([url])}><CornerDownRight />{t("add")}</button>
      <button type="button" className="reader-pin" data-testid="reader-pin"
        aria-label={t(chosen ? "unpin" : "pin")} title={t(full ? "full" : chosen ? "unpin" : "pin")}
        aria-pressed={chosen} disabled={full} onClick={() => onToggle(selectedOrigin ?? source)}>
        {chosen ? <Check /> : <Plus />}<span>{t(chosen ? "chosen" : "choose")}</span>
      </button>
      {onTab && <button type="button" data-testid="reader-open-tab" className="reader-tab-open"
        disabled={tabLimit} aria-label={t("openTab")} title={t(tabLimit ? "tabLimit" : "openTab")}
        onClick={() => onTab(url)}><SquarePlus /></button>}
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label={t("external")} title={t("external")}><ExternalLink /></a>
      {owner && url.length <= MAX_SAVED_LINK_CHARS && (
        <button type="button" aria-disabled={state === "saved" || state === "saving"}
          title={state === "saved" ? t("saved") : t("remember")}
          aria-label={state === "saved" ? t("saved") : t("remember")} onClick={() => void saves.save(url)}>
          {state === "saving" ? <PensandoBars size={16} /> : state === "saved" ? <Check /> : <BookmarkPlus />}
        </button>
      )}
      {state === "failed" && <span role="alert">{t("saveFailed")}</span>}
    </div>
  )
}

// This component is keyed by user and conversation. Only an explicit
// local copy can survive leaving the current chat or reloading the page.
export default function WorkspaceBrowser({ owner, chatId = null, onClose, onUse, onInteractive, onProject, onEdit, reviewed, pauseRef, findRef, onReviewedOpen, onAsk }: Props) {
  const t = useTranslations("reader")
  const locale = useLocale()
  const [started] = useState(captureAuthSession)
  const tabs = useReaderTabs(reviewed?.view?.session)
  const { session, tab, update } = tabs
  const { history, address, draft, siteError, pending, error } = tab
  const tabLimit = session.tabs.length >= MAX_READER_TABS
  const scroll = useRef(reviewed?.view?.scroll ?? new WeakMap<ReaderEntry, number>())
  const form = useId()
  const setAddress = (value: string) => update({ type: "input", address: value })
  const setDraft = (draft: ReaderFilters | null) => update({ type: "edit", draft })
  const [selected, setSelected] = useState<readonly SourceLink[]>(() => reviewed?.selected ?? [])
  const [book, setBook] = useState(() => reviewed?.book ?? freshNotebook())
  const latestPins = useRef({ selected, book })
  useLayoutEffect(() => { latestPins.current = { selected, book } }, [selected, book])
  // The comparison unmounts when returning to a tab. Keep failed or stopped
  // reads with the selected links until an explicit retry or removal.
  const [comparisonStates, setComparisonStates] = useState<ComparisonStates>(() => reviewed?.view?.comparisonStates ?? {})
  const [review, setReview] = useState(() => reviewed?.view?.review ?? Boolean(reviewed))
  useEffect(() => {
    if (reviewed) onReviewedOpen?.()
  }, [reviewed, onReviewedOpen])
  const [bookmarks, setBookmarks] = useState<{ filter: string; version: number } | null>(null)
  const saves = useReaderSaves(owner, chatId, reviewed?.view?.saves)
  const savedOpen = bookmarks !== null
  const savedButton = useRef<HTMLButtonElement>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const reviewToggle = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [find, setFind] = useState<FindTarget | null>(null)
  const findOpen = Boolean(find)
  const [local, setLocal] = useState<{ articles: OpenArticle[]; initial: string } | null>(null)
  const localButton = useRef<HTMLButtonElement>(null)
  const findButton = useRef<HTMLButtonElement>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const article = useRef<HTMLDivElement>(null)
  const entry = history.entries[history.index]
  const data = entry?.data
  // Keep the chosen search result selected through a redirect. The address,
  // external link, bookmark and an explicit new selection use the actual page.
  const selectedOrigin = entry?.redirectedFrom ? selected.find(item => item.url === entry.redirectedFrom) : undefined
  const pinned = data?.kind === "page" ? readingFor(book, selectedOrigin ?? data) : undefined
  const activeRequest = pending ?? error?.retry ?? entry?.request
  const edited = hasReaderEdits(tab, activeRequest)
  const filters = draft ?? readerFilters(activeRequest)
  const filtered = Boolean(filters.site?.trim() || filters.freshness)
  const filtersOpen = Boolean(draft && !tab.filtersHidden && !findOpen && !savedOpen)
  const canSubmitQuery = parseReaderAddress(address)?.kind === "search"
  // Editing the filters after a timeout does not change the scope of the
  // submitted query until the user runs a new search.
  const scopedQuery = canSubmitQuery && (filtered ||
    (activeRequest?.kind === "search" && activeRequest.value === address.trim() &&
      Boolean(activeRequest.site || activeRequest.freshness)))
  const canFind = data?.kind === "page" && !review && !savedOpen && !pending && !error
  const scopeNotice = scopedQuery && !savedOpen && !filtersOpen ? form + "-scope" : undefined

  function editFilters(next: ReaderFilters) {
    setFind(null)
    setDraft(next)
  }

  function hideFilters() {
    update({ type: "hideFilters" })
  }

  function openFind(query = "") {
    hideFilters()
    setFind(old => !query && old ? old : { query, index: 0 })
    if (!query) {
      findInput.current?.focus()
      findInput.current?.select()
    }
  }

  // Search only the visible article, synchronously. Never defer a command
  // to a future response, switch tabs, or read a previously paused session.
  useImperativeHandle(findRef, () => (account, chat, query) => {
    if (!owner || owner !== account || chatId !== chat || !isAuthSessionCurrent(started) ||
      !canFind || local || tabs.changedSinceRender() || !article.current?.isConnected ||
      article.current.closest("[hidden], [inert], [aria-hidden=true]")) return false
    openFind(query)
    return true
  })

  function focusQuery() {
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }

  function submit(separate = false) {
    if (savedOpen) return
    if (canSubmitQuery && filters.site?.trim() && !readerSite(filters.site)) {
      setFind(null)
      update({ type: "invalidSite" })
      return
    }
    const request = readWithFilters(address, filters)
    if (separate && request) newTab(request)
    else open(request)
  }

  function closeFind() {
    setFind(null)
    findButton.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    input.current?.focus()
  }, [])

  useEffect(() => {
    if (savedOpen) input.current?.focus({ preventScroll: true })
  }, [savedOpen])

  function toggleSaved() {
    if (pending) return
    rememberScroll()
    setReview(false)
    setFind(null)
    hideFilters()
    setFeedback(null)
    setBookmarks(savedOpen ? null : { filter: "", version: 0 })
    if (savedOpen) savedButton.current?.focus({ preventScroll: true })
  }

  function refreshSaved() {
    if (content.current) content.current.scrollTop = 0
    input.current?.focus({ preventScroll: true })
    setBookmarks(previous => previous && { ...previous, version: previous.version + 1 })
  }

  function onToggle(item: SourceLink) {
    const url = publicLink(item.url)
    if (!url) return
    const removing = selected.some(source => source.url === url)
    if (!removing && selected.length >= READER_SELECTION_MAX) return
    if (removing) {
      const lost = book.quotes.filter(quote => quote.reading.requested === url).length
      if ((lost || selected.length === 1 && (book.topic || book.summary)) && !window.confirm(t("forgetReading"))) return
      setBook(previous => selected.length === 1 ? freshNotebook() : forgetReading(previous, url))
      setComparisonStates(previous => {
        const next = { ...previous }
        delete next[url]
        return next
      })
    } else if (!savedOpen && !review && !pending && !error && data?.kind === "page" && data === item) {
      // Pin the version the reader is looking at. A reload, newer tab or
      // closed tab must not change its text or date before the first quote.
      // Search results and memory links have no article body to capture.
      try {
        const reading = captureReading(url, data, entry.readAt ?? 0)
        setBook(previous => storeReading(previous, reading))
      } catch {
        setFeedback(t("pinUnavailable"))
        return
      }
    }
    setFeedback(null)
    // The remove button is about to unmount. Keep keyboard navigation
    // inside this panel so Escape goes back to results even after removal.
    if (review && selected.length > 1) reviewToggle.current?.focus({ preventScroll: true })
    if (review && selected.length === 1) {
      setReview(false)
      input.current?.focus({ preventScroll: true })
    }
    setSelected(previous => toggleSource(previous, item))
  }

  function onAdd(links: readonly string[]) {
    setFeedback(onUse(links) || "")
  }

  const actions = { owner, saves, onAdd, selected, onToggle, tabLimit }
  const many = session.tabs.length > 1
  const available = many ? openArticles(session) : []

  function findInTabs() {
    if (available.length) setLocal({ articles: available, initial: findInput.current?.value ?? "" })
  }

  function dismissLocal() {
    setLocal(null)
    requestAnimationFrame(() => (localButton.current ?? input.current)?.focus({ preventScroll: true }))
  }

  function jumpToMatch(item: OpenArticle, target: FindTarget) {
    rememberScroll()
    if (!tabs.jump(item)) return false
    clearOverlays()
    setLocal(null)
    setFind(target)
    requestAnimationFrame(() => findInput.current?.focus({ preventScroll: true }))
    return true
  }

  // Capture scroll without storing DOM or copied page bodies. A closed tab
  // and a history entry removed by forward navigation can be collected.
  function rememberScroll() {
    if (entry && content.current && !pending && !error && !review && !savedOpen) {
      scroll.current.set(entry, content.current.scrollTop)
    }
  }
  // Snapshot on an explicit handoff only. Typing, scrolling and navigation
  // in the reader do not push state into the enclosing chat on every render.
  useImperativeHandle(pauseRef, () => (account, chat) => {
    if (!owner || owner !== account || chatId !== chat || !isAuthSessionCurrent(started)) return
    if (!selected.length && !session.tabs.some(item => item.history.index >= 0)) return
    rememberScroll()
    const states = { ...comparisonStates }
    for (const url of Object.keys(states)) if (states[url] === "pending") states[url] = "stopped"
    return {
      selected, book,
      view: { session: pauseReaderSession(session), review, comparisonStates: states, scroll: scroll.current, saves: saves.visit },
    }
  })
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = entry && !pending && !error && !review && !savedOpen
      ? scroll.current.get(entry) ?? 0 : 0
  }, [entry, tab.id, pending, error, review, savedOpen])

  function clearOverlays() {
    setFind(null)
    setBookmarks(null)
    setFeedback(null)
    setReview(false)
  }

  function resume(copy: ReaderCopy) {
    if (!tabs.restore(copy.tabs.map(item => item.entry), copy.active)) return
    scroll.current = new WeakMap(copy.tabs.map(({ entry, scroll }) => [entry, scroll] as const))
    clearOverlays()
    setSelected(copy.selected)
    setBook(copy.book)
    setComparisonStates({})
    if (!copy.tabs.length) setReview(true)
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
  }

  function newTab(request?: ReaderRequest) {
    rememberScroll()
    if (!tabs.add(request)) {
      setFeedback(t("tabLimit"))
      return
    }
    clearOverlays()
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
  }

  function openTab(url: string) {
    const address = publicLink(url)
    if (address) newTab({ kind: "page", value: address })
  }

  function selectTab(id: number) {
    rememberScroll()
    if (tabs.select(id)) clearOverlays()
  }

  function removeTab(id: number) {
    if (!tabs.remove(id)) return
    if (id === tab.id) clearOverlays()
    requestAnimationFrame(() => {
      const section = input.current?.closest(".workspace-reader")
      const next = section?.querySelector<HTMLButtonElement>('[data-reader-tab][aria-selected="true"]')
      const target = next ?? input.current
      if (target && (document.activeElement === document.body || section?.contains(document.activeElement))) {
        target.focus({ preventScroll: true })
      }
    })
  }

  function stop(discardDraft = false) {
    clearOverlays()
    tabs.stop(discardDraft)
  }

  function visit(index: number) {
    if (!history.entries[index]) return
    rememberScroll()
    clearOverlays()
    tabs.visit(index)
  }

  function open(request: ReaderRequest | null, recovery?: ReaderRecovery) {
    rememberScroll()
    clearOverlays()
    if (draft || content.current?.contains(document.activeElement)) input.current?.focus({ preventScroll: true })
    void tabs.open(request, tab.id, recovery)
  }

  function follow(event: MouseEvent, url: string) {
    if (event.button === 1 || event.ctrlKey || event.metaKey) {
      event.preventDefault()
      openTab(url)
    } else if (event.button === 0) open({ kind: "page", value: url })
  }

  return (
    <section className="workspace-reader" data-testid="workspace-reader" aria-label={t("title")}
      onKeyDown={event => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return
        if (local) return
        if (available.length && event.shiftKey && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
          event.preventDefault()
          event.stopPropagation()
          findInTabs()
          return
        }
        if (canFind && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
          event.preventDefault()
          event.stopPropagation()
          openFind()
          return
        }
        if (event.key !== "Escape") return
        event.preventDefault()
        event.stopPropagation()
        if (findOpen) { closeFind(); return }
        if (filtersOpen) { hideFilters(); input.current?.focus(); return }
        if (savedOpen) { toggleSaved(); return }
        if (review) {
          setReview(false)
          reviewToggle.current?.focus()
          return
        }
        const current = entry?.request.value || ""
        if (pending || error || address !== current) {
          stop(true)
          input.current?.focus({ preventScroll: true })
        } else onClose()
      }}>
      <header>
        <h2><Globe />{t("title")}</h2>
        <BrowserViews view="reader" project={Boolean(onProject)}
          notice={{ title: scopedQuery ? t("filteredInteractive") : undefined, id: scopeNotice }}
          onSelect={view => {
            if (view === "project") { onProject?.(); return }
            if (view === "reader") {
              if (savedOpen) toggleSaved()
              input.current?.focus()
              return
            }
            const request = parseReaderAddress(savedOpen ? "" : address)
            if (!savedOpen && address.trim() && !request) {
              open(null)
              return
            }
            // An interactive search engine cannot enforce the reader scope.
            // Send a page or an unfiltered query only on explicit activation.
            // Page addresses are already canonical and public. Extracting a
            // URL from free text here would truncate paths such as O'Brien.
            if (request?.kind === "page") onInteractive(request.value)
            else onInteractive(request && !scopedQuery ? browserUrlFromPrompt(request.value) : "")
          }} />
        <button type="button" className="workspace-icon" aria-label={t("newTab")} data-testid="reader-new-tab"
          title={t(tabLimit ? "tabLimit" : "newTab")} disabled={tabLimit} onClick={() => newTab()}><Plus /></button>
        {owner && <button type="button" className="workspace-icon" aria-label={t("savedLinks")}
          ref={savedButton} title={t("savedLinks")} data-testid="reader-saved"
          aria-pressed={savedOpen} onClick={toggleSaved} disabled={Boolean(pending)}><Bookmark /></button>}
        <button type="button" className="workspace-icon" aria-label={t("close")} onClick={onClose}><X /></button>
      </header>
      {many && <div className="reader-tab-strip">
        <ReaderTabs session={session} prefix={form} onSelect={selectTab} onRemove={removeTab} />
        {available.length > 0 && <button type="button" ref={localButton} data-testid="reader-find-tabs"
          aria-keyshortcuts="Control+Shift+F Meta+Shift+F" aria-label={t("acrossTabs")} title={t("acrossTabs")}
          aria-haspopup="dialog" onClick={findInTabs}><Search size={17} /></button>}
      </div>}
      {local && <ReaderLocalSearch {...local} jump={jumpToMatch} dismiss={dismissLocal} />}
      <form id={form} className="reader-navigation" onSubmit={e => {
        e.preventDefault()
        submit()
      }}>
        <button type="button" className="workspace-icon" disabled={!savedOpen && history.index <= 0 && !(entry && (pending || error))}
          aria-label={t(savedOpen ? "return" : "back")} onClick={() => savedOpen ? toggleSaved() : visit(pending || error ? history.index : history.index - 1)}><ArrowLeft /></button>
        {!savedOpen && <button type="button" className="workspace-icon reader-forward" disabled={history.index + 1 >= history.entries.length}
          aria-label={t("forward")} onClick={() => visit(history.index + 1)}><ArrowRight /></button>}
        {savedOpen ? (
          <button type="button" className="workspace-icon" aria-label={t("reloadLinks")} title={t("reloadLinks")} onClick={refreshSaved}><RotateCw /></button>
        ) : pending ? (
          <button type="button" className="workspace-icon" aria-label={t("stop")} onClick={() => stop()}><Square /></button>
        ) : (
          <button type="button" className="workspace-icon" aria-label={t("reload")} disabled={!entry} onClick={() => void open(entry.request, "refresh")}><RotateCw /></button>
        )}
        <div className="reader-address">
          {!savedOpen && <button type="button" data-testid="reader-filters" className="workspace-icon reader-options"
            disabled={Boolean(pending)} title={t("searchFilters")} aria-label={t("searchFilters")}
            data-active={filtered} aria-expanded={filtersOpen} aria-controls={filtersOpen ? form + "-filters" : undefined}
            onClick={() => filtersOpen ? hideFilters() : editFilters(filters)}><SlidersHorizontal /></button>}
          <input ref={input} type={savedOpen ? "search" : "text"} aria-label={t(savedOpen ? "filterLinks" : "address")}
            aria-describedby={scopeNotice}
            autoComplete="off" spellCheck={false} autoCapitalize="off" placeholder={t(savedOpen ? "filterLinks" : "address")}
            onKeyDown={e => {
              if (!e.nativeEvent.isComposing && !savedOpen && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault()
                if (address.trim()) submit(true)
              }
            }}
            value={bookmarks?.filter ?? address} maxLength={savedOpen ? 400 : 2048} onChange={e => {
              if (bookmarks) {
                setBookmarks({ ...bookmarks, filter: e.target.value })
                if (content.current) content.current.scrollTop = 0
              } else setAddress(e.target.value)
            }} />
          {!savedOpen && <button type="submit" className="workspace-icon" aria-label={t("go")} disabled={!address.trim()}><ArrowRight /></button>}
        </div>
        {canFind && <button type="button" ref={findButton} className="workspace-icon"
          aria-label={t("find")} title={t("find")} aria-pressed={findOpen}
          onClick={() => { hideFilters(); setFind(value => value ? null : { query: "", index: 0 }) }}><TextSearch /></button>}
      </form>
      {scopeNotice && <p className="reader-feedback" id={scopeNotice} role="status" data-testid="reader-scope-notice">
        {t(filtered ? "filtersActive" : "filtersCleared")}
      </p>}
      {draft && filtersOpen && <ReaderFilterEditor form={form} filters={draft} invalid={siteError} change={editFilters}
        canSearch={canSubmitQuery} focusQuery={focusQuery} />}
      {canFind && find && <ReaderFind initial={find} article={article} input={findInput} onClose={closeFind} />}
      {selected.length > 0 && <div className="reader-selection" data-testid="reader-selection">
        <button type="button" ref={reviewToggle} disabled={Boolean(pending)}
          aria-expanded={review} aria-label={t(review ? "return" : "review")}
          onClick={() => {
            rememberScroll()
            setFind(null)
            hideFilters()
            setBookmarks(null)
            setReview(value => !value)
            setFeedback(null)
          }}>
          {review ? <ArrowLeft /> : <ListChecks />}
          <span>{review ? t("return") : t("list", { count: selected.length, limit: READER_SELECTION_MAX })}</span>
        </button>
        <button type="button" data-testid="reader-use-list" onClick={() => onAdd(selected.map(row => row.url))}>
          {t("useList")}<CornerDownRight />
        </button>
      </div>}
      {feedback !== null && <p role={feedback ? "alert" : "status"} className="reader-feedback">{feedback || t("added")}</p>}
      {tab.editsKept && edited && !savedOpen && !review && (
        <p role="status" className="reader-feedback">{t("editsKept")}</p>
      )}
      {entry?.savedAt && !pending && !error && !savedOpen && !review &&
        <ReadingAge readAt={entry.readAt ?? entry.savedAt} onRefresh={() => void open(entry.request, "refresh")} />}
      <div key={tab.id} ref={content} className="reader-content" aria-busy={Boolean(pending)}
        id={form + "-view"} role={many ? "tabpanel" : undefined} aria-labelledby={many ? form + "-tab-" + tab.id : undefined}>
        {bookmarks ? (
          <>
            {owner && !bookmarks.filter && <ReaderSessionCopy owner={owner} chatId={chatId}
              canSave={Boolean(selected.length || session.tabs.some(item => item.history.index >= 0))}
              hasWork={Boolean(many || address || filtered || entry || selected.length || book.topic || book.summary)}
              hasNewWork={() => tabs.changedSinceRender() || latestPins.current.selected !== selected || latestPins.current.book !== book}
              prepare={() => encodeReaderCopy(session, selected, book, scroll.current)}
              onResume={resume} />}
            <ReaderSaved key={JSON.stringify([bookmarks.version, saves.version])} owner={owner}
              filter={bookmarks.filter} onRetry={refreshSaved}
              onCompleteList={saves.reconcile}
              onOpen={value => void open({ kind: "page", value })}
              actions={source => <SourceActions source={source} {...actions} owner="" onTab={openTab} />} />
          </>
        ) : review && selected.length ? (
          <div className="reader-review">
            <h3>{t("pinnedTitle")}</h3>
            <p>{t("pinnedInfo")}</p>
            <ReaderComparison onAsk={onAsk} selected={selected} history={comparisonHistory(session)} book={book} change={setBook} onEdit={onEdit}
              readPage={tabs.readPage} states={comparisonStates} setStates={setComparisonStates} />
            <ol>
              {selected.map((source, i) => {
                const reading = readingFor(book, source)
                return <li key={source.url}>
                  <span aria-hidden>{i + 1}</span>
                  <button type="button" title={t("opening", { number: i + 1 })} dir="auto"
                    onClick={e => follow(e, source.url)} onAuxClick={e => follow(e, source.url)}>
                    <strong>{reading?.title ?? source.title}</strong><bdi dir="ltr">{source.url}</bdi>
                    {reading && reading.url !== source.url && <bdi dir="ltr">→ {reading.url}</bdi>}
                    <bdi>{reading ? t("accessed", { date: new Date(reading.readAt).toLocaleString(locale) }) : t("pendingReading")}
                      {reading?.partial && " · " + t("partialReading")}</bdi>
                  </button>
                  <button type="button" aria-label={t("remove", { number: i + 1 })} className="workspace-icon"
                    onClick={() => onToggle(source)}><X /></button>
                </li>
              })}
            </ol>
          </div>
        ) : pending ? (
          <p className="reader-status" role="status"><PensandoBars />{t(pending.kind === "search" ? "loadingSearch" : "loadingPage")}</p>
        ) : error ? (
          <div role="alert" className="reader-notice">
            <p>{t(error.key)}</p>
            {error.retry && edited && <p id={form + "-retry"}>{t("retryPrevious")}</p>}
            {error.retry && <button type="button" aria-describedby={edited ? form + "-retry" : undefined}
              onClick={() => void open(error.retry!, error.refresh ? "refresh" : "retry")}>{t("retry")}</button>}
          </div>
        ) : !data ? (
          <div className="reader-empty"><Globe /><h3>{t("searchTitle")}</h3><p>{t("prompt")}</p></div>
        ) : data.kind === "search" ? (
          <>
            <span role="status">{t("results")}</span>
            <h3 dir="auto">{data.query}</h3>
            <ReaderAppliedFilters site={data.site} freshness={data.freshness} reset={() =>
              void open({ kind: "search", value: data.query })} />
            {!data.results.length && <p className="reader-notice">{t("empty")}</p>}
            {data.results.map(item => publicLink(item.url) && (
              <article key={item.url} className="reader-hit">
                <h4><button type="button" onClick={e => follow(e, item.url)}
                  onAuxClick={e => follow(e, item.url)}>{item.title}</button></h4>
                <span><bdi dir="ltr">{item.domain}</bdi>{item.date &&
                  <> · <bdi title={t("dateReported")}>{item.date}</bdi></>}</span>
                <p dir="auto">{item.snippet}</p>
                <SourceActions source={item} {...actions} onTab={openTab} />
              </article>
            ))}
          </>
        ) : (
          <article>
            <span><bdi dir="ltr">{data.domain}</bdi></span>
            <button type="button" className="reader-on-site" onClick={() => {
              editFilters({ site: new URL(data.url).hostname })
              setAddress("")
              focusQuery()
            }}>{t("siteAction")}</button>
            <h3 dir="auto">{data.title}</h3>
            <SourceActions key={data.url} source={data} {...actions} selectedOrigin={selectedOrigin} />
            {pinned && <p role="status" className="reader-notice" data-testid="reader-held-version">
              {t("pinnedReading", { title: pinned.title, date: new Date(pinned.readAt).toLocaleString(locale) })}
            </p>}
            {pinned && <ReaderChanges key={entry.readAt} selected={pinned} entry={entry} quotes={book.quotes} />}
            <div ref={article} className="reader-page" dir="auto">
              <ReaderBody data={data} follow={follow} />
            </div>
            {data.truncated && <p className="reader-notice">{t("truncated")}</p>}
          </article>
        )}
      </div>
    </section>
  )
}
