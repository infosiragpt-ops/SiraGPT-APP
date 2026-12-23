import type { AgentPermissionClient, Chat } from "../chat-context-integrated"
import { projectReviewDescriptor } from "../codex/project-review"

export type LiveProjectPermission = {
  owner: string
  chatId: string
  messageId: string
  session: AbortSignal
  permission: AgentPermissionClient
}

// A live stream can remain paused after the chat view unmounts. Retain only
// a validated descriptor on that stream, never the original tool arguments,
// proposed code or a decision. The preview still needs its authenticated GET.
export function liveProjectPermission(request: AgentPermissionClient | undefined, owner: string,
  chatId: string, messageId: string, session: AbortSignal): LiveProjectPermission | undefined {
  if (!request?.name?.startsWith("project_") || !request.args || session.aborted) return
  const { name, id, permissionId } = request
  try {
    const descriptor = projectReviewDescriptor(permissionId, name, JSON.parse(request.args), chatId)
    if (!descriptor) return
    return { owner, chatId, messageId, session, permission: { name, id, permissionId, args: JSON.stringify(descriptor) } }
  } catch { return }
}

export function resumeProjectPermission(chat: Chat, live: LiveProjectPermission | undefined,
  owner: string | null, session: AbortSignal): Chat {
  if (!live || live.session !== session || session.aborted || !owner || live.owner !== owner ||
    chat.userId !== owner || chat.id !== live.chatId || ("deletedAt" in chat && chat.deletedAt) ||
    ("isArchived" in chat && chat.isArchived)) return chat
  const last = chat.messages.at(-1)
  if (last?.id !== live.messageId || last.role !== "ASSISTANT" || last.chatId !== live.chatId ||
    last.agentPermission || last.error) return chat
  const messages = chat.messages.slice()
  messages[messages.length - 1] = { ...last, agentPermission: live.permission, agentRun: { status: "waiting_approval" } }
  return { ...chat, messages }
}
