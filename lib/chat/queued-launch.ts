// A launch pointer is untrusted browser data. Never persist an endpoint,
// auth header, serialized request, prompt, contract or file metadata here.
export type QueuedLaunch =
  | { kind: "task" | "document-cycle"; chatId: string; keyHash: string; requestHash: string }
  | { kind: "document-edit"; chatId: string; streamId: string }
export type SaveQueuedLaunch = (launch: QueuedLaunch) => Promise<boolean>

const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
const segment = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value)

export function parseQueuedLaunch(value: unknown, chatId: string | null): QueuedLaunch | undefined {
  if (!segment(chatId) || !value || typeof value !== "object" || Array.isArray(value)) return
  const pointer = value as Record<string, unknown>
  const { kind, keyHash, requestHash, streamId } = pointer
  if (pointer.chatId !== chatId) return
  if (kind === "document-edit" && segment(streamId)) return { kind, chatId, streamId }
  if ((kind === "task" || kind === "document-cycle") && digest(keyHash) && digest(requestHash)) {
    return { kind, chatId, keyHash, requestHash }
  }
}
