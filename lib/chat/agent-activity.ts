import groups from "@/backend/src/services/agent-harness/activity-kinds.json"

// The same contract is used by the HTTP client and by the UI. Keep it
// independent of React and of the live chat provider.
type SavedRun = { history?: HistoryPreview; toolCalls?: number }
type VisibleAction = { name?: string; blockIndex: number; status: string; isError?: boolean }

const KEY = /^[A-Za-z0-9_-]{1,128}$/
const TRACE = /^[A-Za-z0-9_-]{8,64}$/
const MAX_STEPS = 512
export type ActionKind = keyof typeof groups | "action"
export const KINDS: readonly ActionKind[] = [...Object.keys(groups) as (keyof typeof groups)[], "action"]
const categories = new Map<string, ActionKind>()
for (const [kind, names] of Object.entries(groups)) {
  for (const name of names) categories.set(name, kind as ActionKind)
}

export function actionKind(name: string | undefined): ActionKind {
  // Never infer a category from an arbitrary service or tool name.
  return name && categories.get(name) || "action"
}
export const OUTCOMES = ["completed", "denied", "error", "interrupted"] as const
export type Outcome = typeof OUTCOMES[number]
export type SavedAction = {
  stepIndex: number
  kind: typeof KINDS[number]
  status: Outcome
  durationMs?: number
}
export type HistoryPreview = { traceId?: string; visible: number; total: number }
export type ActionScope = { traceId: string; messageId: string; chatId: string }

export function historyPreview(value: { version?: unknown; traceId?: unknown; stepsOmitted?: unknown }, visible: number): HistoryPreview | undefined {
  if (value.version !== 1 || typeof value.stepsOmitted !== "number" || !Number.isSafeInteger(value.stepsOmitted)
    || value.stepsOmitted <= 0 || visible + value.stepsOmitted > MAX_STEPS) return
  return {
    ...(typeof value.traceId === "string" && TRACE.test(value.traceId) ? { traceId: value.traceId } : {}),
    visible, total: visible + value.stepsOmitted,
  }
}

export function actionScope(run?: SavedRun | null, messageId?: string, chatId?: string): ActionScope | null {
  const traceId = run?.history?.traceId
  if (!traceId || !TRACE.test(traceId)
    || typeof messageId !== "string" || !KEY.test(messageId) || typeof chatId !== "string" || !KEY.test(chatId)) return null
  return { traceId, messageId, chatId }
}

export function stepOutcome(step: VisibleAction): Outcome {
  if (step.status === "denied" || step.status === "interrupted") return step.status
  if (step.status === "error" || step.isError) return "error"
  return step.status === "completed" ? "completed" : "interrupted"
}

// The first part of a saved trace is already in the message. Verify agreement
// before appending anything. Never replace the source chips, copy tool payloads
// or present a partially recovered list as the full list of actions.
export function verifyActivity(input: unknown, scope: ActionScope, run: SavedRun, visible: readonly VisibleAction[]): SavedAction[] | null {
  if (!input || typeof input !== "object") return null
  const data = input as Partial<ActionScope> & { stepCount?: unknown; actions?: unknown }
  const history = run.history
  if (!history || history.traceId !== scope.traceId || data.traceId !== scope.traceId
    || data.messageId !== scope.messageId || data.chatId !== scope.chatId || data.stepCount !== history.total
    || !Array.isArray(data.actions) || data.actions.length > history.total || data.actions.length < visible.length
    || (run.toolCalls != null && data.actions.length !== run.toolCalls)) return null
  let previous = -1
  const extra: SavedAction[] = []
  for (const [i, item] of data.actions.entries()) {
    if (!item || !Number.isSafeInteger(item.stepIndex) || item.stepIndex <= previous || item.stepIndex >= history.total
      || !KINDS.includes(item.kind) || !OUTCOMES.includes(item.status)
      || (item.durationMs !== undefined && (!Number.isSafeInteger(item.durationMs) || item.durationMs < 0))) return null
    previous = item.stepIndex
    if (i < visible.length) {
      const step = visible[i]
      // Older servers may know only the generic category. Conflicting
      // specific labels imply a different action at this same index.
      const kind = actionKind(step.name)
      if (item.kind !== "action" && kind !== "action" && item.kind !== kind) return null
      if (item.stepIndex >= history.visible || step.blockIndex !== item.stepIndex || stepOutcome(step) !== item.status) return null
    } else {
      if (item.stepIndex < history.visible) return null
      extra.push({ stepIndex: item.stepIndex, kind: item.kind, status: item.status,
        ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}) })
    }
  }
  return extra
}
