"use client"

import { useId, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, ListChecks, MoveRight } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import type { Occurrence, ReplacementPlan } from "@/lib/documents/replacements"
import "./studio-replacements.css"

const PAGE_SIZE = 6

function context(item: Occurrence) {
  // Never render the entire paragraph for every occurrence. Cut the context
  // outside the highlighted match at whole code points.
  const { text, start, end } = item
  let from = Math.max(0, start - 48)
  let to = Math.min(text.length, end + 48)
  if (from && /[\udc00-\udfff]/.test(text.charAt(from))) from--
  if (to < text.length && /[\udc00-\udfff]/.test(text.charAt(to))) to++
  return {
    before: (from > 0 ? "…" : "") + text.slice(from, start),
    after: text.slice(end, to) + (to < text.length ? "…" : ""),
  }
}

type Props = {
  plan: ReplacementPlan
  filtered: boolean
  label: (index: number) => string
  dismiss: () => void
  restore: () => void
  apply: (choices: ReadonlySet<number>) => string
}

export function StudioReplacements({ plan, filtered, label, dismiss, restore, apply }: Props) {
  const t = useTranslations("studio")
  const [choices, setChoices] = useState<ReadonlySet<number>>(() => new Set())
  const [page, setPage] = useState(0)
  const [error, setError] = useState("")
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const total = plan.matches.length
  const start = page * PAGE_SIZE
  const rows = plan.matches.slice(start, start + PAGE_SIZE)
  const all = choices.size === total
  const pageCount = Math.ceil(total / PAGE_SIZE)
  const change = (next: Set<number>) => {
    setError("")
    setChoices(next)
  }
  const turn = (next: number) => {
    if (next < 0 || next >= pageCount) return
    if (list.current) list.current.scrollTop = 0
    setPage(next)
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
      <DialogContent className="studio-occurrences" overlayClassName="studio-occurrences-overlay"
        showCloseButton={false} onCloseAutoFocus={event => { event.preventDefault(); restore() }}
        onKeyDown={event => {
          event.stopPropagation()
          if ((event.ctrlKey || event.metaKey) && ["s", "f"].includes(event.key.toLowerCase())) event.preventDefault()
        }}
        onPaste={event => event.stopPropagation()}
        onDragOver={event => { event.stopPropagation(); event.preventDefault() }}
        onDrop={event => { event.stopPropagation(); event.preventDefault() }}>
        <div className="occurrence-heading">
          <DialogTitle><ListChecks aria-hidden />{t("chooseMatches")}</DialogTitle>
          <DialogDescription>{t(filtered ? "reviewFiltered" : "reviewAll")}</DialogDescription>
          <div className="occurrence-pair">
            <bdi>{plan.query}</bdi><MoveRight aria-hidden />
            <bdi>{plan.replacement || t("deletePhrase")}</bdi>
          </div>
        </div>
        <div className="occurrence-overview">
          <span aria-live="polite">{t("reviewCount", { count: choices.size, total })}</span>
          <button type="button" onClick={() => change(all ? new Set() : new Set(plan.matches.keys()))}>
            {t(all ? "clearMatches" : "allMatches")}
          </button>
        </div>
        <div className="occurrence-list" ref={list} role="group" aria-label={t("chooseMatches")}>
          {rows.map((item, n) => {
            const key = start + n
            const { before, after } = context(item)
            const checked = choices.has(key)
            return (
              <label data-testid="replacement-row" key={key} data-checked={checked}>
                <input type="checkbox" checked={checked} aria-labelledby={id + "-label-" + key}
                  aria-describedby={id + "-context-" + key} onChange={() => {
                    const next = new Set(choices)
                    if (checked) next.delete(key)
                    else next.add(key)
                    change(next)
                  }} />
                <span>
                  <span className="occurrence-slot" id={id + "-label-" + key}>
                    {label(item.index)} · {t("matchOrdinal", { n: item.ordinal })}
                  </span>
                  <bdi id={id + "-context-" + key}>
                    {before}<mark>{plan.query}</mark>{after}
                  </bdi>
                </span>
              </label>
            )
          })}
        </div>
        {pageCount > 1 && <div className="occurrence-pages">
          <button type="button" disabled={!page} aria-label={t("matchesPrevious")} onClick={() => turn(page - 1)}>
            <ChevronLeft aria-hidden />
          </button>
          <span aria-live="polite">{t("matchesPage", { page: page + 1, pages: pageCount })}</span>
          <button type="button" disabled={page + 1 >= pageCount} aria-label={t("matchesNext")} onClick={() => turn(page + 1)}>
            <ChevronRight aria-hidden />
          </button>
        </div>}
        {error && <div role="alert">{error}</div>}
        <div className="occurrence-actions">
          <button type="button" onClick={dismiss}>{t("cancelMatches")}</button>
          <button className="occurrence-apply" type="button" disabled={!choices.size}
            onClick={() => { if (choices.size) setError(apply(choices)) }}>{t("applyMatches")}</button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
