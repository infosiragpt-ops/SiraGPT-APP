"use client"

import { useTranslations } from "next-intl"
import { LIST_LIMITS, type planList } from "@/lib/documents/workbook-list"
import "./studio-sheet-list.css"

export function ListFields({ input, available, onChange }: {
  input: string
  available: boolean
  onChange: (input: string) => void
}) {
  const t = useTranslations("sheetList")
  if (!available) return <p className="studio-caption" role="status">{t("blocked")}</p>
  return <>
    <label>{t("options")}
      <textarea rows={4} value={input} placeholder={t("example")} spellCheck={false} data-testid="list-options"
        onChange={e => onChange(e.target.value)} />
    </label>
    <p className="studio-caption">{t("hint", LIST_LIMITS)}</p>
  </>
}

export function ListPreview({ result, offset, count }: {
  result: ReturnType<typeof planList>
  offset: number
  count: number
}) {
  const t = useTranslations("sheetList")
  const { changes, list } = result
  return <>
    <p role="status">{t("summary", { total: changes.length, options: list.labels.length })}</p>
    <ul className="sheet-list-options" aria-label={t("allowed")}>
      {list.labels.map(label => <li key={label} dir="auto">{label}</li>)}
    </ul>
    <table aria-label={t("preview")} data-testid="list-preview">
      <thead><tr><th scope="col">{t("address")}</th><th scope="col">{t("valueLabel")}</th></tr></thead>
      <tbody>
        {changes.slice(offset, offset + count).map(row => <tr key={row.index} data-edit={row.address}>
          <th scope="row" dir="ltr">{row.address}</th><td dir="auto">{row.text}</td>
        </tr>)}
      </tbody>
    </table>
  </>
}
