"use client"

import { useId, useState } from "react"
import { ChevronRight } from "lucide-react"
import { useTranslations } from "next-intl"
import type { TaskAction } from "@/lib/agent-task-activity"
import { TraceRail, TraceRailRow } from "@/components/trace-rail"

export function TaskActivityHistory({ rows }: { rows: TaskAction[] }) {
  const t = useTranslations("taskHistory")
  const id = useId()
  const [open, setOpen] = useState(false)
  const count = rows.reduce((total, row) => total + row.count, 0)
  if (!count) return null
  return (
    <div className="my-2 max-w-2xl font-sans" data-testid="task-activity" data-copy-exclude="">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-1 py-1 text-left text-[13px] font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2">
        {t("toggle", { count })}
        <ChevronRight aria-hidden className={open ? "size-3.5 rotate-90" : "size-3.5"} />
      </button>
      <div id={id} hidden={!open}>
        {open && <TraceRail>
          {rows.map(({ label, failed, count }, index) => (
            <TraceRailRow key={index} label={t(label)} count={count}
              status={failed ? "failed" : "done"} detail={failed ? t("incomplete") : undefined} />
          ))}
        </TraceRail>}
      </div>
    </div>
  )
}
