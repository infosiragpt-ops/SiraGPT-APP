"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import type { ResearchBadge } from "@/lib/chat/academic-history"
import type { SearchPipelineStage } from "@/lib/chat/academic-search"
import { formatActivityDuration } from "@/lib/chat/academic-search"
import type { ResearchResultSource } from "@/lib/research-results"
import {
  downloadCitationFile,
  formatCitationBatch,
  providerDisplayName,
} from "@/lib/research-citations"
import { PensandoBars } from "@/components/pensando-bars"
import apiClient from "@/lib/api"
import { cn } from "@/lib/utils"
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Layers,
  ShieldCheck,
  Sparkles,
} from "lucide-react"
import { toast } from "sonner"

const InlineResearchWorkbench = dynamic(
  () => import("@/components/research/ResearchResultsWorkbench"),
  {
    ssr: false,
    loading: () => (
      <div className="px-4 py-6 text-xs text-muted-foreground">
        Cargando mesa de evidencia científica…
      </div>
    ),
  },
)

const PIPELINE_STEPS: Array<{ key: SearchPipelineStage; label: string }> = [
  { key: "preparing", label: "Estrategia" },
  { key: "collecting", label: "Índices" },
  { key: "ranking", label: "Ranking" },
  { key: "validating", label: "DOI" },
  { key: "synthesizing", label: "Síntesis" },
]

function stageIndex(stage?: SearchPipelineStage, percent = 0): number {
  switch (stage) {
    case "preparing":
      return 0
    case "collecting":
      return 1
    case "ranking":
      return 2
    case "validating":
      return 3
    case "synthesizing":
    case "saving":
      return 4
    case "complete":
      return 5
    default:
      if (percent >= 90) return 4
      if (percent >= 80) return 3
      if (percent >= 65) return 2
      if (percent >= 10) return 1
      return 0
  }
}

/** Kept outside Markdown. Report text, copy, narration and exported
 * documents never include the live progress controls or save warnings. */
