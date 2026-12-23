import { actionKind, stepOutcome, type ActionKind, type Outcome, type SavedAction } from "./agent-activity"

type Source = Parameters<typeof stepOutcome>[0] & { durationMs?: number }
export type ActivityRow = { number: number; kind: ActionKind; status: Outcome; durationMs?: number }
export type MeasuredRow = ActivityRow & { durationMs: number }

// Rebuild a small projection instead of serializing a step. Args, titles,
// free text, names, IDs, URLs and reasoning must never enter this export.
// Numbers count actions, not internal reasoning or other stream events.
export function activityRows(steps: readonly Source[], extra: readonly SavedAction[]): ActivityRow[] {
  const rows: ActivityRow[] = []
  function add(kind: ActionKind, status: Outcome, duration?: number) {
    rows.push({ number: rows.length + 1, kind, status,
      ...(typeof duration === "number" && Number.isFinite(duration) && duration >= 0
        && duration <= Number.MAX_SAFE_INTEGER ? { durationMs: Math.round(duration) } : {}),
    })
  }
  for (const step of steps) add(actionKind(step.name), stepOutcome(step), step.durationMs)
  // Supplemental rows have passed verifyActivity, including status and kind.
  for (const action of extra) add(action.kind, action.status, action.durationMs)
  return rows
}

export function longestActions(rows: readonly ActivityRow[]) {
  const measured = rows.filter((row): row is MeasuredRow => row.durationMs !== undefined)
  return {
    recorded: measured.length,
    longest: measured.sort((a, b) => b.durationMs - a.durationMs || a.number - b.number).slice(0, 5),
  }
}

type Labels = {
  header: [string, string, string, string]
  kind: (value: ActionKind) => string
  status: (value: Outcome) => string
}

// Only local translations and numbers. Quote all labels even when they
// include separators, and keep unavailable durations distinct from zero.
export function activityCsv(rows: readonly ActivityRow[], labels: Labels) {
  const quote = (text: string) => '"' + text.replaceAll('"', '""') + '"'
  const lines = [labels.header.map(quote).join(",")]
  for (const row of rows) {
    lines.push([row.number, quote(labels.kind(row.kind)), quote(labels.status(row.status)), row.durationMs ?? ""].join(","))
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n"
}
