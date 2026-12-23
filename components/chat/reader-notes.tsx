"use client"

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ArrowDown, ArrowUpRight, Check, Download, FilePenLine, MessageSquareQuote, Presentation, Quote, Sheet, Superscript, Trash2 } from "lucide-react"
import { PensandoBars } from "@/components/pensando-bars"
import { captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import type { SourceLink } from "@/lib/chat/browser-reader"
import {
  NOTE_LIMIT, SUMMARY_LIMIT, TOPIC_LIMIT, passageKey, quotedText, type Notebook, type Quotation,
} from "@/lib/chat/reader-notebook"
import type { ReadingDraft, ReportFormat } from "@/lib/documents/reader-report"

import { ReaderExcerpts, type AskAboutReading } from "./reader-excerpts"
import { ReaderSheet, type ReaderSheetSession } from "./reader-sheet"

type CitationTarget = "docx" | "pptx" | "xlsx"

type Props = {
  onAsk?: AskAboutReading
  book: Notebook
  selected: readonly SourceLink[]
  change: Dispatch<SetStateAction<Notebook>>
  onShow: (quote: Quotation) => void
  onEdit?: (draft: ReadingDraft) => void
}

export function ReaderNotes({ book, selected, change, onShow, onEdit, onAsk }: Props) {
  const tAsk = useTranslations("readerExcerpts")
  const cite = useTranslations("readerCitation")
  const [asking, setAsking] = useState(false)
  const askButton = useRef<HTMLButtonElement>(null)
  const t = useTranslations("reader")
  const es = useLocale().startsWith("es")
  const [format, setFormat] = useState<ReportFormat>("docx")
  const [result, setResult] = useState<"saving" | "saved" | "failed" | null>(null)
  const title = useRef<HTMLInputElement>(null)
  const running = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const chosen = useRef<{ quote: Quotation | null; target: CitationTarget; session: ReturnType<typeof captureAuthSession> } | null>(null)
  const [opening, setOpening] = useState<{ quote: Quotation | null; target: CitationTarget; failed: boolean } | null>(null)
  const [sheet, setSheet] = useState<ReaderSheetSession | null>(null)
  const sheetButton = useRef<HTMLButtonElement>(null)
  const saving = result === "saving" || Boolean(opening && !opening.failed)

  useEffect(() => () => running.current?.abort(), [])

  const canCite = Boolean(onEdit)
  useEffect(() => {
    const input = picker.current
    const clear = () => { chosen.current = null }
    input?.addEventListener("cancel", clear)
    return () => { input?.removeEventListener("cancel", clear); clear() }
  }, [asking, canCite, sheet])

  function chooseDocument(quote: Quotation | null, target: CitationTarget) {
    if (!picker.current || running.current) return
    chosen.current = { quote, target, session: captureAuthSession() }
    picker.current.accept = "." + target
    picker.current.click()
  }

  async function citeInCopy(file?: File) {
    const current = chosen.current
    chosen.current = null
    if (!current || !file || !onEdit || running.current || !isAuthSessionCurrent(current.session)) return
    const { quote, target, session } = current
    const controller = new AbortController()
    const active = () => !controller.signal.aborted && isAuthSessionCurrent(session)
    running.current = controller
    setResult(null)
    setOpening({ quote, target, failed: false })
    try {
      if (!file.name.toLowerCase().endsWith("." + target)) throw new Error("unsupported")
      if (target === "xlsx") {
        const { openReadingSheet } = await import("@/lib/documents/reader-sheet")
        if (!active()) return
        const table = await openReadingSheet(file, book, selected, es)
        if (active()) setSheet({ table, book, selected, session })
        return
      }
      if (!quote) return
      const { openReadingCitation } = await import("@/lib/documents/reader-report")
      if (!active()) return
      const draft = await openReadingCitation(file, book, selected, quote, es)
      if (active()) onEdit(draft)
    } catch {
      if (active()) setOpening({ quote, target, failed: true })
    } finally {
      running.current = null
      if (!controller.signal.aborted) setOpening(prev => prev?.failed ? prev : null)
    }
  }

  async function exportFile(edit: boolean) {
    if (running.current || !book.quotes.length || edit && (!onEdit || format === "ris")) return
    const controller = new AbortController()
    const session = captureAuthSession()
    const active = () => !controller.signal.aborted && isAuthSessionCurrent(session)
    running.current = controller
    setResult("saving")
    try {
      const [{ makeReadingReport }, { downloadCopy, openDocument }] = await Promise.all([
        import("@/lib/documents/reader-report"), import("@/lib/documents/studio"),
      ])
      if (!active()) return
      const file = await makeReadingReport(book, selected, format, es)
      if (!active()) return
      if (edit) {
        const document = await openDocument(file)
        if (active()) onEdit?.({ name: file.name, document })
      } else {
        downloadCopy(file)
        setResult("saved")
      }
    } catch {
      if (active()) setResult("failed")
    } finally {
      running.current = null
      if (!controller.signal.aborted) setResult(previous => previous === "saving" ? null : previous)
    }
  }

  function patch(fields: Partial<Notebook>) {
    if (running.current) return
    change(previous => ({ ...previous, ...fields }))
    setResult(null)
  }

  if (sheet && onEdit) return <ReaderSheet source={sheet} book={book} selected={selected} edit={onEdit}
    back={() => { setSheet(null); requestAnimationFrame(() => sheetButton.current?.focus()) }} />

  if (asking && onAsk) return <ReaderExcerpts book={book} selected={selected} ask={onAsk}
    back={() => { setAsking(false); requestAnimationFrame(() => askButton.current?.focus()) }} />

  return <div className="read-notes" data-testid="reader-notes">
    {onEdit && <input hidden type="file" ref={picker} accept=".docx" onChange={e => {
      const file = e.currentTarget.files?.[0]
      e.currentTarget.value = ""
      void citeInCopy(file)
    }} />}
    <div className="read-list" aria-busy={saving}>
      <header>
        <h3>{t("quotations", { count: book.quotes.length })}</h3>
        {book.quotes.length > 0 && <button type="button" className="read-link read-jump" disabled={saving}
          onClick={() => { title.current?.scrollIntoView({ block: "start" }); title.current?.focus({ preventScroll: true }) }}>
          {t("jumpReport")}<ArrowDown />
        </button>}
      </header>
      {onAsk && book.quotes.length > 0 && <button type="button" className="read-ask" disabled={saving}
        data-testid="ask-about-excerpts" ref={askButton} onClick={() => setAsking(true)}>
        <MessageSquareQuote />{tAsk("ask")}
      </button>}
      {onEdit && book.quotes.length > 0 && <button type="button" className="read-ask read-sheet-open" disabled={saving}
        ref={sheetButton} data-testid="reader-cite-sheet" onClick={() => chooseDocument(null, "xlsx")}>
        <Sheet aria-hidden />{cite("sheetAction")}
      </button>}
      {opening?.target === "xlsx" && <p role={opening.failed ? "alert" : "status"} className="read-status">
        {cite(opening.failed ? "sheetError" : "opening")}
      </p>}
      {!book.quotes.length && <p>{t("noQuotes")}</p>}
      {book.quotes.map((quote, i) => {
        const page = quote.reading
        const number = selected.findIndex(source => source.url === page.requested) + 1
        return <article key={passageKey(quote)} data-testid="reader-quote">
          <header>
            <span className="read-ref"><Quote />{i + 1}</span>
            <button type="button" className="read-link" disabled={saving} onClick={() => onShow(quote)}
              aria-label={t("findQuote", { n: i + 1 })}>
              <span>{t("locator", { n: number, p: quote.index + 1 })}</span><ArrowUpRight />
            </button>
            <button type="button" className="read-icon" disabled={saving} aria-label={t("removeQuote", { n: i + 1 })}
              onClick={() => patch({ quotes: book.quotes.filter(item => item !== quote) })}><Trash2 /></button>
          </header>
          <blockquote dir="auto">{quotedText(quote)}</blockquote>
          <div className="read-byline">{page.domain}{page.partial ? " · " + t("partialReading") : ""}</div>
          {onEdit && <div className="read-cite-actions">
            <button type="button" className="read-link" disabled={saving} data-testid="reader-cite-word"
              aria-label={cite("pick", { n: i + 1, page: number, passage: quote.index + 1 })}
              onClick={() => chooseDocument(quote, "docx")}>
              <Superscript aria-hidden />{cite("action")}
            </button>
            <button type="button" className="read-link" disabled={saving} data-testid="reader-cite-slides"
              aria-label={cite("pickSlides", { n: i + 1, page: number, passage: quote.index + 1 })}
              onClick={() => chooseDocument(quote, "pptx")}>
              <Presentation aria-hidden />{cite("actionSlides")}
            </button>
          </div>}
          {opening?.quote === quote && <p role={opening.failed ? "alert" : "status"} className="read-status">
            {opening.failed ? cite(opening.target === "pptx" ? "errorSlides" : "error") : cite("opening")}
          </p>}
          <label><span className="sr-only">{t("noteFor", { n: i + 1 })}</span>
            <textarea disabled={saving} value={quote.note} placeholder={t("yourNote")} rows={2} maxLength={NOTE_LIMIT}
              onChange={e => patch({ quotes: book.quotes.map(item => item === quote ? { ...item, note: e.target.value } : item) })} />
          </label>
        </article>
      })}
    </div>
    <fieldset className="read-details" disabled={saving}>
      <label>{t("topic")}<input ref={title} value={book.topic} maxLength={TOPIC_LIMIT} placeholder={t("defaultTopic")}
        onChange={e => patch({ topic: e.target.value })} /></label>
      <label>{t("synthesis")}<textarea value={book.summary} maxLength={SUMMARY_LIMIT} rows={4}
        placeholder={t("synthesisHint")} onChange={e => patch({ summary: e.target.value })} /></label>
      <div className="read-export">
        <label>{t("fileType")}
          <select value={format} onChange={e => { setResult(null); setFormat(e.currentTarget.value as ReportFormat) }}>
            <option value="docx">{t("wordFile")}</option>
            <option value="pptx">{t("deckFile")}</option>
            <option value="xlsx">{t("excelFile")}</option>
            <option value="ris">{t("risFile")}</option>
          </select>
        </label>
        <p>{t(format === "ris" ? "risHint" : format === "pptx" ? "deckHint" : "exportHint")}</p>
        <div className="read-cta">
          {onEdit && format !== "ris" && <button type="button" data-testid="reader-edit-report"
            disabled={!book.quotes.length} onClick={() => void exportFile(true)}>
            <FilePenLine />{t("editReport")}
          </button>}
          <button type="button" data-testid="reader-download-report" className="read-primary"
            disabled={!book.quotes.length} onClick={() => void exportFile(false)}>
            <Download />{t("downloadReport")}
          </button>
        </div>
        {result && <div role={result === "failed" ? "alert" : "status"} className="read-status">
          {saving ? <PensandoBars size={16} /> : result === "saved" ? <Check /> : null}
          {t(saving ? "exporting" : result === "saved" ? "exported" : "exportFailed")}
        </div>}
      </div>
    </fieldset>
  </div>
}
