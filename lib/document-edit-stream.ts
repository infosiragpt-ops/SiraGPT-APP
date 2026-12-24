import { authSessionSignal } from "./authenticated-fetch"
import { OUTAGE_READS, hasDocumentDownload, interruptible } from "./document-stream"
import { freshGenerateHeaders, streamSseJson } from "./sse-client"

export type EditIdentity = { chatId: string; streamId: string; idempotencyKey: string }
type Pair = { chatId: string; streamId: string; userMessageId: string; assistantMessageId: string }
type Trace = { activityTrace: unknown[] }
type Active = Pair & { type: "active"; stopping: boolean; startedAt: number; elapsedMs: number; budgetMs: number; trace?: Trace
  /** A new document, not an edit of an existing one. */
  creates?: boolean }
export type PendingDocumentEdit = Active & EditIdentity
type Completed = {
  type: "done"; chatId: string; ok: boolean; code?: string; content: string; files: unknown[]
  userMessageId: string; assistantMessageId: string | null; trace?: Trace; replayed?: boolean
}
export type DocumentEditStreamEvent =
  | { type: "start"; streamId: string; userMessageId: string; startedAt?: number; budgetMs?: number }
  | { type: "stage"; label: string; detail?: string; step?: string; tool?: string; callId?: string
    kind?: string; status?: string; description?: string; preview?: string; ok?: boolean; thumbs?: string[]
    startedAt?: number; endedAt?: number; durationMs?: number }
  | Active | Completed

type Reader = {
  signal?: AbortSignal
  open?: (signal: AbortSignal) => Promise<Response>
  read: (init: RequestInit) => Promise<Response>
  refusal: (status: number, details: unknown) => Error
}

const pending = new WeakMap<AbortSignal, Set<string>>()
const token = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9._~:/+=@-]{1,200}$/.test(id)
const questionId = (id: unknown): id is string => typeof id === "string" && /^deu[a-f0-9]{64}$/.test(id)
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const cancelled = () => new DOMException("Cancelado", "AbortError")
function unknownResult(creates?: boolean) {
  return Object.assign(new Error(creates ? "No pude confirmar el documento. Revisa el historial antes de volver a pedirlo."
    : "No pude confirmar la edición. Revisa el historial antes de volver a enviarla."), {
    code: "DOCUMENT_EDIT_UNCONFIRMED", retryable: false,
  })
}

function paired(frame: Record<string, unknown>) {
  return questionId(frame.userMessageId) && frame.assistantMessageId === "dea" + frame.userMessageId.slice(3)
}

function active(frame: unknown): frame is Active {
  return object(frame) && frame.type === "active" && token(frame.streamId) && paired(frame)
    && typeof frame.stopping === "boolean" && Number.isFinite(frame.startedAt)
    && typeof frame.budgetMs === "number" && Number.isFinite(frame.budgetMs) && frame.budgetMs > 0
    && typeof frame.elapsedMs === "number" && Number.isFinite(frame.elapsedMs) && frame.elapsedMs >= 0
}

/** Discovery must name the exact running turn in the chat being hydrated. */
export function pendingDocumentEdit(value: unknown, chatId: string): PendingDocumentEdit | null {
  if (!chatId || !object(value) || value.chatId !== chatId || !token(value.idempotencyKey)) return null
  const { idempotencyKey } = value
  return active(value) ? { ...value, idempotencyKey } : null
}

function complete(frame: unknown, target: EditIdentity, question: string | undefined, receipt: boolean): frame is Completed {
  if (!object(frame) || frame.type !== "done" || frame.chatId !== target.chatId
    || typeof frame.ok !== "boolean" || typeof frame.content !== "string" || !frame.content.trim()
    || !Array.isArray(frame.files) || !frame.files.every(hasDocumentDownload)
    || !questionId(frame.userMessageId) || (question && frame.userMessageId !== question)) return false
  if ((receipt || frame.streamId != null) && frame.streamId !== target.streamId) return false
  if (receipt && frame.replayed !== true) return false
  if (frame.ok && !frame.files.length) return false
  // An unsaved result can still carry a useful temporary file on the original connection.
  return paired(frame) || (!receipt && !frame.ok && frame.assistantMessageId === null && !frame.replayed)
}

/** A lost tab must prove the exact edit, saved result and complete delivery. */
export function confirmedEditReceipt(frame: unknown, target: EditIdentity, question: string): frame is Completed {
  return complete(frame, target, question, true) && frame.ok && !frame.code && !("partial" in frame && frame.partial)
}

