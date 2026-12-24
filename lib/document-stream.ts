import { documentDownloadSet } from "./document-download-set"
import { authSessionSignal } from "./authenticated-fetch"
import { safeUUID } from "./safe-uuid"
import { clampDeepSeekModel, freshGenerateHeaders, streamSseJson } from "./sse-client"

type Frame = Record<string, unknown>
type Request = { prompt: string; model?: string; chatId?: string; idempotencyKey?: string; streamId?: string }
type Transport = {
  open: (init: RequestInit) => Promise<Response>
  read: (chatId: string, init: RequestInit) => Promise<Response>
  refresh: () => Promise<boolean>
  signal?: AbortSignal
}

const flights = new WeakMap<AbortSignal, Set<string>>()
const record = (item: unknown): item is Frame => !!item && typeof item === "object" && !Array.isArray(item)
const nonempty = (value: unknown): value is string => typeof value === "string" && !!value.trim()
const cancelled = () => new DOMException("Cancelado", "AbortError")
const unconfirmed = () => Object.assign(
  new Error("No se pudo confirmar la entrega. Revisa el historial antes de pedir otra copia."),
  { code: "unconfirmed" },
)
const detached = () => Object.assign(
  new Error("Se perdió la conexión. El documento queda guardado en este chat: ábrelo de nuevo cuando vuelva."),
  { code: "unconfirmed" },
)
class Rejection extends Error {
  constructor(readonly status: number, reason?: string) {
    super(reason || (status === 429 ? "Has alcanzado el límite de documentos. Revisa tu plan o inténtalo más tarde."
      : status === 401 || status === 403 ? "Revisa tu sesión antes de crear el documento."
      : status === 409 ? "La solicitud de documento cambió. Revisa el historial."
      : status === 404 ? "La conversación ya no está disponible."
      : "Revisa los datos y el formato solicitados para el documento."))
  }
}

export function hasDocumentDownload(value: unknown): boolean {
  return record(value) && [value.url, value.dataUrl, value.downloadUrl].some(nonempty)
}

function ownedReceipt(value: unknown, chatId: string, key: string): value is Frame {
  if (!record(value) || value.replayed !== true) return false
  const row = value.assistantMessage
  if (!record(row) || row.role !== "ASSISTANT" || row.chatId !== chatId || !nonempty(row.id)) return false
  const meta = row.metadata
  if (!record(meta) || meta.source !== "doc.generate" || !nonempty(meta.questionId)
    || meta.idempotencyKey !== key || meta.outcome !== value.type) return false
  if (value.type === "error") return nonempty(value.message) && row.content === value.message
  if (value.type !== "final" || !hasDocumentDownload(value.file) || row.content !== value.content) return false
  const files = documentDownloadSet(value, row, meta)
  if (files !== null) return files.length > 1
  return Array.isArray(row.files) && row.files.length === 1 && JSON.stringify(row.files[0]) === JSON.stringify(value.file)
}

// Authentication (CSRF, refresh) may itself be awaiting a shared promise.
// An expired or cancelled turn must leave immediately even in that window.
export function interruptible<T>(signal: AbortSignal, task: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled())
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

/** The server is still making this very document for this chat. */
function inProgress(value: unknown, chatId: string): value is Frame & { elapsedMs: number; budgetMs: number } {
  return record(value) && value.type === "active" && value.creates === true && value.chatId === chatId
    && nonempty(value.userMessageId) && Number.isFinite(value.elapsedMs) && Number.isFinite(value.budgetMs)
}

function pause(signal: AbortSignal, ms: number) {
  let timer: ReturnType<typeof setTimeout>
  return interruptible(signal, new Promise<void>(resolve => { timer = setTimeout(resolve, ms) })).finally(() => clearTimeout(timer))
}

/** Failed reads in a row before a page stops following work it saw start: about twelve minutes. */
export const OUTAGE_READS = 150
const READ_MS = 8_000
const RETRIES = [300, 900, 1800]

/**
 * Reads the saved turn, never sends it again. A document known to be in
 * progress is awaited, through a lost network or a restart of the server.
 */
async function receipt(io: Transport, chatId: string, key: string, signal: AbortSignal, started: boolean, onProgress: (frame: Frame) => void) {
  const deadline = Date.now() + READ_MS
  let answers = 0, failures = 0, delay = 0
  for (;;) {
    if (delay) await pause(signal, delay)
    if (signal.aborted) throw cancelled()
    // Failed reads are counted, not timed: a laptop that slept still asks again.
    const left = started ? READ_MS : deadline - Date.now()
    if (left <= 0) throw unconfirmed()
    let status = 0
    let result: unknown
    const attempt = new AbortController()
    const abort = () => attempt.abort()
    signal.addEventListener("abort", abort, { once: true })
    const timer = setTimeout(abort, left)
    try {
      const res = await interruptible(attempt.signal, io.read(chatId, {
        signal: attempt.signal, method: "GET", cache: "no-store", redirect: "error",
        headers: { ...freshGenerateHeaders(), "Idempotency-Key": key, Accept: "application/json" },
      }))
      status = res.status
      if (res.ok) result = await interruptible(attempt.signal, res.json())
    } catch {
      if (signal.aborted) throw cancelled()
      status = 0
    } finally {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
    }
    if (status === 200 && ownedReceipt(result, chatId, key)) return result
    if (status === 202 && inProgress(result, chatId)) {
      started = true
      answers = failures = 0
      delay = 1500
      onProgress(result)
      continue
    }
    const silent = !status || status === 408 || status === 429 || status >= 500
    if (started && silent) {
      if (++failures > OUTAGE_READS) throw detached()
      delay = Math.min(5000, 1000 * failures)
    } else if (status === 202 && record(result) && result.code === "DOCUMENT_RECEIPT_UNCONFIRMED" && answers < RETRIES.length) delay = RETRIES[answers++]
    else throw unconfirmed()
  }
}

