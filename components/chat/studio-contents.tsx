"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { BookOpenText, Plus, Trash2, Check } from "lucide-react"
import { DocumentProblem, type TextBlock, type WordContents, type WordContentsState } from "@/lib/documents/model"
import { changeWordContents, contentsLines, LEVELS } from "@/lib/documents/word-outline"
import type { Review } from "@/lib/documents/history"

type Props = {
  source: WordContentsState
  blocks: readonly TextBlock[]
  review: Review
  onChange: (review: Review) => void
  onError: (error: unknown) => void
}

export function StudioContents(props: Props) {
  const current = props.review.design.wordContents === undefined ? props.source.current : props.review.design.wordContents
  return <IndexOptions key={JSON.stringify(current)} current={current} {...props} />
}

function IndexOptions({ current, source, blocks, review, onChange, onError }: Props & { current: WordContents | null }) {
  const t = useTranslations("studio")
  const [title, setTitle] = useState(current?.title || t("tocDefault"))
  const [depth, setDepth] = useState(current?.depth || 3)
  const next = { title: title.trim(), depth }
  const changed = !current || next.title !== current.title || depth !== current.depth
  let count = 0, hint = ""
  try {
    if (next.title) count = contentsLines(next, blocks, review.value, review.design.wordLayout, review.design.wordReview).length
  } catch (error) {
    const code = error instanceof DocumentProblem ? error.code : "protected"
    hint = t(code === "limit" ? "tocLimit" : code === "noContent" ? "tocMissing" : "tocReview")
  }

  function apply(value: WordContents | null) {
    try { onChange(changeWordContents(review, blocks, source, value)) }
    catch (error) { onError(error) }
  }

  return <section className="studio-contents" aria-label={t("toc")} data-testid="word-contents">
    <div className="contents-heading"><BookOpenText size={16} aria-hidden />{t("toc")}
      {current && <span><Check size={13} aria-hidden />{t("tocReady")}</span>}
    </div>
    <div className="contents-options">
      <label>{t("tocTitle")}
        <input value={title} maxLength={80} onChange={e => setTitle(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (changed && count) apply(next)
            }
          }} />
      </label>
      <label>{t("tocDepth")}
        <select value={depth} onChange={e => setDepth(Number(e.target.value))}>
          {LEVELS.slice(1).map(level => <option key={level} value={level}>{level}</option>)}
        </select>
      </label>
    </div>
    <p role="status" className="studio-caption">{hint || (count ? t("tocCount", { n: count }) : t("tocTitle"))}
      {current && changed && count > 0 ? " " + t("tocChanged") : ""}
    </p>
    <div className="contents-actions">
      {(!current || changed) && <button type="button" className="contents-apply" disabled={!count} onClick={() => apply(next)}>
        {current ? <Check /> : <Plus />}{t(current ? "tocUpdate" : "tocAdd")}
      </button>}
      {current && <button type="button" onClick={() => apply(null)}><Trash2 />{t("tocRemove")}</button>}
    </div>
  </section>
}
