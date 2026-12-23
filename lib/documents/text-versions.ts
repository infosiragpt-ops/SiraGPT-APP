import { getSameOriginApiBaseUrl } from "../api-base-url"
import { authenticatedFetch, isAuthSessionCurrent, type AuthSessionSnapshot } from "../authenticated-fetch"
import { checkText } from "./model"
import { originalSource, type OriginalSource } from "./original"

export type TextVersion = Readonly<{ id: string; version: number; createdAt: string }>
export type VersionIndex = Readonly<{ versions: TextVersion[]; latestVersion: number; truncated: boolean }>
export type TextChange = Readonly<{ content: string; requestId: string; expectedVersion: number }>
export class VersionProblem extends Error {
  constructor(readonly code: "conflict" | "rejected" | "unknown" | "invalid" | "size") { super(code) }
}

function verify(ok: unknown): asserts ok {
  if (!ok) throw new VersionProblem("unknown")
}

function record(obj: unknown): Record<string, unknown> {
  verify(obj && typeof obj === "object" && !Array.isArray(obj))
  return obj as Record<string, unknown>
}

function ordinal(num: unknown): num is number {
  return typeof num === "number" && Number.isSafeInteger(num) && num >= 0 && num <= 2147483647
}

const manualId = /^text-[a-f0-9]{64}$/
function versionOf(input: unknown): TextVersion {
  const { id, version, createdAt } = record(input)
  verify(typeof id === "string" && /^[\w-]{1,128}$/.test(id) && ordinal(version) && version > 0 &&
    typeof createdAt === "string" && createdAt.length < 50 && Number.isFinite(Date.parse(createdAt)))
  return { id, version, createdAt }
}

function indexOf(data: Record<string, unknown>): VersionIndex {
  const { latestVersion, truncated } = data
  verify(ordinal(latestVersion) && typeof truncated === "boolean" &&
    Array.isArray(data.versions) && data.versions.length <= 30)
  const versions = data.versions.map(versionOf)
  verify(versions.every((v, i) => v.version <= latestVersion && (!i || v.version < versions[i - 1].version)) &&
    new Set(versions.map(v => v.id)).size === versions.length)
  return { latestVersion, versions, truncated }
}

// Enforce a ceiling on decompressed JSON. A stalled stream must be cancellable
// even after fetch has already resolved with the response headers.
async function readBody(response: Response, limit: number, signal: AbortSignal) {
  const reader = response.body?.getReader()
  verify(reader)
  const stop = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", stop, { once: true })
  try {
    verify(/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") || "") &&
      !response.headers.has("content-range"))
    const utf8 = new TextDecoder("utf-8", { fatal: true })
    let bytes = 0
    const parts: string[] = []
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      verify(bytes <= limit)
      parts.push(utf8.decode(value, { stream: true }))
    }
    signal.throwIfAborted()
    parts.push(utf8.decode())
    return record(JSON.parse(parts.join("")))
  } finally {
    signal.removeEventListener("abort", stop)
    stop()
    reader.releaseLock()
  }
}

function validate(change: TextChange) {
  const { expectedVersion, requestId, content } = change
  if (!ordinal(expectedVersion) || expectedVersion === 2147483647 ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(requestId) ||
      typeof content !== "string" || !content.trim()) throw new VersionProblem("invalid")
  checkText(content)
  // Match the global JSON ingress guard, including quotes and escapes.
  if (new TextEncoder().encode(JSON.stringify(change)).length > 1_048_576) throw new VersionProblem("size")
}

/**
 * Only the attachment that supplied the original bytes may receive a manual
 * text version. The session is captured before opening the original stream.
 * Keep this object, its pending text and its nonce in the mounted editor.
 */
export function textHistory(source: OriginalSource, session: AuthSessionSnapshot, request = authenticatedFetch) {
  const { name, reference: fileId } = source
  if (!/\.(txt|md|markdown)$/i.test(name) || fileId.startsWith("artifact:") ||
      originalSource({ name, id: fileId })?.reference !== fileId) return

  const current = () => isAuthSessionCurrent(session)
  async function call(path: string, signal: AbortSignal, change?: TextChange) {
    signal.throwIfAborted()
    // Use the UI's /api rewrite even in local development, so a configured
    // public API host cannot receive an attachment's text.
    const base = getSameOriginApiBaseUrl("/api")
    if (!current()) throw new VersionProblem("rejected")
    const response = await request(base + "/files/" + fileId + "/" + path, {
      method: change ? "POST" : "GET", signal, credentials: "same-origin", redirect: "error", cache: "no-store",
      ...(change ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) } : {}),
    }, { csrfSignal: signal, singleDispatch: true, retryTransient: false })
    if (response.redirected || !current() || signal.aborted ||
        !(response.status === 200 || (change && response.status === 201))) {
      void response.body?.cancel().catch(() => {})
      if (!response.redirected && current() && !signal.aborted) {
        if (response.status === 409) throw new VersionProblem("conflict")
        if (response.status === 413) throw new VersionProblem("size")
        if ([400, 401, 403, 404, 422, 429].includes(response.status)) throw new VersionProblem("rejected")
      }
      throw new VersionProblem("unknown")
    }
    const data = await readBody(response, path.endsWith("/content") ? 12_100_000 : 100_000, signal)
    verify(current() && !signal.aborted && data.fileId === fileId)
    return data
  }

  async function read(version: TextVersion, signal: AbortSignal) {
    const { id } = versionOf(version)
    const data = await call("versions/" + id + "/content", signal)
    const row = record(data.version)
    verify(row.id === id && row.version === version.version && typeof row.content === "string" && row.content.trim())
    checkText(row.content, 2_000_000)
    return row.content
  }

  async function confirm(change: TextChange, raw: unknown, signal: AbortSignal) {
    try {
      const row = versionOf(raw)
      verify(manualId.test(row.id) && row.version === change.expectedVersion + 1)
      verify(await read(row, signal) === change.content && current() && !signal.aborted)
      return row
    } catch {
      // Once a write may have succeeded, even a 404 from the verifier is
      // ambiguous. Never turn it into permission to create another version.
      throw new VersionProblem("unknown")
    }
  }

  return {
    current,
    async list(signal: AbortSignal) {
      return indexOf(await call("text-versions", signal))
    },
    read,
    async save(change: TextChange, signal: AbortSignal) {
      validate(change)
      const data = await call("edit", signal, change)
      verify(data.requestId === change.requestId)
      return confirm(change, data.version, signal)
    },
    async check(change: TextChange, signal: AbortSignal) {
      validate(change)
      const data = await call("text-versions?requestId=" + change.requestId, signal)
      verify(data.requestId === change.requestId)
      const index = indexOf(data)
      const receipt = await confirm(change, data.receipt, signal)
      verify(receipt.version <= index.latestVersion && index.versions.every(v =>
        (v.version !== receipt.version && v.id !== receipt.id) ||
        (v.id === receipt.id && v.version === receipt.version)))
      return { receipt, index }
    },
  }
}

export type TextHistory = NonNullable<ReturnType<typeof textHistory>>
