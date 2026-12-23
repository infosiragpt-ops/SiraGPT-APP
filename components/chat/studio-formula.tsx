"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { formulaExamples } from "@/lib/documents/formula-examples"
import { planFormula } from "@/lib/documents/formula-range"
import { reference, type Sheet } from "@/lib/documents/sheet"
import type { TextBlock } from "@/lib/documents/model"
import type { Review } from "@/lib/documents/history"

type Props = {
  index: number
  blocks: readonly TextBlock[]
  sheets: ReadonlyMap<string, Sheet>
  review: Review
  onClose: () => void
  onChange: (review: Review) => void
  onError: (error: unknown) => void
}

type Preview = { base: Review; result: ReturnType<typeof planFormula> }

export function StudioFormula({ index, blocks, sheets, review, onClose, onChange, onError }: Props) {
  const t = useTranslations("studio")
  const source = blocks[index]
  const cell = reference(source.cell!)
  const current = review.value.get(index) ?? source.text
  const [formula, setFormula] = useState(current.startsWith("=") ? current : "=")
  const [end, setEnd] = useState(cell)
  const [preview, setPreview] = useState<Preview | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const options = useMemo(() =>
    formulaExamples(source.cell!, sheets.get(source.cell!.sheet)!, blocks, review), [source, sheets, blocks, review])
  const [choice, setChoice] = useState("")
  const selected = options.find(option => option.id === choice)
  useEffect(() => {
    input.current?.focus()
    input.current?.setSelectionRange(1, input.current.value.length)
  }, [])
  // Never commit an old preview after undo, paste or an intervening edit.
  const result = preview?.base === review ? preview.result : undefined
  function inspect() {
    setChoice("")
    try {
      const next = planFormula(blocks, sheets, review, index, formula, end)
      setPreview({ base: review, result: next })
      onError(null)
    } catch (cause) { onError(cause) }
  }
  return <div className="studio-formula" data-testid="formula-tool">
    <div className="formula-controls" onKeyDown={event => {
      if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
        event.preventDefault()
        inspect()
      }
    }}>
      <label>{t("formulaInput")} · {cell}
        <input ref={input} value={formula} maxLength={513} autoComplete="off" spellCheck={false}
          aria-label={t("formulaInput")} onChange={e => { setFormula(e.currentTarget.value); setChoice(""); setPreview(null) }} />
      </label>
      <label>{t("formulaTo")}
        <input value={end} maxLength={10} spellCheck={false} aria-label={t("formulaTo")} placeholder={cell}
          onFocus={e => e.currentTarget.select()}
          onChange={e => { setEnd(e.currentTarget.value.toUpperCase()); setPreview(null) }} />
      </label>
    </div>
    {options.length > 0 && <div className="formula-examples">
      <select aria-label={t("formulaExamples")} data-testid="formula-examples"
        value={selected?.id || ""} onChange={e => { setChoice(e.target.value); setPreview(null) }}>
        <option value="">{t("formulaExamples")}</option>
        {options.map(({ id }) => <option key={id} value={id}>{t("formulaExample_" + id)}</option>)}
      </select>
      {selected && <>
        <button type="button" data-testid="formula-use" onClick={() => {
          setFormula(selected.expression)
          setPreview(null)
          setChoice("")
          onError(null)
          input.current?.focus({ preventScroll: true })
        }}>{t("formulaInsert")}</button>
        <div>
          <code dir="ltr">{selected.expression}</code>
          <span>{t("formulaExampleHelp_" + selected.id)}</span>
        </div>
      </>}
    </div>}
    {result && <div className="formula-preview" role="status">
      <code>{result.from} · {result.first}</code>
      {result.to !== result.from && <code>{result.to} · {result.final}</code>}
      <span>{t("formulaSummary", { count: result.count })}</span>
    </div>}
    <div className="formula-actions">
      <span className="studio-caption">{t("formulaIntro")}</span>
      <button type="button" onClick={onClose}>{t("formulaCancel")}</button>
      {result ? <button type="button" className="studio-primary" data-testid="formula-apply"
        onClick={() => { onChange(result.review); onClose() }}>{t("formulaApply")}</button> :
        <button type="button" className="studio-primary" data-testid="formula-check"
          disabled={formula.trim().length < 2} onClick={inspect}>{t("formulaReview")}</button>}
    </div>
  </div>
}
