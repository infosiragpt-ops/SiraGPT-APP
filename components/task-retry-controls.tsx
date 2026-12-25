"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { RefreshCcw } from "lucide-react"
import { composerRevision, readComposerPermission, sameComposerRevision, supportsBackgroundTask } from "@/lib/chat/composer-session"
import { agentTaskService, type AgentRetryOption } from "@/lib/agent-task-service"

export type FollowTask = { taskId: string; jobId?: string; after: number; messageId: string }
type Lease = { release(): void; follow(jobId?: string, after?: number): boolean }
export type TaskRetryHost = {
  chatId: string
  ownerId: string
  reserve(taskId: string, messageId: string): Lease | null
  /** A picture, a voice, a chart… has nothing to resume: its question is asked again. */
  askAgain?(messageId: string): (() => void) | null
}
export const TaskRetryContext = React.createContext<TaskRetryHost | null>(null)

type Decision = { state: "offer"; option: AgentRetryOption } |
  { state: "checking" | "sending" | "unknown" | "blocked" | "unavailable" | "busy" | "waiting" | "permissions" | "idle" }
type Receipt = Awaited<ReturnType<typeof agentTaskService.getTaskEvents>>

/** A fence is display data. Only a fresh server receipt can authorize a new attempt. */
function inspect(receipt: Receipt, chatId: string, taskId: string, submitted?: string) {
  if (!receipt.ok || receipt.taskId !== taskId || receipt.chatId !== chatId ||
    (receipt.streamState?.meta?.taskId && receipt.streamState.meta.taskId !== taskId)) {
    return { state: "unavailable" } as const
  }
  if (["completed", "queued", "running"].includes(receipt.status || "")) {
    return { state: "follow", jobId: receipt.jobId || undefined } as const
  }
  const option = receipt.retry
  if (option?.reason === "retry_outcome_unknown" || option?.reason === "retry_in_progress") {
    return { state: "unknown" } as const
  }
  if (option?.reason === "retry_unavailable") return { state: "unavailable" } as const
  if (!["failed", "cancelled", "error"].includes(receipt.status || "") ||
      option?.allowed !== true || (option.mode !== "resume" && option.mode !== "restart") ||
      typeof option.attemptId !== "string" || !option.attemptId.trim() || option.attemptId.length > 256) {
    return { state: "blocked" } as const
  }
  if (option.attemptId === submitted) return { state: "unknown" } as const
  return { state: "offer", option: { mode: option.mode, attemptId: option.attemptId } } as const
}

const button = "inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-border/70 px-3 font-sans font-medium transition-colors hover:bg-muted/60 disabled:opacity-60"

export function TaskRetryControls({ taskId, messageId }: { taskId?: string; messageId?: string }) {
  const host = React.useContext(TaskRetryContext)
  const t = useTranslations("common")
  if (!host || !messageId) return null
  if (host.askAgain?.(messageId)) {
    return (
      <div className="mt-2 text-xs">
        {/* Read again on the click: the chat may have moved on since this was drawn. */}
        <button type="button" onClick={() => host.askAgain?.(messageId)?.()} className={button}>
          <RefreshCcw className="h-3.5 w-3.5" aria-hidden />
          {t("tryAgain")}
        </button>
      </div>
    )
  }
  if (!taskId) return null
  return <Controls key={JSON.stringify([host.ownerId, host.chatId, taskId, messageId])}
    host={host} taskId={taskId} messageId={messageId} />
}

function Controls({ host, taskId, messageId }: { host: TaskRetryHost; taskId: string; messageId: string }) {
  const t = useTranslations("taskRecovery")
  const [decision, setDecision] = React.useState<Decision>({ state: "idle" })
  const pending = React.useRef<AbortController | null>(null)
  const submitted = React.useRef<string | undefined>(undefined)
  const reviewVersion = React.useRef<string | undefined>(undefined)
  React.useEffect(() => () => pending.current?.abort(), [])

  async function act() {
    if (pending.current || decision.state === "waiting") return
    const option = decision.state === "offer" ? decision.option : null
    const permission = readComposerPermission(host.ownerId)
    if (option && (!sameComposerRevision(host.ownerId, reviewVersion.current) ||
        !supportsBackgroundTask(permission, host.ownerId))) {
      setDecision({ state: "permissions" })
      return
    }
    if (!option) reviewVersion.current = composerRevision(host.ownerId)
    const lease = option ? host.reserve(taskId, messageId) : null
    if (option && !lease) {
      setDecision({ state: "busy" })
      return
    }
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    const limit = window.setTimeout(() => controller.abort(), 20_000)
    setDecision({ state: option ? "sending" : "checking" })
    try {
      if (option && lease) {
        submitted.current = option.attemptId
        const result = await agentTaskService.retryTask(taskId, option.attemptId, host.chatId, permission, signal).catch(() => null)
        if (result?.ok) {
          setDecision({ state: lease.follow(result.jobId, result.after) ? "waiting" : "unknown" })
          return
        }
        // A lost receipt (including an HTTP error) is never an instruction to
        // send a second POST. Reconcile through the task's authenticated GET.
      }
      if (signal.aborted) throw new Error("aborted")
      const receipt = await agentTaskService.getTaskEvents(taskId, 0, { signal })
      if (signal.aborted) throw new Error("aborted")
      const result = inspect(receipt, host.chatId, taskId, submitted.current)
      if (result.state === "follow") {
        const owner = lease || host.reserve(taskId, messageId)
        setDecision({ state: owner?.follow(result.jobId) ? "waiting" : "busy" })
        if (!lease) owner?.release()
      } else if (result.state === "offer" && (!sameComposerRevision(host.ownerId, reviewVersion.current) ||
          !supportsBackgroundTask(readComposerPermission(host.ownerId), host.ownerId))) {
        setDecision({ state: "permissions" })
      } else {
        setDecision(result)
      }
    } catch {
      setDecision({ state: submitted.current ? "unknown" : "unavailable" })
    } finally {
      lease?.release()
      window.clearTimeout(limit)
      pending.current = null
    }
  }

  const busy = decision.state === "checking" || decision.state === "sending" || decision.state === "waiting"
  const label = decision.state === "offer" ? decision.option.mode
    : decision.state === "sending" || decision.state === "checking" ? decision.state : "check"
  const caption = decision.state === "offer" ? decision.option.mode === "resume" ? "saved" : "start"
    : decision.state === "idle" || decision.state === "checking" || decision.state === "sending" ? null : decision.state
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <span role="status" className="text-muted-foreground empty:hidden">{caption && t(caption)}</span>
      {decision.state !== "waiting" && (
        <button type="button" disabled={busy} onClick={act} className={button}>
          <RefreshCcw className={busy ? "h-3.5 w-3.5 animate-spin motion-reduce:animate-none" : "h-3.5 w-3.5"} aria-hidden />
          {t(label)}
        </button>
      )}
    </div>
  )
}
