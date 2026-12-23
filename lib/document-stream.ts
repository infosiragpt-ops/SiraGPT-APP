import { documentDownloadSet } from "./document-download-set"
import { authSessionSignal } from "./authenticated-fetch"
import { safeUUID } from "./safe-uuid"
import { clampDeepSeekModel, freshGenerateHeaders, streamSseJson } from "./sse-client"

type Frame = Record<string, unknown>
type Request = { prompt: string; model?: string; chatId?: string; idempotencyKey?: string }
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
class Rejection extends Error {
  constructor(readonly status: number) {
    super(status === 429 ? "Has alcanzado el límite de documentos. Revisa tu plan o inténtalo más tarde."
      : status === 401 || status === 403 ? "Revisa tu sesión antes de crear el documento."
      : status === 409 ? "La solicitud de documento cambió. Revisa el historial."
      : status === 404 ? "La conversación ya no está disponible."
      : "Revisa los datos y el formato solicitados para el documento.")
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

async function receipt(io: Transport, chatId: string, key: string, signal: AbortSignal) {
  for (const delay of [0, 300, 900, 1800]) {
    if (delay) await interruptible(signal, new Promise(resolve => setTimeout(resolve, delay)))
    if (signal.aborted) throw cancelled()
    const res = await interruptible(signal, io.read(chatId, {
      signal, method: "GET", cache: "no-store", redirect: "error",
      headers: { ...freshGenerateHeaders(), "Idempotency-Key": key, Accept: "application/json" },
    }))
    if (!res.ok) break
    const result: unknown = await interruptible(signal, res.json())
    if (res.status === 202 && record(result) && result.code === "DOCUMENT_RECEIPT_UNCONFIRMED") continue
    if (res.status === 200 && ownedReceipt(result, chatId, key)) return result
    break
  }
  throw unconfirmed()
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
        if (event.type === "error" || event.type === "final" || (!chatId && event.type === "done")) {
          if (!terminal || event.type === "error") terminal = event
        } else if (!terminal) {
          consumerThrew = true
          onEvent(event)
          consumerThrew = false
        }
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
      touch(8_000)
      try {
        terminal = await receipt(io, chatId, key, attempt.signal)
      } catch {
        check()
        throw unconfirmed()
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
