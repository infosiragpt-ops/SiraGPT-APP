"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ChevronRight, FileText, History, ListChecks, MessageSquare, RefreshCw, Search, X } from "lucide-react"
import { apiClient } from "@/lib/api"
import type { ChatPageResult } from "@/lib/chat-context-integrated"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import {
  category, chatWorkPageSize, listedThreads, matchingThreads, readSummary, type Category, type Observed, type WorkThread,
} from "@/lib/chat/work-summary"
import "./chat-work-summary.css"

type Props = {
  owner: string
  threads: readonly WorkThread[]
  more?: { busy: boolean; load: () => Promise<ChatPageResult> }
  close: () => void
  openChat: (id: string) => void
  restoreFocus: () => void
}
const icons = { agent: ListChecks, document: FileText, response: MessageSquare }
const filters = ["all", "live", "waiting", "unconfirmed"] as const

/** Only mounted while this dialog is open. New account, selection or page
 * means a new observer. No intervals and no overlapping refresh requests. */
function useWorkPage(key: string, session: AbortSignal) {
  const [data, setData] = useState<Observed>()
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  const [round, setRound] = useState(0)
  useEffect(() => {
    if (!key || session.aborted) return
    const controller = new AbortController()
    const stop = () => controller.abort()
    session.addEventListener("abort", stop, { once: true })
    const live = () => !session.aborted && !controller.signal.aborted
    const ids = key.split(",")
    let inflight = false
    let next: number | undefined
    let canRefresh = true
    async function load() {
      if (!live() || inflight || document.hidden) return
      inflight = true
      window.clearTimeout(next)
      setBusy(true)
      setFailed(false)
      try {
        const response = await apiClient.getChatWorkSummary(ids, controller.signal)
        if (!live()) return
        const result = readSummary(response, ids)
        if (!result) throw new Error("Invalid chat summary")
        setData(result)
        canRefresh = result.items.some(row => row.phase !== "stale")
        if (canRefresh) next = window.setTimeout(() => { void load() }, 15_000)
      } catch {
        if (live()) {
          canRefresh = false
          setData(undefined)
          setFailed(true)
        }
      } finally {
        inflight = false
        if (live()) setBusy(false)
      }
    }
    const visible = () => {
      if (document.hidden) window.clearTimeout(next)
      else if (canRefresh) void load()
    }
    void load()
    document.addEventListener("visibilitychange", visible)
    return () => {
      stop()
      window.clearTimeout(next)
      session.removeEventListener("abort", stop)
      document.removeEventListener("visibilitychange", visible)
    }
  }, [key, session, round])
  return { data, busy, failed, refresh: () => { if (!busy) setRound(n => n + 1) } }
}

// Draft changes stay in this component. Only an explicit submit may switch
// the observed IDs, so typing never causes a series of status requests.
function TitleSearch({ applied, onSearch }: { applied: string; onSearch: (term: string) => void }) {
  const t = useTranslations("chatWork")
  const field = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(applied)
  const reset = () => {
    setDraft("")
    onSearch("")
    field.current?.focus({ preventScroll: true })
  }
  return <form className="work-search" role="search" onSubmit={event => {
    event.preventDefault()
    const query = draft.trim().replace(/\s+/g, " ")
    setDraft(query)
    if (query !== applied) onSearch(query)
  }}>
    <div>
      <Search aria-hidden />
      <input ref={field} type="text" role="searchbox" aria-label={t("searchLabel")} placeholder={t("searchHint")}
        dir="auto" value={draft} maxLength={160} autoComplete="off" spellCheck={false} enterKeyHint="search"
        onChange={event => setDraft(event.currentTarget.value)} />
      {(applied || draft) && <button type="button" aria-label={t("clearSearch")} title={t("clearSearch")} onClick={reset}>
        <X aria-hidden />
      </button>}
      <button type="submit" aria-label={t("searchAction")}>{t("search")}</button>
    </div>
    {applied && draft.trim() !== applied && <p>{t("appliedSearch")} <bdi>{applied}</bdi></p>}
  </form>
}

function OlderChats({ more, session }: { more: NonNullable<Props["more"]>; session: AbortSignal }) {
  const t = useTranslations("chatWork")
  const inFlight = useRef(false)
  const [waiting, setWaiting] = useState(false)
  const [failed, setFailed] = useState(false)
  const busy = waiting || more.busy
  const load = async () => {
    if (busy || inFlight.current || session.aborted) return
    inFlight.current = true
    setWaiting(true)
    setFailed(false)
    try {
      const result = await more.load()
      if (!session.aborted) setFailed(result === "failed")
    } catch {
      if (!session.aborted) setFailed(true)
    } finally {
      inFlight.current = false
      if (!session.aborted) setWaiting(false)
    }
  }
  return <div className="work-older">
    {failed && !busy && <p role="alert">{t("olderFailed")}</p>}
    <button type="button" data-testid="work-older" disabled={busy} onClick={() => void load()}>
      {busy ? <ThinkingIndicator size="xs" label={t("olderBusy")} /> : <History aria-hidden />}
      {t(busy ? "olderBusy" : "older")}
    </button>
  </div>
}

