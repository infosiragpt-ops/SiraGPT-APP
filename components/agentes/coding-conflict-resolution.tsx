"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Check, ChevronLeft, ChevronRight, PencilLine } from "lucide-react"
import { EDITOR_MAX_BYTES, resolveEditorMerge, type EditorConflict, type EditorMergePlan } from "@/lib/agentes-coding/editor-merge"

type Choice = "draft" | "project" | "custom"
type Decision = { choice: Choice; manual?: string }

function location({ start, end }: EditorConflict, t: ReturnType<typeof useTranslations<"editorReview">>) {
  if (start === end) return start ? t("afterLine", { n: start }) : t("top")
  return start + 1 === end ? t("line", { n: end }) : t("range", { from: start + 1, to: end })
}

function lineBreaks(text: string, none: string) {
  if (!text) return ""
  const ending = text.endsWith("\r\n") ? "CRLF" : text.endsWith("\n") ? "LF" : text.endsWith("\r") ? "CR" : ""
  return ending || none
}

function answer(conflict: EditorConflict, decision?: Decision) {
  if (!decision) return undefined
  return decision.choice === "custom" ? decision.manual : conflict[decision.choice]
}

export function CodingConflictResolution({ path, plan, onStage, onBack }: {
  path: string
  plan: EditorMergePlan
  onStage: (draft: string) => void
  onBack: () => void
}) {
  const t = useTranslations("editorReview")
  const [index, setIndex] = useState(0)
  const [decisions, setDecisions] = useState<(Decision | undefined)[]>(() => Array.from(plan.conflicts, () => undefined))
  const [warning, setWarning] = useState("")
  const heading = useRef<HTMLHeadingElement>(null)
  const current = plan.conflicts[index]
  const decision = decisions[index]
  const total = plan.conflicts.length
  const resolved = decisions.filter(Boolean).length
  const nextMissing = decisions.findIndex(item => !item)
  const proposed = useMemo(() => nextMissing !== -1 ? null :
    resolveEditorMerge(plan, plan.conflicts.map((block, i) => answer(block, decisions[i]))), [decisions, nextMissing, plan])

  useEffect(() => { heading.current?.focus() }, [index])

  function select(choice: Choice, text?: string) {
    let manual = decision?.manual
    if (choice === "custom") {
      manual = text !== undefined
        ? text.replace(/\r\n?|\n/g, plan.lineEnding)
        : manual ?? answer(current, decision) ?? current.draft
      const totalChars = decisions.reduce((size, item, i) => size + (i === index ? 0 : item?.manual?.length ?? 0), manual.length)
      if (totalChars > EDITOR_MAX_BYTES) {
        setWarning(t("limit"))
        return
      }
    }
    setWarning("")
    setDecisions(values => values.map((item, i) => i === index ? { choice, manual } : item))
  }

  function leave() {
    if (!resolved || window.confirm(t("discard"))) onBack()
  }

  const choices = [["draft", t("draft")], ["project", t("project")]] as const
  return (
    <section data-coding-resolution data-testid="coding-conflicts" className="code-resolution code-review" aria-label={t("resolution")}
      onKeyDown={event => {
        if (!event.nativeEvent.isComposing && event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) leave()
        }
      }}>
      <div className="code-resolution-head">
        <div className="min-w-0 flex-1">
          <h3 ref={heading} tabIndex={-1} className="truncate font-semibold outline-none">
            {t("counter", { n: index + 1, total })}
          </h3>
          <p className="truncate text-xs text-muted-foreground" title={path}>{path} · {location(current, t)}</p>
        </div>
        <button type="button" aria-label={t("before")} disabled={!index}
          onClick={() => setIndex(index - 1)}><ChevronLeft size={18} aria-hidden /></button>
        <button type="button" aria-label={t("after")} disabled={index === total - 1}
          onClick={() => setIndex(index + 1)}><ChevronRight size={18} aria-hidden /></button>
      </div>
      <progress value={resolved} max={total} aria-label={t("progress")} />
      <div className="code-resolution-body" key={index}>
        <p>{t("help")}</p>
        <details>
          <summary>{t("base")}</summary>
          <pre>{current.base || t("inserted")}</pre>
        </details>
        {choices.map(([key, label]) => (
          <div key={key} className="code-resolution-version" data-selected={decision?.choice === key}>
            <button type="button" aria-label={label} aria-pressed={decision?.choice === key} onClick={() => select(key)}>
              {decision?.choice === key && <Check size={16} aria-hidden />}
              {label}
              <span className="ml-auto text-xs font-normal">{lineBreaks(current[key], t("noEnding"))}</span>
            </button>
            <pre tabIndex={0} aria-label={t(key === "draft" ? "textDraft" : "textProject")}>{current[key] || t("remove")}</pre>
          </div>
        ))}
        <button className="code-resolution-edit" type="button" aria-pressed={decision?.choice === "custom"}
          onClick={() => select("custom")}><PencilLine size={15} aria-hidden />{t("compose")}</button>
        {decision?.choice === "custom" && <label className="block font-medium">
          {t("result")}
          <textarea autoFocus aria-label={t("result")} spellCheck={false} autoCapitalize="off" autoCorrect="off"
            rows={5} value={decision.manual ?? ""} onChange={event => select("custom", event.target.value)} />
          <span className="text-xs font-normal text-muted-foreground">
            {decision.manual ? lineBreaks(decision.manual, t("noEnding")) : t("removed")}
          </span>
        </label>}
      </div>
      <div className="code-resolution-footer">
        {warning || (nextMissing === -1 && proposed === null) ? (
          <p role="alert" className="text-destructive">{warning || t("oversize")}</p>
        ) : (
          <p role="status">{t("resolved", { n: resolved, total })}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={leave}>{t("back")}</button>
          {nextMissing !== -1 && index !== nextMissing
            ? <button type="button" className="primary" onClick={() => setIndex(nextMissing)}>{t("pending")}</button>
            : <button type="button" className="primary" disabled={proposed === null || Boolean(warning)}
              onClick={() => { if (proposed !== null) onStage(proposed) }}>{t("stage")}</button>}
        </div>
      </div>
    </section>
  )
}
