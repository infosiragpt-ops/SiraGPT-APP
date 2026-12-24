"use client"

import { useId, useState } from "react"
import { useFormatter, useTranslations } from "next-intl"
import { ChartNoAxesColumn, ChevronDown, Download } from "lucide-react"
import { activityCsv, longestActions, type ActivityRow } from "@/lib/chat/agent-report"
import { downloadFile } from "@/lib/utils"

export function AgentDurations({ rows }: { rows: readonly ActivityRow[] }) {
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  const id = useId()
  const t = useTranslations("agentReport")
  const label = useTranslations("agent")
  const format = useFormatter()
  if (!rows.length) return null
  const { longest, recorded } = longestActions(rows)
  const peak = Math.max(1, longest[0]?.durationMs || 0)

  function download() {
    setFailed(false)
    try {
      const csv = activityCsv(rows, {
        header: [t("order"), t("action"), t("result"), t("duration")],
        kind: kind => label(`task_${kind}`),
        status: outcome => t(outcome),
      })
      downloadFile(csv, "sira-activity.csv", "text/csv;charset=utf-8")
    } catch {
      setFailed(true)
    }
  }

  return (
    <div className="my-2 min-w-0 font-sans text-[12.5px] text-muted-foreground">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
        {recorded > 0 && <button type="button" aria-expanded={expanded} aria-controls={id}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-1.5 text-left font-medium hover:bg-muted hover:text-foreground"
          onClick={() => setExpanded(value => !value)}>
          <ChartNoAxesColumn className="size-4 shrink-0" aria-hidden />
          {t("times")}
          <ChevronDown className={"size-3.5 shrink-0" + (expanded ? " rotate-180" : "")} aria-hidden />
        </button>}
        <button type="button" onClick={download} aria-describedby={id + "-note"}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-1.5 text-left hover:bg-muted hover:text-foreground">
          <Download className="size-3.5 shrink-0" aria-hidden />
          {t("export")}
        </button>
        <span className="sr-only" id={id + "-note"}>{t("exportHelp")}</span>
      </div>
      {failed && <p role="alert">{t("failed")}</p>}
      {recorded > 0 && <section id={id} hidden={!expanded} aria-label={t("times")} className="my-1 rounded-xl border border-border/70 px-3 py-3">
        {expanded && <>
          <p className="mb-3 font-medium text-foreground">{t("measured", { count: recorded, total: rows.length })}</p>
          <ol className="space-y-2.5">
            {longest.map(row => <li key={row.number}>
              <div className="flex min-w-0 items-baseline justify-between gap-2 tabular-nums">
                <span className="min-w-0 break-words">
                  <span className="mr-1.5 text-muted-foreground">#{row.number}</span>
                  <span className="text-foreground">{label(`task_${row.kind}`)}</span>
                  <span className="sr-only"> · {t(row.status)}</span>
                </span>
                <span className="shrink-0">{format.number(row.durationMs)} ms</span>
              </div>
              <div aria-hidden className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary/80"
                  style={{ width: `${100 * (row.durationMs / peak)}%` }} />
              </div>
            </li>)}
          </ol>
          <p className="mt-3 leading-snug">{t("timesInfo")}</p>
        </>}
      </section>}
    </div>
  )
}
