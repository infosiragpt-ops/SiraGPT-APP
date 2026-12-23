"use client"

import dynamic from "next/dynamic"
import { useEffect, useState } from "react"
import { FileCode2, GitCompareArrows, Loader2, RotateCw, Terminal } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { useIsMobile } from "@/hooks/use-mobile"
import { languageFromPath } from "@/lib/agentes-coding/file-tree"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { readProjectReview } from "@/lib/codex/project-review-client"
import type { ProjectAction, ProjectComparison, ProjectEdit, ProjectReview, VerifiedReview } from "@/lib/codex/project-review"
import { cn } from "@/lib/utils"

const CodingMonacoDiff = dynamic(() => import("@/components/agentes/coding-monaco-diff"), {
  ssr: false, loading: () => <p className="p-4 text-sm text-muted-foreground">Preparando comparación…</p>,
})

type ReviewState = { key: string; contents?: VerifiedReview; session: AbortSignal; vote?: "sending" | "confirmed" | "unknown" }
type Vote = { session: AbortSignal; key: string; receipt: Promise<boolean> }
// Only a live POST is shared between views of the same permission. The
// key is the validated descriptor, never code from the private review.
const votes = new Map<string, Vote>()

export function useProjectReview(review: ProjectReview | undefined) {
  const [result, setResult] = useState<ReviewState>()
  const [attempt, setAttempt] = useState(0)
  const [submitted, setSubmitted] = useState<Vote>()
  // Equivalent SSE updates must not restart the review or reset focus.
  const key = review && JSON.stringify(review)
  useEffect(() => {
    setResult(undefined)
    if (!key) return
    const session = authSessionSignal()
    const controller = new AbortController()
    let active = true
    const fail = () => {
      controller.abort()
      if (active) setResult({ key, session })
    }
    const flight = submitted?.key === key ? submitted : votes.get(key)
    let timer: ReturnType<typeof setTimeout> | undefined
    session.addEventListener("abort", fail, { once: true })
    if (session.aborted) fail()
    else if (flight?.session === session) {
      setResult({ key, session, vote: "sending" })
      void flight.receipt.then(ok => {
        if (active && !session.aborted) setResult({ key, session, vote: ok ? "confirmed" : "unknown" })
      })
    } else {
      timer = setTimeout(fail, 20000)
      void readProjectReview(JSON.parse(key), controller.signal).then(contents => {
        if (active && !session.aborted && !controller.signal.aborted) setResult({ key, contents, session })
      }, fail).finally(() => clearTimeout(timer))
    }
    return () => {
      active = false
      clearTimeout(timer)
      session.removeEventListener("abort", fail)
      controller.abort()
    }
  }, [key, attempt, submitted])
  const current = key && result?.key === key ? result : undefined
  return {
    contents: current?.session.aborted ? undefined : current?.contents,
    waiting: !current,
    vote: current?.session.aborted ? undefined : current?.vote,
    expired: current?.session.aborted,
    ready: () => !!current?.contents && !current.session.aborted,
    retry: () => { setResult(undefined); setSubmitted(undefined); setAttempt(n => n + 1) },
    decide: (send: () => Promise<boolean>) => {
      if (!key || current?.session.aborted) return
      const session = authSessionSignal()
      const previous = votes.get(key)
      if (previous?.session === session) return setSubmitted(previous)
      const vote = { key, session, receipt: send().catch(() => false) }
      votes.set(key, vote)
      setSubmitted(vote)
      void vote.receipt.finally(() => { if (votes.get(key) === vote) votes.delete(key) })
    },
  }
}

function visible(value: string) {
  return value.replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"))
}

function actionText({ action }: ProjectAction, details: string) {
  const data = JSON.parse(details)
  if (action === "project_exec") {
    const argv = data.cmd.map((arg: string) => /^[a-zA-Z0-9_./=@:-]+$/.test(arg) ? arg : JSON.stringify(arg))
    const { cmd: _, ...options } = data
    return argv.join(" ") + (Object.keys(options).length ? "\n" + JSON.stringify(options, null, 2) : "")
  }
  if (!Object.keys(data).length) return action === "project_preview_stop"
    ? "Detener el servidor de vista previa" : "Iniciar el servidor de vista previa"
  return JSON.stringify(data, null, 2)
}

function ActionDetails({ action, details }: { action: ProjectAction; details: string }) {
  return (
    <div className="mt-2 min-w-0 rounded-xl border border-border bg-muted/35 px-3 py-2 text-xs">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Terminal size={15} aria-hidden /> Proyecto <bdi className="font-mono [overflow-wrap:anywhere]">{action.projectId}</bdi>
      </div>
      <pre dir="ltr" tabIndex={0} className="mt-1.5 max-h-40 select-text overflow-auto whitespace-pre-wrap font-mono text-[13px] leading-5 [overflow-wrap:anywhere]">
        {visible(actionText(action, details))}
      </pre>
      <p className="mt-1 text-muted-foreground">
        {action.action === "project_open_pull_request" ? "La rama y los cambios actuales se enviarán al repositorio conectado."
          : action.action === "project_preview_stop" ? "Se cerrará la vista previa activa."
          : "Puede ejecutar código y modificar archivos del proyecto."}
      </p>
    </div>
  )
}

