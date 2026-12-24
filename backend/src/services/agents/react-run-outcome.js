'use strict';

// A done event closes the stream; it is not proof of successful execution.
// Classify stable reason codes only. Details after ':' may contain provider
// diagnostics and are deliberately neither inspected nor exposed here.
const FAILED_STOP_REASONS = new Set([
  'media_batch_failed',
  'verification_failed',
  'invalid_resume_checkpoint',
  'resume_budget_exhausted',
  'finalized_guard_breaker',
  'finalized_last_step_guard_override',
  'model_error',
  'no_message',
  'tool_unavailable',
  'source_preserving_document_edit_failed',
  'agent_runner_failed',
  'invalid_tool_calls',
  'runtime_budget_exhausted',
  'degraded_no_finalize',
  'control_plane_error',
  'run_failed',
  'cost_budget_exhausted',
  'step_failed',
  'synthesis_error',
  'tool_circuit_open',
  'tool_outcome_unknown',
  'queue_outcome_unknown',
  'tool_timeout',
  'turn_deadline',
  'loop_cut',
  'budget_exceeded',
]);

function reasonCode(reason) {
  return typeof reason === 'string' ? reason.split(':', 1)[0].trim() : '';
}

// The turn did its part: the work goes on in the background, or the next step
// (connecting GitHub) belongs to the user.
const HANDED_OFF = new Set(['media_delivery_handoff', 'github_connection_required']);

function isHandedOffAgentStopReason(reason) {
  return HANDED_OFF.has(reason);
}

// New results require positive evidence. The task store also reads older
// completed rows without a recorded reason, so keep its compatibility path.
function isConfirmedAgentStopReason(reason) {
  return typeof reason === 'string' && /^(?:completed|finalized|plain_text_finalize|done|final)$/.test(reason);
}

function isFailedAgentStopReason(reason) {
  return FAILED_STOP_REASONS.has(reasonCode(reason));
}

function statusForAgentStopReason(reason) {
  const code = reasonCode(reason);
  if (code === 'aborted' || code === 'cancelled_by_user') return 'cancelled';
  return isFailedAgentStopReason(reason) ? 'failed' : 'completed';
}

function canRecoverAgentStopReason(reason) {
  // Existing attachment/model failover may recover a provider error, but
  // must never bypass a verification rejection, cancellation or budget.
  return statusForAgentStopReason(reason) === 'completed'
    || ['model_error', 'tool_unavailable'].includes(reasonCode(reason));
}

module.exports = {
  isConfirmedAgentStopReason, isHandedOffAgentStopReason, isFailedAgentStopReason, statusForAgentStopReason, canRecoverAgentStopReason,
};
