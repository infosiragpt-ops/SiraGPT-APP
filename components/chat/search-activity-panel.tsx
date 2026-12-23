"use client"

import * as React from "react"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"
import type { AgenticSource } from "@/lib/agentic-search-service"
import { formatActivityDuration } from "@/lib/chat/academic-search"
import type { ResearchDetail } from "@/lib/chat/academic-history"
import { researchLink } from "@/lib/chat/research-links"
import type { ResearchResultSource } from "@/lib/research-results"
import ResearchResultsWorkbench from "@/components/research/ResearchResultsWorkbench"

function sourceMeta(source: AgenticSource) {
  const venue = [
    source.journal || source.source || null,
    source.volume ? `${source.volume}${source.issue ? `(${source.issue})` : ""}` : null,
    source.pages || null,
  ].filter(Boolean).join(", ")
  return [
    source.year ? String(source.year) : null,
    venue || null,
    source.doi ? `DOI ${source.doi.replace(/^https?:\/\/doi\.org\//i, "")}` : null,
  ].filter(Boolean).join(" · ")
}

export default function SearchActivityPanel({ activity, onClose, onSave }: { activity: ResearchDetail; onClose: () => void; onSave: (activity: ResearchDetail, sources?: ResearchResultSource[]) => Promise<void> }) {
  const [view, setView] = React.useState<"process" | "results">(
    activity.status === "complete" && activity.selectedSources?.length ? "results" : "process",
  )
  const elapsed = activity.elapsedMs ?? (activity.archived ? null : activity.updatedAt - activity.startedAt)
  const statusLabel = activity.status === "complete"
    ? "Completado"
    : activity.status === "aborted"
      ? "Detenido"
      : activity.status === "error"
        ? "Error"
        : "En curso"

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex items-center justify-between border-b border-border/50 px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">{activity.archived ? "Resultados guardados" : "Actividad"}</h2>
            {elapsed !== null && <span className="text-sm text-muted-foreground">· {formatActivityDuration(elapsed)}</span>}
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground">{statusLabel} · {activity.totalCollected}{!activity.archived && "/" + activity.target} {activity.totalCollected === 1 && activity.archived ? "fuente" : "fuentes"}</p>
        </div>
        <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" onClick={onClose} aria-label="Cerrar actividad">
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="border-b border-border/40 px-5 py-3">
        <div className="rounded-2xl border border-border/50 bg-muted/25 p-3">
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Consulta</div>
          <p className="mt-1 line-clamp-3 text-sm leading-6 text-foreground">{activity.query}</p>
          {!activity.archived && <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
            <span className="rounded-full bg-background px-2 py-1">Hasta {activity.topK}</span>
            <span className="rounded-full bg-background px-2 py-1">Lotes de {activity.batchSize}</span>
            <span className="rounded-full bg-background px-2 py-1">{activity.providers.length} {activity.providers.length === 1 ? "proveedor" : "proveedores"}</span>
          </div>}
        </div>
      </div>

      {!activity.archived && <div className="flex gap-1 border-b border-border/40 px-5 py-2" role="tablist" aria-label="Vista de investigación">
        <Button type="button" variant={view === "process" ? "secondary" : "ghost"} size="sm" role="tab" aria-selected={view === "process"} onClick={() => setView("process")}>Proceso</Button>
        <Button type="button" variant={view === "results" ? "secondary" : "ghost"} size="sm" role="tab" aria-selected={view === "results"} disabled={!activity.selectedSources?.length} onClick={() => setView("results")}>Resultados{activity.selectedSources?.length ? ` (${activity.selectedSources.length})` : ""}</Button>
      </div>}

      {activity.archived || (view === "results" && activity.selectedSources?.length) ? (
        <ScrollArea className="flex-1">
          <ResearchResultsWorkbench
            compact
            query={activity.query}
            sources={activity.selectedSources || []}
            onSave={(sources) => onSave(activity, sources)}
          />
        </ScrollArea>
      ) : (
        <ScrollArea className="flex-1"><div className="px-5 py-5">
          <div className="mb-3 text-sm font-medium text-muted-foreground">Proceso</div>
          <div className="space-y-5">
            {activity.entries.map((entry, entryIndex) => (
              <div key={entry.id} className="relative pl-6">
                <span className={cn(
                  "absolute left-0 top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-background",
                  // Monochrome: status reads from fill/shape, color only for errors.
                  entry.status === "complete" && "bg-foreground",
                  entry.status === "running" && "bg-foreground/40 motion-safe:animate-pulse",
                  entry.status === "warning" && "border-2 border-foreground bg-background",
                  entry.status === "error" && "bg-destructive",
                )} />
                {entryIndex < activity.entries.length - 1 && (
                  <span className="absolute left-[4px] top-5 h-[calc(100%+0.75rem)] w-px bg-border/60" />
                )}
                <div className="text-sm font-medium leading-5 text-foreground">{entry.title}</div>
                {entry.body && <div className="mt-1 text-sm leading-6 text-muted-foreground">{entry.body}</div>}
                {entry.meta && <div className="mt-1 text-xs text-muted-foreground/80">{entry.meta}</div>}
                {entry.sources && entry.sources.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {entry.sources.map((source, index) => {
                      const href = researchLink(source)
                      return (
                        <div key={`${entry.id}-source-${index}`} className="rounded-lg border border-border/40 bg-muted/20 px-2.5 py-2">
                          {href ? (
                            <a href={href} target="_blank" rel="noreferrer" className="line-clamp-2 text-xs font-medium text-sky-700 hover:underline dark:text-sky-300">
                              {source.title || href}
                            </a>
                          ) : (
                            <div className="line-clamp-2 text-xs font-medium">{source.title || "Fuente sin título"}</div>
                          )}
                          <div className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">{sourceMeta(source)}</div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div></ScrollArea>
      )}
    </div>
  )
}
