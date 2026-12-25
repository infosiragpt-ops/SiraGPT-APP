"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import {
  FileText,
  Globe,
  Image as ImageIcon,
  ListTree,
  PenLine,
  Search,
  SquareTerminal,
  Sparkles,
  type LucideIcon,
} from "lucide-react"

import { TraceRail, TraceRailRow, type TraceRailStatus } from "@/components/trace-rail"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { formatThinkingDuration } from "@/components/thinking-trace"
import { apiClient } from "@/lib/api"
import { activityStepDurationMs, type ActivityKind, type ActivityStep } from "@/lib/chat/activity-log"
import {
  elapsedDocumentEditMs,
  estimateDocumentEditRemainingMs,
  formatElapsedDuration,
  formatGroundedEstimate,
  formatStepDuration,
} from "@/lib/document-editor-timing"
import { cn } from "@/lib/utils"

/**
 * Timeline of an agent turn whose steps are tool calls (edición milimétrica,
 * docs/specs/edicion-milimetrica/SPEC.md §8): one quiet grey row per tool
 * call on the Claude-style rail — the model's own phrase, the icon of the
 * tool family, the asterisk while it runs — with the page / before-after
 * thumbnail always visible under render and verification steps, and what
 * ran / what came back behind the chevron.
 */

// Terminal frames: the answer itself says the turn ended.
const HIDDEN_STEPS = new Set(["final", "outputs", "job_done"])

const KIND_ICON: Record<ActivityKind, LucideIcon> = {
  terminal: SquareTerminal,
  document: FileText,
  image: ImageIcon,
  search: Search,
  web: Globe,
  edit: PenLine,
  check: ListTree,
  thinking: Sparkles,
}

function railStatus(step: ActivityStep, live: boolean): TraceRailStatus {
  if (step.status === "error") return "failed"
  if (step.status === "cancelled") return "cancelled"
  if (step.status === "active" && live) return "running"
  return "done"
}

/**
 * A thumbnail: live frames are data: URLs; a reloaded turn keeps artifact
 * URLs, which need the bearer token, so they load as blobs.
 */
