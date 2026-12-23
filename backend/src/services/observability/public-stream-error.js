'use strict';

const metrics = require('../../utils/metrics');
const { isConfirmedAgentStopReason } = require('../agents/react-run-outcome');
const { TERMINAL_TOOL_FAILURES } = require('../agent-runner/terminal-outcome');
const { getRequestId } = require('../../middleware/request-id');

metrics.registerCounter('siragpt_stream_failures_total', {
  help: 'Sanitized streaming failures by bounded backend surface and stable public code',
  labels: ['surface', 'code'],
  maxSeries: 64,
});

const RULES = [
  {
    code: 'aborted',
    retryable: true,
    matches: (error, text) => error?.name === 'AbortError' || /\babort(?:ed)?\b/i.test(text),
    message: 'La operación fue cancelada.',
  },
  {
    code: 'timeout',
    retryable: true,
    matches: (error, text) => error?.name === 'TimeoutError' || /timeout|timed out|etimedout/i.test(text),
    message: 'La operación tardó demasiado. Inténtalo nuevamente.',
  },
  {
    code: 'rate_limited',
    retryable: true,
    matches: (error, text) => Number(error?.status) === 429 || /\b429\b|rate.?limit|too many requests/i.test(text),
    message: 'El servicio está procesando muchas solicitudes. Inténtalo en unos segundos.',
  },
  {
    code: 'provider_unavailable',
    retryable: true,
    matches: (error, text) => Number(error?.status) >= 500 || /econnreset|econnrefused|service unavailable|provider unavailable/i.test(text),
    message: 'El proveedor no está disponible temporalmente.',
  },
  {
    code: 'persistence_failed',
    retryable: true,
    matches: (error) => String(error?.code || '').toUpperCase() === 'PERSISTENCE_FAILED',
    message: 'El archivo se generó, pero no pudo guardarse en la conversación. Puedes descargarlo ahora o reintentar.',
  },
  {
    code: 'validation_failed',
    retryable: false,
    matches: (error) => /validation/i.test(String(error?.code || '')),
    message: 'La solicitud o el resultado no superó la validación.',
  },
  {
    code: 'loop_fingerprint_cut',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'loop_fingerprint_cut',
    message: 'El agente repitió la misma huella de herramienta. Corté el bucle.',
  },
  {
    code: 'subtask_no_progress',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'subtask_no_progress',
    message: 'El sub-trabajo no avanzó. Lo detuve para no girar en vacío.',
  },
  {
    code: 'sse_resume_ahead',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'sse_resume_ahead',
    message: 'Last-Event-ID está por delante de la cabeza. Reinicio el replay.',
  },
  {
    code: 'sandbox_timeout_cleanup',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'sandbox_timeout_cleanup',
    message: 'El sandbox expiró. Limpié el directorio de trabajo.',
  },
  {
    code: 'credit_cancel_partial',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'credit_cancel_partial',
    message: 'Contabilicé tokens parciales del turno cancelado. No cobré de más.',
  },
  {
    code: 'ckpt_rollback_timeout',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'ckpt_rollback_timeout',
    message: 'La escritura expiró. Revertí al checkpoint anterior.',
  },
  {
    code: 'ckpt_skip_unchanged',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'ckpt_skip_unchanged',
    message: 'Salté el checkpoint: el archivo no cambió.',
  },
  {
    code: 'loop_oscillation_cut',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'loop_oscillation_cut',
    message: 'El agente alternó las mismas dos herramientas. Corté el bucle.',
  },
  {
    code: 'tool_transient_retry',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'tool_transient_retry',
    message: 'La herramienta falló de forma transitoria. Reintento con espera.',
  },
  {
    code: 'sse_replay_resume',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'sse_replay_resume',
    message: 'Reanudé el SSE desde Last-Event-ID sin reejecutar el turno.',
  },
  {
    code: 'session_queue_gap',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'session_queue_gap',
    message: 'Falta un seq en la cola de sesión. Espero el hueco.',
  },
  {
    code: 'credit_error_settle',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'credit_error_settle',
    message: 'Asenté el uso real del turno con error. No cobré de más.',
  },
  {
    code: 'credit_pre_token',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'credit_pre_token',
    message: 'No cobré: el stream se cortó antes del primer token.',
  },
  {
    code: 'write_syntax_revert',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'write_syntax_revert',
    message: 'La escritura dejó sintaxis inválida. Restauré el original.',
  },
  {
    code: 'diff_markers',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'diff_markers',
    message: 'El diff no trae marcadores ---/+++. No lo apliqué.',
  },
  {
    code: 'credit_ledger_settle',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'credit_ledger_settle',
    message: 'Asenté el ledger de créditos del turno con error. No cobré de más.',
  },
  {
    code: 'queue_wait',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'queue_wait',
    message: 'La cola de generate esperó más de 60 s. Reintenta en unos segundos.',
  },
  {
    code: 'file_changed',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'file_changed',
    message: 'El archivo cambió desde la lectura. No apliqué el edit.',
  },
  {
    code: 'sse_id_backwards',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'sse_id_backwards',
    message: 'Last-Event-ID va hacia atrás. Rechacé el cursor.',
  },
  {
    code: 'ttfb_abort',
    retryable: true,
    matches: (error) => String(error?.code || '') === 'ttfb_abort',
    message: 'El modelo no envió el primer byte a tiempo. Cancelé el turno.',
  },
  {
    code: 'credit_ledger_complete',
    retryable: false,
    matches: (error) => String(error?.code || '') === 'credit_ledger_complete',
    message: 'Cerré el ledger de créditos con el uso real. No cobré de más.',
  },
];

