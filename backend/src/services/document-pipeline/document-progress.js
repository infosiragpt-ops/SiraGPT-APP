'use strict';

const { createTurnProgress } = require('../turn-progress');

// Phase boundaries are yielded by the actual renderer, including early
// returns and repair attempts. Reuse stage v2 for live display and replay.
function createDocumentProgress() {
  const queue = [];
  let current;
  let pct = 0;
  const progress = createTurnProgress({
    protocol: 2,
    emitStage: (label, extra) => queue.push({ type: 'stage', label, pct, ...extra }),
  });
  function begin(phase, value, label, completed, tool = 'pipeline') {
    if (current) current.handle.done(current.completed);
    pct = Math.max(pct, value);
    const handle = progress.begin('doc_' + phase, label, { tool, kind: tool === 'verify' ? 'check' : 'document' });
    current = { handle, completed };
    return queue.splice(0);
  }
  function finish(error = false) {
    if (current && error) current.handle.fail('No se pudo completar este paso');
    else if (current) current.handle.done(current.completed);
    current = null;
    return queue.splice(0);
  }
  return { begin, finish, dispose: progress.dispose };
}

module.exports = { createDocumentProgress };
