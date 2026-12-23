import { authenticatedFetch, captureAuthSession, isAuthSessionCurrent } from "../../authenticated-fetch"
import type { CodexAccess, CodexHealth } from "./types"

const BASE = `${(process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api").replace(/\/+$/, "")}/codex`

function authHeaders(): Record<string, string> {
  const token = typeof window !== "undefined" ? localStorage.getItem("auth-token") : null
  return { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

export type CodexRequestInit = RequestInit & { timeoutMs?: number; singleDispatch?: boolean; preserveReadFailure?: boolean }

export function arrayOrEmpty<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

function boundedRequestSignal(
  externalSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!externalSignal) return timeoutSignal

  const anySignal = (
    AbortSignal as typeof AbortSignal & {
      any?: (signals: AbortSignal[]) => AbortSignal
    }
  ).any
  if (anySignal) return anySignal([externalSignal, timeoutSignal])

  // Compatibility fallback for browsers that have AbortSignal.timeout() but
  // not AbortSignal.any(): either user cancellation or the hard deadline wins.
  const controller = new AbortController()
  const finish = (source: AbortSignal) => {
    externalSignal.removeEventListener("abort", onCancel)
    timeoutSignal.removeEventListener("abort", onTimeout)
    controller.abort(source.reason)
  }
  const onCancel = () => finish(externalSignal)
  const onTimeout = () => finish(timeoutSignal)
  if (externalSignal.aborted) onCancel()
  else if (timeoutSignal.aborted) onTimeout()
  else {
    externalSignal.addEventListener("abort", onCancel, { once: true })
    timeoutSignal.addEventListener("abort", onTimeout, { once: true })
  }
  return controller.signal
}

export async function requestCodex<T>(path: string, init?: CodexRequestInit): Promise<T> {
  // A hung backend must never freeze the composer's busy latch: every JSON
  // call gets a hard timeout (SSE streaming goes through run-stream.ts, not
  // req(), so this is safe globally). Preview startup is the exception: the
  // backend may legitimately wait up to 90s for a cold install, so that caller
  // opts into a larger bounded timeout.
  const { timeoutMs = 20_000, singleDispatch, preserveReadFailure, ...requestInit } = init || {}
  const headers = authHeaders()
  const request = {
    credentials: "include" as const,
    headers,
    ...requestInit,
    signal: boundedRequestSignal(requestInit.signal, timeoutMs),
  }
  const { signal } = request
  if (signal.aborted) throw signal.reason
  // The refresh flight may be shared with another tab or call. A cancelled
  // editor must release its own wait even if that operation is still running.
  let cancel!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason ?? new DOMException("Cancelled", "AbortError"))
    signal.addEventListener("abort", cancel, { once: true })
  })
  try {
    const session = captureAuthSession()
    const res = await Promise.race([
      authenticatedFetch(`${BASE}${path}`, request, { singleDispatch, csrfSignal: signal }), cancelled,
    ])
    if (signal.aborted) throw signal.reason
    const body = await Promise.race([res.json().catch((error: unknown) => {
      // A dropped body is still a transport failure even after 200 headers.
      // Never turn a rejected grant or a malformed JSON document into one.
      if (preserveReadFailure && res.status === 200 && error instanceof TypeError &&
        !signal.aborted && captureAuthSession().epoch === session.epoch) throw error
      return {}
    }), cancelled])
    if (signal.aborted) throw signal.reason
    if (captureAuthSession().epoch !== session.epoch) throw new DOMException("Session changed", "AbortError")
    if (singleDispatch && res.status === 403 && !headers.Authorization && isAuthSessionCurrent(session) &&
      (body?.error === "csrf_invalid" || body?.code === "csrf_invalid")) {
      // The write has already been rejected. A best-effort token warm-up
      // for the next explicit save must not replace that response on abort.
      await Promise.race([authenticatedFetch.csrfManager.getToken(true, signal), cancelled]).catch(() => null)
    }
    if (!res.ok) throw Object.assign(new Error(body?.message || body?.error || `codex http ${res.status}`), { status: res.status, body })
    return body as T
  } finally {
    signal.removeEventListener("abort", cancel)
  }
}

export function codexErrorCode(error: unknown): string | null {
  const candidate = error as {
    code?: unknown
    body?: { error?: unknown; code?: unknown }
    status?: unknown
  } | null
  if (typeof candidate?.code === "string" && candidate.code.trim()) return candidate.code.trim()
  if (typeof candidate?.body?.error === "string" && candidate.body.error.trim()) return candidate.body.error.trim()
  if (typeof candidate?.body?.code === "string" && candidate.body.code.trim()) return candidate.body.code.trim()
  return candidate?.status === 404 ? "project_not_found" : null
}

export function codexIdentityIssue(
  error: unknown,
  fallbackCode = "company_association_unavailable",
): { code: string; message: string } {
  const code = codexErrorCode(error) || fallbackCode
  const message = code === "company_project_not_found"
    ? "No se encontró el Project de esta empresa o ya no tienes acceso."
    : code === "project_not_found"
      ? "El proyecto Codex asociado ya no existe."
      : "No se pudo comprobar la asociación persistente."
  return { code, message }
}

export async function getPublicHealth(): Promise<CodexHealth> {
  const res = await fetch(`${BASE}/health`, {
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw Object.assign(new Error((body as any)?.error || `codex http ${res.status}`), {
      status: res.status,
      body,
    })
  }
  return body as CodexHealth
}

export const coreCodexApi = {
  // no-store: the flag can change; a cached 304 (enabled:false) would strand
  // the UI on the old /code flow even after the flag is turned on.
  health: getPublicHealth,
  access: () => requestCodex<CodexAccess>("/access", { cache: "no-store" }),
} as const
