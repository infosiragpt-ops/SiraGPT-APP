"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ListFilter } from "lucide-react"
import { ClaudeThinkingTimeline, type ClaudeTimelineStep } from "@/components/claude-thinking-timeline"
import { PensandoBars } from "@/components/pensando-bars"
import type { AgentRunClient, AgentStepClient } from "@/lib/chat-context-integrated"
import { apiClient } from "@/lib/api"
import { activityRows } from "@/lib/chat/agent-report"
import { AgentDurations } from "./agent-durations"
import { actionScope, KINDS, OUTCOMES, verifyActivity, type ActionKind, type Outcome, type SavedAction } from "@/lib/chat/agent-activity"

type Props = {
  run?: AgentRunClient | null
  steps: readonly AgentStepClient[]
  rows: ClaudeTimelineStep[]
  messageId?: string
  chatId?: string
}

// Rendered only for an expanded, settled run, keyed by the original message.
// A history request is a read. It can never resume a tool or submit a turn.
export function AgentActivity({ run, rows, steps, messageId, chatId }: Props) {
  const t = useTranslations("agent")
  const [type, setType] = useState<ActionKind | "all">("all")
  const [filter, setFilter] = useState<Outcome | "all">("all")
  const [extra, setExtra] = useState<SavedAction[] | "pending" | "failed" | null>(null)
  const active = useRef<AbortController | null>(null)
  const section = useRef<HTMLDivElement>(null)
  const expand = useRef<HTMLButtonElement>(null)
  const scope = actionScope(run, messageId, chatId)
  const partial = Boolean(run?.history) && !Array.isArray(extra)
  useEffect(() => () => active.current?.abort(), [])

  async function load() {
    if (!scope || !run || active.current) return
    const request = new AbortController()
    active.current = request
    setExtra("pending")
    try {
      const data = await apiClient.getAgentActivity(scope, request.signal)
      if (request.signal.aborted) return
      const verified = verifyActivity(data, scope, run, steps)
      if (!verified) {
        setExtra("failed")
        return
      }
      if (document.activeElement === expand.current) section.current?.focus({ preventScroll: true })
      setFilter("all")
      setType("all")
      setExtra(verified)
    } catch {
      if (!request.signal.aborted) setExtra("failed")
    } finally {
      if (active.current === request) active.current = null
    }
  }

  const report = activityRows(steps, Array.isArray(extra) ? extra : [])
  const byId = new Map(steps.map((step, i) => [step.id, report[i]]))
  const all = [...rows]
  if (Array.isArray(extra)) {
    for (const [i, step] of extra.entries()) {
      const id = "hist_" + step.stepIndex
      byId.set(id, report[steps.length + i])
      const note = step.status === "denied" ? t("permissionDeniedChip") :
        step.status === "interrupted" ? t("stepInterrupted") : undefined
      all.push({
        id, note,
        label: t(`task_${step.kind}`),
        status: step.status === "completed" ? "done" : "error",
        durationMs: step.durationMs,
      })
    }
  }
  const types = new Map<ActionKind, number>()
  for (const { kind } of byId.values()) types.set(kind, (types.get(kind) ?? 0) + 1)
  const canFilter = byId.size >= 4 && types.size > 1
  const current = canFilter && type !== "all" && types.has(type) ? type : "all"
  const counts = { all: 0, completed: 0, denied: 0, interrupted: 0, error: 0 }
  for (const { status, kind } of byId.values()) {
    if (current !== "all" && current !== kind) continue
    counts.all++
    counts[status]++
  }
  const choices = OUTCOMES.filter(status => counts[status] > 0)
  const selected = counts[filter] ? filter : "all"
  const matches = (step: (typeof report)[number]) =>
    (current === "all" || current === step.kind) && (selected === "all" || selected === step.status)
  const shown = current === "all" && selected === "all" ? all : all.filter(row => {
    const step = byId.get(row.id)
    return step && matches(step)
  })
  // A collapsed or inconsistent trace must not look like a complete report.
  const complete = !partial && report.length === byId.size &&
    (run?.toolCalls == null || run.toolCalls === report.length)
  return (
    <div data-testid="agent-activity" ref={section} tabIndex={-1} aria-label={t("traceAria")}
      className="min-w-0 rounded-lg outline-offset-2">
      {partial && (
        <div className="my-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-muted/55 px-3 py-2 font-sans text-[13px] leading-5">
          {extra === "failed" ? (
            <p role="alert">{t("unavailableActivity")}</p>
          ) : (
            <p className="inline-flex items-center gap-2" role="status">
              {extra === "pending" && <PensandoBars size={16} />}
              {t(extra === "pending" ? "loadingActivity" : "partialActivity")}
            </p>
          )}
          {scope && <button type="button" aria-disabled={extra === "pending"} ref={expand} onClick={load}
            className="min-h-8 text-left font-medium text-foreground underline decoration-muted-foreground/60 underline-offset-4 hover:decoration-current">
            {t("loadActivity")}
          </button>}
        </div>
      )}
      {Array.isArray(extra) && <span className="sr-only" role="status">{t("activityReady")}</span>}
      {canFilter && <div className="my-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 font-sans text-[13px]">
        <label className="relative inline-flex max-w-full items-center">
          <ListFilter className="pointer-events-none absolute left-3 size-4 text-muted-foreground" aria-hidden />
          <span className="sr-only">{t("actionType")}</span>
          <select className="max-w-full cursor-pointer rounded-xl border border-border bg-background py-2 pl-9 pr-2 font-medium text-foreground focus-visible:outline-primary"
            value={current} onChange={event => {
              const next = KINDS.find(k => k === event.target.value)
              setType(next || "all")
              setFilter("all")
            }}>
            <option value="all">{t("type_all")} ({byId.size})</option>
            {KINDS.map(key => types.has(key) && <option key={key} value={key}>
              {t(`type_${key}`)} ({types.get(key)})
            </option>)}
          </select>
        </label>
        <span className="text-muted-foreground tabular-nums" role="status" aria-live="polite">
          {t("filteredCount", { count: counts[selected] })}
        </span>
      </div>}
      {choices.length > 1 && (
        <div className="my-1.5 flex flex-wrap items-center gap-1" role="group" aria-label={t("outcomeGroup")}>
          {(["all", ...choices] as const).map(key => (
            <button type="button" key={key} aria-pressed={selected === key} data-outcome={key}
              onClick={() => setFilter(key)}
              className={"inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 py-1 font-sans text-[12.5px] " +
                (selected === key ? "bg-muted font-medium text-foreground ring-1 ring-inset ring-border" : "text-muted-foreground hover:bg-muted/50")}>
              {t(`outcome_${key}`)}
              <span className="font-medium tabular-nums">{counts[key]}</span>
            </button>
          ))}
        </div>
      )}
      {complete && <AgentDurations rows={report.filter(matches)} />}
      <ClaudeThinkingTimeline steps={shown} />
    </div>
  )
}
