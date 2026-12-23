"use client"

import { useTranslations } from "next-intl"
import { Table2 } from "lucide-react"
import { columnName } from "@/lib/documents/structured-text"
import { effectiveText, type Review } from "@/lib/documents/history"
import type { SortCommand, RangeBox } from "@/lib/documents/sheet-range"
import type { EditableCopy } from "@/lib/documents/model"
import type { Sheet } from "@/lib/documents/sheet"

type Props = {
  doc: EditableCopy
  sheet: Sheet
  review: Review
  selected?: RangeBox
  command: SortCommand
  onChange: (value: SortCommand) => void
  onSelectTable: (end: string) => void
}

export function RangeSort({ doc, sheet, review, selected, command, onChange, onSelectTable }: Props) {
  const t = useTranslations("studio")
  const area = doc.sheetAreas?.get(sheet.name)
  if (!area?.sortStyles || review.design.formulaCells?.size) {
    return <p className="studio-error" role="status">{t("rangeSortProtected")}</p>
  }
  const last = columnName(area.width) + sheet.rows.at(-1)
  const columns = Array.from({ length: area.width }, (_, i) => {
    const number = i + 1
    const index = command.header && selected ? sheet.byRow.get(selected.first.row)?.get(number) : undefined
    const label = index !== undefined ? effectiveText(doc.blocks[index], index, review).replace(/\s+/g, " ").trim() : ""
    return { number, title: columnName(number) + (label ? " · " + label.slice(0, 52) : "") }
  })
  const choice = (second: boolean) => {
    const key = second ? "secondary" : "primary"
    const order = second ? "tieDirection" : "direction"
    return <div className="sira-range-pair sira-range-sort-key">
      <label>{t(second ? "rangeSortSecond" : "rangeSortFirst")}
        <select value={command[key]} data-testid={"sort-" + key} onChange={e => {
          const n = Number(e.target.value)
          const secondary = !second && n === command.secondary ? 0 : command.secondary
          onChange({ ...command, secondary, [key]: n })
        }}>
          {second && <option value={0}>{t("rangeSortNone")}</option>}
          {columns.map(({ number, title }) => <option key={number} value={number}
            disabled={second && command.primary === number}>{title}</option>)}
        </select>
      </label>
      <label>{t(second ? "rangeSortOrder2" : "rangeSortOrder")}
        <select value={command[order]} data-testid={"sort-" + order} disabled={second && !command.secondary}
          onChange={e => onChange({ ...command, [order]: e.target.value === "desc" ? "desc" : "asc" })}>
          <option value="asc">{t("rangeSortAsc")}</option>
          <option value="desc">{t("rangeSortDesc")}</option>
        </select>
      </label>
    </div>
  }
  return <>
    <div className="sira-range-sort-head">
      <button type="button" data-testid="sort-table" onClick={() => {
        onSelectTable(last)
        if (!command.header) onChange({ ...command, header: true })
      }}>
        <Table2 aria-hidden />{t("rangeSortAll")} <bdi>A1:{last}</bdi>
      </button>
      <label>
        <input type="checkbox" data-testid="sort-header" checked={command.header}
          onChange={e => onChange({ ...command, header: e.target.checked })} />
        {t("rangeSortHeaderLabel")}
      </label>
    </div>
    {choice(false)}
    {area.width > 1 && choice(true)}
  </>
}
