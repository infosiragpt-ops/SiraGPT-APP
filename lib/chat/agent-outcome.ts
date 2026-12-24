// The turn did its part: the work goes on in the background, or connecting
// GitHub is the user's step. Older records saved these as a failure.
const HANDED_OFF = /^(?:media_delivery_handoff|github_connection_required)$/

/** Live and reloaded turns use the same vocabulary, including older records
 * that carried only stoppedReason (backend agent-harness/trace-values). */
export function agentOutcome(run: { status?: string; stoppedReason?: string | null; interrupted?: boolean }): "completed" | "failed" | "cancelled" | "interrupted" {
  if (run.interrupted || run.status === "interrupted") return "interrupted"
  if (HANDED_OFF.test(run.stoppedReason || "")) return "completed"
  if (run.status === "failed" || run.status === "cancelled") return run.status
  if (/^(?:aborted|cancelled|cancelled_by_user|canceled|interrupted)$/.test(run.stoppedReason || "")) return "interrupted"
  if (run.stoppedReason && !/^(?:completed|finalized|plain_text_finalize|done|final)$/.test(run.stoppedReason)) return "failed"
  if (run.status && run.status !== "completed") return "interrupted"
  return "completed"
}
