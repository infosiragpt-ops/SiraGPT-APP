import type { Chat, useChat } from "@/lib/chat-context-integrated"
import type { PreparedReadingQuestion } from "./reader-excerpts"
import type { TurnChoices } from "./turn-request"

type SendOptions = Pick<ReturnType<typeof useChat>, "createNewChat" | "addMessage"> & {
  request: Pick<PreparedReadingQuestion, "question" | "prompt">
  /** How it is answered, when it is not about passages of a reading. */
  choices?: TurnChoices
  owner: string
  chat: Chat | null
  selectedChatId: () => string | null
  key: string
  revision: string
  sending: Set<string>
  unboundChatId: string
  canSend: () => boolean
  beginCreation: () => () => void
  onSelect: (id: string) => void
}

/**
 * One explicit turn. Select a new chat only while the original composer
 * remains untouched. A late response must never redirect a question or
 * carry a previous reader's notes into a different conversation.
 */
export async function sendReadingQuestion({
  request, owner, chat, selectedChatId, key, revision, sending, unboundChatId, canSend,
  createNewChat, addMessage, beginCreation, onSelect,
  choices = { answerOnly: true, readingExcerpts: true, workspaceMode: "chat" },
}: SendOptions): Promise<"sent" | "failed" | "cancelled"> {
  const original = chat?.id ?? null
  const latch = original ?? unboundChatId
  const here = () => canSend() && selectedChatId() === original
  if (!owner || !latch || !here() || sending.has(latch) || (chat?.userId && chat.userId !== owner)) return "cancelled"
  sending.add(latch)
  let acquired: string | null = null
  try {
    let target = chat
    if (!target) {
      const end = beginCreation()
      try {
        target = await createNewChat("text", request.question, [], {
          skipInitialProcessing: true,
          idempotencyKey: key,
          shouldSelect: here,
          onCreated: id => {
            if (!id || !here() || sending.has(id) || acquired) return
            sending.add(id)
            acquired = id
            onSelect(id)
          },
        })
      } finally { end() }
      if (!target?.id) return here() ? "failed" : "cancelled"
      if (!acquired || acquired !== target.id) return "cancelled"
    }
    const selected = selectedChatId()
    if (!canSend() || (target.userId && target.userId !== owner) || !target.id ||
        (selected !== original && (!acquired || selected !== acquired))) return "cancelled"
    const ok = await addMessage(request.prompt, [], target, false, "text", {
      ...choices, idempotencyKey: key, accessRevision: revision,
    })
    return ok ? "sent" : "failed"
  } finally {
    sending.delete(latch)
    if (acquired) sending.delete(acquired)
  }
}