/** Also release callers waiting for an unresponsive shared authentication promise. */
async function bounded<T>(parents: (AbortSignal | undefined)[], ms: number,
  task: (signal: AbortSignal, touch: () => void) => Promise<T>) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  let timer: ReturnType<typeof setTimeout>
  const touch = () => {
    clearTimeout(timer)
    if (!controller.signal.aborted) timer = setTimeout(abort, ms)
  }
  if (parents.some(parent => parent?.aborted)) throw cancelled()
  for (const parent of parents) parent?.addEventListener("abort", abort, { once: true })
  touch()
  try {
    return await interruptible(controller.signal, task(controller.signal, touch))
  } finally {
    clearTimeout(timer!)
    for (const parent of parents) parent?.removeEventListener("abort", abort)
    abort()
  }
}

/** One creator or one follower. After any ambiguous write, all retries are reads. */
export async function streamDocumentEdit(target: EditIdentity, emit: (event: DocumentEditStreamEvent) => void, io: Reader) {
  const session = authSessionSignal()
  const parents = [session, io.signal]
  const check = () => { if (parents.some(s => s?.aborted)) throw cancelled() }
  check()
  const { chatId, idempotencyKey, streamId } = target
  if (!chatId || !token(streamId) || !token(idempotencyKey)) throw io.refusal(400, {})
  const known = pendingDocumentEdit(target, chatId)
  let question = known?.userMessageId
  if (!io.open && !question) throw unknownResult()
  const identity = JSON.stringify([chatId, idempotencyKey])
  const locks = pending.get(session) ?? new Set()
  if (locks.has(identity)) throw io.refusal(409, { code: "DOCUMENT_EDIT_BUSY" })
  locks.add(identity)
  pending.set(session, locks)
  let consumerError = false
  function deliver(frame: DocumentEditStreamEvent) {
    check()
    consumerError = true
    emit(frame)
    consumerError = false
  }
  try {
    const open = io.open
    if (open) {
      let refused = false
      try {
        const reply = await bounded(parents, 60_000, async (signal, touch) => {
          const response = await open(signal)
          signal.throwIfAborted()
          if (!response.ok) {
            if (response.status >= 500 || response.status === 408) throw unknownResult()
            const details = await response.json().catch(() => ({}))
            refused = true
            throw io.refusal(response.status, details)
          }
          if (!response.body) throw unknownResult()
          for await (const frame of streamSseJson<DocumentEditStreamEvent>(response.body, {
            signal, flushAtEof: true, cancelOnReturn: true, stopOnDoneMessage: true,
            onChunk: touch, onMalformedMessage() { throw unknownResult() },
          })) {
            signal.throwIfAborted()
            if (frame?.type === "start") {
              if (frame.streamId !== streamId || !questionId(frame.userMessageId) || question) throw unknownResult()
              question = frame.userMessageId
              deliver(frame)
            } else if (frame?.type === "stage" && question && typeof frame.label === "string") {
              deliver(frame)
            } else if (frame?.type === "done") {
              if (!complete(frame, target, question, false)) throw unknownResult()
              return frame
            }
          }
          throw unknownResult()
        })
        deliver(reply)
        return
      } catch (error) {
        check()
        if (refused || consumerError) throw error
      }
    }
    let deadline = Date.now() + 30 * 60_000
    let delay = 0
    let failures = 0
    for (;;) {
      check()
      if (delay) await bounded(parents, delay + 8000, signal => new Promise<void>(resolve => {
        const timer = setTimeout(resolve, delay)
        signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
      }))
      check()
      let response
      try {
        response = await bounded(parents, 8000, async signal => {
          const res = await io.read({ method: "GET", signal, cache: "no-store", redirect: "error",
            headers: { ...freshGenerateHeaders(), "Idempotency-Key": idempotencyKey, Accept: "application/json" } })
          return { status: res.status, frame: res.ok ? await res.json() : null }
        })
      } catch {
        check()
      }
      check()
      const { status = 0, frame } = response || {}
      if (status === 200 && complete(frame, target, question, true)) {
        deliver(frame)
        return
      }
      if (status === 202 && active(frame) && frame.chatId === chatId && frame.streamId === streamId
        && (!question || question === frame.userMessageId)) {
        // Read once more after the limit: a laptop can wake up long after it.
        if (Date.now() > deadline) break
        question = frame.userMessageId
        failures = 0
        deadline = Math.min(deadline, Date.now() + frame.budgetMs - frame.elapsedMs + 35_000)
        delay = frame.stopping ? 500 : 1500
        deliver(frame)
        continue
      }
      // A POST can disappear before its reservation becomes visible. Never use
      // another turn, wait forever for an absent row or override a refusal.
      const transient = !status || status === 408 || status === 429 || status >= 500 || (!question && status === 404)
      if (!transient || ++failures >= (question ? OUTAGE_READS : 4)) break
      delay = Math.min(5000, 350 * 2 ** (failures - 1))
    }
    throw unknownResult(known?.creates)
  } finally {
    locks.delete(identity)
  }
}
