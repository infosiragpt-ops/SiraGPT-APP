'use strict';

// This public vocabulary stays small even with arbitrary connector names.
// Neither a provider-specific tool name nor its inputs belong in history UI.
const GROUPS = require('./activity-kinds.json');
const kinds = new Map(Object.entries(GROUPS).flatMap(([kind, names]) => names.map(name => [name, kind])));

function outcome(row) {
  if (row.status === 'denied' || row.status === 'interrupted') return row.status;
  if (row.isError || row.status === 'error' || row.status === 'failed') return 'error';
  // A persisted in-progress row is not proof of success.
  return row.status === 'completed' ? 'completed' : 'interrupted';
}

function actionSummary(rows) {
  const actions = [];
  for (const [index, row] of rows.entries()) {
    // A partially persisted legacy trace must not be presented as complete.
    if (index !== row.stepIndex) return null;
    if (row.type === 'reasoning') continue;
    if (row.type !== 'tool_call') return null;
    actions.push({
      stepIndex: index,
      kind: kinds.get(row.toolName) || 'action',
      status: outcome(row),
      ...(Number.isSafeInteger(row.durationMs) && row.durationMs >= 0 ? { durationMs: row.durationMs } : {}),
    });
  }
  return actions;
}

module.exports = { actionSummary };
