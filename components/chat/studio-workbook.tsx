"use client"

import { useTranslations } from "next-intl"
import { Plus, Trash2 } from "lucide-react"
import { MAX_SHEETS, nextSheetName, singleDraft, type SheetDraft } from "@/lib/documents/workbook-draft"

type Props = {
  sheets: readonly SheetDraft[]
  active: number
  onSelect: (index: number) => void
  onChange: (sheets: readonly SheetDraft[], index: number) => void
}

export function StudioWorkbook({ sheets, active, onChange, onSelect }: Props) {
  const t = useTranslations("studio")
  const current = sheets[active]
  function add() {
    if (sheets.length >= MAX_SHEETS) return
    const draft = singleDraft("", nextSheetName(sheets, t("sheetLabel")))
    onChange([...sheets, draft], sheets.length)
  }
  function remove() {
    if (sheets.length === 1 || (current.text && !window.confirm(t("removeSheetCheck", { name: current.name })))) return
    onChange(sheets.filter((_, i) => i !== active), Math.min(active, sheets.length - 2))
  }
  return (
    <div className="studio-book" role="group" aria-label={t("bookSheets")} data-testid="book-sheets">
      {sheets.length > 1 && <select value={active} onChange={e => onSelect(Number(e.target.value))} aria-label={t("currentSheet")}>
        {sheets.map((sheet, i) => <option key={i} value={i}>
          {i + 1} · {sheet.name || t("sheetLabel")}{sheet.math ? "  ƒ" : ""}
        </option>)}
      </select>}
      <input type="text" aria-label={t("nameSheet")} placeholder={t("nameSheet")} spellCheck={false}
        autoComplete="off" maxLength={64} value={current.name} onChange={e =>
          onChange(sheets.map((sheet, i) => i === active ? { ...sheet, name: e.target.value } : sheet), active)} />
      <button type="button" disabled={sheets.length >= MAX_SHEETS} aria-label={t("addSheet")} title={t("addSheet")} onClick={add}>
        <Plus aria-hidden /><span>{t("addSheet")}</span>
      </button>
      {sheets.length > 1 && <button type="button" aria-label={t("removeSheet")} title={t("removeSheet")} onClick={remove}>
        <Trash2 aria-hidden />
      </button>}
    </div>
  )
}
