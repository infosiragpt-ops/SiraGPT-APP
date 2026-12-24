"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { Globe, X, Search, Check, ExternalLink, Brain } from "lucide-react"
import { useTranslations } from "next-intl"
import { publicLink } from "@/lib/chat/browser-reader"
import { readerCoverage, withheldSourceLinks, type ReaderCoverage } from "@/lib/chat/reader-sources"
import { cn } from "@/lib/utils"

export type ChipSource = {
  readerIndex?: number
  urlWithheld?: boolean
  contextIncluded?: boolean
  truncated?: boolean
  title: string
  url: string
  snippet?: string
  domain?: string
  confidence?: string
}

export type ChipActivity = {
  readerCoverage?: ReaderCoverage
  provider?: string
  query?: string
  elapsedMs?: number
} | null

export type ChipMemoryItem = {
  id?: string
  fact: string
  category?: string
  tier?: string
  polarity?: string
  confidence?: number | null
  relevance?: number | null
  matchedTopics?: string[]
  semantic?: number | null
  why?: string
  ageMs?: number | null
  strength?: number | null
  score?: number | null
}

export type ChipMemoryMeta = {
  reason?: string
  confidence?: number | null
  recalled?: number
} | null

interface SourcesChipProps {
  sources: ChipSource[]
  activity?: ChipActivity
  /** Autonomously-recalled memory items surfaced for this turn (optional). */
  memory?: ChipMemoryItem[]
  memoryMeta?: ChipMemoryMeta
  /**
   * When provided, clicking the chip opens the integrated right-side panel
   * (the chat's resizable pane) instead of the self-contained portal drawer.
   * The drawer stays as a fallback for read-only contexts (e.g. share pages)
   * where no panel host is mounted.
   */
  onOpenSources?: (payload: { sources: ChipSource[]; activity: ChipActivity; memory?: ChipMemoryItem[]; memoryMeta?: ChipMemoryMeta }) => void
}

export function domainOf(s: ChipSource): string {
  const href = safeHref(s.url)
  return href ? new URL(href).hostname.replace(/^www\./, "") : ""
}

export function safeHref(url: unknown): string | null {
  return typeof url === "string" ? publicLink(url) : null
}

export function visibleSources(sources: ChipSource[]) {
  const items = Array.isArray(sources) ? sources.filter(Boolean) : []
  const withheld = withheldSourceLinks(items)
  const plain = (value?: string) => typeof value === "string" && !/https?:\/\/|[?&]\S+=/i.test(value) ? value : ""
  return items.map((item, i) => withheld.has(i)
    ? { ...item, url: "", urlWithheld: true, title: plain(item.title), snippet: plain(item.snippet) }
    : item)
}

export function formatElapsed(ms?: number): string {
  if (!ms || ms < 0) return ""
  const secs = Math.max(1, Math.round(ms / 1000))
  return `${secs}s`
}

// Rendering a transcript or opening the drawer must never disclose the
// selected domains to a third-party icon service.
export function Favicon({ domain, size = 16 }: { domain: string; size?: number }) {
  const initial = /^[a-z0-9]/i.exec(domain)?.[0].toUpperCase()
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold leading-none text-foreground"
      style={{ width: size, height: size, fontSize: Math.round(size * .62) }}>
      {initial || <Globe style={{ width: size * .7, height: size * .7 }} />}
    </span>
  )
}

function Coverage({ value }: { value: ReaderCoverage }) {
  const t = useTranslations("reader")
  const { requested, fetched, partial, skipped } = value
  const failed = requested - fetched - skipped
  const details = [
    t("coverage", { requested, fetched }),
    partial > 0 && t("partial", { count: partial }),
    failed > 0 && t("failedPages", { count: failed }),
    skipped > 0 && t("skipped", { count: skipped }),
  ]
  return <span role="status" data-testid="reader-coverage" className="basis-full text-sm text-muted-foreground">
    {details.filter(Boolean).join(" · ")}
  </span>
}

