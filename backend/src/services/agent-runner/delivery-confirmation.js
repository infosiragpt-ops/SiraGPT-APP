'use strict';

// A model can finish before the runner verifies every file, and verification
// can finish before storage. Only the chat wrapper knows the saved set.
// Keep progress live but retain at most one completion of each kind (a
// verification retry may emit more than one). Never relay optimistic names.
function withholdCompletion(onEvent) {
  let final, outputs, settled = false;
  function send(event) {
    try { onEvent(event); } catch { /* observers cannot change delivery */ }
  }
  return {
    observe(event) {
      if (settled) return;
      // Each specialist already has a node_done stage. Its scratch outputs
      // and verdict are not the user's final set.
      if (event?.node && (event.type === 'final' || event.type === 'outputs')) return;
      if (event?.type === 'final') { final = event; return; }
      if (event?.type === 'outputs') { outputs = event; return; }
      onEvent(event);
    },
    settle({ complete, artifacts, summary }) {
      if (settled) return;
      settled = true;
      const names = artifacts.map(a => a.filename);
      const label = names.length ? 'Incompleto' : 'Sin verificar';
      if (final) send(complete ? { ...final, text: summary }
        : { ...final, text: summary, label, verified: false });
      if (outputs) send({
        ...outputs, count: names.length, names,
        ...(!complete && (outputs.count || outputs.label === 'Listo') ? { label } : {}),
      });
    },
  };
}

function persistenceOutcome(expected, artifacts) {
  const count = artifacts.length;
  const missing = expected > count;
  return {
    partial: missing && count > 0,
    failed: missing && count === 0,
    summary: !missing ? null : count > 0
      ? 'Entrega parcial. Guardé ' + count + ' de ' + expected
        + ' archivos. Puedes descargar lo guardado. El resto no se pudo guardar.'
      : 'La edición no pudo guardarse como archivo descargable. No entregué un resultado. Vuelve a intentarlo.',
  };
}

async function rememberDelivery(lease, { userId, chatId, instruction, memoryStore, persistMemory = true,
  standaloneDocument, summary, artifacts }) {
  if (!persistMemory || standaloneDocument || !lease.current() || !artifacts.length) return;
  try {
    await require('./memory').persistEpisode({
      userId, chatId, instruction, summary, store: memoryStore,
      outputNames: artifacts.map(a => a.filename),
    });
  } catch { /* optional memory failures cannot make the caller retry storage */ }
}

module.exports = { withholdCompletion, persistenceOutcome, rememberDelivery };
