/** Live and reloaded turns use the same vocabulary, including older records
 * that carried only stoppedReason (backend agent-harness/trace-values). */
export function agentOutcome(run: { status?: string; stoppedReason?: string | null; interrupted?: boolean }): "completed" | "failed" | "cancelled" | "interrupted" {
  if (run.interrupted || run.status === "interrupted") return "interrupted"
  if (run.status === "failed" || run.status === "cancelled") return run.status
  if (/^(?:aborted|cancelled|cancelled_by_user|canceled|interrupted)$/.test(run.stoppedReason || "")) return "interrupted"
  if (run.stoppedReason && !/^(?:completed|finalized|plain_text_finalize|done|final)$/.test(run.stoppedReason)) return "failed"
  if (run.status && run.status !== "completed") return "interrupted"
  return "completed"
}
