"use client"

import * as React from "react"
import { ArrowRight, ChevronLeft, ChevronRight, Pencil, X } from "lucide-react"
import { toast } from "sonner"
import { ProjectEditReview, useProjectReview } from "./project-edit-review"
import { cn } from "@/lib/utils"
import { apiClient } from "@/lib/api"
import { agentTaskService } from "@/lib/agent-task-service"
import {
  formatDecisionAnswers,
  recommendedOption,
  type ChatDecisionOption,
  type ChatDecisionQuestion,
  type ChatDecisionRequest,
} from "@/lib/chat-work-status"

export type ChatDecisionPanelProps = {
  request: ChatDecisionRequest
  onReply: (text: string) => void
  onResolved?: () => void
}

type AnswerMap = Record<string, ChatDecisionOption>

function pickDefault(question: ChatDecisionQuestion): ChatDecisionOption | null {
  return recommendedOption(question)
}

export function ChatDecisionPanel({ request, onReply, onResolved }: ChatDecisionPanelProps) {
  const questions = request.questions
  const project = useProjectReview(request.projectReview)
  const needsReview = !!request.projectReview
  const [index, setIndex] = React.useState(0)
  const [answers, setAnswers] = React.useState<AnswerMap>({})
  const [sending, setBusy] = React.useState(false)
  const busy = sending || project.vote === "sending" || project.vote === "unknown" || !!project.expired
  const [answered, setAnswered] = React.useState(false)
  const [customOpen, setCustomOpen] = React.useState(false)
  const [customText, setCustomText] = React.useState("")
  const question = questions[index]
  // Defaults and skip shortcuts belong to clarifications. A tool or task
  // consent is a separate explicit button activation and has no default.
  const clarification = request.kind === "clarification"
  const selected = (question && answers[question.id]) || (question && clarification ? pickDefault(question) : null)
  const submitted = React.useRef(false)
  const questionIds = JSON.stringify(questions.map(item => item.id))

  React.useEffect(() => {
    submitted.current = false
    setIndex(0)
    setAnswers({})
    setCustomOpen(false)
    setCustomText("")
    setAnswered(false)
    setBusy(false)
  }, [request.permissionId, request.runId, questionIds])

  React.useEffect(() => {
    if (project.vote !== "confirmed" || answered) return
    setAnswered(true)
    onResolved?.()
  }, [project.vote, answered, onResolved])

  if (answered || project.vote === "confirmed" || !question) return null

  const total = questions.length
  const finishWith = async (finalAnswers: AnswerMap) => {
    if (submitted.current || busy) return
    const first = questions[0] ? finalAnswers[questions[0].id] : null
    if (request.projectReview) {
      const decision = first?.id
      const { permissionId } = request.projectReview
      if (request.kind !== "permission" || request.permissionId !== permissionId ||
        (decision !== "deny" && (decision !== "allow" || !project.ready()))) return
      project.decide(async () => {
        const result = await apiClient.resolveAgentPermission(permissionId, decision, { singleDispatch: true })
        return result?.ok === true && result.decision === decision
      })
      return
    }
    submitted.current = true
    setBusy(true)
    try {
      if (request.kind === "permission") {
        const decision = first?.id
        if (!request.permissionId || (decision !== "allow" && decision !== "always_allow_in_chat" && decision !== "deny")) {
          throw new Error("No se pudo identificar este permiso.")
        }
        const result = await apiClient.resolveAgentPermission(request.permissionId, decision)
        if (!result?.ok) throw new Error("No se pudo registrar el permiso.")
      } else if (request.kind === "approval") {
        if (!request.runId || (first?.id !== "approve" && first?.id !== "reject")) {
          throw new Error("No se pudo identificar esta solicitud.")
        }
        const result = await agentTaskService.resolveApproval(request.runId, first.id)
        if (!result?.ok) throw new Error("No se pudo registrar la aprobación.")
      } else if (clarification) {
        const text = formatDecisionAnswers(questions, finalAnswers)
        if (text) onReply(text)
      }
      setAnswered(true)
      onResolved?.()
    } catch {
      submitted.current = false
      toast.error("No se pudo confirmar la decisión. Revisa el estado antes de reintentar.")
      setBusy(false)
    }
  }

  const recordAndAdvance = (option: ChatDecisionOption) => {
    if (busy || !question) return
    const nextAnswers = { ...answers, [question.id]: option }
    setAnswers(nextAnswers)
    setCustomOpen(false)
    setCustomText("")
    if (index < total - 1) {
      setIndex(index + 1)
      return
    }
    void finishWith(nextAnswers)
  }

  const skipCurrent = () => {
    if (!clarification) return
    const fallback = pickDefault(question)
    if (!fallback) return
    recordAndAdvance(fallback)
  }

  const skipRemaining = () => {
    if (!clarification) return
    const nextAnswers = { ...answers }
    for (let i = index; i < questions.length; i += 1) {
      const item = questions[i]
      if (!item || nextAnswers[item.id]) continue
      const fallback = pickDefault(item)
      if (fallback) nextAnswers[item.id] = fallback
    }
    void finishWith(nextAnswers)
  }

  const sendCustom = () => {
    const text = customText.trim()
    if (!text || !question) return
    recordAndAdvance({
      id: `custom-${question.id}`,
      label: text,
      replyText: text,
    })
  }

  const handlePanelKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!clarification || busy || !question || customOpen || event.repeat) return
    const target = event.target as HTMLElement | null
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return

    if (/^[1-9]$/.test(event.key)) {
      const idx = Number(event.key) - 1
      const opt = question.options[idx]
      if (opt) {
        event.preventDefault()
        recordAndAdvance(opt)
      }
      return
    }

    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && question.options.length > 1) {
      event.preventDefault()
      const currentIdx = Math.max(
        0,
        question.options.findIndex((opt) => opt.id === selected?.id),
      )
      const delta = event.key === "ArrowDown" ? 1 : -1
      const nextIdx = (currentIdx + delta + question.options.length) % question.options.length
      const nextOpt = question.options[nextIdx]
      if (nextOpt) {
        setAnswers((prev) => ({ ...prev, [question.id]: nextOpt }))
      }
    }
  }

  return (
    <section
      data-testid="chat-decision-panel"
      data-decision-kind={request.kind}
      aria-label="El agente necesita tu decisión"
      onKeyDown={handlePanelKeyDown}
      className="max-h-[min(52dvh,27rem)] overflow-y-auto overscroll-contain break-words rounded-2xl border border-border/80 bg-background px-3.5 py-3 shadow-[0_8px_24px_-20px_hsl(220_24%_14%_/_0.28)]"
    >
      <p className="sr-only" role="status" aria-live="polite">
        {`El agente necesita tu decisión${total > 1 ? ` (${index + 1} de ${total})` : ""}: ${question.text}`}
      </p>
      <header className="flex items-start gap-3">
        <h2 className="min-w-0 flex-1 text-[14.5px] font-medium leading-5 text-foreground">
          {question.text}
        </h2>
        <div className="flex shrink-0 items-center gap-0.5 pt-0.5 text-[12px] text-muted-foreground">
          {total > 1 ? (
            <>
              <button
                type="button"
                disabled={busy || index === 0}
                onClick={() => setIndex((value) => Math.max(0, value - 1))}
                aria-label="Pregunta anterior"
                className="inline-grid h-7 w-7 place-items-center rounded-md hover:bg-muted disabled:opacity-30"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="tabular-nums">{index + 1} de {total}</span>
              <button
                type="button"
                disabled={busy || index >= total - 1}
                onClick={() => setIndex((value) => Math.min(total - 1, value + 1))}
                aria-label="Pregunta siguiente"
                className="inline-grid h-7 w-7 place-items-center rounded-md hover:bg-muted disabled:opacity-30"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </>
          ) : null}
          {clarification && request.allowSkip ? (
            <button
              type="button"
              disabled={busy}
              onClick={skipRemaining}
              aria-label="Omitir y continuar"
              className="inline-grid h-7 w-7 place-items-center rounded-md hover:bg-muted"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </header>
      {request.projectReview ? <ProjectEditReview review={request.projectReview} state={project} /> : null}
      {request.kind === "permission" && request.memoryPreview ? (
        <blockquote data-testid="memory-preview" dir="auto" className="mt-2 whitespace-pre-wrap rounded-lg bg-muted/60 px-3 py-2 text-sm leading-5 [overflow-wrap:anywhere]">
          {request.memoryPreview}
        </blockquote>
      ) : null}
      {request.kind === "permission" && request.browserPreview ? (
        <blockquote data-testid="browser-input-preview" dir="auto"
          className="mt-2 max-h-32 select-text overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/60 px-3 py-2 text-sm leading-5 [overflow-wrap:anywhere]">
          {request.browserPreview}
        </blockquote>
      ) : null}
      {request.kind === "permission" && request.permissionTarget ? (
        <p data-testid="decision-target" className="mt-1 break-all text-[12.5px] text-muted-foreground">
          Destino <bdi dir="auto" className="font-mono text-foreground">{request.permissionTarget}</bdi>
        </p>
      ) : null}

      <div className="mt-2.5 rounded-xl border border-border/80 bg-muted/15 p-1">
        {question.options.map((option, optionIndex) => {
          const isSelected = selected?.id === option.id
          const recommended = clarification && Boolean(option.recommended)
          return (
            <button
              key={option.id}
              type="button"
              disabled={busy || (needsReview && option.id !== "deny" && (!project.ready() || option.id !== "allow"))}
              aria-pressed={isSelected}
              aria-keyshortcuts={clarification && optionIndex < 9 ? String(optionIndex + 1) : undefined}
              onClick={() => recordAndAdvance(option)}
              className={cn(
                "flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                optionIndex > 0 ? "mt-0.5" : "",
                isSelected
                  ? "bg-background shadow-[inset_0_0_0_1.5px_hsl(var(--foreground))]"
                  : "hover:bg-background/70",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-medium",
                  isSelected ? "bg-foreground/10 text-foreground" : "bg-muted text-muted-foreground",
                )}
              >
                {optionIndex + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium leading-5 text-foreground">
                  {option.label}
                  {recommended ? (
                    <span className="font-medium text-foreground/80"> (Recomendado)</span>
                  ) : null}
                </span>
                {option.description ? (
                  <span className="mt-0.5 block text-[12.5px] leading-5 text-muted-foreground">
                    {option.description}
                  </span>
                ) : null}
              </span>
              {isSelected ? (
                <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : null}
            </button>
          )
        })}
      </div>

      {customOpen ? (
        <div className="mt-2.5 flex items-center gap-1.5">
          <input
            value={customText}
            autoFocus
            onChange={(event) => setCustomText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault()
                sendCustom()
              } else if (event.key === "Escape") {
                event.preventDefault()
                setCustomOpen(false)
              }
            }}
            placeholder="Escribe tu respuesta…"
            disabled={busy}
            className="h-9 min-w-0 flex-1 rounded-full border border-border/70 bg-background px-3 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          />
          <button
            type="button"
            disabled={busy || !customText.trim()}
            onClick={sendCustom}
            className="inline-flex h-9 items-center rounded-full bg-foreground px-3 text-[12px] font-medium text-background disabled:opacity-40"
          >
            Enviar
          </button>
        </div>
      ) : (
        <div className="mt-2 flex items-center justify-between gap-2">
          {clarification && request.allowCustomReply ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => setCustomOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-1.5 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Pencil className="h-3.5 w-3.5" />
              Algo más
            </button>
          ) : <span />}
          {clarification && request.allowSkip ? (
            <button
              type="button"
              disabled={busy}
              onClick={skipCurrent}
              className="inline-flex h-8 items-center rounded-md px-2 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Omitir
            </button>
          ) : null}
        </div>
      )}
    </section>
  )
}
