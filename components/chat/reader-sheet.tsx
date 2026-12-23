"use client"

import { useEffect, useId, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ArrowLeft, Check, Sheet } from "lucide-react"
import { type captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import type { ReadingSheet, ReadingSheetRow } from "@/lib/documents/reader-sheet"
import type { ReadingDraft } from "@/lib/documents/reader-report"
import type { ReviewedReadings } from "./reader-excerpts"
import "./reader-sheet.css"

export type ReaderSheetSession = ReviewedReadings & {
  table: ReadingSheet
  session: ReturnType<typeof captureAuthSession>
}

type Preview = Awaited<ReturnType<ReadingSheet["preview"]>>

export function ReaderSheet({ source, book, selected, edit, back }: ReviewedReadings & {
  source: ReaderSheetSession
  edit: (draft: ReadingDraft) => void
  back: () => void
}) {
  const t = useTranslations("readerCitation")
  const excerpts = useTranslations("readerExcerpts")
  const { table, session } = source
  const ids = useId()
  const [choice, setChoice] = useState<ReadingSheetRow[]>([])
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const title = useRef<HTMLHeadingElement>(null)
  const ready = useRef<HTMLHeadingElement>(null)
  const working = useRef(false)
  const mounted = useRef(false)
  const current = book === source.book && selected === source.selected && isAuthSessionCurrent(session)

  useEffect(() => {
    mounted.current = true
    title.current?.focus()
    return () => { mounted.current = false }
  }, [])
  useEffect(() => { if (preview) ready.current?.focus() }, [preview])

  async function verify() {
    if (!current || !choice.length || working.current || !table.fits(choice)) return
    working.current = true
    setBusy(true)
    setError(false)
    try {
      const result = await table.preview(choice)
      if (mounted.current && isAuthSessionCurrent(session)) setPreview(result)
    } catch {
      if (mounted.current) setError(true)
    } finally {
      working.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function confirm() {
    if (working.current || !mounted.current || !preview || !current) return
    if (!isAuthSessionCurrent(session)) { setError(true); return }
    working.current = true
    edit(preview.draft)
  }

  const backLink = <button className="read-link" type="button" onClick={back}><ArrowLeft />{excerpts("back")}</button>
  if (!current) return <div className="read-issue">{backLink}<p role="alert">{excerpts("unavailable")}</p></div>
  const fits = table.fits(choice)

  return <section className="reader-inquiry read-sheet" data-testid="reader-sheet">
    <div className="inquiry-list">
      {backLink}
      <div className="inquiry-title">
        <h3 ref={title} tabIndex={-1}>{t("sheetTitle")}</h3>
        <span aria-live="polite">{excerpts("selected", { count: choice.length })}</span>
      </div>
      <p>{t("sheetGuide")}</p>
      {table.skipped > 0 && <p role="status">{t("skipped", { count: table.skipped })}</p>}
      {table.rows.map(row => {
        const checked = choice.includes(row)
        const [number, quote, name, page, passage, state] = row.fields
        return <label className="inquiry-item" key={number} data-checked={checked}>
          <input type="checkbox" checked={checked} disabled={busy}
            aria-describedby={ids + number} aria-label={excerpts("choose", { number: row.number })}
            onChange={() => {
              if (working.current) return
              setError(false)
              setPreview(undefined)
              setChoice(old => old.includes(row) ? old.filter(item => item !== row) : [...old, row])
            }} />
          <span className="inquiry-body" id={ids + number}>
            <span className="excerpt-caption">
              <b>#{number}</b><bdi dir="auto">{name}</bdi>
              <span>{table.headers[3]} {page} · {table.headers[4]} {passage} · [{row.fields[8]}, {row.fields[9]})</span>
              <span className={row.partial ? "excerpt-partial" : ""}>{state}</span>
            </span>
            <span className="inquiry-passage" dir="auto">{quote}</span>
            {row.requested && <span className="read-sheet-request">{t("requested")} · <bdi dir="ltr">{row.requested}</bdi></span>}
          </span>
        </label>
      })}
    </div>
    <div className="inquiry-question" aria-busy={busy}>
      <h3><Sheet aria-hidden /><bdi dir="auto">{table.name}</bdi></h3>
      <p>{t("sheetPrivacy")}</p>
      {!fits && <p role="alert" className="inquiry-feedback">{t("sheetLimit")}</p>}
      {error && <p role="alert" className="inquiry-feedback">{t("sheetError")}</p>}
      {preview ? <>
        <h4 tabIndex={-1} ref={ready}>{t("sheetPreview", { name: preview.name })}</h4>
        <p>{t("sheetRange")}</p>
        <div data-testid="reader-sheet-preview">
          {preview.rows.map(row => <dl key={row.number}>
            {row.fields.map((value, i) => <div key={i}>
              <dt>{table.headers[i]}</dt><dd dir="auto">{value}</dd>
            </div>)}
          </dl>)}
        </div>
        <button className="inquiry-send" type="button" data-testid="reader-sheet-add" onClick={confirm}>
          <Check aria-hidden />{t("sheetConfirm")}
        </button>
      </> : <button type="button" className="inquiry-send" data-testid="reader-sheet-check"
        disabled={!choice.length || !fits || busy} onClick={() => void verify()}>
        {t(busy ? "sheetChecking" : "sheetCheck")}
      </button>}
    </div>
  </section>
}
