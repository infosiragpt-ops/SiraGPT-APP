"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ArrowLeft, ArrowUp, MessageSquareQuote } from "lucide-react"
import { captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import type { SourceLink } from "@/lib/chat/browser-reader"
import { type Notebook, type Quotation, passageKey } from "@/lib/chat/reader-notebook"
import { excerptForReview, prepareReadingQuestion, READING_QUESTION_LIMIT,
  type PreparedReadingQuestion, type ReadingExcerpt } from "@/lib/chat/reader-excerpts"
import "./reader-excerpts.css"

export type ReviewedReadings = Readonly<{ selected: readonly SourceLink[]; book: Notebook }>
export type AskAboutReading = (request: PreparedReadingQuestion, readings: ReviewedReadings) => string | undefined

function Caption({ excerpt, selected }: { excerpt: ReadingExcerpt; selected?: boolean }) {
  const t = useTranslations("readerExcerpts")
  return <span className="excerpt-caption">
    {selected && <b>[{excerpt.id}]</b>}
    <bdi dir="ltr">{excerpt.domain}</bdi>
    <span>{t("passage", { number: excerpt.passage })}</span>
    <span className={excerpt.partial ? "excerpt-partial" : ""}>{t(excerpt.partial ? "partial" : "full")}</span>
  </span>
}

export function ReaderExcerpts({ book, selected, back, ask }: ReviewedReadings & {
  back: () => void
  ask: AskAboutReading
}) {
  const t = useTranslations("readerExcerpts")
  const [original] = useState(() => ({ book, selected, session: captureAuthSession() }))
  const [choice, setChoice] = useState<Quotation[]>([])
  const [question, setQuestion] = useState("")
  const [feedback, setFeedback] = useState("")
  const sending = useRef(false)
  const start = useRef<HTMLHeadingElement>(null)
  const chosen = book.quotes.filter(item => choice.includes(item))
  useEffect(() => { start.current?.focus() }, [])

  function submit() {
    if (sending.current) return
    if (original.book !== book || original.selected !== selected || !isAuthSessionCurrent(original.session) ||
        chosen.length !== choice.length) { setFeedback(t("unavailable")); return }
    const prepared = prepareReadingQuestion(book, chosen, question)
    if ("error" in prepared) { setFeedback(t(prepared.error)); return }
    sending.current = true
    const error = ask(prepared, { selected, book })
    if (error) {
      sending.current = false
      setFeedback(error)
    }
  }

  return <section className="reader-inquiry" data-testid="reader-inquiry">
    <div className="inquiry-list">
      <button className="read-link" type="button" onClick={back}><ArrowLeft />{t("back")}</button>
      <div className="inquiry-title">
        <h3 ref={start} tabIndex={-1}>{t("heading")}</h3>
        <span aria-live="polite">{t("selected", { count: chosen.length })}</span>
      </div>
      <p>{t("help")}</p>
      {book.quotes.map((item, index) => {
        const order = chosen.indexOf(item)
        const entry = excerptForReview(book, item, order + 1)
        return <label className="inquiry-item" key={passageKey(item)} data-checked={order >= 0}>
          <input type="checkbox" checked={order >= 0} disabled={"error" in entry}
            aria-label={t("choose", { number: index + 1 })}
            onChange={() => {
              setFeedback("")
              setChoice(old => old.includes(item) ? old.filter(row => row !== item) : [...old, item])
            }} />
          {"error" in entry ? <span role="status">{t(entry.error)}</span> : <span className="inquiry-body">
            <Caption excerpt={entry.excerpt} selected={order >= 0} />
            <span className="inquiry-passage" dir="auto">{entry.excerpt.text}</span>
          </span>}
        </label>
      })}
    </div>
    <div className="inquiry-question">
      <label>
        <span><MessageSquareQuote />{t("prompt")}</span>
        <textarea rows={5} value={question} placeholder={t("example")} maxLength={READING_QUESTION_LIMIT}
          onChange={event => { setFeedback(""); setQuestion(event.target.value) }} />
      </label>
      <p>{t("notice")}</p>
      <p>{t("restore")}</p>
      {feedback && <p className="inquiry-feedback" role="alert">{feedback}</p>}
      <button type="button" className="inquiry-send" disabled={!chosen.length || !question.trim()}
        onClick={submit} data-testid="inquiry-send">{t("send")}<ArrowUp /></button>
    </div>
  </section>
}
