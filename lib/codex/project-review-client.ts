import { authenticatedFetch, captureAuthSession, isAuthSessionCurrent } from "../authenticated-fetch"
import { getSameOriginApiBaseUrl } from "../api-base-url"
import { EDITOR_MAX_BYTES } from "../agentes-coding/editor-merge"
import { projectReviewDescriptor, verifyProjectReview, type ProjectReview } from "./project-review"

// Two UTF-8 files, worst case six bytes per escaped control and a small envelope.
const LIMIT = 12 * EDITOR_MAX_BYTES + 8192

async function boundedBody(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw Error("empty_review")
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  let done = false
  try {
    const length = response.headers.get("content-length")
    if (response.status !== 200 || response.redirected ||
      !/^application\/json\b/i.test(response.headers.get("content-type") || "") ||
      (length != null && (!/^\d+$/.test(length) || Number(length) > LIMIT))) throw Error("invalid_review")
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let bytes = 0
    const parts: string[] = []
    for (;;) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > LIMIT) throw Error("large_review")
      if (chunk.value.length) parts.push(decoder.decode(chunk.value, { stream: true }))
    }
    done = true
    parts.push(decoder.decode())
    return JSON.parse(parts.join(""))
  } finally {
    signal.removeEventListener("abort", cancel)
    if (!done) cancel()
    reader.releaseLock()
  }
}

export async function readProjectReview(review: ProjectReview, signal: AbortSignal, request: typeof fetch = authenticatedFetch) {
  const name = "action" in review ? review.action : "project_write"
  const target = projectReviewDescriptor(review.permissionId, name, review)
  if (!target) throw Error("missing_review")
  const session = captureAuthSession()
  signal.throwIfAborted()
  const response = await request(getSameOriginApiBaseUrl() + "/agent/permission/" + target.permissionId +
    "/project-review?chatId=" + encodeURIComponent(target.chatId), {
    method: "GET", credentials: "include", cache: "no-store", redirect: "error", signal,
  })
  const contents = await verifyProjectReview(target, await boundedBody(response, signal))
  signal.throwIfAborted()
  if (!contents || !isAuthSessionCurrent(session)) throw Error("unverified_review")
  return contents
}
