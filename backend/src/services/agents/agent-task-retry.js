'use strict';

const { createHash } = require('node:crypto');
const { isToolSideEffectEvent } = require('./agent-task-event-resume');

// Bound the admission window in this process. The queue key is derived from
// the *previous* attempt, so another producer observing that same snapshot
// uses the same BullMQ job id / Temporal workflow id, never a fresh timestamp.
const admissions = new Set();
const ATTEMPT_TTL_SECONDS = 7 * 24 * 60 * 60;

function taskCreatedAt(value) {
  if (typeof value === 'number') return new Date(value).getTime();
  return typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;
}

// The normal disk retention is 24 h. Never resurrect a dated snapshot
// after its admission and Stop keys could have expired. Older manual
// snapshots with no clock still go through the original context checks.
function attemptExpired(task) {
  const created = taskCreatedAt(task.createdAt);
  return Number.isFinite(created) && Date.now() - created >= ATTEMPT_TTL_SECONDS * 1000;
}

function attemptId(task) {
  return createHash('sha256')
    .update(JSON.stringify([task.userId, task.taskId, task.jobId || task.taskId]))
    .digest('hex').slice(0, 32);
}

function denied(reason) {
  return { allowed: false, mode: null, reason };
}

const counter = value => Number.isSafeInteger(value) && value >= 0;
const usableCounters = (values, integral) => values && typeof values === 'object' && !Array.isArray(values)
  && Object.entries(values).every(([key, n]) => !['__proto__', 'constructor', 'prototype'].includes(key)
    && (integral ? counter(n) : (Number.isFinite(n) && n >= 0)));

// This is a narrower admission check than engine checkpoint restore. A
// checkpoint records a completed round, not a receipt for a subsequent
// write. Only a paired, read-only trace is eligible for a manual resume.
function canResumeReads(task, cp) {
  if (![1, 2].includes(cp.v) || !counter(cp.stepsCompleted) || !cp.stepsCompleted
      || cp.stepsCompleted >= (task.maxSteps || 60)
      || !Number.isFinite(cp.elapsedMs) || cp.elapsedMs < 0 || cp.elapsedMs >= (task.maxRuntimeMs || 7200000)
      || !Array.isArray(cp.messages) || !cp.messages.length
      || !Array.isArray(cp.steps) || cp.steps.length !== cp.stepsCompleted
      || !usableCounters(cp.toolUsageMap, true) || !usableCounters(cp.toolErrorBudget ?? {}, false)
      || cp.forceFinalize || (cp.finalizeRejectionsTotal ?? 0) !== 0 || (cp.finalizeRejectionsConsecutive ?? 0) !== 0
      || !counter(cp.duplicateRepolls ?? 0) || !counter(cp.exhaustedRepolls ?? 0)) return false;
  if (cp.exhaustedTools != null && (!Array.isArray(cp.exhaustedTools)
      || cp.exhaustedTools.some(tool => typeof tool !== 'string'))) return false;
  if (cp.noProgressEvidence != null && (!Array.isArray(cp.noProgressEvidence) || cp.noProgressEvidence.length > 100
      || cp.noProgressEvidence.some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)))) return false;
  const { isParallelSafeTool } = require('../react-agent');
  if (Object.keys(cp.toolUsageMap).some(name => !isParallelSafeTool(name))) return false;
  for (const step of cp.steps) {
    if (!counter(step?.step) || !Array.isArray(step.actions)
        || step.actions.some(action => !isParallelSafeTool(action?.tool))) return false;
  }
  const pending = new Set();
  for (const msg of cp.messages) {
    if (!['user', 'assistant', 'tool'].includes(msg?.role)) return false;
    if (msg.role === 'tool') {
      if (!pending.delete(msg.tool_call_id)) return false;
      continue;
    }
    if (pending.size) return false;
    if (msg.tool_calls == null) continue;
    if (msg.role !== 'assistant' || !Array.isArray(msg.tool_calls)) return false;
    for (const call of msg.tool_calls) {
      if (!call?.id || typeof call.id !== 'string' || pending.has(call.id)
          || !isParallelSafeTool(call.function?.name)) return false;
      pending.add(call.id);
    }
  }
  return pending.size === 0;
}