// A structured terminal condition must win over incidental words such as
// "timeout" or a 5xx transport status. Do not infer that a write is safe
// to submit again. Only expose this bounded set of public diagnoses.
const STOP_MESSAGES = new Map(Object.entries({
  ...TERMINAL_TOOL_FAILURES,
  // Search and document tools share this code. Only the document runner
  // knows whether the limit actually came from pending edits.
  E_QUOTA: 'Se alcanzó el límite de esta operación. Revisa la cuota disponible antes de continuar.',
  E_PROVIDER: 'El servicio no pudo completar la operación. Comprueba el resultado antes de continuar.',
  E_PARAMS: 'Revisa los datos de la solicitud.',
  private_or_url_query: 'Usa solo términos públicos de búsqueda, sin datos privados ni direcciones web.',
  E_TIMEOUT: 'La herramienta agotó el tiempo disponible. Comprueba el resultado antes de continuar.',
  circuit_open: 'El servicio está en pausa tras varios fallos. Comprueba el último resultado antes de continuar.',
  loop_cut: 'El agente repitió la misma acción sin avanzar. Se detuvo el turno.',
  budget_exceeded: 'Se agotó el presupuesto del turno.',
  tool_args_invalid: 'El agente no pudo preparar los datos de la herramienta.',
  schema_invalid: 'Los datos no cumplen los requisitos de la herramienta.',
  coercion_rejected: 'Los argumentos superan el límite de la herramienta.',
  checkpoint_missing: 'No se encontró el punto de recuperación.',
  checkpoint_expired: 'El punto de recuperación caducó.',
  resume_conflict: 'Otra sesión está reanudando esta tarea.',
  fence_expired: 'La sesión perdió el control de la tarea. Comprueba el resultado antes de continuar.',
  gzip_version: 'El formato del punto de recuperación no es compatible.',
  sandbox_killed: 'El entorno de ejecución se cerró antes de confirmar el resultado.',
  dlq_poison: 'La herramienta falló varias veces y se detuvieron los intentos.',
  pgvector_failed: 'No se pudo completar la búsqueda en la memoria.',
  retrieve_memory_failed: 'No se pudieron consultar los recuerdos guardados.',
  write_hash_mismatch: 'El archivo guardado no coincide con la versión prevista. Revísalo antes de continuar.',
}));
const BY_CODE = new Map(RULES.map(rule => [rule.code, rule]));
const UNCONFIRMED = new Set(['tool_outcome_unknown', 'queue_outcome_unknown', 'write_hash_mismatch']);

function terminalCode(...codes) {
  return codes.find(code => UNCONFIRMED.has(code)) ?? codes.find(code => STOP_MESSAGES.has(code));
}

