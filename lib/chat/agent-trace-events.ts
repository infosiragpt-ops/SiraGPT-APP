import { agentOutcome } from "./agent-outcome"
import type { AgentStreamEvent } from "../api"
import type { AgentPermissionClient, AgentRunClient, AgentStepClient, Chat, Message } from "../chat-context-integrated"
import { isComputerNavigateTool, type ComputerNavigateDetail } from "../computer-navigate"
import { publicLink } from "./browser-reader"
import { historyPreview } from "./agent-activity"

type RunStatus = AgentRunClient["status"]
type TerminalStatus = Extract<RunStatus, "completed" | "failed" | "cancelled" | "interrupted">
type Trace = Pick<Message, "agentPermission" | "agentRun" | "agentSteps">
type Resolution = "allowed" | "denied"
type Call = {
  seq: number
  blockIndex: number
  step?: AgentStepClient
  request?: AgentPermissionClient
  resolution?: Resolution
  navigation?: string | null
}

const PRIVATE_BROWSER_ACTION = /^(?:computer|browser)_(?:navigate|click|type|scroll|screenshot|keypress)$/
const MAX_CALLS = 512
const terminal = (status?: string): status is TerminalStatus =>
  status === "completed" || status === "failed" || status === "interrupted" || status === "cancelled"

const unfinished = (step: AgentStepClient) => step.status === "planned" || step.status === "executing"
const closeStep = (step: AgentStepClient): AgentStepClient =>
  unfinished(step) ? { ...step, status: "interrupted" } : step

export { agentOutcome }

export function settledTrace<T extends Trace>(message: T, stoppedReason: "transport_closed" | "cancelled"): T {
  if (!message.agentPermission && (!message.agentRun || terminal(message.agentRun.status)) &&
    !message.agentSteps?.some(unfinished)) return message
  return {
    ...message,
    agentPermission: null,
    agentSteps: message.agentSteps?.map(closeStep),
    agentRun: terminal(message.agentRun?.status) ? message.agentRun :
      { ...message.agentRun, status: "interrupted", stoppedReason },
  }
}

export function extractAgentTrace(message: Trace & { agentMetadata?: unknown }) {
  if (message?.agentSteps?.length || message?.agentRun || message?.agentPermission) {
    return { steps: message.agentSteps || [], run: message.agentRun || null, permission: message.agentPermission || null }
  }
  const empty = { steps: [], run: null, permission: null }
  let raw = message?.agentMetadata
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw) } catch { return empty }
  }
  if (!raw || typeof raw !== "object" || !("steps" in raw) || !Array.isArray(raw.steps)) return empty
  if ((!("version" in raw) || raw.version !== 1) && !raw.steps.some(step => step?.type === "tool_call")) return empty
  const meta = raw as Partial<AgentRunClient> & { interrupted?: boolean; version?: unknown; traceId?: unknown; stepsOmitted?: unknown }
  const history = historyPreview(meta, raw.steps.length)
  const steps: AgentStepClient[] = []
  for (const item of raw.steps.slice(0, MAX_CALLS)) {
    if (item?.type !== "tool_call") continue
    const index = Number.isSafeInteger(item.stepIndex) ? item.stepIndex : steps.length
    const status = item.status === "denied" || item.status === "interrupted" ? item.status :
      item.isError || item.status === "error" || item.status === "failed" ? "error" :
      !item.status || item.status === "completed" ? "completed" : "interrupted"
    steps.push({
      id: "hist_" + index, blockIndex: index, seq: steps.length, type: "tool_call",
      name: typeof item.toolName === "string" ? item.toolName : "tool",
      humanDescription: typeof item.humanDescription === "string" ? item.humanDescription : undefined,
      durationMs: item.durationMs, status, isError: Boolean(item.isError),
      ...(Array.isArray(item.search?.sources) ? { search: item.search } : {}),
    })
  }
  return {
    steps,
    run: {
      ...(history ? { history } : {}),
      status: agentOutcome(meta), toolCalls: meta.toolCalls, errors: meta.errors,
      durationMs: meta.durationMs, tokensEstimate: meta.tokensEstimate,
      costUsdEstimate: meta.costUsdEstimate ?? null, stoppedReason: meta.stoppedReason ?? null,
    },
    permission: null,
  }
}