// SSE conservatively treats every tool event as a potential side effect.
// The registered web_search is a read, but only trust a complete series
// (call, optional provider progress, final result, step_done) for a read
// already accounted for in the native checkpoint. No generic tool bypass.
function confirmedSearchEvents(events, cp) {
  if (!events.some(isToolSideEffectEvent)) return true;
  const saved = Date.parse(cp?.savedAt);
  if (!Number.isFinite(saved)) return false;
  const active = new Set();
  const pending = new Set();
  let reads = 0;
  for (const event of events) {
    if (event.type === 'step_start' || event.type === 'step.started') {
      if (!event.id || active.has(event.id)) return false;
      active.add(event.id);
    } else if (event.type === 'step_done' || event.type === 'step.finished') {
      if (!active.delete(event.id) || pending.has(event.id) || event.ok === false) return false;
    } else if (isToolSideEffectEvent(event)) {
      if (!['tool_call', 'tool_output'].includes(event.type) || event.tool !== 'web_search'
          || !active.has(event.stepId) || !(Date.parse(event.ts) <= saved)) return false;
      if (event.type === 'tool_call') {
        if (pending.has(event.stepId)) return false;
        pending.add(event.stepId);
      } else if (!pending.has(event.stepId) || event.ok === false) return false;
      else if (!event.partial) {
        if (event.ok !== true) return false;
        pending.delete(event.stepId);
        reads++;
      }
    }
  }
  const recorded = cp.steps.reduce((count, step) =>
    count + step.actions.filter(action => action.tool === 'web_search').length, 0);
  return !active.size && !pending.size && reads > 0 && reads <= recorded && reads <= cp.toolUsageMap.web_search;
}

function completeEvents(task) {
  // A compacted or bounded ring cannot prove that no earlier action wrote
  // anything. Reject gaps even when all remaining events describe reads.
  return Array.isArray(task.events) && task.events.length > 0 && task.lastEventSeq === task.events.length
    && task.events.every((event, index) => event?.seq === index + 1);
}

const bootEvents = new Set([
  'attribution_summary', 'queue_status', 'document_policy', 'framework_status',
  'checkpoint', 'meta', 'step_start', 'step_done', 'tool_call', 'tool_output',
]);

// Automatic recovery has no fresh user authorization. Accept only a
// complete native search trace. Bind each step to the exact assistant call
// and successful observation sent back to the model, not just its counter.
function completeBootReads(task, cp) {
  const saved = Date.parse(cp.savedAt);
  const events = task.events.slice(0, -1);
  if (!canResumeReads(task, cp) || !confirmedSearchEvents(events, cp)
      || cp.truncated || cp._truncated || cp.compacted || cp._compaction
      || cp.messages[0]?.role !== 'user' || cp.messages[0].content !== (task.agentGoal || task.displayGoal)
      || !(taskCreatedAt(task.createdAt) <= saved && saved <= Date.parse(task.failedAt))
      || events.at(-1)?.type !== 'checkpoint'
      || !events.some(e => e.type === 'queue_status' && e.status === 'running' && e.jobId === task.jobId)
      || events.some(e => !bootEvents.has(e.type) || !(Date.parse(e.ts) <= saved)
        || (e.type === 'checkpoint' && e.status !== 'saved')
        || (e.type === 'queue_status' && !['queued', 'running'].includes(e.status))
        || (e.type === 'step_done' && e.ok !== true)
        || (e.type !== 'meta' && (e._truncated || e.truncated || e._compaction))
        || ['taskId', 'chatId', 'userId', 'jobId'].some(k => e[k] != null && e[k] !== task[k]))) return false;
  let cursor = 1;
  const calls = new Set();
  for (const [index, step] of cp.steps.entries()) {
    const request = cp.messages[cursor++];
    if (step.step !== index || !step.actions.length || request?.role !== 'assistant'
        || request.tool_calls?.length !== step.actions.length) return false;
    for (const [i, action] of step.actions.entries()) {
      const call = request.tool_calls[i];
      const response = cp.messages[cursor++];
      if (action.tool !== 'web_search' || action.observation?.ok !== true || action.observation._truncated
          || call?.type !== 'function' || call.function?.name !== action.tool || calls.has(call.id)
          || typeof action.args !== 'string' || call.function.arguments !== action.args
          || response?.role !== 'tool' || response.tool_call_id !== call.id
          || response.content !== JSON.stringify(action.observation)) return false;
      try {
        const args = JSON.parse(action.args);
        if (typeof args?.query !== 'string' || !args.query.trim()) return false;
      } catch { return false; }
      calls.add(call.id);
    }
  }
  const steps = task.streamState.steps;
  return cursor === cp.messages.length && Object.keys(cp.toolUsageMap).length === 1
    && cp.toolUsageMap.web_search === calls.size
    && events.filter(e => e.type === 'tool_output' && !e.partial).length === calls.size
    && Array.isArray(steps) && steps.every(step => step?.status === 'done' && Array.isArray(step.toolCalls)
      && step.toolCalls.every(call => call?.tool === 'web_search' && call.output?.ok === true))
    && steps.reduce((total, step) => total + step.toolCalls.length, 0) === calls.size;
}

