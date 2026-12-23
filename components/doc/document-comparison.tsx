"use client"

import * as React from "react"
import { ArrowRight, CheckCheck, FileDiff, Info, Loader2, Minus, Plus, RefreshCw, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { DocumentProblem } from "@/lib/documents/model"
import type { ComparisonSource } from "@/lib/documents/comparison-source"
import { CopyMismatch, markDifference, readComparison, type Comparison, type Difference, type Fragment } from "@/lib/documents/comparison"
import { cn } from "@/lib/utils"

type Filter = "all" | Difference["kind"]
type Reading = { result: Comparison } | { error: "mismatch" | "limit" | "missing" } | null

function Passage({ fragments, added }: { fragments: Fragment[]; added: boolean }) {
  const t = useTranslations("comparison")
  return (
    <div className="min-w-0 flex-1 space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">{t(added ? "after" : "before")}</p>
      <p className="max-h-56 overflow-auto whitespace-pre-wrap break-words text-[14px] leading-relaxed text-foreground [overflow-wrap:anywhere]" dir="auto">
        {!fragments.length && <span className="italic text-muted-foreground">{t("blank")}</span>}
        {fragments.map(({ changed, text }, index) => !changed ? text : added
          ? <ins key={index} className="rounded-sm bg-[#d7f6e5] text-[#06442c] decoration-[#13825c] underline-offset-2 dark:bg-[#144737] dark:text-[#dcffed]">{text}</ins>
          : <del key={index} className="rounded-sm bg-rose-100 text-rose-950 decoration-rose-400 dark:bg-rose-900/60 dark:text-rose-100">{text}</del>
        )}
      </p>
    </div>
  )
}

const Row = React.memo(function Row({ change }: { change: Difference }) {
  const t = useTranslations("comparison")
  const { before, after, kind } = change
  const fragments = React.useMemo(() => markDifference(change), [change])
  const Badge = kind === "added" ? Plus : kind === "removed" ? Minus : RefreshCw
  return (
    <li className="space-y-3 rounded-2xl border border-border/80 bg-background p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
        <span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-1",
          kind === "added" ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
            : kind === "removed" ? "bg-rose-500/10 text-rose-800 dark:text-rose-200"
              : "bg-blue-500/10 text-blue-800 dark:text-blue-200")}>
          <Badge size={13} aria-hidden />{t(kind === "added" ? "oneAdded" : kind === "removed" ? "oneRemoved" : "oneUpdated")}
        </span>
        {before && <span className="break-all">{t(before.kind)} {before.location}</span>}
        {after && (before?.kind !== after.kind || before.location !== after.location) && <>
          {before && <ArrowRight size={13} aria-hidden className="text-muted-foreground" />}
          <span className="break-all">{t(after.kind)} {after.location}</span>
        </>}
      </div>
      <div className={cn("grid min-w-0 grid-cols-1 gap-4", before && after && "sm:grid-cols-2 sm:gap-6")}>
        {before && <Passage fragments={fragments.before} added={false} />}
        {after && <Passage fragments={fragments.after} added />}
      </div>
    </li>
  )
})

