import type { Chat, Message } from "./chat-context-integrated"
import { documentDownloadSet } from "./document-download-set"
import { hydrateActivityTrace } from "./chat/activity-log"

type Row = Record<string, unknown>
const object = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {}
const text = (value: unknown): string => typeof value === "string" ? value.trim() : ""

function parseMetadata(value: unknown) {
  if (typeof value !== "string") return object(value)
  try { return object(JSON.parse(value)) } catch { return {} }
}

/** Live streams can carry an inline fallback omitted from the historical row. */
export function documentDelivery(
  event: Row,
  placeholder: Pick<Message, "id" | "chatId" | "timestamp">,
  key: string,
): Message {
  const saved = object(event.assistantMessage)
  const metadata = parseMetadata(saved.metadata)
  const storedFile = object(Array.isArray(saved.files) ? saved.files[0] : null)
  const file = { ...storedFile, ...object(event.file) }
  const url = text(file.url) || text(file.downloadUrl)
  const inline = text(file.dataUrl)
  const files = documentDownloadSet(event, saved, metadata)
  const available = files !== null ? files.length > 1 : !!(url || inline.startsWith("data:"))
  const sameTurn = (!saved.chatId || saved.chatId === placeholder.chatId)
    && (!saved.role || saved.role === "ASSISTANT")
    && (!metadata.idempotencyKey || metadata.idempotencyKey === key)
  const delivered = !!(event.type === "final" && sameTurn && available)
  const stored = !!(sameTurn && text(saved.id) && !event.persistenceError)
  const warning = delivered && !stored
    ? files ? "Los archivos están disponibles aquí, pero no se confirmó el guardado en el historial. Descárgalos antes de salir."
      : "El archivo está disponible aquí, pero no se confirmó el guardado en el historial. Descárgalo antes de salir."
    : ""
  const summary = text(saved.content) || text(event.content) || "Documento listo para descargar."
  const message = event.type === "error" && sameTurn
    ? text(event.message) || text(event.error) || text(saved.content)
    : ""
  const trace = sameTurn ? hydrateActivityTrace(saved.agentMetadata) : []
  return {
    id: stored ? text(saved.id) : placeholder.id,
    role: "ASSISTANT",
    chatId: placeholder.chatId,
    timestamp: (stored && text(saved.timestamp)) || placeholder.timestamp,
    content: delivered ? [summary, warning].filter(Boolean).join("\n\n")
      : message || "No se recibió un archivo descargable. Revisa el historial antes de solicitar otra copia.",
    files: delivered ? files ?? [{ ...file, type: "doc", url: url || undefined, dataUrl: inline || undefined }] : [],
    metadata: {
      ...(stored ? metadata : {}), idempotencyKey: key, source: "doc.generate",
      ...(warning ? { temporary: true } : {}),
      ...(delivered && event.partial === true ? { partial: true } : {}),
    },
    ...(trace.length ? { activityLog: trace, agentMetadata: saved.agentMetadata } : {}),
  }
}

/** Only reconcile the matching optimistic pair. A different turn can have exactly the same text. */
export function deliverDocumentTurn(
  chat: Chat, placeholderId: string, delivered: Message,
): Chat {
  if (chat.id !== delivered.chatId || !Array.isArray(chat.messages)) return chat
  const meta = parseMetadata(delivered.metadata)
  const question = text(meta.questionId)
  const key = text(meta.idempotencyKey)
  const replacing = chat.messages.findIndex(row => row.id === placeholderId && row.role === "ASSISTANT")
  if (replacing < 0) return chat
  const messages = chat.messages.map((row, index) => {
    if (index === replacing) return delivered
    if (!key || row.role !== "USER" || !row.id.startsWith("msg-user-")) return row
    const previous = parseMetadata(row.metadata)
    if (previous.idempotencyKey !== key) return row
    return { ...row, id: question || row.id, metadata: {
      ...previous, source: "doc.generate",
      ...(meta.documentInput ? { documentInput: meta.documentInput } : {}),
    } }
  })
  const seen = new Set<string>()
  return { ...chat, messages: messages.filter(row => {
    if (row.id !== delivered.id && (!question || row.id !== question)) return true
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  }) }
}