export function ReaderReport({ coverage, sources }: { coverage: ReaderCoverage; sources: ChipSource[] }) {
  const t = useTranslations("reader")
  // The gateway reads at most five pages. Never allocate rows from an
  // unbounded count in restored metadata or label unknown ordinals.
  const numbered = coverage.requested <= 5 && sources.every(source =>
    Number.isSafeInteger(source.readerIndex) && source.readerIndex! > 0 &&
    source.readerIndex! <= coverage.requested - coverage.skipped)
  return <section className="px-5 py-4">
    <h3 className="mb-2 text-sm font-semibold">{t("readReport")}</h3>
    {numbered ? (
      <ol className="flex flex-col gap-2">
        {Array.from({ length: coverage.requested }, (_, i) => {
          const index = i + 1
          const match = sources.find(source => source.readerIndex === index)
          const status = match ? match.truncated ? "partLabel" : "readOK"
            : index > coverage.requested - coverage.skipped ? "readLimit" : "readMissing"
          return <li className="flex flex-wrap items-center justify-between gap-x-2 text-sm" key={index}>
            <span>{t("numberLabel", { index })}</span>
            <span className={cn("rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground",
              status === "readOK" && "bg-blue-500/10 text-blue-700 dark:text-blue-300")}>{t(status)}</span>
          </li>
        })}
      </ol>
    ) : <Coverage value={coverage} />}
  </section>
}

export function SourceCount({ sources }: { sources: ChipSource[] }) {
  const t = useTranslations("reader")
  const total = sources.length
  if (!total || !sources.every(s => typeof s.contextIncluded === "boolean")) {
    return <>{t("resultsFound", { total })}</>
  }
  return <>{t("contextSummary", { included: sources.filter(s => s.contextIncluded).length, total })}</>
}

export function ReaderLabel({ source, order }: { source: ChipSource; order: number }) {
  const t = useTranslations("reader")
  const prepared = typeof source.contextIncluded === "boolean"
  const index = source.readerIndex && Number.isSafeInteger(source.readerIndex) && source.readerIndex > 0
    ? source.readerIndex : source.urlWithheld || prepared ? order : null
  if (!index) return null
  return <span className="min-w-0">
    {t("numberLabel", { index })}{source.truncated ? " · " + t("partLabel") : ""} ·{" "}
    {prepared && <>{t(source.contextIncluded ? "preparedResult" : "otherResult")} · </>}
    {source.urlWithheld && <span>{t("linkUnavailable")}</span>}
  </span>
}

