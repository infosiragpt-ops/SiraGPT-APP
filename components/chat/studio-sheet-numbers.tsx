"use client"

import { useTranslations } from "next-intl"
import {
  FORMAT_LIMIT, NUMBER_CODES, numberInfo, type NumberChoice, type NumberSheet, type planNumbers,
} from "@/lib/documents/workbook-numbers"
import "./studio-sheet-numbers.css"

const choices = Object.keys(NUMBER_CODES) as NumberChoice[]

export function NumberStatus({ sheet, address, raw, choice }: {
  sheet?: NumberSheet; address: string; raw: string; choice?: NumberChoice
}) {
  const t = useTranslations("sheetNumber")
  const info = numberInfo(sheet, address, raw, choice)
  if (!info) return null
  return <div className="sheet-number-status studio-caption" data-testid="number-status" role="status">
    <span><bdi>{address}</bdi> · {t("stored")} <bdi dir="ltr" data-testid="number-raw">{raw}</bdi></span>
    {info.text ? <span>{t("shown")} <bdi dir="ltr" data-testid="number-shown">{info.text}</bdi></span>
      : <span>{t(info.kind === "date" ? "dateInvalid" : "unknown", { cell: address })}</span>}
    {info.text && info.kind === "percent" && <span>{t("scale")}</span>}
    {info.text && info.kind === "date" && <span>{t("calendar", { year: info.date1904 ? "1904" : "1900" })}</span>}
  </div>
}

export function NumberFields({ sheet, choice, onChange }: {
  sheet?: NumberSheet; choice: NumberChoice; onChange: (value: NumberChoice) => void
}) {
  const t = useTranslations("sheetNumber")
  if (!sheet?.writable) return <p className="studio-caption" role="status">{t("blocked")}</p>
  return <>
    <label>{t("title")}
      <select data-testid="number-choice" value={choice} onChange={e => onChange(e.currentTarget.value as NumberChoice)}>
        {choices.map(key => <option value={key} key={key}>{t(key)}</option>)}
      </select>
    </label>
    <p className="studio-caption" role="status">
      {choice === "percent" && t("scale")}
      {choice === "date" && t("dateHint", { year: sheet.date1904 ? "1904" : "1900" })}
      {(choice === "usd" || choice === "pen") && t("currency")}
      {(["general", "integer", "decimal"] as const).some(key => key === choice) && t("round")}
    </p>
    <p className="studio-caption">{t("hint", { limit: FORMAT_LIMIT })}</p>
  </>
}

export function NumberPreview({ result, offset, count }: {
  result: ReturnType<typeof planNumbers>; offset: number; count: number
}) {
  const t = useTranslations("sheetNumber")
  const { choice, date1904, changes } = result
  return <>
    <p role="status">{t("summary", { total: changes.length, choice: t(choice) })}</p>
    {choice === "date" && <p className="studio-caption">{t("calendar", { year: date1904 ? "1904" : "1900" })}</p>}
    {choice === "percent" && <p className="studio-caption">{t("scale")}</p>}
    {(choice === "pen" || choice === "usd") && <p className="studio-caption">{t("currency")}</p>}
    <table aria-label={t("title")} className="sheet-number-preview" data-testid="number-preview">
      <thead><tr><th scope="col">{t("cellLabel")}</th><th scope="col">{t("before")}</th><th scope="col">{t("after")}</th></tr></thead>
      <tbody>
        {changes.slice(offset, offset + count).map(({ index, address, raw, before, after }) =>
          <tr key={index}>
            <th scope="row">{address}</th>
            <td><bdi dir="ltr">{before ?? "—"}</bdi><small>{t("stored")} <bdi dir="ltr">{raw}</bdi></small></td>
            <td><bdi dir="ltr">{after}</bdi></td>
          </tr>)}
      </tbody>
    </table>
  </>
}
