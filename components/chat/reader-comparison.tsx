"use client"

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ArrowRight, BookOpen, Check, ChevronDown, Columns2, Plus, Quote, RefreshCw, Search, Square, X } from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import { readerError, type BrowserHistory, type ReaderResponse, type SourceLink } from "@/lib/chat/browser-reader"
import {
  QUOTE_LIMIT, addQuote, captureReading, filterPassages, passageKey, quotedText, readingFor, storeReading,
  type Notebook, type Passage, type Quotation, type Reading,
} from "@/lib/chat/reader-notebook"
import type { ReadingDraft } from "@/lib/documents/reader-report"
import type { AskAboutReading } from "./reader-excerpts"
import { ReaderNotes } from "./reader-notes"
import "./reader-comparison.css"

type Props = {
  onAsk?: AskAboutReading
  book: Notebook
  selected: readonly SourceLink[]
  history: BrowserHistory
  change: Dispatch<SetStateAction<Notebook>>
  readPage: (url: string, signal: AbortSignal) => Promise<ReaderResponse>
  states: ComparisonStates
  setStates: Dispatch<SetStateAction<ComparisonStates>>
  onEdit?: (draft: ReadingDraft) => void
}

type LoadState = "pending" | "stopped" | ReturnType<typeof readerError>
export type ComparisonStates = Record<string, LoadState>
type Panel = {
  source: SourceLink
  number: number
  show: boolean
  state?: LoadState
  retry: () => void
  book: Notebook
  filter: string
  focus?: Quotation
  sameAs: number
  onQuote: (quote: Quotation) => void
}

function passageQuote(reading: Reading, p: Passage, from = 0, to = p.text.length): Quotation {
  return { reading, index: p.index, from, to, note: "" }
}