export function SourcesChip({ sources, activity, memory, memoryMeta, onOpenSources }: SourcesChipProps) {
  const [open, setOpen] = React.useState(false)
  const [mounted, setMounted] = React.useState(false)

  React.useEffect(() => {
    setMounted(true)
  }, [])

  // Lock body scroll while the drawer is open (mobile-friendly).
  React.useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  const safeSources = React.useMemo(() => visibleSources(sources), [sources])
  const safeMemory = Array.isArray(memory) ? memory : []
  // Show the chip when the turn produced web sources OR recalled memory.
  const coverage = readerCoverage(activity?.readerCoverage, safeSources.length)
  if (safeSources.length === 0 && safeMemory.length === 0) return coverage ? <Coverage value={coverage} /> : null

  const domains = safeSources.map(domainOf)
  const uniqueDomains = Array.from(new Set(domains.filter(Boolean)))
  const previewDomains = uniqueDomains.slice(0, 3)
  const elapsed = formatElapsed(activity?.elapsedMs)
  const query = activity?.query || ""
  const hasSources = safeSources.length > 0
  const hasMemory = safeMemory.length > 0
  const actionLabel = "Ver " + [
    hasSources && (safeSources.length === 1 ? "1 fuente" : `${safeSources.length} fuentes`),
    hasMemory && (safeMemory.length === 1 ? "1 recuerdo" : `${safeMemory.length} recuerdos`),
  ].filter(Boolean).join(" y ")

  const drawer =
    mounted && open
      ? createPortal(
          <div className="fixed inset-0 z-[120] flex justify-end">
            {/* Backdrop */}
            <div
              className="absolute inset-0 bg-black/30 backdrop-blur-[1px] animate-in fade-in duration-200"
              onClick={() => setOpen(false)}
              aria-hidden="true"
            />
            {/* Panel */}
            <aside
              role="dialog"
              aria-label="Actividad de fuentes"
              className="relative h-full w-full max-w-[400px] overflow-y-auto border-l border-border bg-background shadow-2xl animate-in slide-in-from-right duration-300"
            >
              {/* Header */}
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-background/95 px-5 py-4 backdrop-blur">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-base font-semibold text-foreground">Actividad</h2>
                  {elapsed ? (
                    <span className="text-sm text-muted-foreground">· {elapsed}</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  aria-label="Cerrar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {coverage ? <ReaderReport coverage={coverage} sources={safeSources} /> : (
              <div className="px-5 py-4">
                <h3 className="mb-3 text-sm font-medium text-muted-foreground">Pensando</h3>
                <ol className="relative space-y-4 border-l border-border pl-5">
                  <li className="relative">
                    <span className="absolute -left-[27px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Search className="h-2.5 w-2.5" />
                    </span>
                    <p className="text-sm font-medium text-foreground">
                      Buscando fuentes{query ? ` sobre "${query}"` : ""}
                    </p>
                    {previewDomains.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {previewDomains.map((d) => (
                          <span
                            key={d}
                            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
                          >
                            <Favicon domain={d} size={14} />
                            <span className="max-w-[120px] truncate">{d}</span>
                          </span>
                        ))}
                        {uniqueDomains.length > previewDomains.length ? (
                          <span className="inline-flex items-center rounded-md border border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
                            +{uniqueDomains.length - previewDomains.length} más
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                  <li className="relative">
                    <span className="absolute -left-[27px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Globe className="h-2.5 w-2.5" />
                    </span>
                    <p className="text-sm text-foreground">
                      <SourceCount sources={safeSources} />
                    </p>
                  </li>
                  <li className="relative">
                    <span className="absolute -left-[27px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      <Check className="h-2.5 w-2.5" />
                    </span>
                    <p className="text-sm text-muted-foreground">Listo</p>
                  </li>
                </ol>
              </div>
              )}

              {/* Sources list */}
              <div className="border-t border-border px-5 py-4">
                <h3 className="mb-3 text-sm font-semibold text-foreground">
                  Fuentes · {safeSources.length}
                </h3>
                <ul className="space-y-1">
                  {safeSources.map((s, i) => {
                    const d = domainOf(s)
                    const href = safeHref(s.url)
                    const inner = (
                      <>
                        <span className="mt-0.5 flex-shrink-0">
                          <Favicon domain={d} size={20} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            {(s.readerIndex != null || s.urlWithheld || typeof s.contextIncluded === "boolean") &&
                              <ReaderLabel source={s} order={i + 1} />}
                            {!s.urlWithheld && <span className="truncate">{d || "fuente"}</span>}
                            {href ? (
                              <ExternalLink className="h-3 w-3 flex-shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
                            ) : null}
                          </span>
                          <span className="line-clamp-2 text-sm font-medium text-foreground">
                            {s.title || d || "Fuente"}
                          </span>
                          {s.snippet ? (
                            <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                              {s.snippet}
                            </span>
                          ) : null}
                        </span>
                      </>
                    )
                    return (
                      <li key={`${s.url}-${i}`}>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group flex gap-3 rounded-lg p-2 transition-colors hover:bg-muted"
                          >
                            {inner}
                          </a>
                        ) : (
                          <div className="group flex gap-3 rounded-lg p-2">{inner}</div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            </aside>
          </div>,
          document.body,
        )
      : null

  return (
    <>
      {coverage && <Coverage value={coverage} />}
      <button
        type="button"
        onClick={() => {
          if (onOpenSources) onOpenSources({ sources: safeSources, activity: activity ?? null, memory: safeMemory, memoryMeta: memoryMeta ?? null })
          else setOpen(true)
        }}
        title={actionLabel}
        aria-label={actionLabel}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2 py-1 text-xs font-medium text-muted-foreground transition-colors",
          "hover:bg-muted hover:text-foreground",
        )}
      >
        {hasSources ? (
          <>
            <span className="flex items-center">
              {previewDomains.map((d, i) => (
                <span
                  key={d}
                  className="rounded-full ring-2 ring-background"
                  style={{ marginLeft: i === 0 ? 0 : -6, zIndex: previewDomains.length - i }}
                >
                  <Favicon domain={d} size={16} />
                </span>
              ))}
            </span>
            <span>Fuentes {safeSources.length}</span>
            {hasMemory ? (
              <span className="ml-0.5 inline-flex items-center gap-1 border-l border-border pl-1.5 text-violet-600 dark:text-violet-400">
                <Brain className="h-3.5 w-3.5" />
                {safeMemory.length}
              </span>
            ) : null}
          </>
        ) : (
          <span className="inline-flex items-center gap-1 text-violet-600 dark:text-violet-400">
            <Brain className="h-3.5 w-3.5" />
            Memoria {safeMemory.length}
          </span>
        )}
      </button>
      {drawer}
    </>
  )
}

export default SourcesChip