function PageContent({ current, session, filter, setFilter, onOpen }: {
  filter: Category | "all"
  setFilter: (value: Category | "all") => void
  current: Map<string, WorkThread>
  session: AbortSignal
  onOpen: (id: string) => void
}) {
  const t = useTranslations("chatWork")
  const locale = useLocale()
  const clock = useMemo(() => new Intl.DateTimeFormat(locale, {
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }), [locale])
  const { data, busy, failed, refresh } = useWorkPage(Array.from(current.keys()).join(","), session)
  const entries = data?.items || []
  const rows = filter === "all" ? entries : entries.filter(entry => category(entry.phase) === filter)
  return <>
    <div className="work-check">
      <span role="status">
        {busy && <ThinkingIndicator size="xs" label={t("checking")} />}
        {data ? t("latest", { at: clock.format(data.now) }) : busy && t("checking")}
      </span>
      <button type="button" data-testid="work-refresh" onClick={refresh} disabled={busy}>
        <RefreshCw aria-hidden />{t(failed ? "retry" : "refresh")}
      </button>
    </div>
    {failed ? <p className="work-empty" role="alert">{t("failed")}</p> : !data ? null :
      !entries.length ? <div className="work-empty"><strong>{t("noActive")}</strong><p>{t("none")}</p></div> :
      <>
        <div className="work-filters">
          {filters.map(key => <button type="button" key={key} aria-pressed={filter === key}
            onClick={() => setFilter(key)} data-testid={"work-filter-" + key}>
            {t(key)} <span>{key === "all" ? entries.length : entries.filter(row => category(row.phase) === key).length}</span>
          </button>)}
        </div>
        <div className="work-list">
          {rows.length ? <ul>
            {rows.map(row => {
              const Icon = icons[row.kind]
              return <li key={row.chatId}>
                <button type="button" onClick={() => {
                  if (!session.aborted && current.has(row.chatId)) onOpen(row.chatId)
                }}>
                  <span className="work-icon"><Icon aria-hidden /></span>
                  <span className="work-chat">
                    <bdi dir="auto">{current.get(row.chatId)?.title || t("fallback")}</bdi>
                    <small>{t("kind." + row.kind)} · <time dateTime={new Date(row.updatedAt).toISOString()}
                      aria-label={t("time", { at: clock.format(row.updatedAt) })}>{clock.format(row.updatedAt)}</time></small>
                  </span>
                  <span className="work-phase" data-state={category(row.phase)}>{t("phase." + row.phase)}</span>
                  <ChevronRight aria-hidden />
                </button>
              </li>
            })}
          </ul> : <p className="work-empty">{t("emptyFilter")}</p>}
        </div>
        <p className="work-hint">{t(rows.some(row => row.phase === "stale") ? "recheck" : "note")}</p>
      </>}
  </>
}

export default function ChatWorkSummary({ owner, threads, more, close, openChat, restoreFocus }: Props) {
  const t = useTranslations("chatWork")
  const [session] = useState(authSessionSignal)
  const [origin] = useState(owner)
  const [allPage, setAllPage] = useState(0)
  const [query, setQuery] = useState("")
  const [matchPage, setMatchPage] = useState(0)
  const page = query ? matchPage : allPage
  const setPage = query ? setMatchPage : setAllPage
  const [filter, setFilter] = useState<Category | "all">("all")
  const eligible = useMemo(() => listedThreads(owner, threads), [owner, threads])
  const visible = useMemo(() => matchingThreads(eligible, query), [eligible, query])
  const last = Math.max(0, Math.ceil(visible.size / chatWorkPageSize) - 1)
  const offset = Math.min(page, last) * chatWorkPageSize
  const current = useMemo(() => new Map(Array.from(visible).slice(offset, offset + chatWorkPageSize)), [visible, offset])
  useLayoutEffect(() => {
    if (session.aborted || owner !== origin) return close()
    session.addEventListener("abort", close, { once: true })
    return () => session.removeEventListener("abort", close)
  }, [session, close, owner, origin])
  if (session.aborted || owner !== origin) return null
  return <Dialog open onOpenChange={show => { if (!show) close() }}>
    <DialogContent showCloseButton={false} data-testid="chat-work" className="chat-work-panel"
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
      <div className="work-heading">
        <div>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription aria-live="polite">{visible.size ? t(query ? "matchScope" : "scope", {
            start: offset + 1, end: offset + current.size, count: visible.size, total: eligible.size,
          }) : t(query ? "noMatch" : "missing")}</DialogDescription>
        </div>
        <button type="button" aria-label={t("close")} onClick={close}><X aria-hidden /></button>
      </div>
      {(!!eligible.size || !!query) && <TitleSearch applied={query} onSearch={value => {
        setQuery(value)
        setMatchPage(0)
      }} />}
      {!!current.size && <PageContent key={Array.from(current.keys()).join(",")} current={current}
        session={session} filter={filter} setFilter={setFilter} onOpen={id => { close(); openChat(id) }} />}
      {last > 0 && <div className="work-pages">
        <button type="button" disabled={!offset} onClick={() => setPage(Math.min(page, last) - 1)}>{t("back")}</button>
        <span>{Math.min(page, last) + 1} / {last + 1}</span>
        <button type="button" disabled={page >= last} onClick={() => setPage(page + 1)}>{t("next")}</button>
      </div>}
      {more && page >= last && <OlderChats more={more} session={session} />}
    </DialogContent>
  </Dialog>
}
