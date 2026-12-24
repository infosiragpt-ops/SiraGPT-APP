import { resolveUploadFileId } from "@/lib/chat/composer-files"
import { isUnboundComposerQueueChatId } from "@/lib/chat/composer-queue"
import { safeUUID } from "@/lib/safe-uuid"

export type UploadIntent = { key: string; chatId?: string }
type Ready = { files: Record<string, unknown>[] }
type Issue = "pending" | "missing" | "unavailable" | "conflict" | "expired"
type Batch = {
  ids: string[]
  chatId: string | null
  index: number
  signal: AbortSignal
  send: (intent: UploadIntent) => Promise<unknown>
  read: (intent: UploadIntent, signal: AbortSignal) => Promise<unknown>
  current: () => boolean
  accept: (response: Ready) => void
  hold: (message: string, checking: boolean) => void
}
type Ticket = Omit<Batch, "send"> & { intent: UploadIntent; started: number; checking: boolean }
const lifetime = 24 * 60 * 60 * 1000
const notes: Record<Issue, string> = {
  pending: "El servidor está preparando el archivo. Comprueba la subida en unos instantes.",
  missing: "Todavía no hay confirmación. Comprueba la subida sin volver a enviar el archivo.",
  unavailable: "No se pudo confirmar la subida. Vuelve a comprobarla cuando tengas conexión.",
  conflict: "La copia ya no está disponible para este envío. Revisa el archivo antes de adjuntarlo otra vez.",
  expired: "Venció el plazo de consulta. Revisa tus archivos antes de volver a adjuntarlos.",
}

function decode(raw: unknown, count: number, initial = false): Ready | Issue {
  if (!raw || typeof raw !== "object") return "unavailable"
  const { receiptStatus, files } = raw as Record<string, unknown>
  if (receiptStatus === "pending" || receiptStatus === "missing" || receiptStatus === "conflict") return receiptStatus
  // Direct responses from an older server may lack a receipt. A recovery GET
  // always requires indexed results, with one distinct durable id per success.
  const legacy = initial && receiptStatus === undefined
  if ((!legacy && receiptStatus !== "ready") || !Array.isArray(files) || !count || files.length !== count) return "unavailable"
  const seen = new Set<string>()
  for (const [index, row] of files.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row) ||
        ((!legacy || row.index !== undefined) && row.index !== index)) return "unavailable"
    const id = resolveUploadFileId(row)
    if (row.success === false) {
      if (id) return "unavailable"
    } else {
      if (!id || seen.has(id) || (!legacy && row.success !== true)) return "unavailable"
      seen.add(id)
    }
  }
  return { files }
}

/** A receipt belongs to one multipart sub-batch in a single visit. Only
 * this method can send file bytes. Every subsequent attempt is read-only.
 * Keys and callbacks stay in memory, outside attachments and saved drafts. */
export class UploadReceipts {
  private readonly pending = new Map<string, Ticket>()

  async submit({ send, ...batch }: Batch) {
    if (batch.signal.aborted || !batch.current()) return
    const intent: UploadIntent = {
      key: "upload-" + safeUUID() + "-" + (batch.index + 1),
      ...(!isUnboundComposerQueueChatId(batch.chatId) && batch.chatId ? { chatId: batch.chatId } : {}),
    }
    const started = Date.now()
    let response: Ready | Issue = "unavailable"
    try {
      response = decode(await send(intent), batch.ids.length, true)
    } catch (error) {
      // A known pre-dispatch failure or validation error remains a normal
      // retry. Only ambiguous outcomes need receipt reconciliation.
      if (!(error && typeof error === "object" && "uploadUnconfirmed" in error && error.uploadUnconfirmed === true)) throw error
    }
    if (batch.signal.aborted || !batch.current()) return
    if (typeof response !== "string") return batch.accept(response)
    const ticket: Ticket = { ...batch, intent, started, checking: false }
    for (const id of batch.ids) this.pending.set(id, ticket)
    if (response === "unavailable") await this.inspect(ticket)
    else batch.hold(notes[response], false)
  }

  check(tempId: string) {
    const ticket = this.pending.get(tempId)
    if (ticket) return this.inspect(ticket)
  }

  forget(tempId: string) { this.pending.delete(tempId) }
  clear() { this.pending.clear() }

  private async inspect(ticket: Ticket) {
    const live = () => !ticket.signal.aborted && ticket.current() &&
      ticket.ids.some(id => this.pending.get(id) === ticket)
    if (!live() || ticket.checking) return
    ticket.checking = true
    try {
      if (Date.now() - ticket.started >= lifetime) return ticket.hold(notes.expired, false)
      ticket.hold("Comprobando la subida…", true)
      let result: Ready | Issue
      try {
        result = decode(await ticket.read(ticket.intent, ticket.signal), ticket.ids.length)
      } catch (error) {
        const status = (error as { status?: number })?.status
        result = status === 404 ? "missing" : status === 409 ? "conflict" : "unavailable"
      }
      if (!live()) return
      if (typeof result === "string") return ticket.hold(notes[result], false)
      for (const id of ticket.ids) this.pending.delete(id)
      ticket.accept(result)
    } finally {
      ticket.checking = false
    }
  }
}
