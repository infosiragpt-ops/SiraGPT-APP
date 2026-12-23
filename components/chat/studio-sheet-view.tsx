"use client"

import { useTranslations } from "next-intl"
import { Filter } from "lucide-react"
import type { Review } from "@/lib/documents/history"
import type { EditableCopy } from "@/lib/documents/model"
import type { Sheet } from "@/lib/documents/sheet"
import type { RangeBox } from "@/lib/documents/sheet-range"
import { checkView, currentView, viewSplit, VIEW_LIMITS, ViewProblem, type planView, type SheetView, type ViewDraft } from "@/lib/documents/workbook-view"
import "./studio-sheet-view.css"

function ViewSummary({ view, pending }: { view: SheetView; pending: boolean }) {
  const t = useTranslations("sheetView")
  return <span className="sheet-view-summary">
    <strong>{t(pending ? "pending" : "current")}</strong>{" · "}
    {t("status", { ...view, filter: view.filter || t("none") })}
  </span>
}

export function ViewStatus({ doc, review, sheet }: { doc: EditableCopy; review: Review; sheet: Sheet }) {
  const t = useTranslations("sheetView")
  const view = currentView(doc, sheet.name, review)
  const edit = review.design.viewEdits?.find(e => e.sheet === sheet.name)
  if (!view || (!edit && !view.filter && !view.rows && !view.columns)) return null
  const pending = !!edit || view.filter !== doc.sheetViews?.get(sheet.name)?.filter
  let problem = ""
  if (edit) {
    try { checkView(doc.sheetViews?.get(sheet.name), sheet, doc.blocks, review.value, review.design.formulaCells, edit) }
    catch (err) { problem = err instanceof ViewProblem ? t(err.code, { cell: err.cell }) : t("blocked") }
  }
  return <div className="sheet-view-status studio-caption" data-testid="sheet-view-status">
    <span role="status"><ViewSummary view={view} pending={pending} /></span>
    {problem ? <span className="studio-error" role="alert">{problem}</span> :
      edit && doc.sheetAreas?.has(sheet.name) && <span>{t("reopen")}</span>}
  </div>
}

type Props = {
  current?: SheetView
  pending: boolean
  draft: ViewDraft
  box?: RangeBox
  range?: string
  rowsAdded: boolean
  onSelectRange: (start: string, end: string) => void
  onChange: (value: ViewDraft) => void
}

export function ViewFields({ current, pending, draft, box, range, rowsAdded, onSelectRange, onChange }: Props) {
  const t = useTranslations("sheetView")
  if (!current || rowsAdded) return <p role="status" className="studio-caption">{t(rowsAdded ? "rowsFirst" : "blocked")}</p>
  const [first, last] = range?.split(":") ?? []
  return <>
    <div className="sira-range-sort-head sheet-view-actions">
      <ViewSummary view={current} pending={pending} />
      {first && last && <button type="button" data-testid="view-range" disabled={box?.label === range}
        onClick={() => onSelectRange(first, last)}>{t("rangeButton", { range: range! })}</button>}
    </div>
    <div className="sira-range-sort-head sheet-view-filter">
      <label>
        <input type="checkbox" data-testid="view-filter" checked={draft.filter}
          onChange={e => onChange({ ...draft, filter: e.currentTarget.checked })} />
        {current.filter ? t("enabled", { range: current.filter }) : t("filter")}
      </label>
    </div>
    <div className="sira-range-pair sheet-view-panes">
      {(["rows", "columns"] as const).map(key => <label key={key}>{t(key === "rows" ? "rowsLabel" : "columnsLabel")}
        <input type="text" inputMode="numeric" dir="ltr" spellCheck={false} maxLength={2} autoComplete="off"
          value={draft[key]} data-testid={"view-" + key} onChange={e => onChange({ ...draft, [key]: e.currentTarget.value })} />
      </label>)}
    </div>
    <div className="sira-range-sort-head sheet-view-actions">
      {box && box.first.row <= VIEW_LIMITS.rows && <button type="button" data-testid="view-header"
        onClick={() => onChange({ ...draft, rows: String(box.first.row) })}>{t("pin", { row: box.first.row })}</button>}
      <button type="button" data-testid="view-release" disabled={draft.rows === "0" && draft.columns === "0"}
        onClick={() => onChange({ ...draft, rows: "0", columns: "0" })}>{t("release")}</button>
    </div>
    <p className="studio-caption">{t("hint")} {t("limits")}</p>
  </>
}

export function ViewPreview({ result, offset, count }: {
  result: ReturnType<typeof planView>; offset: number; count: number
}) {
  const t = useTranslations("sheetView")
  const { view, before, changes, box } = result
  return <>
    <p role="status">{t("summary", { count: box.height - 1 })}</p>
    <table aria-label={t("preview")} data-testid="view-preview">
      <thead><tr><th scope="col">{t("setting")}</th><th scope="col">{t("before")}</th><th scope="col">{t("after")}</th></tr></thead>
      <tbody>
        {([
          ["filterRange", before.filter || t("none"), view.filter || t("none")],
          ["rowCount", before.rows, view.rows], ["columnCount", before.columns, view.columns],
          ["origin", viewSplit(before.rows, before.columns), viewSplit(view.rows, view.columns)],
        ] as const).map(([key, previous, next]) => <tr key={key}>
          <th scope="row">{t(key)}</th><td>{previous}</td><td>{next}</td>
        </tr>)}
      </tbody>
    </table>
    <table aria-label={t("headings")} data-testid="view-headers">
      <thead><tr><th scope="col">{t("cell")}</th><th scope="col">{t("text")}</th></tr></thead>
      <tbody>{changes.slice(offset, offset + count).map(row => <tr key={row.index}>
        <th scope="row" dir="ltr">{row.address}</th>
        <td>{view.filter && <Filter aria-hidden />}<bdi>{row.text}</bdi></td>
      </tr>)}</tbody>
    </table>
  </>
}