export function ComparisonResults({ result }: { result: Comparison }) {
  const t = useTranslations("comparison")
  const [filter, setFilter] = React.useState<Filter>("all")
  const [count, setCount] = React.useState(25)
  const list = React.useRef<HTMLDivElement>(null)
  const { differences } = result
  const sizes = React.useMemo(() => {
    const sizes = { all: differences.length, updated: 0, added: 0, removed: 0 }
    for (const difference of differences) sizes[difference.kind]++
    return sizes
  }, [differences])
  const visible = React.useMemo(() => filter === "all" ? differences :
    differences.filter(row => row.kind === filter), [differences, filter])
  return (
    <>
      {!!differences.length && <div className="flex flex-wrap items-center gap-1 px-4 pb-3 sm:px-6" role="group" aria-label={t("filter")}>
        {(["all", "updated", "added", "removed"] as const).map(key => sizes[key] > 0 && (
          <button type="button" key={key} aria-pressed={filter === key} onClick={() => {
            setFilter(key)
            setCount(25)
            list.current?.scrollTo?.({ top: 0 })
          }}
            className={cn("inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium tabular-nums transition-colors",
              filter === key ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
            {t(key)} <span>{sizes[key]}</span>
          </button>
        ))}
      </div>}
      <div className="min-h-0 overflow-y-auto overscroll-contain border-t border-border/70 bg-muted/35 p-4 sm:px-6 sm:py-5"
        ref={list} data-testid="comparison-results" tabIndex={0}>
        {!!result.omitted && !result.sameBytes && <p className="mb-3 flex items-start gap-2 text-[13px] leading-5 text-muted-foreground">
          <Info size={15} aria-hidden className="mt-0.5 shrink-0" />{t("partial")}
        </p>}
        {result.approximate && <p className="mb-3 text-sm text-amber-800 dark:text-amber-200">{t("approx")}</p>}
        {!differences.length ? <p role="status" className="py-7 text-center text-sm text-muted-foreground">
          <CheckCheck aria-hidden size={24} className="mx-auto mb-2" />{t(result.sameBytes ? "unchanged" : "empty")}
        </p> : <ol className="m-0 list-none space-y-3 p-0">
          {visible.slice(0, count).map((change, i) => <Row key={filter + i} change={change} />)}
        </ol>}
        {visible.length > count && <button type="button" onClick={() => setCount(n => n + 25)}
          className="mx-auto mt-4 block rounded-full border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-muted">{t("more")}</button>}
      </div>
    </>
  )
}

/** Mounted with an immutable key derived from the two ids, names and hashes.
 * Only a deliberate click can request originals. Clear all content on close. */
export function DocumentComparison({ source }: { source: ComparisonSource }) {
  const t = useTranslations("comparison")
  const [pair] = React.useState(source)
  const [open, setOpen] = React.useState(false)
  const [reading, setReading] = React.useState<Reading>(null)
  const [attempt, setAttempt] = React.useState(0)
  const toggle = React.useCallback((value: boolean) => {
    setReading(null)
    setOpen(value)
  }, [])
  React.useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const session = authSessionSignal()
    const dismiss = () => {
      controller.abort()
      toggle(false)
    }
    const deadline = window.setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort()
        setReading({ error: "missing" })
      }
    }, 45_000)
    session.addEventListener("abort", dismiss, { once: true })
    queueMicrotask(async () => {
      if (controller.signal.aborted) return
      try {
        const result = await readComparison(pair, controller.signal)
        if (!controller.signal.aborted) setReading({ result })
      } catch (error) {
        if (!controller.signal.aborted) setReading({ error: error instanceof CopyMismatch ||
          (error instanceof DocumentProblem && error.code === "versionInvalid") ? "mismatch"
          : error instanceof DocumentProblem && (error.code === "limit" || error.code === "artifactLimit") ? "limit" : "missing" })
      } finally {
        window.clearTimeout(deadline)
      }
    })
    return () => {
      window.clearTimeout(deadline)
      session.removeEventListener("abort", dismiss)
      controller.abort()
    }
  }, [open, pair, attempt, toggle])
  return (
    <Dialog open={open} onOpenChange={toggle}>
      <DialogTrigger asChild>
        <button type="button" className="flex min-h-10 w-full items-center justify-center gap-2 border-t border-border/70 px-3 py-2 text-[13px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-inset">
          <FileDiff size={16} aria-hidden className="text-muted-foreground" />{t("action")}
        </button>
      </DialogTrigger>
      <DialogContent showCloseButton={false} style={{ maxHeight: "min(90dvh, 850px)" }}
        className="flex w-[calc(100vw-1.5rem)] max-w-4xl flex-col gap-0 overflow-hidden rounded-2xl bg-background p-0 sm:rounded-3xl">
        <header className="shrink-0 px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="flex items-center gap-2 text-base font-semibold tracking-tight sm:text-lg">
              <FileDiff size={20} aria-hidden />{t("title")}
            </DialogTitle>
            <DialogClose aria-label={t("close")} className="-mr-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
              <X size={18} aria-hidden />
            </DialogClose>
          </div>
          <div className="mt-2 flex items-center gap-2 text-[13px] font-medium">
            <span className="max-w-[46%] truncate" title={pair.parent ? t("parent") : pair.before.name}>
              {pair.parent ? t("parent") : pair.before.name}
            </span>
            <ArrowRight size={14} aria-hidden className="shrink-0 text-muted-foreground" />
            <span className="truncate" title={pair.after.name}>{pair.after.name}</span>
          </div>
          <DialogDescription className="mt-1 text-xs leading-relaxed text-muted-foreground">{t("privacy")}</DialogDescription>
        </header>
        {!reading ? <p role="status" className="flex items-center justify-center gap-2 border-t border-border py-12 text-sm text-muted-foreground">
          <Loader2 aria-hidden size={16} className="animate-spin motion-reduce:animate-none" />{t("read")}
        </p> : "error" in reading ? <div className="overflow-auto border-t border-border px-5 py-8 text-center text-sm">
          <p role="alert">{t(reading.error)}</p>
          <button type="button" className="mt-4 inline-flex min-h-9 items-center gap-2 rounded-full border border-border px-4 font-medium hover:bg-muted"
            onClick={() => { setReading(null); setAttempt(n => n + 1) }}><RefreshCw aria-hidden size={14} />{t("retry")}</button>
        </div> : <ComparisonResults result={reading.result} />}
      </DialogContent>
    </Dialog>
  )
}
