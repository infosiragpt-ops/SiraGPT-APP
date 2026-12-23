"use client"

import { useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react"
import { MAX_CHARS } from "@/lib/documents/model"
import {
  checkFormDraft, editFormItem, FIELD_TYPES, FORM_FIELDS, moveFormItem, newFormItem, usesOptions,
  type FormKind, type PdfFormDraft,
} from "@/lib/documents/pdf-form-draft"
import "./studio-pdf-form.css"

const errors = {
  title: "errorTitle", label: "errorLabel", encoding: "errorEncoding",
  count: "errorCount", duplicates: "errorDuplicates", choices: "errorChoices",
} as const

export function StudioPdfForm({ draft, intro, change, setIntro }: {
  draft: PdfFormDraft
  intro: string
  change: (next: PdfFormDraft) => void
  setIntro: (content: string) => void
}) {
  const t = useTranslations("pdfForm")
  const [active, setActive] = useState(0)
  const [showIntro, setShowIntro] = useState(() => !!intro.trim())
  const question = useRef<HTMLInputElement>(null)
  const index = Math.min(active, draft.fields.length - 1)
  const item = draft.fields[index]
  const count = draft.fields.length
  const issue = checkFormDraft(draft)

  function move(to: number | null) {
    if (to === null && !window.confirm(t("remove"))) return
    change(moveFormItem(draft, index, to))
    setActive(to === null ? Math.max(0, index - 1) : to)
  }
  function add() {
    if (count >= FORM_FIELDS) return
    const field = newFormItem("line", t("newLabel", { n: count + 1 }))
    change({ ...draft, fields: [...draft.fields, field] })
    setActive(count)
    requestAnimationFrame(() => { question.current?.focus(); question.current?.select() })
  }

  return <div className="studio-form-fields" data-testid="form-builder">
    <label>
      {t("heading")}
      <input type="text" value={draft.title} maxLength={72} data-testid="form-title"
        onChange={event => change({ ...draft, title: event.target.value })} />
    </label>
    <details className="form-intro" open={showIntro} onToggle={e => setShowIntro(e.currentTarget.open)}>
      <summary>{t("intro")} · {intro.length.toLocaleString()}</summary>
      <p>{t("introHelp")}</p>
      <textarea aria-label={t("intro")} rows={3} value={intro} maxLength={MAX_CHARS}
        onChange={event => setIntro(event.target.value)} />
    </details>
    <section className="form-fields-panel">
      <div className="form-fields-head">
        <strong>{t("sheet", { count, max: FORM_FIELDS })}</strong>
        <button type="button" className="form-add" disabled={count >= FORM_FIELDS} onClick={add}>
          <Plus aria-hidden />{t("next")}
        </button>
      </div>
      <div className="form-fields-nav">
        <select aria-label={t("choose")} value={index} data-testid="form-index"
          onChange={event => setActive(Number(event.target.value))}>
          {draft.fields.map((row, i) => <option key={i} value={i}>
            {i + 1} · {row.label || t(row.kind)}{row.required ? " *" : ""}
          </option>)}
        </select>
        <button type="button" onClick={() => move(index - 1)} disabled={!index} aria-label={t("up")} title={t("up")}><ArrowUp /></button>
        <button type="button" onClick={() => move(index + 1)} disabled={index + 1 === count} aria-label={t("down")} title={t("down")}><ArrowDown /></button>
        <button type="button" onClick={() => move(null)} disabled={count === 1} aria-label={t("drop")} title={t("drop")}><Trash2 /></button>
      </div>
      <label>
        {t("label")}
        <input type="text" data-testid="form-caption" value={item.label} ref={question} maxLength={90}
          onChange={event => change(editFormItem(draft, index, { label: event.target.value }))} />
      </label>
      <div className="form-kind">
        <label>
          {t("kind")}
          <select data-testid="form-kind" value={item.kind} onChange={event => {
            const kind = event.target.value as FormKind
            change(editFormItem(draft, index, { kind, options: usesOptions(kind) && !item.options ? t("sampleLabels") : item.options }))
          }}>
            {FIELD_TYPES.map(value => <option key={value} value={value}>{t(value)}</option>)}
          </select>
        </label>
        <label className="form-required">
          <input type="checkbox" checked={item.required}
            onChange={event => change(editFormItem(draft, index, { required: event.target.checked }))} />
          {t("required")}
        </label>
      </div>
      {usesOptions(item.kind) && <label>
        {t("options")}
        <textarea data-testid="form-options" rows={3} value={item.options} maxLength={600}
          onChange={event => change(editFormItem(draft, index, { options: event.target.value }))} />
        <small>{t("optionHelp")}</small>
      </label>}
    </section>
    {issue ? <div className="form-issue" role="alert">
      <span>{t(errors[issue.error])}</span>
      {issue.index >= 0 && issue.index !== index && <button type="button" onClick={() => setActive(issue.index)}>
        {t("goto", { number: issue.index + 1 })}
      </button>}
    </div> : <p>{t("info")}</p>}
  </div>
}
