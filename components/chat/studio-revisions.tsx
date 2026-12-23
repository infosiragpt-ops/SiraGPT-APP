"use client"

import { useMemo } from "react"
import { Check, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { reviewSegments } from "@/lib/documents/review-text"
import { StudioWordChanges } from "./studio-word-changes"
import type { TextBlock, WordAction } from "@/lib/documents/model"

export function StudioRevisions({ block, text, action, incompatible, decide, selected, select }: {
  block: TextBlock
  text: string
  action?: WordAction
  incompatible: boolean
  selected: number
  select: (index: number) => void
  decide: (action: WordAction | null) => void
}) {
  const t = useTranslations("studio")
  const change = useTranslations("wordChange")
  const parts = useMemo(() => block.revision ??
    (action === "suggest" ? reviewSegments(block.text, text) : null), [action, block, text])
  if (!block.revision && (!block.canSuggest || text === block.text)) return null
  const resolved = action === "accept" || action === "reject" || typeof action === "object"

  const whole = <section className="studio-word-changes" aria-label={t("wordReviewTitle")}>
    {block.revision ? <h4>{t("wordReviewTitle")}</h4> :
      <label className="studio-checkbox">
        <input type="checkbox" data-testid="word-suggest" disabled={incompatible || block.tracking} checked={action === "suggest"}
          onChange={event => decide(event.target.checked ? "suggest" : null)} />
        {t("wordSuggest")}
      </label>}
    {incompatible && <p className="studio-caption">{t("wordFormatConflict")}</p>}
    {parts && <p className="studio-word-proof" data-testid="word-diff" dir="auto">
      {parts.map((part, i) => part.kind === "delete" ?
        <del key={i} aria-label={t("wordRemoved")}>{part.text}</del> : part.kind === "insert" ?
          <ins key={i} aria-label={t("wordAdded")}>{part.text}</ins> : part.text)}
    </p>}
    {action === "suggest" && <p className="studio-caption">{t("wordKeepsText")}</p>}
    {block.revision && <>
      <div role="group" aria-label={t("wordRevision")} className="studio-word-actions">
        <button type="button" onClick={() => decide("accept")} aria-pressed={action === "accept"} data-testid="word-accept">
          <Check />{t("wordAccept")}
        </button>
        <button type="button" onClick={() => decide("reject")} aria-pressed={action === "reject"} data-testid="word-reject">
          <X />{t("wordReject")}
        </button>
        {resolved && <button type="button" onClick={() => decide(null)}>{t("wordRestore")}</button>}
      </div>
      <p className="studio-caption" role="status">{typeof action === "object" ? change("replaceAll") :
        t(action === "accept" ? "wordAccepted" : action === "reject" ? "wordRejected" : "wordUnresolved")}</p>
    </>}
  </section>
  return block.revisionIds ? <StudioWordChanges block={block} action={action} selected={selected} select={select} decide={decide}>
    {whole}
  </StudioWordChanges> : whole
}
