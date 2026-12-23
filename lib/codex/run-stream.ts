// codex/run-stream — client for GET /api/codex/runs/:id/stream (feature 10).
// Uses a fetch ReadableStream (not EventSource) so we control reconnection with
// the last contiguous seq and exponential backoff. The frame parser is a
// pure, testable unit; the open loop wires it to fetch + the timeline reducer.

import type { CodexEventEnvelope } from './timeline-reducer'
import { createAuthenticatedFetch, parseRetryAfterMs } from '../authenticated-fetch'

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api').replace(/\/+$/, '')
const TERMINAL = new Set(['done', 'error', 'cancelled'])
const HEARTBEAT_MS = 25_000
const IDLE_MS = 3 * HEARTBEAT_MS

class FatalRunStreamError extends Error {
  override name = 'FatalRunStreamError'
  constructor(message: string, readonly status?: number) { super(message) }
}

/**
 * Is an HTTP status worth reconnecting for? Transient (network/5xx/429/503) →
 * yes, retry with backoff. Permanent client errors (404 run-not-found, 401/403
 * auth) → no: reconnecting forever would hammer the server. Mirrors the repo
 * convention in lib/api.ts (4xx hard-fail except 429/503).
 */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

/** Stateful SSE frame parser: feed raw chunks, get parsed envelopes. */
export function createSSEParser() {
  let buffer = ''
  return {
    push(chunk: string): CodexEventEnvelope[] {
      // Normalise CRLF → LF up front so the blank-line frame separator is always
      // "\n\n" regardless of how the server/proxy framed it.
      if (buffer.endsWith('\r') && chunk.startsWith('\n')) buffer = buffer.slice(0, -1)
      buffer += chunk.replace(/\r\n/g, '\n')
      const out: CodexEventEnvelope[] = []
      let idx: number
      // eslint-disable-next-line no-cond-assign
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue
          const json = line.slice(5).trim()
          if (!json) continue
          try { out.push(JSON.parse(json)) } catch { /* skip malformed frame */ }
        }
      }
      return out
    },
  }
}

export interface RunStreamOptions {
  runId: string
  afterSeq?: number
  onEvent: (e: CodexEventEnvelope) => void
  onStatus?: (status: string) => void
  /** Called after each HTTP stream is accepted, including reconnects. */
  onOpen?: (info: { afterSeq: number; reconnecting: boolean }) => void
  /** Called before a reconnect is attempted, with the contiguous cursor. */
  onReconnect?: (info: { attempt: number; afterSeq: number; reason?: unknown }) => void
  onError?: (err: unknown) => void
  fetchImpl?: typeof fetch
  token?: string | null
  baseUrl?: string
  maxBackoffMs?: number
  /** Maximum consecutive gap recoveries before failing closed. */
  maxGapRecoveries?: number
  /** Initial/max delay for gap recovery retries. */
  gapBackoffMs?: number
  maxGapBackoffMs?: number
  /** Bound the out-of-order tail retained while recovering a gap. */
  maxPendingEvents?: number
  /** Statuses that end the stream (resolve `done`). Defaults to the run's hard
   *  terminal states. A PLAN run parks forever at `waiting_approval` (approval
   *  spawns a NEW build run), so auto-approving consumers like the /code chat
   *  engine add it here; the human-gated Codex panel keeps the default. */
  terminalStatuses?: readonly string[]
}

export interface RunStreamHandle {
  close: () => void
  /** Resolves when the stream ends (terminal or closed). */
  done: Promise<void>
}

function getToken(explicit?: string | null): string | null {
  if (explicit !== undefined) return explicit
  if (typeof window !== 'undefined') return localStorage.getItem('auth-token')
  return null
}

/**
 * Resume from the last contiguous seq. Repeated empty replays or unavailable
 * transports yield control to the caller to verify the durable run status.
 */
