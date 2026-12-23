"use client"

import type { ResearchBadge } from "@/lib/chat/academic-history"
import { PensandoBars } from "@/components/pensando-bars"
import { ChevronRight } from "lucide-react"

/** Kept outside Markdown. Report text, copy, narration and exported
 * documents never include the live progress controls or save warnings. */
export function ResearchProgress({ badge, onOpen }: { badge: ResearchBadge; onOpen: (id: string) => void }) {
  const running = badge.status === "running"
  return (
    <div className="my-3 max-w-full min-w-0">
      <button type="button" data-search-activity-id={badge.messageId} onClick={() => onOpen(badge.messageId)}
        className="flex max-w-full flex-col items-stretch gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
        <span className="flex items-center gap-2 text-sm">
          {running && <PensandoBars size={16} />}
          <span className="min-w-0 font-medium" aria-live="polite">{badge.label}</span>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            Actividad <ChevronRight aria-hidden="true" size={14} />
          </span>
        </span>
        {running && <progress value={badge.percent} max={100} aria-label="Progreso estimado de la investigación"
          className="h-1 w-full appearance-none overflow-hidden rounded-full bg-muted accent-blue-600 [&::-moz-progress-bar]:bg-blue-600 [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-blue-600" />}
        {(badge.totalCollected > 0 || badge.selectedCount !== undefined) &&
          <span className="text-xs tabular-nums text-muted-foreground">
            {badge.totalCollected} {badge.totalCollected === 1 ? "fuente recopilada" : "fuentes recopiladas"}
            {badge.selectedCount !== undefined ? " · " + badge.selectedCount + (badge.selectedCount === 1 ? " seleccionada" : " seleccionadas") : " · objetivo " + badge.target}
          </span>}
      </button>
      {badge.warning && <p role="status" className="mt-2 text-sm text-muted-foreground">{badge.warning}</p>}
    </div>
  )
}
