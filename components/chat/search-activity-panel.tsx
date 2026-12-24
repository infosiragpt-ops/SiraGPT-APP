"use client"

import * as React from "react"
import { ExternalLink, Network, ShieldCheck, Sparkles, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"
import apiClient from "@/lib/api"
import type { AgenticSource } from "@/lib/agentic-search-service"
import { formatActivityDuration } from "@/lib/chat/academic-search"
import type { ResearchDetail } from "@/lib/chat/academic-history"
import { researchLink } from "@/lib/chat/research-links"
import type { ResearchResultSource } from "@/lib/research-results"
import { providerDisplayName } from "@/lib/research-citations"
import ResearchResultsWorkbench from "@/components/research/ResearchResultsWorkbench"
import { toast } from "sonner"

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

type CitationGraphNode = {
  id: string
  title: string
  year?: number | null
  doi?: string | null
  citedByCount?: number
  role: "seed" | "citing" | "reference" | "related"
  url?: string | null
}

type CitationGraphResponse = {
  nodes: CitationGraphNode[]
  edges: Array<{ from: string; to: string; type: string }>
  errors?: Array<{ code?: string }>
  meta?: { seeds: number; nodeCount: number; edgeCount: number; provider: string }
}

function SynthesisAnalyticsView({ activity }: { activity: ResearchDetail }) {
  const sources = React.useMemo(
    () => (Array.isArray(activity.selectedSources) ? activity.selectedSources : []),
    [activity.selectedSources],
  )
  const synthesis = activity.synthesis
  const [graphLoading, setGraphLoading] = React.useState(false)
  const [graph, setGraph] = React.useState<CitationGraphResponse | null>(null)

  const yearBars = React.useMemo(() => {
    const counts = new Map<number, number>()
    if (synthesis?.stats?.byYear) {
      for (const [y, c] of Object.entries(synthesis.stats.byYear)) {
        const year = Number(y)
        if (Number.isFinite(year) && c > 0) counts.set(year, c)
      }
    } else {
      for (const s of sources) {
        if (typeof s.year === "number" && Number.isFinite(s.year)) {
          counts.set(s.year, (counts.get(s.year) || 0) + 1)
        }
      }
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => a[0] - b[0]).slice(-10)
    const max = sorted.reduce((acc, [, count]) => Math.max(acc, count), 1)
    return sorted.map(([year, count]) => ({ year, count, pct: Math.round((count / max) * 100) }))
  }, [sources, synthesis])

  const kpis = React.useMemo(() => {
    const total = sources.length
    const resolvedDoi = activity.doiSummary?.resolved
      ?? sources.filter((s) => s.doiResolutionStatus === "resolved").length
    const openAccess = sources.filter((s) => s.openAccess === true).length
    const citations = sources.reduce((sum, s) => sum + (Number(s.citationCount) || 0), 0)
    const high = synthesis?.qualityBreakdown?.high ?? sources.filter((s) => s.evidenceLevel === "high").length
    const moderate = synthesis?.qualityBreakdown?.moderate ?? sources.filter((s) => s.evidenceLevel === "moderate").length
    const low = synthesis?.qualityBreakdown?.low ?? Math.max(0, total - high - moderate)
    return { total, resolvedDoi, openAccess, citations, high, moderate, low }
  }, [activity.doiSummary, sources, synthesis])

  const loadCitationGraph = async () => {
    const seeds = sources.filter((s) => s.doi || s.title).slice(0, 5)
    if (!seeds.length) return
    setGraphLoading(true)
    try {
      const response = await apiClient.getResearchCitationGraph({
        sources: seeds.map((s) => ({
          title: s.title,
          doi: s.doi,
          year: s.year,
          url: s.url,
          citationCount: s.citationCount,
        })),
        limit: 5,
      }) as CitationGraphResponse
      setGraph(response)
      if (!response?.nodes?.length) toast.info("No se encontraron enlaces de citas adicionales en OpenAlex.")
    } catch (error: any) {
      toast.error(error?.message || "No se pudo construir la red de citas")
    } finally {
      setGraphLoading(false)
    }
  }

  const citingNodes = React.useMemo(
    () => (graph?.nodes || []).filter((n) => n.role === "citing").sort((a, b) => (b.citedByCount || 0) - (a.citedByCount || 0)).slice(0, 8),
    [graph],
  )
  const referenceNodes = React.useMemo(
    () => (graph?.nodes || []).filter((n) => n.role === "reference").slice(0, 8),
    [graph],
  )

  return (
    <div className="space-y-5 px-5 py-5">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-border/60 bg-muted/20 p-3">
          <div className="text-[11px] text-muted-foreground">Estudios</div>
          <div className="mt-1 text-lg font-semibold tabular-nums">{kpis.total}</div>
        </div>
        <div className="rounded-xl border border-border/60 bg-muted/20 p-3">
          <div className="text-[11px] text-muted-foreground">DOI verificados</div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">{kpis.resolvedDoi}</div>
        </div>
        <div className="rounded-xl border border-border/60 bg-muted/20 p-3">
          <div className="text-[11px] text-muted-foreground">Acceso abierto</div>
          <div className="mt-1 text-lg font-semibold tabular-nums">{kpis.openAccess}</div>
        </div>
        <div className="rounded-xl border border-border/60 bg-muted/20 p-3">
          <div className="text-[11px] text-muted-foreground">Citas acumuladas</div>
          <div className="mt-1 text-lg font-semibold tabular-nums">{kpis.citations.toLocaleString()}</div>
        </div>
      </div>

      {synthesis?.overview && (
        <div className="rounded-2xl border border-border/60 bg-muted/15 p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5" /> Síntesis panorámica
          </div>
          <p className="mt-2 text-sm leading-6 text-foreground">{synthesis.overview}</p>
        </div>
      )}

      {kpis.total > 0 && (
        <div className="rounded-2xl border border-border/60 bg-background p-4">
          <div className="flex items-center justify-between text-xs font-medium">
            <span className="flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5" /> Calidad de evidencia</span>
            <span className="text-muted-foreground">Alta {kpis.high} · Media {kpis.moderate} · Básica {kpis.low}</span>
          </div>
          <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-muted">
            {kpis.high > 0 && <span style={{ width: `${(kpis.high / kpis.total) * 100}%` }} className="bg-emerald-600 dark:bg-emerald-400" />}
            {kpis.moderate > 0 && <span style={{ width: `${(kpis.moderate / kpis.total) * 100}%` }} className="bg-sky-500" />}
            {kpis.low > 0 && <span style={{ width: `${(kpis.low / kpis.total) * 100}%` }} className="bg-muted-foreground/40" />}
          </div>
        </div>
      )}

      {yearBars.length > 0 && (
        <div className="rounded-2xl border border-border/60 bg-background p-4">
          <div className="text-xs font-medium text-foreground">Distribución temporal</div>
          <div className="mt-3 flex h-24 items-end gap-2">
            {yearBars.map((bar) => (
              <div key={bar.year} className="flex flex-1 flex-col items-center gap-1">
                <span className="text-[10px] tabular-nums text-muted-foreground">{bar.count}</span>
                <div className="flex w-full items-end justify-center" style={{ height: "54px" }}>
                  <div
                    className="w-full max-w-[28px] rounded-t-md bg-foreground/80 transition-all"
                    style={{ height: `${Math.max(12, Math.round((bar.pct / 100) * 54))}px` }}
                  />
                </div>
                <span className="text-[10px] tabular-nums text-muted-foreground">{bar.year}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {synthesis && (synthesis.themes.length > 0 || synthesis.consensus.length > 0 || synthesis.contradictions.length > 0 || synthesis.gaps.length > 0) && (
        <div className="space-y-3 rounded-2xl border border-border/60 bg-background p-4 text-xs">
          {synthesis.themes.length > 0 && (
            <div>
              <div className="font-medium text-foreground">Ejes temáticos dominantes</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {synthesis.themes.map((theme) => (
                  <span key={theme.keyword} className="rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px]">
                    {theme.label} · {theme.count}
                  </span>
                ))}
              </div>
            </div>
          )}
          {synthesis.consensus.length > 0 && (
            <div>
              <div className="font-medium text-foreground">Consenso identificado</div>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-muted-foreground">
                {synthesis.consensus.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            </div>
          )}
          {synthesis.contradictions.length > 0 && (
            <div>
              <div className="font-medium text-foreground">Divergencias en hallazgos</div>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-muted-foreground">
                {synthesis.contradictions.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            </div>
          )}
          {synthesis.gaps.length > 0 && (
            <div>
              <div className="font-medium text-foreground">Vacíos y oportunidades</div>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-muted-foreground">
                {synthesis.gaps.map((gap, idx) => <li key={idx}>{gap}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="rounded-2xl border border-border/60 bg-background p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Network className="h-3.5 w-3.5" /> Red de citas científicas
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Descubre qué artículos citan estos estudios y sus referencias base en OpenAlex.
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={graphLoading || !sources.length} onClick={loadCitationGraph}>
            {graphLoading ? "Analizando…" : graph ? "Actualizar red" : "Explorar red de citas"}
          </Button>
        </div>

        {graph && (
          <div className="mt-3 space-y-3 border-t border-border/50 pt-3 text-xs">
            <div className="text-[11px] text-muted-foreground">
              {graph.meta?.nodeCount || graph.nodes.length} nodos · {graph.meta?.edgeCount || graph.edges.length} relaciones de citación
            </div>
            {citingNodes.length > 0 && (
              <div>
                <div className="mb-1.5 font-medium text-foreground">Artículos recientes que citan esta evidencia</div>
                <ul className="space-y-1.5">
                  {citingNodes.map((node) => {
                    const href = node.doi ? `https://doi.org/${node.doi}` : node.url
                    return (
                      <li key={node.id} className="flex items-start justify-between gap-2 rounded-lg border border-border/50 bg-muted/20 px-2.5 py-2">
                        <div className="min-w-0 flex-1">
                          {href ? (
                            <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-start gap-1 font-medium text-foreground hover:underline">
                              <span className="line-clamp-2">{node.title}</span>
                              <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 opacity-60" />
                            </a>
                          ) : (
                            <span className="line-clamp-2 font-medium">{node.title}</span>
                          )}
                          <div className="mt-0.5 text-[11px] text-muted-foreground">
                            {node.year || "s. f."}{typeof node.citedByCount === "number" ? ` · ${node.citedByCount} citas` : ""}
                          </div>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
            {referenceNodes.length > 0 && (
              <div>
                <div className="mb-1.5 font-medium text-foreground">Referencias base conectadas ({referenceNodes.length})</div>
                <div className="flex flex-wrap gap-1.5">
                  {referenceNodes.map((node) => (
                    node.url ? (
                      <a
                        key={node.id}
                        href={node.url}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-full border border-border/60 bg-muted/30 px-2.5 py-1 text-[11px] hover:bg-muted"
                      >
                        {node.id}
                      </a>
                    ) : (
                      <span key={node.id} className="rounded-full border border-border/60 bg-muted/30 px-2.5 py-1 text-[11px]">{node.id}</span>
                    )
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export default function SearchActivityPanel({ activity, onClose, onSave }: { activity: ResearchDetail; onClose: () => void; onSave: (activity: ResearchDetail, sources?: ResearchResultSource[]) => Promise<void> }) {
  const [view, setView] = React.useState<"process" | "results" | "synthesis">(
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

  const providerCoverage = React.useMemo(() => {
    if (activity.archived || !activity.providerProgress) return []
    const rows = Object.entries(activity.providerProgress)
      .filter(([, info]) => info.contributed > 0 || info.confirmations > 0)
      .sort((a, b) => b[1].contributed - a[1].contributed)
    const max = rows.reduce((acc, [, info]) => Math.max(acc, info.contributed), 1)
    return rows.map(([provider, info]) => ({
      provider,
      label: providerDisplayName(provider),
      contributed: info.contributed,
      confirmations: info.confirmations,
      durationMs: info.durationMs,
      pct: Math.max(8, Math.round((info.contributed / max) * 100)),
    }))
  }, [activity])

  const hasResults = Boolean(activity.selectedSources?.length)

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
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Consulta</div>
            {activity.discipline && activity.discipline.id !== "general" && (
              <span className="rounded-full bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
                {activity.discipline.label}
              </span>
            )}
          </div>
          <p className="mt-1 line-clamp-3 text-sm leading-6 text-foreground">{activity.query}</p>
          {!activity.archived && <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
            <span className="rounded-full bg-background px-2 py-1">Hasta {activity.topK}</span>
            <span className="rounded-full bg-background px-2 py-1">Lotes de {activity.batchSize}</span>
            <span className="rounded-full bg-background px-2 py-1">{activity.providers.length} {activity.providers.length === 1 ? "proveedor" : "proveedores"}</span>
          </div>}
          {!activity.archived && activity.queries && activity.queries.length > 1 && (
            <div className="mt-2.5 border-t border-border/40 pt-2">
              <div className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Estrategia ejecutada</div>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {activity.queries.map((q, idx) => (
                  <span key={idx} className="max-w-full truncate rounded-md bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground">
                    {q}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex gap-1 border-b border-border/40 px-5 py-2" role="tablist" aria-label="Vista de investigación">
        {!activity.archived && (
          <Button type="button" variant={view === "process" ? "secondary" : "ghost"} size="sm" role="tab" aria-selected={view === "process"} onClick={() => setView("process")}>Proceso</Button>
        )}
        <Button type="button" variant={view === "results" ? "secondary" : "ghost"} size="sm" role="tab" aria-selected={view === "results"} disabled={!hasResults} onClick={() => setView("results")}>Resultados{activity.selectedSources?.length ? ` (${activity.selectedSources.length})` : ""}</Button>
        <Button type="button" variant={view === "synthesis" ? "secondary" : "ghost"} size="sm" role="tab" aria-selected={view === "synthesis"} disabled={!hasResults} onClick={() => setView("synthesis")}>Síntesis</Button>
      </div>

      {view === "synthesis" && hasResults ? (
        <ScrollArea className="flex-1">
          <SynthesisAnalyticsView activity={activity} />
        </ScrollArea>
      ) : activity.archived || (view === "results" && hasResults) ? (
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
          {providerCoverage.length > 0 && (
            <div className="mb-6 rounded-2xl border border-border/50 bg-muted/15 p-3.5">
              <div className="mb-2.5 text-xs font-medium text-muted-foreground">Cobertura por índice</div>
              <div className="space-y-2">
                {providerCoverage.slice(0, 8).map((row) => (
                  <div key={row.provider} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-foreground">{row.label}</span>
                      <span className="tabular-nums text-muted-foreground">
                        +{row.contributed}{row.confirmations > 0 ? ` · ${row.confirmations} corrob.` : ""}{typeof row.durationMs === "number" && row.durationMs > 0 ? ` · ${(row.durationMs / 1000).toFixed(1)}s` : ""}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-foreground/75" style={{ width: `${row.pct}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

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
