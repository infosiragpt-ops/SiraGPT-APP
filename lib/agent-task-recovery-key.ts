import type { QueuedLaunch } from "./chat/queued-launch"

// Match the server's computeBodyHash over the *wire* payload, including
// the validated trims. Omitted JS fields must not affect replay identity.
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]"
  const object = value as Record<string, unknown>
  return "{" + Object.keys(object).sort().map(k => JSON.stringify(k) + ":" + canonical(object[k])).join(",") + "}"
}

export async function launchDigest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(value))
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("")
}

type TaskLaunch = Exclude<QueuedLaunch, { kind: "document-edit" }>

export async function taskLaunchReceipt(endpoint: string, serialized: string): Promise<TaskLaunch | null> {
  if (!globalThis.crypto?.subtle) return null
  const kind = endpoint === "/agent/task" ? "task" : endpoint === "/agent/document-cycle" ? "document-cycle" : null
  if (!kind) return null
  const { idempotencyKey, ...payload } = JSON.parse(serialized)
  if (typeof idempotencyKey !== "string" || !idempotencyKey || typeof payload.chatId !== "string" ||
      !payload.chatId.trim() || payload.scopeMode === "global") return null
  const keys = kind === "task" ? ["goal", "displayGoal", "systemContract"] : ["topic", "code"]
  for (const key of ["chatId", ...keys]) {
    if (typeof payload[key] === "string") payload[key] = payload[key].trim()
  }
  if (kind === "task" && Array.isArray(payload.files)) {
    payload.files = payload.files.map((item: unknown) => typeof item === "string" ? item.trim() : item)
  }
  const [keyHash, requestHash] = await Promise.all([launchDigest(idempotencyKey), launchDigest(payload)])
  return { kind, chatId: payload.chatId, keyHash, requestHash }
}

export function taskLaunchPath({ kind, chatId, keyHash, requestHash }: TaskLaunch) {
  const params = new URLSearchParams({ kind, chatId, keyHash, requestHash })
  return "/agent/task-launch?" + params.toString()
}

export async function taskLaunchLookupPath(endpoint: string, serialized: string): Promise<string | null> {
  const receipt = await taskLaunchReceipt(endpoint, serialized)
  return receipt && taskLaunchPath(receipt)
}