function ReadPassages({ reading, book, filter, focus, onQuote }: Pick<Panel, "book" | "filter" | "focus" | "onQuote"> & { reading: Reading }) {
  const t = useTranslations("reader")
  const rows = filterPassages(reading, filter)
  const [limit, setLimit] = useState(() => Math.max(24, focus ? focus.index + 1 : 0))
  const [selection, setSelection] = useState<Quotation>()
  const target = useRef<HTMLParagraphElement>(null)
  const keys = new Set(book.quotes.map(passageKey))
  const full = keys.size >= QUOTE_LIMIT

  useEffect(() => {
    if (!target.current || !focus || focus.reading !== reading) return
    const node = target.current
    const selection = node.ownerDocument.getSelection()
    let mark: Range | undefined
    const frame = requestAnimationFrame(() => {
      if (node !== target.current || !node.isConnected) return
      const text = node.firstChild
      if (!text || text.nodeType !== Node.TEXT_NODE || text.textContent !== reading.passages[focus.index].text) return
      node.scrollIntoView({ block: "center", inline: "nearest" })
      node.focus({ preventScroll: true })
      if (!selection) return
      // Restore the exact occurrence within this passage. Native selection
      // leaves the single text node intact for subsequent pointer selections.
      mark = node.ownerDocument.createRange()
      mark.setStart(text, focus.from)
      mark.setEnd(text, focus.to)
      selection.removeAllRanges()
      selection.addRange(mark)
      const bounds = mark.getBoundingClientRect?.()
      if (!bounds) return
      // A long paragraph can be taller than the mobile reading area.
      const scroll = [node.closest<HTMLElement>(".read-passages"), node.closest("article")]
        .find(el => el && el.scrollHeight > el.clientHeight)
      if (!scroll) return
      const view = scroll.getBoundingClientRect()
      if (bounds.top < view.top || bounds.bottom > view.bottom) {
        scroll.scrollTop += bounds.top - view.top - Math.max(0, (view.height - bounds.height) / 2)
      }
    })
    return () => {
      cancelAnimationFrame(frame)
      if (mark && selection?.rangeCount && selection.getRangeAt(0) === mark) selection.removeAllRanges()
    }
  }, [focus, reading])

  // A passage is a single plain text node. Never anchor a selection using
  // indexOf, HTML, the page title, a search snippet or text from another tab.
  function select(p: Passage, node: HTMLParagraphElement) {
    const selected = node.ownerDocument.getSelection()
    const range = selected?.rangeCount === 1 ? selected.getRangeAt(0) : null
    if (!range || range.collapsed || range.startContainer !== node.firstChild ||
      range.endContainer !== node.firstChild || node.textContent !== p.text) {
      setSelection(undefined)
      return
    }
    const item = passageQuote(reading, p, range.startOffset, range.endOffset)
    // Enter can release on the newly focused paragraph. A second action
    // for the existing quote would push the target below the mobile fold.
    try { setSelection(!keys.has(passageKey(item)) && quotedText(item) === range.toString() ? item : undefined) }
    catch { setSelection(undefined) }
  }

  return <>
    {selection && <div className="read-selection">
      <button type="button" className="read-link" disabled={full || keys.has(passageKey(selection))}
        onClick={() => { onQuote(selection); setSelection(undefined) }}>
        <Quote />{t("citeRange")}<span dir="auto">{quotedText(selection)}</span>
      </button>
      <button type="button" className="read-icon" aria-label={t("clearRange")} onClick={() => setSelection(undefined)}><X /></button>
    </div>}
    <div className="read-passages" data-testid="passages">
      {filter && <p role="status">{t("passageCount", { count: rows.length })}</p>}
      {rows.slice(0, limit).map(p => {
        const quote = passageQuote(reading, p)
        const present = keys.has(passageKey(quote))
        const marked = focus?.index === p.index
        return <div key={p.index} className="read-passage" data-marked={marked} data-cited={present} data-passage={p.index + 1}>
          <p dir="auto" ref={marked ? target : undefined} tabIndex={-1}
            onPointerUp={e => select(p, e.currentTarget)}
            onKeyUp={e => select(p, e.currentTarget)}>{p.text}</p>
          <button type="button" disabled={present || full}
            aria-label={t(present ? "cited" : "cite", { n: p.index + 1 })}
            title={t(present ? "cited" : "cite", { n: p.index + 1 })}
            onClick={() => onQuote(quote)}>
            {present ? <Check /> : <Plus />}<span>{p.index + 1}</span>
          </button>
        </div>
      })}
      {rows.length > limit && <button type="button" className="read-link" onClick={() => setLimit(value => value + 24)}>
        <ChevronDown />{t("showMoreText")}
      </button>}
    </div>
  </>
}

function ComparisonPage({ source, number, show, state, retry, book, filter, focus, sameAs, onQuote }: Panel) {
  const t = useTranslations("reader")
  const locale = useLocale()
  const reading = readingFor(book, source)
  const pending = state === "pending"
  const redirected = reading && reading.url !== source.url
  return <article data-testid="comparison-page" aria-busy={pending} data-visible={show} aria-label={t("pageN", { n: number })}>
    <header>
      <div className="read-line">
        <span className="read-ref">{number}</span>
        <bdi dir="ltr">{reading?.domain || source.domain}</bdi>
        {reading?.partial && <span className="read-warning">{t("partialReading")}</span>}
      </div>
      <h3 dir="auto" title={reading?.title || source.title}>{reading?.title || source.title}</h3>
      {sameAs > 0 && <p className="read-warning">{t("repeatSource", { n: sameAs })}</p>}
      <details>
        <summary>{t(redirected ? "redirect" : "viewLink")}</summary>
        <bdi dir="ltr">{source.url}</bdi>
        {redirected && <bdi dir="ltr">→ {reading.url}</bdi>}
        {reading && <span>{t("accessed", { date: new Date(reading.readAt).toLocaleString(locale) })}</span>}
      </details>
    </header>
    {reading ? (
      <ReadPassages key={filter} reading={reading} book={book} filter={filter} focus={focus} onQuote={onQuote} />
    ) : pending ? (
      <p className="read-status" role="status"><PensandoBars />{t("loadingPage")}</p>
    ) : (
      <div className="read-issue"><p role="alert">{t(state || "stopped")}</p>
        <button type="button" className="read-link" onClick={retry}><RefreshCw />{t("retry")}</button>
      </div>
    )}
  </article>
}

