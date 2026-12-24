"use client"

import { useId, useState } from "react"
import { useTranslations } from "next-intl"
import type { FieldChoice } from "@/lib/documents/model"
import "./studio-choice.css"

const normalized = (value: string) => value.toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "")

export function StudioChoice({ choice, value, onChange, name }: {
  name: string
  choice: FieldChoice
  value: string
  onChange: (next: string) => void
}) {
  const t = useTranslations("studio")
  const group = useId()
  const [filter, setFilter] = useState("")
  const query = normalized(filter.trim())
  const selected = new Set(value ? value.split("\n") : [])
  const visible = query ? choice.labels.filter(option => normalized(option).includes(query)) : choice.labels
  const toggle = (option: string, checked: boolean) => {
    if (!choice.multiple) { onChange(option); return }
    const options = choice.labels.filter(label => label === option ? checked : selected.has(label))
    if (options.length || choice.canClear) onChange(options.join("\n"))
  }
  return <fieldset className="studio-choice" data-testid="studio-choice">
    <legend className="studio-edit-label">{t("revision")}</legend>
    <div className="choice-instructions">
      <span>{t(choice.multiple ? "fieldMulti" : "fieldSingle")}</span>
      {choice.required && <span>{t("fieldRequired")}</span>}
    </div>
    {choice.kind === "menu" ? (
      <select id="studio-revision" aria-label={name} value={value} required={choice.required}
        onChange={event => onChange(event.target.value)}>
        <option disabled={!choice.canClear} value="">{t(choice.canClear ? "fieldNone" : "fieldPick")}</option>
        {choice.labels.map(label => <option key={label} value={label}>{label}</option>)}
      </select>
    ) : <>
      {choice.labels.length > 8 && <input type="search" aria-label={t("fieldFilter")} placeholder={t("fieldFilter")}
        value={filter} onChange={event => setFilter(event.target.value)} />}
      <div className="choice-options" role={choice.multiple ? "group" : "radiogroup"} aria-label={name}>
        {!visible.length && <span role="status">{t("fieldEmpty")}</span>}
        {visible.map(option => <label key={option} data-selected={selected.has(option)}>
          <input type={choice.multiple ? "checkbox" : "radio"} name={group} checked={selected.has(option)}
            disabled={choice.multiple && !choice.canClear && selected.size === 1 && selected.has(option)}
            value={option} onChange={event => toggle(option, event.target.checked)} />
          <bdi dir="auto">{option}</bdi>
        </label>)}
      </div>
      <div className="choice-status">
        <span aria-live="polite">{t("fieldChosen", { n: selected.size })}</span>
        {choice.canClear && <button type="button" disabled={!selected.size}
          onClick={() => onChange("")}>{t("fieldClear")}</button>}
      </div>
      {query && !!selected.size && <p className="choice-current" dir="auto">{value}</p>}
    </>}
  </fieldset>
}