export function openRunStream(opts: RunStreamOptions): RunStreamHandle {
  const { runId, onEvent, onStatus, onOpen, onReconnect, onError } = opts
  const fetchImpl = opts.fetchImpl || (typeof fetch !== 'undefined' ? fetch : undefined)
  const baseUrl = (opts.baseUrl || API_BASE).replace(/\/+$/, '')
  let token = getToken(opts.token)
  const transport = fetchImpl
    ? createAuthenticatedFetch({ apiBaseUrl: baseUrl, fetchImpl, getBearerToken: () => token })
    : null
  const maxBackoff = opts.maxBackoffMs ?? 10_000
  const maxGapRecoveries = Math.max(0, Math.floor(opts.maxGapRecoveries ?? 5))
  const gapBackoffMs = Math.max(0, opts.gapBackoffMs ?? 250)
  const maxGapBackoffMs = Math.max(gapBackoffMs, opts.maxGapBackoffMs ?? maxBackoff)
  const maxPendingEvents = Math.max(1, Math.floor(opts.maxPendingEvents ?? 1000))

  let closed = false
  let lastSeq = opts.afterSeq ?? 0
  let attempt = 0
  let emptyReplays = 0
  let connectionCount = 0
  let gapRecoveryCount = 0
  let reconnectReason: unknown
  let controller: AbortController | null = null
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let endDelay: (() => void) | null = null
  const terminalSet = opts.terminalStatuses ? new Set(opts.terminalStatuses) : TERMINAL
  // Events arriving from different Redis publishers can be out of order even
  // though each publisher is FIFO. Keep the tail until the missing sequence
  // is replayed; never advance the request cursor past a gap.
  const pending = new Map<number, CodexEventEnvelope>()

  const done = (async () => {
    if (!fetchImpl) {
      const error = new FatalRunStreamError('fetch unavailable')
      onError?.(error)
      throw error
    }
    while (!closed) {
      controller = new AbortController()
      let recoverGap = false
      let retryAfter = 0
      const timeout = new FatalRunStreamError('stream idle beyond three heartbeats')
      const expire = () => {
        controller?.abort(timeout)
        void reader?.cancel().catch(() => {})
      }
      let timer = setTimeout(expire, IDLE_MS)
      try {
        if (connectionCount > 0) {
          onReconnect?.({
            attempt: connectionCount,
            afterSeq: lastSeq,
            reason: reconnectReason,
          })
        }
        if (closed) return
        // Auth travels ONLY in the Authorization header — we always stream via
        // fetch (never native EventSource), so the JWT must not leak into the
        // query string (proxy/server logs). The backend keeps a `?token=`
        // fallback for clients that can't set headers; we don't use it.
        const qs = new URLSearchParams({ afterSeq: String(lastSeq) })
        const res = await transport!(`${baseUrl}/codex/runs/${encodeURIComponent(runId)}/stream?${qs.toString()}`, {
          signal: controller.signal,
          headers: lastSeq > 0 ? { 'Last-Event-ID': String(lastSeq) } : undefined,
        }, {
          bearerToken: token,
          csrfSignal: controller.signal,
          retryTransient: false, // This loop owns the bounded reconnect policy.
          onTokenRefreshed: fresh => { if (opts.token === undefined) token = fresh },
        })
        if (closed || controller.signal.aborted) {
          void res.body?.cancel().catch(() => {})
          if (closed) return
          throw timeout
        }
        if (!res.ok || !res.body) {
          void res.body?.cancel().catch(() => {})
          // Permanent client error (404 not-found, 401/403 auth) — surface once
          // and stop, instead of an unbounded reconnect storm against a dead URL.
          if (!isRetryableStatus(res.status)) {
            throw new FatalRunStreamError(`stream http ${res.status}`, res.status)
          }
          retryAfter = Math.min(60_000, parseRetryAfterMs(res.headers?.get('Retry-After')) ?? 0)
          throw new Error(`stream http ${res.status}`)
        }
        onOpen?.({ afterSeq: lastSeq, reconnecting: connectionCount > 0 })
        connectionCount += 1
        reconnectReason = undefined
        reader = (res.body as ReadableStream<Uint8Array>).getReader()
        const decoder = new TextDecoder()
        const parser = createSSEParser()
        const openedAt = Date.now()
        let terminal = false
        let progressed = false

        const apply = (e: CodexEventEnvelope, seq?: number) => {
          // An idle server may periodically renew an authenticated stream.
          // An immediate heartbeat followed by EOF should still back off.
          if (e.type !== 'heartbeat' || Date.now() - openedAt >= HEARTBEAT_MS) {
            progressed = true
            attempt = 0
            emptyReplays = 0
          }
          if (typeof seq === 'number') lastSeq = seq
          if (e.type === 'run_status' && onStatus) onStatus(e.data?.status)
          if (e.type !== 'heartbeat') onEvent(e)
          if (e.type === 'run_status' && terminalSet.has(e.data?.status)) terminal = true
        }

        const accept = (e: CodexEventEnvelope): boolean => {
          // Ignore a mismatched run before it can affect the cursor, terminal
          // status or gap buffer. Older envelopes may omit the runId.
          if (!e || typeof e.type !== 'string' || (e.runId !== undefined && e.runId !== runId)) return false
          const seq = e.seq
          if (seq === undefined) {
            apply(e)
            return false
          }
          if (!Number.isSafeInteger(seq) || seq <= lastSeq) return false
          if (seq !== lastSeq + 1) {
            if (!pending.has(seq) && pending.size >= maxPendingEvents) {
              throw new FatalRunStreamError(
                `stream seq gap buffer exceeded ${maxPendingEvents} events after ${lastSeq}; replay is not converging`,
              )
            }
            pending.set(seq, e)
            return true
          }
          gapRecoveryCount = 0
          apply(e, seq)
          while (!closed && !terminal) {
            const next = pending.get(lastSeq + 1)
            if (!next) break
            pending.delete(lastSeq + 1)
            apply(next, next.seq)
          }
          return false
        }

        // eslint-disable-next-line no-constant-condition
        while (true) {
          const { done: rdone, value } = await reader.read()
          if (!closed && controller.signal.aborted) throw timeout
          if (closed || rdone) break
          clearTimeout(timer)
          timer = setTimeout(expire, IDLE_MS)
          for (const e of parser.push(decoder.decode(value, { stream: true }))) {
            if (closed || terminal) break
            if (accept(e)) {
              // A future event is not safe to expose yet. Reconnect with the
              // last contiguous cursor so durable replay supplies the gap.
              recoverGap = true
              break
            }
          }
          if (recoverGap) break
          // Exit as soon as a terminal status is SEEN — the server only closes
          // the socket on its own hard-terminal set, so a custom status like
          // waiting_approval would otherwise park this read() on heartbeats
          // forever (the connection stays open server-side).
          if (terminal || closed) break
        }
        if (recoverGap) {
          gapRecoveryCount += 1
          if (gapRecoveryCount > maxGapRecoveries) {
            throw new FatalRunStreamError(
              `stream seq gap unresolved after ${maxGapRecoveries} recoveries; last contiguous seq ${lastSeq}`,
            )
          }
          reconnectReason = new Error(`stream seq gap after ${lastSeq}`)
          try { controller?.abort() } catch { /* already closed */ }
        }
        if (terminal || closed) {
          try { controller?.abort() } catch { /* already closed */ }
          return
        }
        // The status update can commit while its final event is missing.
        // A fresh heartbeat is progress, as is a newly delivered sequence.
        if (!recoverGap && !progressed && ++emptyReplays >= 2) {
          throw new FatalRunStreamError('stream closed twice without progress')
        }
      } catch (err) {
        if (closed) return
        if (controller.signal.reason === timeout) throw timeout
        reconnectReason = err
        onError?.(err)
        if (err instanceof FatalRunStreamError) throw err
        if (attempt >= 5) throw new FatalRunStreamError('stream unavailable after repeated reconnects')
      } finally {
        // Release the lock so a reconnect can re-read; abort cancels the body.
        clearTimeout(timer)
        controller.abort()
        try { reader?.releaseLock() } catch { /* already released */ }
        reader = null
      }
      // Backoff before reconnecting.
      if (closed) return
      attempt += 1
      const delay = recoverGap
        ? Math.min(maxGapBackoffMs, gapBackoffMs * 2 ** Math.min(gapRecoveryCount - 1, 6))
        : Math.max(retryAfter, Math.min(maxBackoff, 250 * 2 ** Math.min(attempt, 6)))
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); endDelay = null; resolve() }
        const timer = setTimeout(finish, delay)
        endDelay = finish
      })
    }
  })()

  return {
    close() {
      closed = true
      controller?.abort()
      void reader?.cancel().catch(() => {})
      endDelay?.()
    },
    done,
  }
}