function claimBootRetry(task, row) {
  const state = task?.streamState;
  const end = task?.events?.at?.(-1);
  if (!task || admissions.has(task.taskId) || task.retryPending || attemptExpired(task) || row?.previousStatus !== 'running'
      || !task.taskId || !task.userId || !task.chatId || !task.jobId || !task.userMessageId || !task.assistantMessageId
      || !task.displayGoal || !task.model || task.status !== 'error' || !task.runnerCheckpoint
      || task.taskId !== row.taskId || task.userId !== row.userId
      || ['chatId', 'jobId', 'lastEventSeq', 'failedAt'].some(k => row[k] != null && row[k] !== task[k])
      || task.completedAt || task.cancelledAt || task.cancelRequestedAt || task.artifacts?.length || task.stats?.stoppedReason
      || state?.done !== true || state.error !== 'recovered_after_boot' || state.errorCode || state.stoppedReason
      || state.finalText || state.artifacts?.length || state.approvals?.length || state.retryable === false
      || !completeEvents(task) || end.type !== 'error' || end.ts !== task.failedAt
      || end.id !== task.taskId + ':' + task.lastEventSeq || end.code || end.reason || end.retryable === false
      || end.message !== 'Task recovered_after_boot; was stuck in running'
      || !completeBootReads(task, task.runnerCheckpoint)) return denied('retry_unsafe');
  return claim(task, { allowed: true, mode: 'resume', attemptId: attemptId(task) });
}

