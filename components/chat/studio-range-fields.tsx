"use client"

import { useTranslations } from "next-intl"
import type { RangeCommand, TextAction } from "@/lib/documents/sheet-range"
import type { Adjustment } from "@/lib/documents/sheet-decimal"

type Drafts = { [M in RangeCommand["mode"]]: Extract<RangeCommand, { mode: M }> }

export function rangeDrafts(formula: string, header = true, locale = "es"): Drafts {
  return {
    sort: { mode: "sort", header, locale: locale.startsWith("en") ? "en" : "es",
      direction: "asc", primary: 1, secondary: 0, tieDirection: "asc" },
    fill: { mode: "fill", value: "" },
    paste: { mode: "paste", input: "" },
    series: { mode: "series", first: "1", step: "1", order: "rows" },
    math: { mode: "math", action: "percent", operand: "" },
    text: { mode: "text", action: "trim", value: "", replacement: "" },
    formula: { mode: "formula", input: formula || "=" },
  }
}

const textActions: TextAction[] = ["trim", "upper", "lower", "prefix", "suffix", "replace"]
const adjustments: Adjustment[] = ["percent", "add", "multiply"]

export function canPreview(command: RangeCommand) {
  switch (command.mode) {
    case "sort": return true
    case "fill": return !!command.value
    case "paste": return !!command.input
    case "math": return !!command.operand
    case "series": return !!command.first && !!command.step
    case "text": return !["prefix", "suffix", "replace"].includes(command.action) || !!command.value
    case "formula": return command.input.trim().length > 1
  }
}

type Props = { command: Exclude<RangeCommand, { mode: "sort" }>; onChange: (next: RangeCommand) => void }

export function RangeFields({ command: cmd, onChange }: Props) {
  const t = useTranslations("studio")
  const props = { autoComplete: "off", spellCheck: false }
  switch (cmd.mode) {
    case "fill": return <label>{t("rangeValue")}
      <input {...props} dir="auto" data-testid="range-value" value={cmd.value}
        onChange={e => onChange({ ...cmd, value: e.target.value })} />
    </label>
    case "paste": return <label>{t("rangePasteLabel")}
      <textarea {...props} dir="auto" rows={4} data-testid="range-paste-data" value={cmd.input}
        onChange={e => onChange({ ...cmd, input: e.target.value })} />
    </label>
    case "series": return <>
      <div className="sira-range-pair">
        <label>{t("rangeFirst")}
          <input {...props} inputMode="decimal" data-testid="range-first" value={cmd.first}
            onChange={e => onChange({ ...cmd, first: e.target.value })} />
        </label>
        <label>{t("rangeStep")}
          <input {...props} inputMode="decimal" data-testid="range-step" value={cmd.step}
            onChange={e => onChange({ ...cmd, step: e.target.value })} />
        </label>
      </div>
      <label>{t("rangeDirection")}
        <select data-testid="range-order" value={cmd.order}
          onChange={e => onChange({ ...cmd, order: e.target.value === "cols" ? "cols" : "rows" })}>
          <option value="rows">{t("rangeAcross")}</option>
          <option value="cols">{t("rangeDown")}</option>
        </select>
      </label>
    </>
    case "math": return <>
      <label>{t("rangeAdjustment")}
        <select data-testid="range-adjust" value={cmd.action}
          onChange={e => onChange({ ...cmd, action: e.target.value as Adjustment })}>
          {adjustments.map(key => <option key={key} value={key}>{t("rangeAdjust_" + key)}</option>)}
        </select>
      </label>
      <label>{t(cmd.action === "percent" ? "rangePercent" : "rangeOperand")}
        <input {...props} data-testid="range-operand" inputMode="decimal" value={cmd.operand}
          placeholder={cmd.action === "percent" ? t("rangePercentExample") : undefined}
          onChange={e => onChange({ ...cmd, operand: e.target.value })} />
      </label>
    </>

    case "text": return <>
      <label>{t("rangeTransform")}
        <select data-testid="range-text-action" value={cmd.action}
          onChange={e => onChange({ ...cmd, action: e.target.value as TextAction })}>
          {textActions.map(key => <option key={key} value={key}>{t("rangeText_" + key)}</option>)}
        </select>
      </label>
      {["prefix", "suffix", "replace"].includes(cmd.action) && <label>
        {t(cmd.action === "replace" ? "rangeFind" : "rangeTextValue")}
        <input {...props} dir="auto" data-testid="range-text-value" value={cmd.value}
          onChange={e => onChange({ ...cmd, value: e.target.value })} />
      </label>}
      {cmd.action === "replace" && <label>{t("rangeReplace")}
        <input {...props} dir="auto" data-testid="range-replace" value={cmd.replacement}
          onChange={e => onChange({ ...cmd, replacement: e.target.value })} />
      </label>}
    </>
    case "formula": return <label>{t("rangeExpression")}
      <input {...props} dir="ltr" data-testid="range-expression" value={cmd.input}
        onChange={e => onChange({ ...cmd, input: e.target.value })} />
    </label>
  }
}
