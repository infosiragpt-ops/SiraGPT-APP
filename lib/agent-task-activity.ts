import { publicActivity } from "../backend/src/services/agents/public-step-labels"
import type { AgentTaskState } from "./agent-task-service"
import { taskFailure } from "./agent-task-outcome"

type RecordedTask = Partial<Pick<AgentTaskState, "done" | "error" | "meta" | "steps" | "checkpoints" | "stoppedReason">>
type Activity = "start" | "resume" | "resumeSearch" | "search" | "read" | "analysis" | "edit" | "create" | "check" | "answer" | "code" | "work" | "prepare" | "memory"
export type TaskAction = { label: Activity; failed: boolean; count: number }

// A saved task may contain model narration, raw tool payloads and internal
// identifiers. Return a closed vocabulary only, never a user or tool string.
function action(tool: string, label: string): Activity {
  const known = !tool && publicActivity(label)
  if (known) return known
  const name = tool || label
  if (/^(?:finalize|final_text|redactando la respuesta|preparando la respuesta)/i.test(name)) return "answer"
  if (/(?:web_search|search_web|buscar en la web|buscando|research|search)/i.test(name)) return "search"
  if (/(?:read_|_read|fetch|open_page|browse|leyendo|lectura)/i.test(name)) return "read"
  if (/(?:verif|valid|revis|audit|check|test|quality_gate|render_preview)/i.test(name)) return "check"
  if (/(?:python|bash|code|exec|script|sandbox|terminal|código)/i.test(name)) return "code"
  if (/(?:create|generat|creando|generando)/i.test(name)) return "create"
  if (/(?:edit|write|replace|update|insert|modif|corrig)/i.test(name)) return "edit"
  if (/(?:an[aá]li|analys|compar|calcul|estudi|planif)/i.test(name)) return "analysis"
  if (/^(?:procesando solicitud|preparando|starting|iniciando)/i.test(name)) return "start"
  return "work"
}

export function recordedTaskActivity(state?: RecordedTask | null): TaskAction[] {
  const rows: TaskAction[] = []
  if (state?.done !== true || state.error || taskFailure(state)
    || typeof state.meta?.taskId !== "string" || !state.meta.taskId.trim()) return rows

  const add = (label: Activity, failed = false) => {
    const prev = rows.at(-1)
    if (prev?.label === label && prev.failed === failed) prev.count++
    else rows.push({ label, failed, count: 1 })
  }
  const restored = Array.isArray(state.checkpoints)
    ? state.checkpoints.find(cp => cp?.status === "resumed") : undefined
  if (restored) add(restored.resumedWebSearch === true ? "resumeSearch" : "resume")
  if (!Array.isArray(state.steps)) return rows
  for (const step of state.steps) {
    if (!step || (step.status !== "done" && step.status !== "error")) continue
    const label = typeof step.label === "string" ? step.label.slice(0, 160) : ""
    const calls = Array.isArray(step.toolCalls) ? step.toolCalls.filter(call => typeof call?.tool === "string" && call.tool) : []
    if (calls.length) {
      for (const call of calls) {
        add(action(call.tool.slice(0, 100), ""), call.output?.ok === false || (step.status === "error" && call.output?.ok !== true))
      }
    } else if (label) add(action("", label), step.status === "error")
  }
  return rows
}
