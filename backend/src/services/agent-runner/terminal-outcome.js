'use strict';

const LIMIT_MESSAGES = Object.freeze({
  renderer_resource_limit: 'El proceso de verificación del documento se interrumpió o agotó sus recursos. Detuve la entrega sin regenerar el archivo.',
  turn_deadline: 'Se agotó el tiempo disponible para este turno. Comprueba el chat antes de volver a enviarlo.',
  turn_wall: 'Se agotó el tiempo máximo del turno antes de verificar el resultado.',
  tool_timeout: 'La herramienta agotó su tiempo antes de iniciar la acción.',
  tool_outcome_unknown: 'Se perdió la confirmación de la acción. Comprueba el resultado antes de repetirla.',
  error_budget: 'El turno alcanzó el límite de pasos fallidos. Se detuvo antes de iniciar otra acción.',
  credit_ceiling: 'El turno alcanzó el límite de consumo solicitado. Se detuvo antes de continuar.',
});

// These conditions end the entire document turn, including any no-output
// retries. A transport failure may have happened after a real side effect.
const TERMINAL_TOOL_FAILURES = Object.freeze({
  exception: 'Un error inesperado impidió confirmar el resultado del trabajo. Comprueba el chat antes de volver a enviarlo.',
  E_QUOTA: 'Este chat tiene demasiadas ediciones pendientes. Espera a que terminen antes de continuar.',
  orchestration_conflict: 'Este trabajo ya está en curso en el chat. Espera a que termine.',
  queue_outcome_unknown: 'Se perdió la confirmación del trabajo. Comprueba el chat antes de volver a enviarlo.',
  ...LIMIT_MESSAGES,
  loop_fingerprint_cut: 'El agente repitió la misma acción sin avanzar. Detuve el turno antes de repetirla de nuevo.',
  loop_oscillation_cut: 'El agente alternó las mismas acciones sin avanzar. Detuve el turno.',
  tool_cycle: 'Detecté una secuencia de acciones repetidas. Detuve el turno.',
  too_many_tools: 'Se alcanzó el límite de acciones. El trabajo quedó sin verificar.',
  subtask_no_progress: 'El agente se detuvo tras tres pasos fallidos seguidos. Comprueba el último resultado.',
  tool_dead_letter: 'La misma herramienta falló varias veces. Detuve el turno sin entregar archivos incompletos.',
  tool_retry_exhausted: 'La herramienta agotó sus reintentos. Comprueba el último resultado antes de continuar.',
  fence_conflict: 'Otro proceso está atendiendo esta tarea. Espera a que termine antes de continuar.',
  loop_stall: 'El agente dejó de recibir resultados. Detuve el turno antes de repetir el trabajo.',
  ttfb_abort: 'El modelo tardó demasiado en responder. Detuve el turno.',
  max_iterations: 'No pude verificar la entrega porque el agente agotó sus pasos. Revisa la última acción antes de continuar.',
  verification_unavailable: 'No se pudo abrir la vista previa para verificar el archivo. La entrega quedó pendiente.',
  selected_files_unavailable: 'No pude abrir todos los archivos seleccionados. Vuelve a adjuntarlos para continuar con esos originales.',
  turn_wall: 'El agente agotó el tiempo máximo del turno antes de terminar y verificar el archivo.',
  wall_clock: 'El agente agotó el tiempo máximo del turno antes de terminar y verificar el archivo.',
  tool_repair_exhausted: 'Faltaban datos válidos para ejecutar la herramienta. Detuve el turno.',
  token_budget: 'Este turno alcanzó el presupuesto de tokens. Se detuvo sin iniciar otra generación.',
  token_usage_unavailable: 'No pude verificar el consumo de tokens. Detuve el turno antes de continuar.',
});

// Callers may try a different editor on the original for ordinary no-output
// failures. A stop condition, uncertain effect or incomplete storage receipt
// must end this exact turn on HTTP, in the chat and in background tasks.
function terminalOutcome(result) {
  if (!result || result.ok === true) return null;
  const reason = result.stoppedReason;
  if (Object.hasOwn(TERMINAL_TOOL_FAILURES, reason)) return TERMINAL_TOOL_FAILURES[reason];
  if (reason === 'budget_exceeded') return 'Se agotó el presupuesto del turno. Detuve las acciones pendientes.';
  if (['artifact_persistence_failed', 'artifact_persistence_partial', 'requested_artifact_missing'].includes(reason)) {
    return result.summary || 'No pude confirmar la entrega completa. Comprueba el chat antes de volver a enviarlo.';
  }
  if (result.retryable === false) return 'No se confirmó el trabajo. Comprueba el chat antes de volver a enviarlo.';
  return null;
}

module.exports = { LIMIT_MESSAGES, TERMINAL_TOOL_FAILURES, terminalOutcome };