function excerpt({ before, after }: ProjectComparison) {
  if (before === after) return null
  let i = 0
  while (before[i] === after[i]) i++
  const line = 1 + (before.slice(0, i).match(/\n/g)?.length || 0)
  const start = i === 0 ? 0 : Math.max(i - 44, before.lastIndexOf("\n", i - 1) + 1)
  const clip = (text: string) => {
    if (i >= text.length) return "Fin del archivo"
    const end = text.indexOf("\n", i)
    const body = text.slice(start, Math.min(end === -1 ? text.length : end, i + 100))
    return (start && text[start - 1] !== "\n" ? "…" : "") + (visible(body.replace(/\r/g, "␍")) || "↵") +
      (end > i + 100 || (end === -1 && text.length > i + 100) ? "…" : "")
  }
  return { line, removed: clip(before), added: clip(after) }
}

function Version({ content }: { content: string }) {
  return (
    <pre dir="ltr" tabIndex={0}
      className="h-full select-text overflow-auto overscroll-contain whitespace-pre-wrap p-4 font-mono text-[13px] leading-5 [overflow-wrap:anywhere]">
      {content ? visible(content.replace(/\r/g, "␍")) : <span className="italic text-muted-foreground">Archivo vacío</span>}
    </pre>
  )
}

function FileDetails({ edit, comparison }: { edit: ProjectEdit; comparison: ProjectComparison }) {
  const mobile = useIsMobile()
  const [tab, setTab] = useState<"diff" | "before" | "after">("diff")
  const first = excerpt(comparison)
  const creating = edit.revision === null
  return (
    <div className="mt-2 min-w-0 rounded-xl border border-border text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <FileCode2 size={15} className="shrink-0" aria-hidden />
          <bdi dir="ltr" className="whitespace-pre-wrap font-mono [overflow-wrap:anywhere]">{edit.path}</bdi>
        </div>
        <Dialog>
          <DialogTrigger asChild>
            <button type="button" className="flex min-h-8 items-center gap-1.5 rounded-md bg-muted px-2 font-medium hover:bg-muted/70">
              <GitCompareArrows size={14} aria-hidden /> Ver cambios
            </button>
          </DialogTrigger>
          <DialogContent className="flex h-[88dvh] w-[96vw] max-w-6xl flex-col gap-0 overflow-hidden rounded-2xl p-0"
            data-testid="project-diff">
            <div className="min-w-0 px-4 pb-3 pr-12 pt-4">
              <DialogTitle className="text-base [overflow-wrap:anywhere]"><bdi dir="ltr">{edit.path}</bdi></DialogTitle>
              <DialogDescription className="mt-1 text-xs [overflow-wrap:anywhere]">
                Proyecto {edit.projectId} · {creating ? "Archivo nuevo" : "Cambio propuesto"} · {edit.bytes} bytes
              </DialogDescription>
            </div>
            <div className="flex gap-1 px-3 pb-2">
              {(["diff", "before", "after"] as const).map(item => (
                <button key={item} type="button" aria-pressed={tab === item} onClick={() => setTab(item)}
                  className={cn("rounded-lg px-3 py-2 text-xs font-medium", tab === item ? "bg-muted" : "text-muted-foreground hover:bg-muted/50")}>
                  {{ diff: "Cambios", before: "Original", after: "Propuesta" }[item]}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-hidden border-t">
              {tab === "diff" ? (
                <CodingMonacoDiff original={comparison.before} modified={comparison.after}
                  language={languageFromPath(edit.path)} sideBySide={!mobile} />
              ) : <Version content={comparison[tab]} />}
            </div>
          </DialogContent>
        </Dialog>
      </div>
      <p className="px-3 pb-1.5 text-muted-foreground">
        {creating ? "Archivo nuevo" : first ? "Primer cambio en la línea " + first.line : "Sin diferencias"} · {edit.bytes} bytes
      </p>
      {first ? (
        <div className="overflow-hidden rounded-b-xl border-t" dir="ltr">
          {!creating && <pre className="select-text overflow-x-auto whitespace-pre bg-red-500/10 px-3 py-1 font-mono text-red-800 dark:text-red-200">− {first.removed}</pre>}
          <pre className="select-text overflow-x-auto whitespace-pre bg-emerald-500/10 px-3 py-1 font-mono text-emerald-900 dark:text-emerald-200">+ {first.added}</pre>
        </div>
      ) : null}
    </div>
  )
}

export function ProjectEditReview({ review, state }: { review: ProjectReview; state: ReturnType<typeof useProjectReview> }) {
  const { contents } = state
  if (state.expired) return <p role="alert">Cambió la sesión. Vuelve a abrir la conversación para revisar la propuesta.</p>
  if (state.vote === "sending") return <p role="status">Confirmando tu decisión…</p>
  if (state.waiting) return (
    <p role="status" className="mt-2 flex items-center gap-2 py-2 text-sm text-muted-foreground">
      <Loader2 aria-hidden size={15} className="animate-spin" /> Verificando la propuesta…
    </p>
  )
  if (contents && "path" in review && "before" in contents) return <FileDetails edit={review} comparison={contents} />
  if (contents && "action" in review && "details" in contents) return <ActionDetails action={review} details={contents.details} />
  return (
    <div role="alert" className="mt-2 rounded-lg bg-muted/60 p-3 text-sm">
      {state.vote === "unknown"
        ? "No se pudo confirmar tu decisión. Vuelve a verificar si la propuesta sigue pendiente."
        : "No se pudo verificar la propuesta. Puede haber cambiado o caducado."}
      <button type="button" onClick={state.retry} className="mt-1 flex items-center gap-1.5 py-1 text-xs font-medium underline">
        <RotateCw aria-hidden size={13} /> Volver a verificar
      </button>
    </div>
  )
}
