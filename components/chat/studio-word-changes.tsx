"use client"

import type { ReactNode } from "react"
import { Check, ChevronLeft, ChevronRight, X } from "lucide-react"
import { useTranslations } from "next-intl"
import type { TextBlock, WordAction, WordDecision } from "@/lib/documents/model"
import { chooseWordGroup, groupContext, groupDecision, unresolvedGroups } from "@/lib/documents/review-text"
import "./studio-word-changes.css"

export function StudioWordChanges({ block, action, selected, select, decide, children }: {
  block: TextBlock
  action?: WordAction
  selected: number
  select: (index: number) => void
  decide: (action: WordAction | null) => void
  children: ReactNode
}) {
  const t = useTranslations("wordChange")
  const count = block.revisionIds!.length
  const index = selected < count ? selected : 0
  const context = groupContext(block.revision!, index)
  const choice = groupDecision(action, index)
  const pending = unresolvedGroups(block, action).length
  const label = t("position", { current: index + 1, count })
  function choose(next: WordDecision | null) {
    if (choice !== next) decide(chooseWordGroup(block, action, index, next))
  }
  return <section className="studio-word-changes word-change" aria-label={t("heading")} data-testid="word-changes">
    <div className="word-change-nav">
      <button type="button" aria-label={t("previous")} onClick={() => select((index + count - 1) % count)}>
        <ChevronLeft aria-hidden />
      </button>
      <h4 data-testid="word-position">{label}</h4>
      <button type="button" aria-label={t("next")} onClick={() => select((index + 1) % count)}>
        <ChevronRight aria-hidden />
      </button>
    </div>
    <p key={index} dir="auto" className="studio-word-proof" data-testid="word-context">
      {context.before}
      {context.removed && <del><span className="sr-only">{t("removed")} </span>{context.removed}</del>}
      {context.added && <ins><span className="sr-only">{t("added")} </span>{context.added}</ins>}
      {context.after}
    </p>
    <div role="group" aria-label={label} className="studio-word-actions">
      <button type="button" onClick={() => choose("accept")} aria-pressed={choice === "accept"} data-testid="word-part-accept">
        <Check aria-hidden />{t("accept")}
      </button>
      <button type="button" onClick={() => choose("reject")} aria-pressed={choice === "reject"} data-testid="word-part-reject">
        <X aria-hidden />{t("reject")}
      </button>
      {choice && <button type="button" data-testid="word-part-restore" onClick={() => choose(null)}>{t("restore")}</button>}
    </div>
    <p className="studio-caption" role="status" aria-atomic="true" data-testid="word-part-status">
      {label} · {t(choice === "accept" ? "accepted" : choice === "reject" ? "rejected" : "undecided")}
      {" · "}{t("remaining", { count: pending })}
    </p>
    <details>
      <summary>{t("paragraph")}</summary>
      {children}
    </details>
  </section>
}
