import { inspectWorkspace, type AgentWorkspace } from "./tools"

export type WorkspaceRequest =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; error: string }

const invalid = { ok: false, status: 400, error: "invalid_request" } as const
const tooLarge = { ok: false, status: 413, error: "input_too_large" } as const

export async function boundedWorkspaceRequest(request: Request, maxBytes: number): Promise<WorkspaceRequest> {
  if (!request.body) return invalid
  if (Number(request.headers.get("content-length")) > maxBytes) return tooLarge
  const reader = request.body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let text = ""
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        void reader.cancel().catch(() => {})
        return tooLarge
      }
      text += decoder.decode(value, { stream: true })
    }
    const body = JSON.parse(text + decoder.decode())
    return body && typeof body === "object" && !Array.isArray(body) ? { ok: true, body } : invalid
  } catch {
    return invalid
  } finally {
    reader.releaseLock()
  }
}

export function workspaceIndex(workspace: AgentWorkspace) {
  const { entries, size, revision } = inspectWorkspace(workspace)
  return { files: [...entries.keys()], size, revision, session_id: workspace.sessionId }
}

// Only one run per workspace in this Node process. The temporary project
// directory is local to this instance, not a distributed job store.
const busy = new Set<string>()

export function claimWorkspace(workspace: AgentWorkspace) {
  if (busy.has(workspace.root)) return null
  busy.add(workspace.root)
  return () => busy.delete(workspace.root)
}
