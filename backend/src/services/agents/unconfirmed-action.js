'use strict';

const { TERMINAL_TOOL_FAILURES } = require('../agent-runner/terminal-outcome');

// Only the local authorization gate can mark a rejection as pre-dispatch.
// Tool JSON cannot supply this marker.
const BEFORE_DISPATCH = Symbol('before-dispatch');

// Interpret only typed failures returned by the current invocation. A
// paragraph, a search hit, a model argument or a success payload containing
// the same words is not a statement about a side effect.
const UNCERTAIN_WRITES = new Set([
  'E_TIMEOUT', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'OPERATION_TIMEOUT', 'tool_timeout',
  'TimeoutError', 'ECONNRESET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'write_hash_mismatch', 'tool_outcome_unknown',
]);

function unconfirmedAction(error) {
  if (error?.[BEFORE_DISPATCH]) return null;
  const codes = [error?.code, error?.error?.code, error?.error, error?.name];
  if (codes.includes('queue_outcome_unknown')) return 'queue_outcome_unknown';
  return codes.some(code => UNCERTAIN_WRITES.has(code)) ? 'tool_outcome_unknown' : null;
}

function unconfirmedMessage(reason) {
  if (reason === 'tool_outcome_unknown' || reason === 'queue_outcome_unknown') {
    return TERMINAL_TOOL_FAILURES[reason];
  }
  return null;
}

module.exports = { BEFORE_DISPATCH, unconfirmedAction, unconfirmedMessage };
