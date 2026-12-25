"use client"

import { AppWindow, BookOpen, Globe } from "lucide-react"
import { useTranslations } from "next-intl"

export type BrowserView = "project" | "reader" | "interactive"

const icons = { project: AppWindow, reader: BookOpen, interactive: Globe }

export type BrowserViewsProps = {
  view: BrowserView
  /** The conversation has a project, whose app is one more view. */
  project?: boolean
  /** Absent while the live page must stay in sight: a review or a sign-in. */
  onSelect?: (view: BrowserView) => void
  /** Why the live page opens empty: the reader's filters stay behind. */
  notice?: { title?: string; id?: string }
}

/** The one browser of a conversation: its project, reading, or the live page. */
export function BrowserViews({ view, project = false, onSelect, notice }: BrowserViewsProps) {
  const t = useTranslations("reader")
  const views: BrowserView[] = project ? ["project", "reader", "interactive"] : ["reader", "interactive"]
  return (
    <div className="sira-browser-views" role="group" aria-label={t("views")}>
      {views.map(id => {
        const Icon = icons[id]
        const about = id === "interactive" ? notice : undefined
        return (
          <button key={id} type="button" aria-pressed={id === view} disabled={!onSelect && id !== view}
            title={about?.title || t(id)} aria-describedby={about?.id} onClick={() => onSelect?.(id)}>
            <Icon aria-hidden /><span>{t(id)}</span>
          </button>
        )
      })}
    </div>
  )
}
