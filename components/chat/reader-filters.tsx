"use client"

import { useRef } from "react"
import { useTranslations } from "next-intl"
import { RotateCcw, Search } from "lucide-react"
import { READER_FRESHNESS, type ReaderFilters } from "@/lib/chat/browser-reader"

interface Props {
  filters: ReaderFilters
  change: (next: ReaderFilters) => void
  form: string
  invalid: boolean
  canSearch: boolean
  focusQuery: () => void
}

export function ReaderFilterEditor({ filters, change, form, invalid, canSearch, focusQuery }: Props) {
  const t = useTranslations("reader")
  const host = useRef<HTMLInputElement>(null)
  return (
    <div className="reader-filters" id={form + "-filters"} aria-label={t("searchFilters")} role="group">
      <label>
        {t("siteLabel")}
        <input ref={host} form={form} value={filters.site ?? ""} aria-invalid={invalid}
          aria-describedby={form + "-hint"} dir="ltr" maxLength={253} autoComplete="off"
          autoCapitalize="off" placeholder="example.org" spellCheck={false}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && !canSearch) {
              event.preventDefault()
              focusQuery()
            }
          }}
          onChange={e => change({ ...filters, site: e.currentTarget.value })} />
      </label>
      <label>
        {t("recentLabel")}
        <select value={filters.freshness ?? ""} aria-describedby={form + "-hint"} onChange={e => {
          const freshness = READER_FRESHNESS.find(value => value === e.currentTarget.value)
          change({ ...filters, freshness })
        }}>
          <option value="">{t("anyDate")}</option>
          {READER_FRESHNESS.map(value => <option key={value} value={value}>{t(value)}</option>)}
        </select>
      </label>
      <div className="reader-filter-actions">
        <button type="button" className="workspace-icon" title={t("clearFilters")} aria-label={t("clearFilters")}
          disabled={!filters.site && !filters.freshness} onClick={() => {
            // A disabled control loses focus. Keep Escape and Tab in the panel.
            host.current?.focus()
            change({})
          }}><RotateCcw /></button>
        {canSearch ?
          <button type="submit" form={form} className="reader-filter-submit"><Search />{t("applyFilters")}</button> :
          <button type="button" className="reader-filter-submit" onClick={focusQuery}>{t("enterSearch")}</button>}
      </div>
      <p id={form + "-hint"} role={invalid ? "alert" : undefined}>
        {t(invalid ? "siteInvalid" : filters.freshness ? "recencyHelp" : "scopedHelp")}
      </p>
    </div>
  )
}

export function ReaderAppliedFilters({ site, freshness, reset }: ReaderFilters & { reset: () => void }) {
  const t = useTranslations("reader")
  if (!site && !freshness) return null
  return (
    <div className="reader-applied" data-testid="reader-applied">
      {site && <bdi dir="ltr">{site}</bdi>}
      {freshness && <span>{t("preferred", { period: t(freshness) })}</span>}
      <button type="button" onClick={reset}>{t("showAll")}</button>
    </div>
  )
}
