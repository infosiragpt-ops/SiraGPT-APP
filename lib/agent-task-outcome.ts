import { statusForAgentStopReason } from "../backend/src/services/agents/react-run-outcome"

type TaskResult = { done?: boolean; error?: unknown; stoppedReason?: unknown }

/** Both saved cards and live frames can end with "done" plus a failed
 * stop reason. Use the server's pure classifier without exposing details. */
export function taskFailure(state?: TaskResult | null): string | undefined {
  if (!state?.done) return
  const code = typeof state.stoppedReason === "string" ? state.stoppedReason.split(":", 1)[0].trim() : ""
  const status = statusForAgentStopReason(code)
  if (status === "cancelled" || code === "cancelled") return "aborted"
  if (code === "tool_outcome_unknown" || code === "queue_outcome_unknown" || code === "write_hash_mismatch") {
    return "Se perdió la confirmación de la acción. Revisa el resultado antes de volver a intentarlo."
  }
  if (state.error) return
  if (code === "model_error" || code === "no_message") return "La tarea se interrumpió antes de completar la respuesta."
  if (code === "verification_failed" || code === "finalized_guard_breaker" || code === "finalized_last_step_guard_override") {
    return "No se pudo verificar el resultado de la tarea."
  }
  if (status === "failed" || ["error", "failed", "timeout", "limit_reached"].includes(code)) {
    return "La tarea terminó sin completar el trabajo."
  }
}

export function withTaskOutcome<T extends TaskResult>(state: T): T {
  const error = taskFailure(state)
  return error && error !== state.error ? { ...state, error } : state
}
