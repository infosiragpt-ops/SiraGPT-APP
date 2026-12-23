"use client"

import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { BookOpen, Check, X } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import type { Review } from "@/lib/documents/history"
import type { EditableCopy } from "@/lib/documents/model"
import type { ReaderCitations } from "@/lib/documents/reader-report"
import { bibliographyFor, type BibliographyOrder } from "@/lib/documents/word-bibliography"

type Props = {
  doc: EditableCopy
  citations: ReaderCitations
  state: Review
  index: number
  onChange: (next: Review) => void
}

export function StudioBibliography({ doc, citations, state, index, onChange }: Props) {
  const t = useTranslations("wordBibliography")
  const controls = useTranslations("studio")
  const es = useLocale().startsWith("es")
  const [base, setBase] = useState<Review>()
  const [order, setOrder] = useState<BibliographyOrder>("appearance")
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const pending = useRef<symbol | null>(null)
  const plan = useMemo(() => bibliographyFor(doc, state, citations, index, order, es),
    [doc, state, citations, index, order, es])
  useLayoutEffect(() => () => { pending.current = null }, [doc, state, citations, index])

  function toggle(open: boolean) {
    pending.current = null
    setBusy(false)
    setFailed(false)
    setOrder("appearance")
    setBase(open ? state : undefined)
  }

  async function insert() {
    if (pending.current || !plan?.target || base !== state || plan.existing) return
    const request = Symbol()
    pending.current = request
    setFailed(false)
    setBusy(true)
    try {
      const next = await plan.insert(state)
      if (pending.current !== request) return
      toggle(false)
      onChange(next)
    } catch {
      if (pending.current !== request) return
      pending.current = null
      setFailed(true)
      setBusy(false)
    }
  }

  if (!plan) return null
  if (plan.existing) return <span role="status" className="studio-caption" data-testid="bibliography-existing">
    {t("existing", { n: plan.existing })}
  </span>
  const anchor = doc.blocks[index]
  return <Dialog open={base === state} onOpenChange={toggle}>
    <DialogTrigger asChild>
      <button type="button" className="studio-next-comment shrink-0" style={{ minHeight: "2.75rem" }} data-testid="bibliography-review">
        <BookOpen aria-hidden />{t("review", { count: plan.rows.length })}
      </button>
    </DialogTrigger>
    <DialogContent className="studio-shell studio-footnote-dialog" showCloseButton={false} data-testid="bibliography"
      onKeyDown={e => {
        e.stopPropagation()
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") e.preventDefault()
      }}
      onPaste={e => e.stopPropagation()} onDrop={e => { e.preventDefault(); e.stopPropagation() }}>
      <div className="studio-head">
        <DialogTitle><BookOpen aria-hidden />{t("title")}</DialogTitle>
        <button type="button" className="shrink-0" aria-label={controls("close")} onClick={() => toggle(false)}><X /></button>
      </div>
      <div className="footnote-editor" aria-busy={busy}>
        <DialogDescription className="studio-caption">{t("scope")}</DialogDescription>
        <div className="studio-citation-choice">
          <label>{t("order")}
            <select value={order} disabled={busy}
              onChange={e => setOrder(e.currentTarget.value === "title" ? "title" : "appearance")}>
              <option value="appearance">{t("appearance")}</option>
              <option value="title">{t("alphabetical")}</option>
            </select>
          </label>
        </div>
        <div aria-live="polite" aria-atomic="true">
          <h4>{plan.heading}</h4>
          <ol className="grid gap-2 pt-2 [overflow-wrap:anywhere]" data-testid="bibliography-rows">
            {plan.rows.map(row => <li key={row} dir="auto">{row}</li>)}
          </ol>
        </div>
        {plan.target ? <div>
          <p className="studio-caption">{t("after", { n: anchor.location })}</p>
          <blockquote dir="auto" tabIndex={0}>{state.value.get(index) ?? anchor.text}</blockquote>
        </div> : <p className="studio-caption" role="status">{t("unavailable")}</p>}
        <p className="studio-caption">{t("snapshot")}</p>
        {failed && <p role="alert" className="studio-error">{t("failed")}</p>}
      </div>
      <div className="studio-bottom">
        <button type="button" onClick={() => toggle(false)}>{controls("chartCancel")}</button>
        <button type="button" className="studio-primary" onClick={insert} disabled={busy || !plan.target}
          data-testid="bibliography-insert"><Check aria-hidden />{t(busy ? "checking" : "insert")}</button>
      </div>
    </DialogContent>
  </Dialog>
}