function classifyPublicStreamError(error) {
  const code = terminalCode(error?.code, error?.errorCode, error?.error?.code, error?.error)
    ?? (typeof error?.code === 'string' ? error.code : '');
  if (code === 'E_TIMEOUT' && (error.error === 'session_circuit_open' || error.error === 'tool_circuit_open')) {
    return { code, retryable: false, message: 'La herramienta está en pausa tras varios fallos. Comprueba el último resultado antes de continuar.' };
  }
  if (STOP_MESSAGES.has(code)) return { code, message: STOP_MESSAGES.get(code), retryable: false };
  if (code === 'CIRCUIT_OPEN' || error?.name === 'CircuitOpenError' || error?.name === 'CircuitBreakerError') {
    return { code: 'circuit_open', retryable: false, message: STOP_MESSAGES.get('circuit_open') };
  }
  const text = String(error?.message || error || '');
  const rule = BY_CODE.get(code.toLowerCase()) || RULES.find(candidate => candidate.matches(error, text));
  if (rule?.retryable && error?.retryable === false) {
    return { code: rule.code, retryable: false, message: 'No repitas la operación sin comprobar el resultado.' };
  }
  return rule || {
    code: 'internal_error',
    retryable: false,
    message: 'La operación no pudo completarse.',
  };
}

function buildPublicStreamError(error, { req = null, surface = 'unknown', traceId = null } = {}) {
  const classification = classifyPublicStreamError(error);
  const requestId = getRequestId(req);
  const payload = {
    code: classification.code,
    message: classification.message,
    error: classification.message,
    retryable: classification.retryable,
    ...(requestId ? { requestId } : {}),
    ...(traceId ? { traceId: String(traceId) } : {}),
  };
  metrics.counter('siragpt_stream_failures_total', {
    surface: String(surface || 'unknown'),
    code: classification.code,
  });
  return payload;
}

function sanitizePublicStoppedReason(reason) {
  if (isConfirmedAgentStopReason(reason)) return 'completed';
  const value = typeof reason === 'string' ? reason.split(':', 1)[0].trim().toLowerCase() : '';
  if (/^(?:loop_cut|loop_fingerprint_cut|loop_oscillation_cut|budget_exceeded|credit_ceiling|token_budget|error_budget|too_many_tools)$/.test(value)) return 'limit_reached';
  if (/^(?:turn_wall|turn_deadline|wall_clock|loop_stall|ttfb_abort)$/.test(value)) return 'timeout';
  if (/abort|cancel/.test(value)) return 'cancelled';
  if (/timeout|timed.?out|runtime_budget/.test(value)) return 'timeout';
  if (/max_(?:steps|iterations)|limit|budget_exhausted/.test(value)) return 'limit_reached';
  if (/tool_unavailable/.test(value)) return 'tool_unavailable';
  // A degraded answer, an invalid call or an unknown future reason is
  // never evidence that a tool, a step or the entire task succeeded.
  return 'failed';
}

function sanitizePublicStreamEvent(value, context = {}, depth = 0) {
  if (value == null || typeof value !== 'object') return value;
  if (depth > 6) return null;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePublicStreamEvent(item, context, depth + 1));
  }
  const output = {};
  let failure;
  for (const [key, entry] of Object.entries(value)) {
    // Rebuild these fields with their error, regardless of property order.
    if ((key === 'errorCode' && value.error) || (key === 'lastErrorCode' && value.lastError)) continue;
    if (key === 'stoppedReason') {
      output[key] = sanitizePublicStoppedReason(entry);
      continue;
    }
    if ((key === 'error' || key === 'lastError') && entry) {
      const reason = typeof entry === 'string' ? entry : entry.error;
      // A missing receipt overrides stale transport diagnostics, including
      // those in an actual Error instance. Never mutate the original error.
      const code = terminalCode(entry.code, entry.errorCode, value[key + 'Code'], value.code, reason)
        ?? entry.code ?? value[key + 'Code'] ?? value.code;
      const publicError = buildPublicStreamError({
        code, name: entry.name, status: entry.status, error: reason,
        retryable: entry.retryable !== false && value.retryable !== false,
        message: entry.message || reason || 'stream failure',
      }, context);
      output[key] = typeof entry === 'object' ? publicError : publicError.message;
      if (typeof entry !== 'object' || Object.hasOwn(value, key + 'Code')) output[key + 'Code'] = publicError.code;
      if (key === 'error') failure = publicError;
      continue;
    }
    output[key] = sanitizePublicStreamEvent(entry, context, depth + 1);
  }
  if (failure) {
    if (Object.hasOwn(value, 'message')) output.message = failure.message;
    if (Object.hasOwn(value, 'code')) output.code = failure.code;
    if (!failure.retryable) output.retryable = false;
  }
  return output;
}

module.exports = {
  buildPublicStreamError,
  classifyPublicStreamError,
  sanitizePublicStoppedReason,
  sanitizePublicStreamEvent,
};