// Never turn partial JSON, a model preview or a credential-bearing URL into
// an address-bar search. Only mirror the actual tool, after authorization.
function navigationUrl(args?: string) {
  if (!args) return null
  try {
    const parsed = JSON.parse(args)
    const address = parsed?.url || parsed?.href || parsed?.uri
    return typeof address === "string" ? publicLink(address) : null
  } catch { return null }
}

/** Per-turn monotonic reducer. A resolution belongs to a single call, never
 * to "whatever happens to be showing". Capture snapshots before setChat
 * so React can delay/replay an updater without mutating the event queue. */
export function createAgentTraceHandlers(opts: {
  setChat: (updater: (prev: Chat | null) => Chat | null) => void
  isCancelled: () => boolean
  conversationId: string
  messageId: string
  onNavigate: (detail: ComputerNavigateDetail) => void
  onMemoryChange?: () => void
  onLivePermission?: (request: AgentPermissionClient | undefined) => void
  onTerminal?: (status: TerminalStatus) => void
}) {
  const { setChat, messageId, conversationId, isCancelled, onNavigate } = opts
  const calls = new Map<string, Call>()
  let run: AgentRunClient = { status: "running" }
  let started = false
  let closed = false
  let coworkFinished = false
  let highestSeq = -1

  const publish = () => {
    started = true
    const ordered = [...calls.values()].sort((a, b) => a.blockIndex - b.blockIndex || a.seq - b.seq)
    const steps = ordered.flatMap(call => call.step ? [call.step] : [])
    const first = closed ? undefined : ordered.filter(call => call.request).sort((a, b) => a.seq - b.seq)[0]
    opts.onLivePermission?.(first?.request)
    const snapshot: Trace = {
      agentSteps: closed ? steps.map(closeStep) : steps,
      agentPermission: first?.request || null,
      agentRun: first ? { ...run, status: "waiting_approval" } : run,
    }
    setChat(prev => {
      if (!prev || prev.id !== conversationId) return prev
      const index = prev.messages.findIndex(msg => msg.id === messageId && msg.role === "ASSISTANT")
      if (index < 0) return prev
      const messages = prev.messages.slice()
      messages[index] = { ...messages[index], ...snapshot }
      return { ...prev, messages }
    })
  }

  function onAgentEvent(event: AgentStreamEvent) {
    if (isCancelled() || (closed && event.type !== "cowork_run_finished")) return
    if ("seq" in event && (!Number.isSafeInteger(event.seq) || event.seq < 0)) return
    switch (event.type) {
      case "cowork_run_started":
      case "cowork_checklist":
      case "cowork_run_finished":
      case "cowork_model_fallback": {
        const id = "run" in event ? event.run?.id : event.runId
        if (!id || (run.id && run.id !== id)) return
        if (event.type === "cowork_run_started") {
          if (run.workspaceId) return
          run = { ...run, id, workspaceId: event.run.workspaceId, maxSteps: event.run.maxSteps,
            maxCostUsd: event.run.maxCostUsd, checklist: run.checklist || event.run.checklist || [] }
        } else if (event.type === "cowork_checklist") {
          run = { ...run, id, checklist: event.checklist }
        } else if (event.type === "cowork_model_fallback") {
          run = { ...run, id, fallbackModel: event.model }
        } else {
          if (coworkFinished || (run.workspaceId && run.workspaceId !== event.run.workspaceId)) return
          coworkFinished = true
          const info = event.run
          const status = terminal(info.status) ? info.status : "interrupted"
          run = {
            ...run, id, workspaceId: info.workspaceId, maxSteps: info.maxSteps, currentStep: info.currentStep,
            status: closed && run.status !== "completed" ? run.status : status,
            tokensEstimate: info.tokensEstimate ?? run.tokensEstimate,
            costUsdEstimate: info.costUsd == null ? run.costUsdEstimate : Number(info.costUsd),
            stoppedReason: run.stoppedReason ?? info.lastEvent,
          }
          closed = true
          opts.onTerminal?.(terminal(run.status) ? run.status : "interrupted")
        }
        publish()
        return
      }
      case "agent_done": {
        if (!Number.isSafeInteger(event.seq) || event.seq <= highestSeq) return
        closed = true
        const status = agentOutcome(event)
        opts.onTerminal?.(status)
        run = {
          ...run, status, toolCalls: event.toolCalls, errors: event.errors,
          durationMs: event.durationMs, tokensEstimate: event.tokensEstimate,
          costUsdEstimate: event.costUsdEstimate ?? null, stoppedReason: event.stoppedReason ?? null,
        }
        publish()
        return
      }
    }

    const { id, blockIndex, seq } = event
    if (!id || typeof id !== "string" || !Number.isSafeInteger(blockIndex) || blockIndex < 0 ||
        !Number.isSafeInteger(seq) || seq < 0) return
    const prev = calls.get(id)
    if (prev && (prev.blockIndex !== blockIndex || prev.seq >= seq)) return
    if (!prev && calls.size >= MAX_CALLS) return
    const priorStep = prev?.step
    if (priorStep && !unfinished(priorStep)) return
    const call: Call = { ...prev, seq, blockIndex }
    let url: string | null = null
    if (event.type === "permission_resolved") {
      if (prev?.resolution || priorStep?.status === "executing" ||
        (prev?.request && event.permissionId && prev.request.permissionId !== event.permissionId)) return
      call.resolution = event.decision === "allow" ? "allowed" : "denied"
      call.request = undefined
      if (call.resolution === "denied") call.navigation = null
      if (priorStep && call.resolution === "denied") call.step = { ...priorStep, seq, status: "denied" }
    } else {
      const name = event.name || priorStep?.name
      if (!name || typeof name !== "string" || (priorStep && name !== priorStep.name)) return
      const privateAction = name.startsWith("project_") || PRIVATE_BROWSER_ACTION.test(name) || name.startsWith("memory_") || name === "workspace_memory" ||
        name === "chat_history_search" || name === "connector_search"
      const step: AgentStepClient = priorStep || { id, name, blockIndex, seq, type: "tool_call", status: "planned" }
      switch (event.type) {
        case "tool_call_start":
          if (prev) return
          // Keep the validated hint in the pending call only, including for
          // older servers that sent full browser arguments in the preview.
          if (isComputerNavigateTool(name)) call.navigation = navigationUrl(event.args)
          call.step = { ...step, humanDescription: event.humanDescription, args: privateAction ? undefined : event.args }
          break
        case "permission_request":
          if (!event.permissionId || typeof event.permissionId !== "string" || prev?.request ||
              prev?.resolution || step.status === "executing") return
          call.request = { permissionId: event.permissionId, id, name, allowChatScope: event.allowChatScope === true,
            humanDescription: event.humanDescription, args: event.args }
          call.step = { ...step, seq, args: privateAction ? undefined : step.args || event.args, humanDescription: step.humanDescription || event.humanDescription }
          break
        case "tool_executing":
          if (step.status === "executing" || call.resolution === "denied") return
          call.request = undefined
          call.step = { ...step, seq, status: "executing" }
          if (isComputerNavigateTool(name)) url = call.navigation || null
          call.navigation = null
          break
        case "tool_result":
          call.navigation = null
          call.request = undefined
          call.step = {
            ...step, seq, isError: Boolean(event.isError), durationMs: event.durationMs,
            status: event.status === "denied" || call.resolution === "denied" ? "denied"
              : event.status === "interrupted" ? "interrupted"
              : event.isError || event.status === "error" ? "error" : "completed",
            ...(Array.isArray(event.search?.sources) ? { search: event.search } : {}),
          }
          break
        default: return
      }
    }
    calls.set(id, call)
    highestSeq = Math.max(seq, highestSeq)
    publish()
    if (event.type === "tool_result" && call.step?.status === "completed" &&
        (call.step.name === "memory_write" || call.step.name === "memory_forget")) opts.onMemoryChange?.()
    if (url) onNavigate({ url, conversationId, tool: call.step?.name })
  }

  const onAgentEnd = () => {
    coworkFinished = true
    if (closed) return
    closed = true
    if (!started) return
    run = { ...run, status: "interrupted", stoppedReason: isCancelled() ? "cancelled" : "transport_closed" }
    publish()
  }
  return { onAgentEvent, onAgentEnd }
}