export function ResearchProgress({ badge, onOpen }: { badge: ResearchBadge; onOpen: (id: string) => void }) {
  const running = badge.status === "running"
  const complete = badge.status === "complete"
  const [workbenchOpen, setWorkbenchOpen] = React.useState(false)
  const [copiedApa, setCopiedApa] = React.useState(false)
  const [nowMs, setNowMs] = React.useState(() => Date.now())

  React.useEffect(() => {
    if (!running || !badge.startedAt) return
    setNowMs(Date.now())
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running, badge.startedAt])

  const elapsedMs = React.useMemo(() => {
    if (typeof badge.elapsedMs === "number" && badge.elapsedMs >= 0) return badge.elapsedMs
    if (badge.startedAt) return Math.max(0, (running ? nowMs : (badge.updatedAt || nowMs)) - badge.startedAt)
    return null
  }, [badge.elapsedMs, badge.startedAt, badge.updatedAt, nowMs, running])

  const activeStep = stageIndex(badge.stage, badge.percent)
  const selectedSources = React.useMemo(
    () => (Array.isArray(badge.selectedSources) ? badge.selectedSources : []),
    [badge.selectedSources],
  )
  const recentDiscoveries = React.useMemo(
    () => (Array.isArray(badge.recentDiscoveries) ? badge.recentDiscoveries.slice(0, 3) : []),
    [badge.recentDiscoveries],
  )

  const providerBadges = React.useMemo(() => {
    const map = badge.providerProgress || {}
    const entries = Object.entries(map)
    if (!entries.length) return []
    return entries
      .sort((a, b) => {
        const scoreA = a[1].contributed * 10 + (a[1].state === "active" ? 2 : 0)
        const scoreB = b[1].contributed * 10 + (b[1].state === "active" ? 2 : 0)
        return scoreB - scoreA
      })
  }, [badge.providerProgress])

  const visibleProviders = providerBadges.slice(0, 6)
  const extraProviderCount = Math.max(0, providerBadges.length - visibleProviders.length)

  const metrics = React.useMemo(() => {
    const resolvedDoi = badge.doiSummary?.resolved
      ?? selectedSources.filter((s) => s.doiResolutionStatus === "resolved").length
    const openAccess = selectedSources.filter((s) => s.openAccess === true).length
    const peerReviewed = selectedSources.filter((s) =>
      s.peerReviewStatus === "confirmed" || s.peerReviewStatus === "likely_peer_reviewed",
    ).length
    const corroborated = selectedSources.filter((s) => (s.sourceCount || s.sources?.length || 1) >= 2).length
    return { resolvedDoi, openAccess, peerReviewed, corroborated }
  }, [badge.doiSummary, selectedSources])

  const handleCopyApa = async () => {
    if (!selectedSources.length) return
    const text = formatCitationBatch(selectedSources as ResearchResultSource[], "apa")
    try {
      await navigator.clipboard.writeText(text)
      setCopiedApa(true)
      toast.success(`Cita${selectedSources.length === 1 ? "" : "s"} APA 7 copiada${selectedSources.length === 1 ? "" : "s"}`)
      setTimeout(() => setCopiedApa(false), 1800)
    } catch {
      toast.error("No se pudo copiar al portapapeles")
    }
  }

  const handleDownloadCitations = (style: "bibtex" | "ris") => {
    if (!selectedSources.length) return
    if (downloadCitationFile(selectedSources as ResearchResultSource[], style)) {
      toast.success(style === "bibtex" ? "Archivo BibTeX (.bib) descargado" : "Archivo RIS (.ris) descargado")
    }
  }

  const handleSaveInline = React.useCallback(async (sources: ResearchResultSource[]) => {
    if (!sources.length) return
    try {
      const result = await apiClient.saveResearchReferences({
        sources,
        collectionName: "Fuentes guardadas",
        tags: ["chat", "investigación"],
      }) as any
      toast.success(`${result?.references?.length || sources.length} referencias guardadas en Biblioteca`)
    } catch (error: any) {
      toast.error(error?.message || "No se pudieron guardar las referencias")
      throw error
    }
  }, [])

  const disciplineLabel = badge.discipline && badge.discipline.id !== "general" ? badge.discipline.label : null

  return (
    <div className="my-3 w-full max-w-2xl min-w-0">
      <div className={cn(
        "overflow-hidden rounded-2xl border bg-card/80 transition-colors",
        running ? "border-border/80 shadow-sm" : "border-border/70",
      )}>
        <button
          type="button"
          data-search-activity-id={badge.messageId}
          onClick={() => onOpen(badge.messageId)}
          className="flex w-full max-w-full flex-col items-stretch gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-muted/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="flex min-w-0 items-center gap-2">
              {running ? (
                <PensandoBars size={16} />
              ) : complete ? (
                <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : null}
              <span className="min-w-0 truncate font-medium text-foreground" aria-live="polite">{badge.label}</span>
              {disciplineLabel && (
                <span className="hidden rounded-full border border-border/70 bg-background/80 px-2 py-0.5 text-[11px] font-normal text-muted-foreground sm:inline-flex">
                  {disciplineLabel}
                </span>
              )}
            </span>
            <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              {elapsedMs !== null && elapsedMs > 0 && (
                <span className="tabular-nums">{formatActivityDuration(elapsedMs)}</span>
              )}
              <span className="inline-flex items-center gap-0.5 font-medium text-foreground/80">
                Actividad <ChevronRight aria-hidden="true" size={14} />
              </span>
            </span>
          </span>

          {running && (
            <>
              <div className="grid grid-cols-5 gap-1.5" aria-hidden="true">
                {PIPELINE_STEPS.map((step, idx) => {
                  const done = idx < activeStep
                  const current = idx === activeStep
                  return (
                    <div key={step.key} className="flex flex-col gap-1">
                      <span className={cn(
                        "h-1 w-full rounded-full transition-colors",
                        done ? "bg-foreground" : current ? "bg-sky-500" : "bg-muted",
                      )} />
                      <span className={cn(
                        "truncate text-[10px] leading-none",
                        current ? "font-medium text-foreground" : done ? "text-foreground/75" : "text-muted-foreground/70",
                      )}>
                        {step.label}
                      </span>
                    </div>
                  )
                })}
              </div>
              <progress
                value={badge.percent}
                max={100}
                aria-label="Progreso estimado de la investigación"
                className="h-1 w-full appearance-none overflow-hidden rounded-full bg-muted accent-sky-500 [&::-moz-progress-bar]:bg-sky-500 [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-sky-500"
              />
            </>
          )}

          {(badge.totalCollected > 0 || badge.selectedCount !== undefined) && (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-muted-foreground">
              <span>
                {badge.totalCollected} {badge.totalCollected === 1 ? "fuente recopilada" : "fuentes recopiladas"}
                {badge.selectedCount !== undefined
                  ? " · " + badge.selectedCount + (badge.selectedCount === 1 ? " seleccionada" : " seleccionadas")
                  : badge.target !== undefined ? " · objetivo " + badge.target : ""}
              </span>
              {running && (badge.corroboratedCount || 0) > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] text-foreground/80">
                  <Layers aria-hidden="true" className="h-3 w-3" />
                  {badge.corroboratedCount} corroboradas
                </span>
              )}
              {complete && metrics.resolvedDoi > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                  <ShieldCheck aria-hidden="true" className="h-3 w-3" />
                  {metrics.resolvedDoi} DOI {metrics.resolvedDoi === 1 ? "verificado" : "verificados"}
                </span>
              )}
              {complete && metrics.openAccess > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] text-foreground/80">
                  {metrics.openAccess} acceso abierto
                </span>
              )}
              {complete && metrics.corroborated > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] text-foreground/80">
                  {metrics.corroborated} multi-índice
                </span>
              )}
            </span>
          )}
        </button>

        {running && visibleProviders.length > 0 && (
          <div className="border-t border-border/50 bg-muted/15 px-3.5 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {visibleProviders.map(([provider, info]) => (
                <span
                  key={provider}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] tabular-nums transition-colors",
                    info.contributed > 0
                      ? "border-border/80 bg-background text-foreground"
                      : "border-border/40 bg-background/50 text-muted-foreground",
                  )}
                >
                  <span className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    info.state === "active" && "bg-sky-500 motion-safe:animate-pulse",
                    info.state === "done" && (info.contributed > 0 ? "bg-foreground" : "bg-muted-foreground/40"),
                    info.state === "error" && "bg-destructive/70",
                  )} />
                  <span>{providerDisplayName(provider)}</span>
                  {info.contributed > 0 && <span className="font-medium">+{info.contributed}</span>}
                </span>
              ))}
              {extraProviderCount > 0 && (
                <span className="px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  +{extraProviderCount} índices
                </span>
              )}
            </div>
          </div>
        )}

        {running && recentDiscoveries.length > 0 && (
          <div className="border-t border-border/50 px-3.5 py-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span>Hallazgos en vivo</span>
              {badge.queries && badge.queries.length > 1 && (
                <span className="truncate max-w-[60%] text-[10px] font-normal">
                  Estrategia bilingüe ({badge.queries.length} consultas)
                </span>
              )}
            </div>
            <ul className="space-y-1.5">
              {recentDiscoveries.map((source, idx) => {
                const sub = [
                  source.year ? String(source.year) : null,
                  source.journal || providerDisplayName(source.source),
                ].filter(Boolean).join(" · ")
                return (
                  <li key={`${source.doi || source.title}-${idx}`} className="flex items-start justify-between gap-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <span className="line-clamp-1 font-medium text-foreground/90">{source.title}</span>
                      {sub && <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>}
                    </div>
                    {source.doi && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        DOI
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {complete && selectedSources.length > 0 && (
          <div className="border-t border-border/50 bg-muted/15 px-3.5 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setWorkbenchOpen((open) => !open)}
                aria-expanded={workbenchOpen}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <BookOpen aria-hidden="true" className="h-3.5 w-3.5" />
                {workbenchOpen ? "Ocultar mesa" : `Explorar estudios (${selectedSources.length})`}
                {workbenchOpen ? <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" /> : <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={handleCopyApa}
                className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background/80 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {copiedApa ? <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600" /> : <Copy aria-hidden="true" className="h-3.5 w-3.5" />}
                APA 7
              </button>
              <button
                type="button"
                onClick={() => handleDownloadCitations("bibtex")}
                className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background/80 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                BibTeX
              </button>
              <button
                type="button"
                onClick={() => handleDownloadCitations("ris")}
                className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background/80 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                RIS
              </button>
              <button
                type="button"
                onClick={() => onOpen(badge.messageId)}
                className="ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
                Síntesis y grafo
                <ExternalLink aria-hidden="true" className="h-3 w-3 opacity-60" />
              </button>
            </div>
          </div>
        )}

        {complete && workbenchOpen && selectedSources.length > 0 && (
          <div className="border-t border-border/60 bg-background">
            <InlineResearchWorkbench
              compact
              query={badge.query || ""}
              sources={selectedSources as ResearchResultSource[]}
              onSave={handleSaveInline}
            />
          </div>
        )}
      </div>
      {badge.warning && <p role="status" className="mt-2 text-sm text-muted-foreground">{badge.warning}</p>}
    </div>
  )
}