function taskRetry(task) {
  if (admissions.has(task.taskId)) return denied('retry_in_progress');
  if (task.retryPending) return denied('retry_outcome_unknown');
  if (!['failed', 'error', 'cancelled'].includes(task.status)) return denied('retry_not_terminal');
  if (attemptExpired(task)) return denied('retry_attempt_expired');
  const state = task.streamState;
  if (!task.userId || !task.chatId || !task.jobId || state?.done !== true || !completeEvents(task)) return denied('retry_unsafe');
  const boundary = task.events.findLastIndex(evt => evt?.type === 'repair_attempt' && evt.status === 'queued');
  const events = task.events.slice(boundary + 1);
  const end = events.at(-1);
  if (!end || end.seq !== task.lastEventSeq || !['done', 'error', 'run.failed'].includes(end.type)
      || state.retryable === false || end.retryable === false || state.artifacts?.length
      || task.artifacts?.length || state.approvals?.length) return denied('retry_unsafe');
  const reasons = [end.code, end.error?.code, end.stoppedReason, end.reason, state.errorCode,
    state.error?.code, state.stoppedReason, task.stats?.stoppedReason]
    .filter(Boolean).map(value => String(value).split(':', 1)[0]);
  const cancelled = task.status === 'cancelled';
  const permitted = cancelled ? ['aborted', 'E_CANCELLED'] : ['model_error', 'no_message', 'E_HISTORY_UNAVAILABLE'];
  if (!reasons.length || reasons.some(reason => !permitted.includes(reason))) return denied('retry_unsafe');
  // Cancelling the view or signalling a running worker is not evidence of
  // non-execution. Only the queue can confirm removal before dispatch.
  if (cancelled && end.removedBeforeDispatch !== true) return denied('retry_unsafe');
  if (events.some(event => event?.type === 'queue_status' && event.status === 'running') && cancelled) {
    return denied('retry_unsafe');
  }
  const cp = task.runnerCheckpoint;
  if (cp && !canResumeReads(task, cp)) return denied('retry_checkpoint_invalid');
  if (!confirmedSearchEvents(events, cp)) return denied('retry_unsafe');
  // A later action can exist even with a valid but older checkpoint. The
  // runner emits one pre-loop thinking step in addition to completed rounds.
  const steps = state.steps || [];
  if (!Array.isArray(steps) || steps.length > (cp ? cp.stepsCompleted + 1 : 0)
      || steps.some(step => !step || step.status === 'running'
        || (step.toolCalls != null && (!Array.isArray(step.toolCalls)
          || step.toolCalls.some(call => call?.tool !== 'web_search' || call.output?.ok !== true))))) {
    return denied('retry_unsafe');
  }
  if (events.some(evt => ['step_start', 'step.started', 'step_done', 'step.finished', 'step.completed'].includes(evt?.type)
      && (!cp || !Number.isFinite(Date.parse(cp.savedAt)) || !(Date.parse(evt.ts) <= Date.parse(cp.savedAt))))) {
    return denied('retry_unsafe');
  }
  const mode = cp ? 'resume' : 'restart';
  return { allowed: true, mode, reason: mode, attemptId: attemptId(task) };
}

function claimRetry(task, expectedAttempt) {
  const retry = taskRetry(task);
  if (!retry.allowed) return retry;
  if (expectedAttempt !== undefined && expectedAttempt !== retry.attemptId) return denied('retry_attempt_changed');
  return claim(task, retry);
}

function claim(task, retry) {
  admissions.add(task.taskId);
  return {
    ...retry, jobId: `retry-${retry.attemptId}`,
    release: () => admissions.delete(task.taskId),
  };
}

// Re-read the current chat, its message pair and file identities. A task may outlive
// its chat, project or attachments. A standalone upload can belong to a
// project chat, but a project-bound file must still match that project.
async function resolveRetryMessages(prisma, task, { requireRunning = false } = {}) {
  const userId = String(task.userId);
  const chat = await prisma.chat.findFirst({
    where: { id: task.chatId, userId, deletedAt: null },
    select: { id: true, projectId: true },
  });
  if (!chat || chat.id !== task.chatId) return false;
  if (chat.projectId) {
    const project = await prisma.project.findFirst({
      where: { id: chat.projectId, userId, deletedAt: null }, select: { id: true },
    });
    if (project?.id !== chat.projectId) return false;
  }
  if (task.fileIds?.length) {
    const files = await prisma.file.findMany({
      where: { id: { in: task.fileIds }, userId, deletedAt: null },
      select: { id: true, projectId: true },
    });
    const found = new Set(files.filter(file => !file.projectId || file.projectId === chat.projectId).map(file => file.id));
    if (!task.fileIds.every(id => found.has(id))) return false;
  }
  // A recovery snapshot can survive an edit or deletion in the transcript.
  // Recheck before we reserve a job. The worker checks again on pickup.
  // A cancelled, never-dispatched task can legitimately have no messages.
  try {
    const { readTaskMessages } = require('./task-message-store');
    const pair = await readTaskMessages(prisma, task, {
      requireUser: Boolean(task.runnerCheckpoint || task.userMessageId || task.assistantMessageId),
      forUpdate: requireRunning,
    });
    if (requireRunning && pair.assistant?.status !== 'running') return false;
    return pair;
  } catch (err) {
    if (err?.code === 'E_TASK_CONTEXT_CHANGED') return false;
    throw err; // an unreadable history is a temporary service error
  }
}

module.exports = { taskRetry, claimRetry, claimBootRetry, resolveRetryMessages, attemptId, attemptExpired, ATTEMPT_TTL_SECONDS };
