"use client"

import { useId, useState } from "react"
import { useTranslations } from "next-intl"
import { ArrowDownWideNarrow, ChevronDown, ListFilter, RotateCcw, Rows3, Sigma, SlidersHorizontal, X } from "lucide-react"
import { simpleNumber } from "@/lib/documents/formula"
import {
  emptyTablePlan, groupOrders, isPlanned, measures, numericTests, textTests,
  type Summary, type TableFilter, type TablePlan, type TableSort,
} from "@/lib/documents/table-analysis"
import "./studio-analysis.css"

function initialSummary(rows: string[][]): Summary {
  const [headers, ...records] = rows
  const amount = headers.findIndex((_, i) => i > 0 && records.some(row => simpleNumber(row[i]))
    && records.every(row => !row[i].trim() || simpleNumber(row[i])))
  return { group: 0, value: amount >= 0 ? amount : headers.length - 1, across: null,
    operation: "count", order: "source", totals: false }
}

function replace<T>(list: T[], index: number, patch: Partial<T>): T[] {
  return list.map((item, i) => i === index ? { ...item, ...patch } : item)
}

export function StudioAnalysis({ rows, plan, update }: {
  rows: string[][]
  plan: TablePlan
  update: (next: TablePlan) => void
}) {
  const t = useTranslations("studio")
  const panel = useId()
  const [open, setOpen] = useState(false)
  const active = isPlanned(plan)
  const { filters, sort, summary } = plan
  const columns = rows[0].map((value, i) => {
    const text = value.trim()
    return { index: i, title: (i + 1) + (text ? " · " + Array.from(text).slice(0, 80).join("") : "") }
  })
  const nextSort = columns.find(c => !sort.some(s => s.column === c.index))
  const choices = (blocked: number[] = []) => columns.map(c =>
    <option key={c.index} value={c.index} disabled={blocked.includes(c.index)}>{c.title}</option>)
  const apply = (patch: Partial<TablePlan>) => update({ ...plan, ...patch })
  const setFilter = (i: number, patch: Partial<TableFilter>) => apply({ filters: replace(filters, i, patch) })
  const setSort = (i: number, patch: Partial<TableSort>) => apply({ sort: replace(sort, i, patch) })
  const setSummary = (patch: Partial<Summary>) => {
    if (summary) apply({ summary: { ...summary, ...patch } })
  }

  return <div className="analysis-panel" data-testid="table-analysis">
    <div className="analysis-head">
      <button type="button" className="analysis-trigger" data-testid="analysis-toggle" aria-controls={panel}
        aria-expanded={open} onClick={() => setOpen(!open)}>
        <SlidersHorizontal aria-hidden />{t("analysisTitle")}{active && <span>{t("analysisActive")}</span>}
        <ChevronDown aria-hidden />
      </button>
      {active && <button type="button" className="analysis-clear" data-testid="analysis-clear"
        aria-label={t("analysisClear")} title={t("analysisClear")} onClick={() => update(emptyTablePlan())}>
        <RotateCcw aria-hidden /><span>{t("analysisClear")}</span>
      </button>}
    </div>
    <div id={panel} hidden={!open}>
      {open && <div className="analysis-contents">
        <div className="analysis-tabs">
          <button type="button" aria-pressed={!summary} data-testid="analysis-rows"
            onClick={() => apply({ summary: null })}><Rows3 aria-hidden />{t("analysisRows")}</button>
          <button type="button" aria-pressed={!!summary} data-testid="analysis-summary"
            onClick={() => { if (!summary) apply({ summary: initialSummary(rows) }) }}>
            <Sigma aria-hidden />{t("analysisSummary")}
          </button>
        </div>
        <div className="analysis-actions">
          <button type="button" onClick={() => apply({
            filters: [...filters, { column: 0, test: "contains", query: "" }],
          })} data-testid="analysis-add-filter" disabled={filters.length >= 3}>
            <ListFilter aria-hidden />{t("analysisAddFilter")}
          </button>
          {!summary && <button type="button" data-testid="analysis-add-sort" disabled={!nextSort || sort.length >= 3}
            onClick={() => nextSort && apply({ sort: [...sort, { column: nextSort.index, descending: false }] })}>
            <ArrowDownWideNarrow aria-hidden />{t(sort.length ? "analysisMoreSort" : "analysisAddSort")}
          </button>}
          <label className="analysis-check">
            <input type="checkbox" checked={plan.deduplicate} data-testid="analysis-dedupe"
              onChange={e => apply({ deduplicate: e.target.checked })} />
            {t("analysisDeduplicate")}
          </label>
        </div>
        {filters.length > 1 && <label className="analysis-field">{t("analysisFilterJoin")}
          <select value={plan.matchAny ? "any" : "all"} data-testid="analysis-combine"
            onChange={e => apply({ matchAny: e.target.value === "any" })}>
            <option value="all">{t("analysisAll")}</option><option value="any">{t("analysisAny")}</option>
          </select>
        </label>}
        {filters.map((f, i) => <div className="analysis-line" data-testid={"analysis-filter-" + i} key={i}>
          <label className="analysis-field">{t("analysisColumn")}
            <select value={f.column} onChange={e => setFilter(i, { column: Number(e.target.value) })}>{choices()}</select>
          </label>
          <label className="analysis-field">{t("analysisRule")}
            <select value={f.test} onChange={e => setFilter(i, { test: e.target.value as TableFilter["test"] })}>
              {[...textTests, ...numericTests].map(test =>
                <option key={test} value={test}>{t("analysisTest_" + test)}</option>)}
            </select>
          </label>
          {f.test !== "blank" && f.test !== "filled" && <label className="analysis-field">
            {t("analysisQuery")}<input autoComplete="off" value={f.query} maxLength={32767}
              onChange={e => setFilter(i, { query: e.target.value })} />
          </label>}
          <button type="button" aria-label={t("analysisFilterRemove", { n: i + 1 })}
            onClick={() => apply({ filters: filters.filter((_, j) => i !== j) })}><X aria-hidden /></button>
        </div>)}
        {summary ? <>
          <div className="analysis-summary" data-testid="analysis-settings">
            <label className="analysis-field">{t("analysisGroup")}
              <select data-testid="analysis-group" value={summary.group} onChange={e => {
                const group = Number(e.target.value)
                setSummary({ group, across: summary.across === group ? null : summary.across })
              }}>{choices()}</select>
            </label>
            <label className="analysis-field">{t("analysisAcross")}
              <select data-testid="analysis-across" value={summary.across ?? ""}
                onChange={e => setSummary({ across: e.target.value === "" ? null : Number(e.target.value) })}>
                <option value="">{t("analysisNone")}</option>{choices([summary.group])}
              </select>
            </label>
            <label className="analysis-field">{t("analysisMetric")}
              <select data-testid="analysis-operation" value={summary.operation}
                onChange={e => setSummary({ operation: e.target.value as Summary["operation"] })}>
                {measures.map(op => <option key={op} value={op}>{t("analysisOp_" + op)}</option>)}
              </select>
            </label>
            {summary.operation !== "count" && <label className="analysis-field">{t("analysisValues")}
              <select data-testid="analysis-value" value={summary.value}
                onChange={e => setSummary({ value: Number(e.target.value) })}>{choices()}</select>
            </label>}
            <label className="analysis-field">{t("analysisOrder")}
              <select data-testid="analysis-order" value={summary.order}
                onChange={e => setSummary({ order: e.target.value as Summary["order"] })}>
                {groupOrders.map(order => <option key={order} value={order}>{t("analysisOrder_" + order)}</option>)}
              </select>
            </label>
            <label className="analysis-check">
              <input type="checkbox" checked={summary.totals} data-testid="analysis-totals"
                onChange={e => setSummary({ totals: e.target.checked })} />
              {t("analysisTotals")}
            </label>
          </div>
          <p className="studio-caption">{t("analysisGroupHelp")}
            {(summary.operation === "average" || summary.operation === "median") && " " + t("analysisRound")}
          </p>
        </> : sort.map((s, i) => <div className="analysis-line" data-testid={"analysis-sort-" + i} key={i}>
          <label className="analysis-field">{t("analysisSortKey", { n: i + 1 })}
            <select value={s.column} onChange={e => setSort(i, { column: Number(e.target.value) })}>
              {choices(sort.filter((_, j) => j !== i).map(other => other.column))}
            </select>
          </label>
          <label className="analysis-field">{t("analysisSortDirection")}
            <select value={s.descending ? "desc" : "asc"} onChange={e => setSort(i, { descending: e.target.value === "desc" })}>
              <option value="asc">{t("analysisUp")}</option><option value="desc">{t("analysisDown")}</option>
            </select>
          </label>
          <button type="button" aria-label={t("analysisSortRemove", { n: i + 1 })}
            onClick={() => apply({ sort: sort.filter((_, j) => i !== j) })}><X aria-hidden /></button>
        </div>)}
        {!summary && sort.length > 0 && <p className="studio-caption">{t("analysisSortHelp")}</p>}
        {filters.length > 0 && <p className="studio-caption">{t("analysisCase")}</p>}
      </div>}
    </div>
  </div>
}