function useThumbSrc(src: string): string | null {
  const direct = src.startsWith("data:")
  const [resolved, setResolved] = React.useState<string | null>(direct ? src : null)
  React.useEffect(() => {
    if (direct) {
      setResolved(src)
      return
    }
    let cancelled = false
    let objectUrl: string | null = null
    apiClient
      .getMediaArtifactBlob(src)
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setResolved(objectUrl)
      })
      .catch(() => {
        if (!cancelled) setResolved(null)
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [src, direct])
  return resolved
}

function StepThumb({ src, alt, wide, onOpen }: { src: string; alt: string; wide: boolean; onOpen: (url: string, alt: string) => void }) {
  const resolved = useThumbSrc(src)
  if (!resolved) return null
  return (
    <button
      type="button"
      onClick={() => onOpen(resolved, alt)}
      aria-label={`Ampliar: ${alt}`}
      data-activity-thumb={wide ? "wide" : "page"}
      className={cn(
        "mt-1.5 block cursor-zoom-in overflow-hidden rounded-md border border-border/70 bg-background leading-none",
        wide ? "w-full max-w-[400px]" : "max-w-full",
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- data: / blob: thumbnail of the user's own document */}
      <img
        src={resolved}
        alt={alt}
        loading="lazy"
        className={cn("block", wide ? "h-auto w-full" : "h-[124px] w-auto max-w-full")}
      />
    </button>
  )
}

function StepRow({ step, nextStep, live, onOpen }: { step: ActivityStep; nextStep?: ActivityStep | null; live: boolean; onOpen: (url: string, alt: string) => void }) {
  const [open, setOpen] = React.useState(false)
  const status = railStatus(step, live)
  const phrase = step.label
  const details = [step.detail, step.result].filter((part) => part && part.trim()).join("\n\n")
  const expandable = details.length > 0
  const failedNote = status === "failed"
    ? (step.kind === "check" ? "no pasó" : "falló")
    : status === "cancelled"
      ? "detenido"
      : null
  const measuredMs = status === "running" ? undefined : activityStepDurationMs(step, nextStep)
  const durationLabel = measuredMs !== undefined && measuredMs > 0 ? formatStepDuration(measuredMs) : null
  const thumbs = Array.isArray(step.thumbs) ? step.thumbs : []
  const label = (
    <>
      <span className="break-words">{phrase}</span>
      {failedNote ? <span className="ml-1 text-[11.5px] font-medium text-[var(--step-failed,#B45353)]">· {failedNote}</span> : null}
      {durationLabel ? (
        <span data-step-duration="1" className="ml-1.5 text-[11px] tabular-nums text-muted-foreground/70">
          {durationLabel}
        </span>
      ) : null}
    </>
  )
  return (
    <TraceRailRow
      status={status}
      icon={step.kind ? KIND_ICON[step.kind] : undefined}
      tool={step.tool}
      labelText={phrase}
      label={
        expandable ? (
          <button
            type="button"
            className="inline-flex max-w-full items-start gap-1 text-left hover:text-foreground/85"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <span className="min-w-0">{label}</span>
            <svg
              className={cn("think-chevron mt-[5px] h-3 w-3 shrink-0 opacity-70 transition-transform", open && "rotate-90")}
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <path d="M6 3.5 11 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : (
          label
        )
      }
    >
      {thumbs.map((src, index) => (
        <StepThumb
          key={`${step.id}-thumb-${index}`}
          src={src}
          alt={phrase}
          wide={step.kind === "check"}
          onOpen={onOpen}
        />
      ))}
      {expandable && open ? (
        <pre
          data-activity-detail="1"
          className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted/40 px-2.5 py-2 font-mono text-[11.5px] leading-4 text-muted-foreground"
        >
          {details}
        </pre>
      ) : null}
    </TraceRailRow>
  )
}

export type ActivityRailProps = {
  steps: ActivityStep[]
  /** The turn is still running (the active row shows the asterisk). */
  live: boolean
  durationMs?: number | null
  /** Real server/turn start epoch ms; enables live elapsed timing without fabricating progress. */
  startedAt?: number | null
  budgetMs?: number | null
  stopping?: boolean
  recovered?: boolean
  /** A new document, not an edit of an existing one. */
  creates?: boolean
  /** Number of earlier trace entries omitted by server-side trace compaction. */
  omittedCount?: number
  /** Empirical completed durations (ms) for this account & operation class; ETA renders only when grounded. */
  samplesMs?: readonly number[]
  className?: string
}

export function ActivityRail({
  steps,
  live,
  durationMs,
  startedAt = null,
  budgetMs = null,
  stopping = false,
  recovered = false,
  creates = false,
  omittedCount = 0,
  samplesMs,
  className,
}: ActivityRailProps) {
  const t = useTranslations("thinking")
  // Open by default (the thumbnails are the proof of the edit, SPEC §8 E.2);
  // the header folds/expands the step history both live and after completion.
  const [collapsed, setCollapsed] = React.useState(false)
  const [preview, setPreview] = React.useState<{ url: string; alt: string } | null>(null)
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now())

  React.useEffect(() => {
    if (!live || typeof startedAt !== "number" || !Number.isFinite(startedAt)) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live, startedAt])

  const rows = React.useMemo(
    () =>
      (Array.isArray(steps) ? steps : []).filter((step) => {
        if (!step || !String(step.label || "").trim()) return false
        if (step.step && HIDDEN_STEPS.has(step.step)) return false
        // «Pensando» ticks between tool calls only show while they are live.
        if (/^pensando/i.test(step.label) && !step.callId) return live && step.status === "active"
        return true
      }),
    [steps, live],
  )
  const openPreview = React.useCallback((url: string, alt: string) => setPreview({ url, alt }), [])
  if (!rows.length) return null

  const summary = durationMs && durationMs > 0 ? t("thoughtFor", { duration: formatThinkingDuration(durationMs) }) : t("thought")
  const liveElapsedMs = live ? elapsedDocumentEditMs(startedAt, nowMs) : null
  const groundedEstimate = live && liveElapsedMs !== null && samplesMs?.length
    ? estimateDocumentEditRemainingMs({
        elapsedMs: liveElapsedMs,
        samplesMs,
        budgetMs,
        stopping,
      })
    : null
  const estimateLabel = formatGroundedEstimate(groundedEstimate)
  const showLiveHeader = live && (liveElapsedMs !== null || stopping || recovered)
  const activeStep = [...rows].reverse().find((step) => step.status === "active") || rows[rows.length - 1]
  const liveHeadline = stopping
    ? creates ? "Deteniendo la creación…" : "Deteniendo edición…"
    : recovered && !rows.some((step) => step.callId)
      ? creates ? "Creando el documento" : "Recuperando edición en curso"
      : activeStep?.label || "Procesando documento"
  const safeOmitted = typeof omittedCount === "number" && Number.isFinite(omittedCount) && omittedCount > 0
    ? Math.floor(omittedCount)
    : 0
  const totalVisibleSteps = rows.length + safeOmitted

  return (
    <div data-activity-rail="1" className={cn("my-2 w-full max-w-2xl font-sans", className)}>
      {showLiveHeader ? (
        <button
          type="button"
          data-testid="activity-rail-live-header"
          className="mb-1 inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-left text-[13px] leading-5 text-muted-foreground hover:text-foreground/85"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          <svg
            className={cn("think-chevron h-3 w-3 shrink-0 transition-transform", !collapsed && "rotate-90")}
            viewBox="0 0 16 16"
            aria-hidden="true"
          >
            <path d="M6 3.5 11 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="truncate font-medium text-foreground/85">{liveHeadline}</span>
          <span className="text-[12px] text-muted-foreground">
            · {totalVisibleSteps} {totalVisibleSteps === 1 ? "paso" : "pasos"}
          </span>
          {liveElapsedMs !== null ? (
            <span data-testid="activity-rail-elapsed" className="text-[12px] tabular-nums text-muted-foreground">
              · {formatElapsedDuration(liveElapsedMs)}
            </span>
          ) : null}
          {estimateLabel ? (
            <span data-testid="activity-rail-estimate" className="text-[12px] tabular-nums text-muted-foreground/80">
              · {estimateLabel}
            </span>
          ) : null}
        </button>
      ) : !live ? (
        <button
          type="button"
          data-testid="activity-rail-summary-header"
          className="mb-1 inline-flex items-center gap-1.5 text-[13px] leading-5 text-muted-foreground hover:text-foreground/85"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          <svg
            className={cn("think-chevron h-3 w-3 shrink-0 transition-transform", !collapsed && "rotate-90")}
            viewBox="0 0 16 16"
            aria-hidden="true"
          >
            <path d="M6 3.5 11 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>{summary}</span>
          {totalVisibleSteps > 1 ? (
            <span className="text-[12px] text-muted-foreground/75">
              · {totalVisibleSteps} pasos
            </span>
          ) : null}
        </button>
      ) : null}
      {collapsed ? null : (
        <TraceRail>
          {safeOmitted > 0 ? (
            <div
              data-testid="activity-rail-omitted"
              className="pl-7 text-[11.5px] leading-4 text-muted-foreground/75"
            >
              {safeOmitted} {safeOmitted === 1 ? "paso previo omitido" : "pasos previos omitidos"} por límite de traza
            </div>
          ) : null}
          {rows.map((step, idx) => (
            <StepRow key={step.id} step={step} nextStep={rows[idx + 1] ?? null} live={live} onOpen={openPreview} />
          ))}
        </TraceRail>
      )}
      <Dialog open={Boolean(preview)} onOpenChange={(value) => { if (!value) setPreview(null) }}>
        <DialogContent className="max-h-[90vh] max-w-[min(1100px,96vw)] overflow-auto p-3">
          <DialogTitle className="pr-8 text-[13px] font-normal text-muted-foreground">{preview?.alt}</DialogTitle>
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element -- data: / blob: image of the user's own document
            <img src={preview.url} alt={preview.alt} className="block h-auto w-full rounded-md border border-border/70" />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default ActivityRail
