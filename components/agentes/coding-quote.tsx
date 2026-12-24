"use client"

import * as React from "react"
import { Code2, FileCode2, MessageSquareQuote, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { quoteLocation, readQuote, type CodeQuote, type QuoteScope, type SelectionRead } from "@/lib/agentes-coding/editor-quote"
import { captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import "./coding-quote.css"

export type IncludeQuote = (quote: CodeQuote) => "changed" | "already" | "other" | undefined

function QuoteContents({ quote }: { quote: CodeQuote }) {
  const t = useTranslations("codingQuote")
  const first = quote.range.startLineNumber, last = quote.lastLine
  return <>
    <div className="coding-quote-file">
      <FileCode2 size={16} aria-hidden />
      <bdi dir="ltr" title={quote.path}>{quote.path}</bdi>
      {quote.draft && <small>{t("draft")}</small>}
    </div>
    <div className="coding-quote-code">
      <div>{first === last ? t("line", { first }) : t("lines", { first, last })}</div>
      <pre tabIndex={0} data-testid="quote-text" dir="ltr"><code>{quote.text}</code></pre>
    </div>
  </>
}

function QuoteReview({ quote, onClose, onInclude, issue, focus }: {
  quote: CodeQuote
  onClose: () => void
  onInclude?: () => boolean
  issue?: string
  focus: React.RefObject<HTMLButtonElement | null>
}) {
  const t = useTranslations("codingQuote")
  // Only a cancellation or closing the preview returns focus to its trigger.
  // Radix can deliver this event after the composer has already taken focus.
  const included = React.useRef(false)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="coding-quote-review" overlayClassName="coding-quote-overlay"
      showCloseButton={false} onCloseAutoFocus={event => {
        event.preventDefault()
        if (!included.current) focus.current?.focus()
      }}>
      <div className="coding-quote-header">
        <DialogTitle>{t(onInclude ? "title" : "preview")}</DialogTitle>
        <button type="button" onClick={onClose} aria-label={t("close")}><X size={18} /></button>
      </div>
      <DialogDescription>{t("intro")}</DialogDescription>
      <QuoteContents quote={quote} />
      <p className="coding-quote-copy">{t(onInclude ? "review" : "snapshot")}</p>
      {issue && <p className="coding-quote-error" role="alert">{issue}</p>}
      <div className="coding-quote-actions">
        <button type="button" onClick={onClose}>{t(onInclude ? "cancel" : "close")}</button>
        {onInclude && <button className="primary" type="button" onClick={() => { included.current = onInclude() }}>
          <MessageSquareQuote size={15} aria-hidden />{t("include")}
        </button>}
      </div>
    </DialogContent>
  </Dialog>
}

export function QuoteButton({ scope, path, revision, dirty, read, source, onQuote, onError, disabled }: {
  scope: QuoteScope
  path: string
  revision: string
  dirty: boolean
  read: React.RefObject<(() => SelectionRead) | null>
  source: React.MutableRefObject<string>
  onQuote: IncludeQuote
  onError: (message: string) => void
  disabled: boolean
}) {
  const t = useTranslations("codingQuote")
  const button = React.useRef<HTMLButtonElement>(null)
  const [review, setReview] = React.useState<{ quote: CodeQuote; snapshot: string; auth: ReturnType<typeof captureAuthSession> } | null>(null)
  const [issue, setIssue] = React.useState("")
  const include = () => {
    if (!review || disabled || !isAuthSessionCurrent(review.auth) || review.snapshot !== source.current ||
        review.quote.revision !== revision || review.quote.path !== path || review.quote.draft !== dirty) {
      setIssue(t("changed"))
      return false
    }
    const problem = onQuote(review.quote)
    if (problem) { setIssue(t(problem)); return false }
    setReview(null)
    return true
  }
  return <>
    <button ref={button} type="button" className="coding-cite" data-testid="coding-cite" disabled={disabled}
      aria-haspopup="dialog" aria-label={t("title")} title={t("title")} onClick={() => {
        const snapshot = source.current
        const result = readQuote(scope, { path, revision, draft: dirty, source: snapshot }, read.current?.() ?? null)
        if ("error" in result) { onError(t(result.error)); return }
        setIssue("")
        setReview({ quote: result.quote, snapshot, auth: captureAuthSession() })
      }}>
      <MessageSquareQuote size={15} aria-hidden /><span>{t("cite")}</span>
    </button>
    {review && <QuoteReview quote={review.quote} focus={button} issue={issue}
      onClose={() => setReview(null)} onInclude={include} />}
  </>
}

export function QuoteChip({ quote, remove }: { quote: CodeQuote; remove: () => void }) {
  const t = useTranslations("codingQuote")
  const [open, setOpen] = React.useState(false)
  const button = React.useRef<HTMLButtonElement>(null)
  return <div className="coding-quote-chip" data-testid="coding-quote">
    <button ref={button} type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
      title={t("preview")} aria-label={t("preview") + " " + quoteLocation(quote)}>
      <Code2 size={16} aria-hidden />
      <bdi dir="ltr">{quoteLocation(quote)}</bdi>
      {quote.draft && <span aria-label={t("draft")} role="img" title={t("draft")} className="coding-quote-unsaved" />}
    </button>
    <button type="button" aria-label={t("remove")} onClick={remove}><X size={15} /></button>
    {open && <QuoteReview quote={quote} focus={button} onClose={() => setOpen(false)} />}
  </div>
}
