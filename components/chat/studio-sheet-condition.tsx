"use client"

import { Check } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  CONDITION_COLORS, CONDITION_LIMITS, twoBounds, type ConditionDraft, type planCondition,
} from "@/lib/documents/workbook-condition"
import "./studio-sheet-condition.css"

const colors = Object.keys(CONDITION_COLORS) as ConditionDraft["color"][]
const operations = ["greaterThan", "lessThan", "between", "colorScale"] as const

export function ConditionFields({ value, available, onChange }: {
  value: ConditionDraft
  available: boolean
  onChange: (next: ConditionDraft) => void
}) {
  const t = useTranslations("sheetCondition")
  if (!available) return <p className="studio-caption" role="status">{t("blocked")}</p>
  const both = twoBounds(value.op)
  const scale = value.op === "colorScale"
  const bound = (key: "low" | "high", label: string) => <label>{label}
    <input type="text" dir="ltr" inputMode="decimal" autoComplete="off" spellCheck={false} value={value[key]}
      data-testid={"condition-" + key} onChange={e => onChange({ ...value, [key]: e.target.value })} />
  </label>
  return <>
    <label>{t("operator")}
      <select value={value.op} data-testid="condition-op" onChange={e => onChange({ ...value, op: e.target.value as ConditionDraft["op"] })}>
        {operations.map(op => <option key={op} value={op}>{t(op)}</option>)}
      </select>
    </label>
    <div className={both ? "sira-range-pair" : undefined}>
      {bound("low", t(both ? "minimum" : "threshold"))}
      {both && bound("high", t("maximum"))}
    </div>
    <fieldset className="condition-choices">
      <legend>{t(scale ? "endColor" : "fill")}</legend>
      <div>
        {colors.map(color => <button type="button" key={color} data-testid={"condition-" + color}
          onClick={() => onChange({ ...value, color })} aria-pressed={value.color === color}>
          <span style={{ background: scale ? "linear-gradient(110deg, #fff, " + CONDITION_COLORS[color] + ")" : CONDITION_COLORS[color] }}>
            {value.color === color && <Check aria-hidden />}
          </span>
          {t(color)}
        </button>)}
      </div>
    </fieldset>
    <p className="studio-caption">{t(scale ? "scaleHint" : "hint")} {t("limits", CONDITION_LIMITS)}</p>
  </>
}

export function ConditionPreview({ result, offset, count }: {
  result: ReturnType<typeof planCondition>
  offset: number
  count: number
}) {
  const t = useTranslations("sheetCondition")
  const { changes, rule } = result
  const scale = rule.op === "colorScale"
  const total = changes.length
  const colored = changes.filter(cell => !!cell.fill).length
  return <>
    <p role="status">{t(scale ? "scaleSummary" : "summary", { total, colored, color: t(rule.color) })}</p>
    <table className="condition-preview" aria-label={t("preview")} data-testid="condition-preview">
      <thead><tr><th scope="col">{t("cellLabel")}</th><th scope="col">{t("value")}</th><th scope="col">{t("result")}</th></tr></thead>
      <tbody>
        {changes.slice(offset, offset + count).map(row => <tr key={row.index} data-edit={row.address}>
          <th scope="row" dir="ltr">{row.address}</th>
          <td data-kind="number" dir="ltr">{row.text}</td>
          <td data-condition={row.fill || undefined} style={row.fill ? { backgroundColor: row.fill, color: "#172238" } : undefined}>
            {row.level === undefined ? t(row.fill ? rule.color : "none") : t("level", { n: row.level })}
          </td>
        </tr>)}
      </tbody>
    </table>
  </>
}
