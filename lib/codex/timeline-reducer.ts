// codex/timeline-reducer — pure (state, event) → state for the run timeline
// (feature 10). Consumes the typed SSE envelopes from the backend and folds
// them into an ordered list of render items. No React; fully unit-testable.
//
// Dedup by seq makes reconnection safe: an event whose seq was already applied
// is ignored. Items appear in first-seen (seq) order; reasoning blocks and
// action bursts update in place.

export interface CodexEventEnvelope {
  runId?: string
  seq?: number
  ts?: string
  type: string
  data?: any
}

export type ActionStatus = 'running' | 'done' | 'error'
export interface ActionItem {
  actionId: string
  kind: string // terminal | file_read | file_write | reasoning | web
  command?: string
  path?: string
  status: ActionStatus
  outputSummary?: string
  durationMs?: number
  linesRead?: number
}

export interface ExecutiveSummary {
  status: 'passed' | 'failed'
  department: string
  title: string
  result: string
  impact: string
  risks: string[]
  nextActions: string[]
  evidence: string[]
  audioText: string
  checkpointSha?: string | null
  diffstat: { filesChanged?: number; additions?: number; deletions?: number }
}

export type TimelineItem =
  | { kind: 'narrative'; id: string; text: string }
  | { kind: 'reasoning'; id: string; label: string; text: string; durationMs?: number; done: boolean }
  | { kind: 'action_group'; id: string; actions: ActionItem[] }
  | { kind: 'plan'; id: string; architecture: string; pages: any[]; components: any[]; tasks: any[]; approved: boolean }
  | { kind: 'checkpoint'; id: string; checkpointId: string; commitSha: string; title: string; createdAt?: string }
  | { kind: 'summary'; id: string; metrics: any }
  | { kind: 'run_audio'; id: string; audioUrl: string; mime: string; characters: number }
  | { kind: 'file_patch'; id: string; path: string; patch: string; truncated: boolean }
  | { kind: 'executive_summary'; id: string; summary: ExecutiveSummary }
  | { kind: 'action_required'; id: string; patternId: string; title: string; rawError: string; blockedCapabilities: string[]; remediationUrl?: string }
  | { kind: 'tool_permission'; id: string; permissionId: string; toolName: string; humanDescription: string; argsPreview?: Record<string, unknown>; decision?: 'allow' | 'deny' | 'conflict' }

// Per-task plan status carried by the plan_updated event (TodoWrite parity).
export type PlanTaskStatus = 'pending' | 'in_progress' | 'completed'
export interface PlanTaskProgress {
  id: string
  title: string
  status: PlanTaskStatus
}

export interface TimelineState {
  items: TimelineItem[]
  status: string | null
  lastSeq: number
  seen: Set<number>
  // Latest dynamic plan progress from update_plan / plan_updated (last write
  // wins). null until the agent emits its first plan_updated — the checklist
  // then degrades to its coarse run-status fallback (older runs, agents that
  // never call update_plan).
  planProgress: PlanTaskProgress[] | null
}

export function initialTimelineState(): TimelineState {
  return { items: [], status: null, lastSeq: -1, seen: new Set(), planProgress: null }
}

// Synthetic item IDs are derived from the event's seq so a replay of the same
// event stream reconstructs byte-identical item IDs (idempotent reload). seq is
// unique per run, so `${prefix}_${seq}` is stable and collision-free. The
// counter fallback only fires for seq-less events (never on the real wire
// protocol, where every envelope carries a seq) and stays unique within a run.
let synthCounter = 0
function synthId(prefix: string, seq?: number): string {
  if (seq !== undefined) return `${prefix}_${seq}`
  synthCounter += 1
  return `${prefix}_x${synthCounter}`
}

function replaceItem(items: TimelineItem[], idx: number, next: TimelineItem): TimelineItem[] {
  const copy = items.slice()
  copy[idx] = next
  return copy
}

