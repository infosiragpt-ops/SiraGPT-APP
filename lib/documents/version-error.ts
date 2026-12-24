import { isTrustedSiraApiUrl } from "../authenticated-fetch"
import { DocumentProblem } from "./model"

export type VersionProblem = "versionInvalid" | "versionUnavailable" | "artifactLimit"

export function isVersionProblem(value: unknown): value is VersionProblem {
  return value === "versionInvalid" || value === "versionUnavailable" || value === "artifactLimit"
}

// A conversion can also return 409. Only the typed delivery response means
// that we must stop before opening a different renderer or a cached source.
export function versionProblem(status: number, details: unknown): VersionProblem | undefined {
  if (!details || typeof details !== "object" || !("code" in details)) return
  if (status === 409 && details.code === "DOCUMENT_VERSION_INVALID") return "versionInvalid"
  if ([404, 409, 502, 503].includes(status) && details.code === "DOCUMENT_VERSION_UNAVAILABLE") return "versionUnavailable"
  if (status === 413 && details.code === "ARTIFACT_SIZE_LIMIT") return "artifactLimit"
}

export function isVersionAsset(url: string, apiBase?: string) {
  if (!isTrustedSiraApiUrl(url, apiBase)) return false
  try {
    return /^\/api\/agent\/artifact\/[a-f0-9]{6,40}(?:\/preview\.(?:pdf|data))?$/i.test(new URL(url, "http://localhost").pathname)
  } catch { return false }
}

// The contract is a small JSON error. Bound the copy and release both
// branches if the user leaves while the server is still writing it.
async function errorDetails(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.clone().body?.getReader()
  if (!reader) return
  const stop = () => { void reader.cancel().catch(() => {}) }
  const abort = () => { stop(); void response.body?.cancel().catch(() => {}) }
  signal.addEventListener("abort", abort, { once: true })
  try {
    const decoder = new TextDecoder()
    let text = "", size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return JSON.parse(text + decoder.decode())
      size += value.byteLength
      if (size > 8192) { stop(); return }
      text += decoder.decode(value, { stream: true })
    }
  } catch { return }
  finally {
    signal.removeEventListener("abort", abort)
    reader.releaseLock()
  }
}

/** Preserve unrecognized response bodies for their normal caller, including
 * statistical preview errors. Never display a storage message, path or URL. */
export async function checkedVersionResponse(response: Response, url: string, signal: AbortSignal, apiBase?: string) {
  if (response.ok || ![404, 409, 413, 502, 503].includes(response.status) || !isVersionAsset(url, apiBase)
    || !response.headers.get("content-type")?.toLowerCase().includes("application/json")) return response
  signal.throwIfAborted()
  const details = await errorDetails(response, signal)
  signal.throwIfAborted()
  const problem = versionProblem(response.status, details)
  if (problem) {
    void response.body?.cancel().catch(() => {})
    throw new DocumentProblem(problem)
  }
  return response
}