export function ReaderComparison({ selected, history, book, change, onEdit, onAsk, states, setStates, readPage }: Props) {
  const t = useTranslations("reader")
  const [open, setOpen] = useState(false)
  const [notes, setNotes] = useState(false)
  const [filter, setFilter] = useState("")
  const [column, setColumn] = useState(0)
  const [focus, setFocus] = useState<Quotation>()
  const active = useRef(new Map<string, AbortController>())
  const trigger = useRef<HTMLButtonElement>(null)
  const openingEditor = useRef(false)
  const search = useRef<HTMLInputElement>(null)
  const busy = Object.values(states).includes("pending")
  const count = book.quotes.length

  const stop = useCallback(() => {
    const urls = [...active.current.keys()]
    if (!urls.length) return
    for (const call of active.current.values()) call.abort()
    active.current.clear()
    setStates(current => {
      const next = { ...current }
      for (const url of urls) if (next[url] === "pending") next[url] = "stopped"
      return next
    })
  }, [setStates])

  useEffect(() => stop, [stop])

  function close() {
    stop()
    setOpen(false)
  }

  async function read(source: SourceLink, reuse: boolean) {
    const url = source.url
    if (readingFor(book, source) || active.current.has(url)) return
    // Only reuse a page actually read in this scoped reader. A hit,
    // snippet, failed load or unsubmitted address is never a quotation.
    const cached = reuse && [...history.entries].reverse().find(entry =>
      entry.data.kind === "page" && (entry.redirectedFrom ?? entry.data.url) === url && entry.readAt)
    // Closing the comparison or pressing Stop must not schedule a retry.
    // A previously failed request requires its own explicit retry.
    if (reuse && states[url] && !cached) return
    const controller = new AbortController()
    const auth = captureAuthSession()
    const current = () => !controller.signal.aborted && active.current.get(url) === controller
    active.current.set(url, controller)
    setStates(prev => ({ ...prev, [url]: "pending" }))
    try {
      const data = cached ? cached.data : await readPage(url, controller.signal)
      if (!current()) return
      if (!isAuthSessionCurrent(auth)) throw new Error("stale")
      const reading = captureReading(url, data, cached && cached.readAt || Date.now())
      change(prev => storeReading(prev, reading))
      setStates(prev => {
        const next = { ...prev }
        delete next[url]
        return next
      })
    } catch (cause) {
      if (current()) setStates(prev => ({ ...prev, [url]: readerError(cause) }))
    } finally {
      if (current()) active.current.delete(url)
    }
  }

  function start() {
    openingEditor.current = false
    setColumn(0)
    setFilter("")
    setFocus(undefined)
    setNotes(false)
    setOpen(true)
    for (const source of selected) void read(source, true)
  }

  function add(quote: Quotation) {
    change(prev => prev.quotes.length >= QUOTE_LIMIT ? prev : addQuote(prev, quote))
  }

  function locate(quote: Quotation) {
    const index = selected.findIndex(item => item.url === quote.reading.requested)
    if (index < 0) return
    setColumn(index)
    setFilter("")
    setFocus(quote)
    setNotes(false)
  }

  const destinations = selected.map(source => readingFor(book, source)?.url)
  const unique = new Set(destinations.filter(Boolean)).size
  const missing = destinations.filter(url => !url).length
  const partial = book.readings.filter(reading => reading.partial).length
  const only = selected.length === 1
  const title = t(only ? "readCitations" : "compareText")
  return <>
    <button className="read-trigger" data-testid="reader-compare" type="button" ref={trigger} onClick={start}>
      {only ? <BookOpen /> : <Columns2 />}{title}<ArrowRight />
    </button>
    <p className="read-trigger-hint">{t(count ? "resumeHints" : "compareHints", { count })}</p>
    <Dialog open={open} onOpenChange={visible => { if (!visible) close() }}>
      <DialogContent className="reading-panel" data-testid="reader-comparison" showCloseButton={false}
        aria-describedby={undefined}
        onKeyDown={event => {
          event.stopPropagation()
          if (!notes && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
            event.preventDefault()
            search.current?.focus()
            search.current?.select()
          }
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (!openingEditor.current) trigger.current?.focus({ preventScroll: true })
        }}>
        <header className="read-heading">
          <DialogTitle>{only ? <BookOpen /> : <Columns2 />}{title}</DialogTitle>
          <div role="group" className="read-views" aria-label={t("compareViews")}>
            <button type="button" onClick={() => setNotes(false)} aria-pressed={!notes}>{t("reader")}</button>
            <button type="button" onClick={() => setNotes(true)} disabled={busy} aria-pressed={notes}
              data-testid="open-reading-notes">{t("notebook")}<span>{count}</span></button>
          </div>
          <button type="button" aria-label={t("closeComparison")} className="read-icon" onClick={close}><X /></button>
        </header>
        {notes ? (
          open && <ReaderNotes book={book} change={change} selected={selected}
            onAsk={onAsk && ((request, readings) => {
              const issue = onAsk(request, readings)
              if (!issue) { openingEditor.current = true; close() }
              return issue
            })}
            onShow={locate} onEdit={onEdit && (draft => { openingEditor.current = true; close(); onEdit(draft) })} />
        ) : (
          <>
            <div className="read-toolbar">
              <label>
                <Search /><input ref={search} type="search" data-testid="filter-passages" maxLength={100}
                  placeholder={t("filterPassages")} aria-label={t("filterPassages")}
                  value={filter} onChange={e => { setFilter(e.target.value); setFocus(undefined) }} />
              </label>
              {busy ? <button type="button" className="read-link" onClick={stop}><Square />{t("stop")}</button> :
                <p role="status" data-testid="compare-coverage">
                  {t("readCount", { count: unique })}
                  {partial > 0 && " · " + t("partialCount", { count: partial })}
                  {missing > 0 && " · " + t("missingCount", { count: missing })}
                </p>}
            </div>
            {!only && <div className="read-tabs" aria-label={t("switchSource")} role="group">
              {selected.map((s, i) => <button key={s.url} type="button" aria-pressed={i === column} onClick={() => {
                setColumn(i)
                setFocus(undefined)
              }}>{i + 1} <bdi>{s.domain}</bdi></button>)}
            </div>}
            <div className="read-columns" data-size={selected.length}>
              {selected.map((source, i) => {
                const first = destinations.indexOf(destinations[i])
                return <ComparisonPage key={source.url} source={source} book={book}
                  number={i + 1} show={i === column} state={states[source.url]} retry={() => void read(source, false)}
                  sameAs={destinations[i] && first < i ? first + 1 : 0}
                  filter={filter} focus={focus?.reading.requested === source.url ? focus : undefined} onQuote={add} />
              })}
            </div>
          </>
        )}
        <footer className="read-foot">
          <p>{t(notes ? "localNotes" : count === QUOTE_LIMIT ? "maxQuotes" : "quoteHelp", { limit: QUOTE_LIMIT })}</p>
          <button type="button" className="read-link" onClick={() => setNotes(!notes)} disabled={busy}>
            {notes ? <BookOpen /> : <Quote />}{t(notes ? "backToReading" : "showNotes", { count })}
          </button>
        </footer>
      </DialogContent>
    </Dialog>
  </>
}
