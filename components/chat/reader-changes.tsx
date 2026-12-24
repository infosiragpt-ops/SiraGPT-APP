"use client"

import { useMemo, useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import type { ReaderEntry } from "@/lib/chat/browser-reader"
import { captureReading, type Quotation, type Reading } from "@/lib/chat/reader-notebook"
import { compareReadings } from "@/lib/chat/reader-changes"
import { markDifference } from "@/lib/documents/text-difference"
import "./reader-changes.css"

type Props = { selected: Reading; entry: ReaderEntry; quotes: readonly Quotation[] }

export function ReaderChanges({ selected, entry, quotes }: Props) {
  const t = useTranslations("reader")
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)
  const tab = useMemo(() => {
    if (entry.data.kind !== "page" || !entry.readAt || entry.data.url !== selected.url) return null
    if (entry.data.url !== selected.requested && entry.redirectedFrom !== selected.requested) return null
    try { return captureReading(selected.requested, entry.data, entry.readAt) }
    catch { return null }
  }, [entry, selected.requested, selected.url])
  const comparison = useMemo(() => open && tab ? compareReadings(selected, tab, quotes) : null,
    [open, selected, tab, quotes])
  if (!tab || selected.requested !== tab.requested || (tab.readAt === selected.readAt &&
    tab.title === selected.title && tab.partial === selected.partial && tab.passages.length === selected.passages.length &&
    tab.passages.every((passage, i) => passage.text === selected.passages[i].text))) return null

  const total = comparison?.differences.length ?? 0
  const position = Math.max(0, Math.min(index, total - 1))
  const difference = comparison?.differences[position]
  const fragments = difference && markDifference(difference)

  return (
    <details className="reader-changes" data-testid="reader-changes" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{t("compareTab")}</summary>
      {open && !comparison && <p role="status">{t("comparisonUnavailable")}</p>}
      {comparison && <>
        <p>{t("compareTabScope")}</p>
        {comparison.partial && <p className="reader-change-partial">{t("comparePartial")}</p>}
        {total > 0 ? (
          <div className="reader-change-navigation">
            <button type="button" aria-label={t("previousDifference")} disabled={!position}
              onClick={() => setIndex(position - 1)}><ChevronLeft aria-hidden /></button>
            <span role="status">{t("whichDifference", { number: position + 1, total })}</span>
            <button type="button" aria-label={t("nextDifference")} disabled={position >= total - 1}
              onClick={() => setIndex(position + 1)}><ChevronRight aria-hidden /></button>
          </div>
        ) : <p role="status">{t("matchingPassages")}</p>}
        <div className="reader-change-pair" aria-live="polite" aria-atomic="true">
          {(["before", "after"] as const).map(side => {
            const reading = side === "before" ? selected : tab
            const passage = difference?.[side]
            return (
              <div key={side} data-side={side}>
                <strong>{side === "before" ? t("selectedReading") : t("currentTab")}</strong>
                <time dateTime={new Date(reading.readAt).toISOString()}>{new Date(reading.readAt).toLocaleString(locale)}</time>
                {selected.title !== tab.title && <p dir="auto">{reading.title}</p>}
                {difference && (passage ? <>
                  <span>{t("differencePassage", { number: passage.index + 1 })}</span>
                  <p dir="auto">{fragments?.[side].map(({ text, changed }, i) =>
                    changed ? <mark key={i}>{text}</mark> : text)}</p>
                </> : <p>{t("noPairedPassage")}</p>)}
              </div>
            )
          })}
        </div>
        {comparison.checks.length > 0 && <>
          <h4>{t("checkQuotations")}</h4>
          <p>{t("checkQuotationsScope")}</p>
          <ol>
            {comparison.checks.map(({ text, passage, count, first }, i) => (
              <li key={i}>
                <span>{t("differencePassage", { number: passage })}</span>
                <blockquote dir="auto">{text}</blockquote>
                <strong>{!count ? t("quotationNotFound") : count === 1
                  ? t("quotationOnce", { first }) : t("quotationRepeated", { count, first })}</strong>
              </li>
            ))}
          </ol>
        </>}
      </>}
    </details>
  )
}