async function send(data: Request, key: string, signal: AbortSignal, io: Transport): Promise<Response> {
  const body = JSON.stringify({ ...data, idempotencyKey: key, model: clampDeepSeekModel(data.model) || data.model })
  const open = () => interruptible(signal, io.open({
    method: "POST", signal, cache: "no-store", redirect: "error", body,
    headers: { ...freshGenerateHeaders(), "Content-Type": "application/json", "Idempotency-Key": key },
  }))
  let response = await open()
  if (response.status === 401 && !signal.aborted && await interruptible(signal, io.refresh()) && !signal.aborted) {
    response = await open()
  }
  if (response.ok) return response
  if (response.status >= 500 || response.status === 408) {
    void response.body?.cancel().catch(() => {})
    throw unconfirmed()
  }
  if (response.status === 409) {
    const error = await interruptible(signal, response.json().catch(() => null))
    // A server may already have written a file even if saving its transcript failed.
    if (error?.code === "DOCUMENT_OPERATION_IN_PROGRESS" || error?.code === "DOCUMENT_OPERATION_UNCONFIRMED") {
      throw unconfirmed()
    }
    if (error?.code === "DOCUMENT_EDIT_BUSY" && nonempty(error.message)) throw new Rejection(409, error.message)
  }
  throw new Rejection(response.status)
}

/** Acknowledgements are recoverable by read only. Never replay a paid POST on a network error. */
export async function streamDocument(data: Request, onEvent: (frame: Frame) => void, io: Transport) {
  const session = authSessionSignal()
  const key = data.idempotencyKey?.trim() || safeUUID()
  if (!/^[A-Za-z0-9._~:/+=@-]{1,200}$/.test(key)) throw new Rejection(400)
  const chatId = data.chatId?.trim() || ""
  const turn = JSON.stringify([chatId, key])
  const active = flights.get(session) || new Set<string>()
  if (io.signal?.aborted || session.aborted) throw cancelled()
  if (active.has(turn)) throw new Rejection(409)
  active.add(turn)
  flights.set(session, active)

  let attempt = new AbortController()
  const abort = () => attempt.abort()
  const check = () => {
    if (session.aborted || io.signal?.aborted) throw cancelled()
  }
  let timer: ReturnType<typeof setTimeout>
  const touch = (ms = 90_000) => {
    clearTimeout(timer)
    timer = setTimeout(abort, ms)
  }
  session.addEventListener("abort", abort, { once: true })
  io.signal?.addEventListener("abort", abort, { once: true })
  touch()
  try {
    let terminal: Frame | undefined
    let warning: Frame | undefined
    let consumerThrew = false
    let started = false
    const progress = (event: Frame) => {
      consumerThrew = true
      onEvent(event)
      consumerThrew = false
    }
    try {
      const { signal } = attempt
      const response = await send(data, key, signal, io)
      check()
      if (signal.aborted || !response.body) throw unconfirmed()
      for await (const event of streamSseJson<Frame>(response.body, {
        signal, flushAtEof: true, cancelOnReturn: true, stopOnDoneMessage: true,
        onChunk: touch, onMalformedMessage() { throw unconfirmed() },
      })) {
        check()
        if (signal.aborted || !record(event)) throw unconfirmed()
        if (event.type === "warning" && event.code === "PERSISTENCE_FAILED") warning = event
        if (event.type === "start") started = event.streamId === data.streamId
        if (event.type === "error" || event.type === "final" || (!chatId && event.type === "done")) {
          if (!terminal || event.type === "error") terminal = event
        } else if (!terminal) progress(event)
      }
      if (signal.aborted || !terminal) throw unconfirmed()
      const row = terminal.assistantMessage
      if (record(row)) {
        if ((row.chatId && row.chatId !== chatId) || (row.role && row.role !== "ASSISTANT")) throw unconfirmed()
        const meta = row.metadata
        if (record(meta) && meta.idempotencyKey && meta.idempotencyKey !== key) throw unconfirmed()
      }
      if (terminal.type === "final") {
        const saved = record(row) ? row : {}
        const files = documentDownloadSet(terminal, saved, record(saved.metadata) ? saved.metadata : {})
        if (files?.length === 0) throw unconfirmed()
      }
      if (terminal.replayed && chatId && !ownedReceipt(terminal, chatId, key)) throw unconfirmed()
      if (warning && !terminal.persistenceError) terminal.persistenceError = warning
    } catch (error) {
      check()
      if (consumerThrew || error instanceof Rejection) throw error
      if (!chatId) throw unconfirmed()
      attempt.abort()
      attempt = new AbortController()
      clearTimeout(timer!)
      try {
        terminal = await receipt(io, chatId, key, attempt.signal, started, progress)
      } catch (failure) {
        check()
        throw failure
      }
    }
    check()
    onEvent(terminal)
  } finally {
    clearTimeout(timer!)
    attempt.abort()
    session.removeEventListener("abort", abort)
    io.signal?.removeEventListener("abort", abort)
    active.delete(turn)
  }
}