export function timelineReducer(state: TimelineState, event: CodexEventEnvelope): TimelineState {
  return applyEvent(state, event)
}

function applyEvent(state: TimelineState, event: CodexEventEnvelope, batchSeen?: Set<number>): TimelineState {
  const seq = typeof event.seq === 'number' ? event.seq : undefined
  // Dedup: ignore an already-applied seq (reconnection / replay overlap).
  if (seq !== undefined && state.seen.has(seq)) return state

  const data = event.data || {}
  let items = state.items
  let status = state.status
  let planProgress = state.planProgress

  switch (event.type) {
    case 'heartbeat':
      return state // wire-only, never rendered

    case 'run_status':
      status = data.status ?? status
      break

    case 'narrative_delta': {
      const last = items[items.length - 1]
      if (last && last.kind === 'narrative') {
        items = replaceItem(items, items.length - 1, { ...last, text: last.text + (data.text || '') })
      } else {
        items = [...items, { kind: 'narrative', id: synthId('narr', seq), text: data.text || '' }]
      }
      break
    }

    case 'reasoning_start': {
      const id = data.blockId || synthId('reason', seq)
      if (!items.some((it) => it.kind === 'reasoning' && it.id === id)) {
        items = [...items, { kind: 'reasoning', id, label: data.label || '', text: '', durationMs: undefined, done: false }]
      }
      break
    }
    case 'reasoning_delta': {
      const idx = items.findIndex((it) => it.kind === 'reasoning' && it.id === data.blockId)
      if (idx >= 0) {
        const it = items[idx] as Extract<TimelineItem, { kind: 'reasoning' }>
        items = replaceItem(items, idx, { ...it, text: it.text + (data.text || '') })
      }
      break
    }
    case 'reasoning_end': {
      const idx = items.findIndex((it) => it.kind === 'reasoning' && it.id === data.blockId)
      if (idx >= 0) {
        const it = items[idx] as Extract<TimelineItem, { kind: 'reasoning' }>
        items = replaceItem(items, idx, { ...it, durationMs: data.durationMs, done: true })
      }
      break
    }

    case 'action_start': {
      const groupId = data.groupId || synthId('grp', seq)
      const action: ActionItem = {
        actionId: data.actionId,
        kind: data.kind,
        command: data.command,
        path: data.path,
        status: 'running',
      }
      const idx = items.findIndex((it) => it.kind === 'action_group' && it.id === groupId)
      if (idx >= 0) {
        const grp = items[idx] as Extract<TimelineItem, { kind: 'action_group' }>
        items = replaceItem(items, idx, { ...grp, actions: [...grp.actions, action] })
      } else {
        items = [...items, { kind: 'action_group', id: groupId, actions: [action] }]
      }
      break
    }
    case 'action_end': {
      let done = false
      items = items.map((it) => {
        if (done || it.kind !== 'action_group') return it
        const ai = it.actions.findIndex((a) => a.actionId === data.actionId)
        if (ai < 0) return it
        done = true
        const actions = it.actions.slice()
        actions[ai] = {
          ...actions[ai],
          status: data.status === 'error' ? 'error' : 'done',
          outputSummary: data.outputSummary,
          durationMs: data.durationMs,
          linesRead: data.linesRead,
        }
        return { ...it, actions }
      })
      break
    }

    case 'plan_proposed':
      items = [...items, { kind: 'plan', id: synthId('plan', seq), architecture: data.architecture, pages: data.pages || [], components: data.components || [], tasks: data.tasks || [], approved: false }]
      break

    case 'plan_updated': {
      // Dynamic plan progress (TodoWrite parity): last write wins. Not a
      // timeline item — the checklist tab reads state.planProgress directly.
      const tasks = Array.isArray(data.tasks) ? data.tasks : null
      if (tasks) {
        planProgress = tasks.map((t: any) => ({
          id: String(t?.id ?? ''),
          title: typeof t?.title === 'string' ? t.title : String(t?.id ?? ''),
          status: (t?.status === 'in_progress' || t?.status === 'completed') ? t.status : 'pending',
        }))
      }
      break
    }

    case 'checkpoint_created':
      items = [...items, { kind: 'checkpoint', id: data.checkpointId || synthId('cp', seq), checkpointId: data.checkpointId, commitSha: data.commitSha, title: data.title, createdAt: data.createdAt }]
      break

    case 'run_summary':
      items = [...items, { kind: 'summary', id: synthId('sum', seq), metrics: data.metrics || {} }]
      break

    case 'run_audio':
      items = items.filter((item) => item.kind !== 'run_audio')
      items = [...items, {
        kind: 'run_audio',
        id: synthId('audio', seq),
        audioUrl: data.audioUrl || '',
        mime: data.mime || 'audio/mpeg',
        characters: Number(data.characters) || 0,
      }]
      break

    case 'file_patch':
    case 'file_delta':
      items = items.filter((item) => item.kind !== 'file_patch' || item.path !== (data.path || ''))
      items = [...items, {
        kind: 'file_patch',
        id: synthId('patch', seq),
        path: data.path || '',
        patch: data.patch || data.hunk || '',
        truncated: data.truncated === true,
      }]
      {
        const patchIndexes = items
          .map((item, index) => item.kind === 'file_patch' ? index : -1)
          .filter((index) => index >= 0)
        if (patchIndexes.length > 12) {
          const remove = new Set(patchIndexes.slice(0, patchIndexes.length - 12))
          items = items.filter((_item, index) => !remove.has(index))
        }
      }
      break

    case 'executive_summary':
      items = [...items, { kind: 'executive_summary', id: synthId('exec', seq), summary: data }]
      break

    case 'action_required':
      items = [...items, { kind: 'action_required', id: synthId('ar', seq), patternId: data.patternId, title: data.title, rawError: data.rawError, blockedCapabilities: data.blockedCapabilities || [], remediationUrl: data.remediationUrl }]
      break

    case 'tool_permission_required':
      items = [...items, {
        kind: 'tool_permission',
        id: data.permissionId || synthId('perm', seq),
        permissionId: data.permissionId,
        toolName: data.toolName,
        humanDescription: data.humanDescription || '',
        argsPreview: data.argsPreview,
      }]
      break

    case 'tool_permission_resolved': {
      const idx = items.findIndex((item) => item.kind === 'tool_permission' && item.permissionId === data.permissionId)
      if (idx >= 0) {
        const item = items[idx] as Extract<TimelineItem, { kind: 'tool_permission' }>
        const decision = item.decision || !['allow', 'deny'].includes(data.decision) ? 'conflict' : data.decision
        items = replaceItem(items, idx, { ...item, decision })
      }
      break
    }

    default:
      return state // unknown type: ignore, don't break the timeline
  }

  const seen = seq !== undefined ? (batchSeen ?? new Set(state.seen)).add(seq) : state.seen
  const lastSeq = seq !== undefined && seq > state.lastSeq ? seq : state.lastSeq
  return { items, status, lastSeq, seen, planProgress }
}

/** Mark the plan item approved (after the user clicks "Aprobar y construir"). */
export function markPlanApproved(state: TimelineState): TimelineState {
  let changed = false
  const items = state.items.map((it) => {
    if (it.kind === 'plan' && !it.approved) { changed = true; return { ...it, approved: true } }
    return it
  })
  return changed ? { ...state, items } : state
}

/** Reduce a whole event list (replay). */
export function reduceEvents(events: readonly CodexEventEnvelope[], from = initialTimelineState()): TimelineState {
  let next = from
  for (const event of events) {
    // Only the first accepted sequence needs a copy. Later steps in this
    // batch may reuse that private Set; the caller's snapshot stays immutable.
    next = applyEvent(next, event, next.seen === from.seen ? undefined : next.seen)
  }
  return next
}
