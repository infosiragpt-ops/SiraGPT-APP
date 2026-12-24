"use client"

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { isStableMessage, sameDeliveredAssistantText } from "@/lib/message-preservation"
import type { CitationSession } from "@/components/code/department-computer-pane"
import type { Chat, Message } from "@/lib/chat-context-integrated"
import { researchMetadata } from "@/lib/chat/academic-history"
import { browserSourceAddress, parseReaderAddress } from "@/lib/chat/browser-reader"
import { currentPageFind, declinesWebSearch } from "@/backend/src/services/computer/web-search-directive"
import { requestsInteractiveComputer } from "@/lib/computer-login-handoff"
import { detectComposerAutoMode } from "@/lib/chat/composer-auto-mode"
import { shouldAutoActivateVideoGeneration } from "@/lib/ai-service"
import { withheldSourceLinks } from "@/lib/chat/reader-sources"
import { isUnboundComposerQueueChatId } from "@/lib/chat/composer-queue"
import { extractMemory, extractWebSources } from "@/lib/chat/message-sources"

type Conversation = Pick<Chat, "id" | "messages"> & Partial<Pick<Chat,
  "userId" | "projectId" | "project" | "customGptId" | "customGpt" | "isWordConnectorChat" | "isExcelConnectorChat"
>> & { originalShareId?: string | null; shareId?: string | null; isShared?: boolean; coworkWorkspaceId?: string | null }
type Scope = { owner: string; chatId: string | null; session: AbortSignal }
type Selection = {
  scope: Scope; messageId: string; turn: string | null; acceptedId?: string; confirmedId?: string
  visit?: { index: number; url: string }
}

function turnOf(row: Message) {
  const key = researchMetadata(row).idempotencyKey
  return typeof key === "string" && key ? key : null
}

function sameRows(before: readonly unknown[], after: readonly unknown[], fields: readonly string[]) {
  return before.length === after.length && before.every((row, i) => {
    const other = after[i]
    if (!row || typeof row !== "object" || !other || typeof other !== "object") return false
    return fields.every(field => (row as Record<string, unknown>)[field] === (other as Record<string, unknown>)[field])
  })
}

const sourceFields = ["url", "urlWithheld", "readerIndex", "contextIncluded", "truncated",
  "title", "snippet", "domain", "confidence"]

// syncCompletedTurn replaces the optimistic assistant id after delivery.
// Compare the last committed row to its unique persisted counterpart. Keep
// no snapshot of links or facts, and never transfer to a different answer.
function confirmsSameAnswer(local: Message, saved: Message) {
  if (local.error || saved.error || !sameDeliveredAssistantText(local.content, saved.content)) return false
  const a = extractWebSources(local)
  const b = extractWebSources(saved)
  return a.activity?.query === b.activity?.query && a.activity?.provider === b.activity?.provider &&
    sameRows(a.sources, b.sources, sourceFields) &&
    sameRows(extractMemory(local).memory, extractMemory(saved).memory, ["id", "fact", "category", "tier"])
}

// The panel may display more than it can safely put back into a composer.
// Require an exact, complete, public search from the saved turn. Never
// reconstruct a query from the answer, memory, a URL or a follow-up.
const SEARCH_PROVIDER = /^(?:free(?::(?:aggregate:[1-9]\d?|duckduckgo|wikipedia|searxng))?|tavily|exa|firecrawl|searxng|perplexity)$/
function resumableSearch(chat: Conversation, owner: string, reply: Message, data: ReturnType<typeof extractWebSources>) {
  if (chat.userId !== owner || isUnboundComposerQueueChatId(chat.id) || chat.originalShareId || chat.shareId || chat.isShared ||
      chat.projectId || chat.project || chat.coworkWorkspaceId || chat.customGptId || chat.customGpt ||
      chat.isExcelConnectorChat || chat.isWordConnectorChat) return
  const question = chat.messages[chat.messages.indexOf(reply) - 1]
  const turn = turnOf(reply)
  if (question?.role !== "USER" || !turn?.trim() || turnOf(question) !== turn) return
  for (const row of [question, reply]) {
    const meta = researchMetadata(row)
    if (row.chatId !== chat.id || !isStableMessage(row) || row.error || row.academic || row.files?.length ||
        meta.source || meta.stoppedByUser || meta.stopUnconfirmed || meta.error || meta.regenerated) return
  }
  const { webSearchMeta, webSources } = researchMetadata(reply)
  if (!data.activity || !webSearchMeta || typeof webSearchMeta !== "object" || !Array.isArray(webSources)) return
  const { query, provider, readerCoverage } = webSearchMeta as Record<string, unknown>
  // Gateway metadata is clipped at 200 characters. Decline ambiguous clips
  // and anything that would open a command, app, URL or local Find on input.
  if (typeof query !== "string" || !query || query.length >= 200 || query !== query.trim() ||
      query !== question.content || query !== data.activity.query || provider !== data.activity.provider ||
      typeof provider !== "string" || !SEARCH_PROVIDER.test(provider) || readerCoverage || data.activity.readerCoverage ||
      /@|\bwww\./i.test(query) || parseReaderAddress(query)?.kind !== "search" || declinesWebSearch(query) ||
      currentPageFind(query) !== null || requestsInteractiveComputer(query) || shouldAutoActivateVideoGeneration(query)) return
  const mode = detectComposerAutoMode(query)?.mode
  if (mode && mode !== "web_search") return
  if (!sameRows(data.sources, webSources, sourceFields)) return
  const withheld = withheldSourceLinks(data.sources)
  if (data.sources.some((row, i) => row.contextIncluded === true && row.readerIndex == null &&
      !withheld.has(i) && browserSourceAddress(row.url))) return query
}

function resolve(selection: Selection, scope: Scope, chat: Conversation | null | undefined, previous?: Conversation | null) {
  const { owner, chatId, session } = scope
  if (!owner || !chatId || chat?.id !== chatId || (chat.userId && chat.userId !== owner) ||
      selection.scope.owner !== owner || selection.scope.session !== session || session.aborted) return null
  const adopted = selection.acceptedId === chatId
  if (selection.scope !== scope && !adopted) return null
  // A newly created thread can arrive as an empty shell before its rows.
  // Wait without displaying any text from the provisional chat.
  if (adopted && !chat.messages?.length) return { waiting: true } as const
  const eligible = (row: Message) => row?.role === "ASSISTANT" &&
    (!row.chatId || row.chatId === chatId || (adopted && row.chatId === selection.scope.chatId))
  let confirmedId = selection.confirmedId
  let message = chat.messages?.find(row => eligible(row) && row.id === (confirmedId ?? selection.messageId))
  if (!message && !confirmedId && !adopted && selection.turn && selection.messageId.startsWith("msg-ai-" + chatId + "-") &&
      chat.userId === owner && previous?.id === chatId && (!previous.userId || previous.userId === owner)) {
    const original = previous.messages.filter(row => row.id === selection.messageId && eligible(row))
    const matches = chat.messages?.filter(row => eligible(row) && turnOf(row) === selection.turn)
    if (original.length === 1 && turnOf(original[0]) === selection.turn && matches?.length === 1 &&
        matches[0].chatId === chatId && isStableMessage(matches[0]) && confirmsSameAnswer(original[0], matches[0])) {
      message = matches[0]
      confirmedId = message.id
    }
  }
  if (!message && adopted && selection.turn) {
    const matches = chat.messages?.filter(row => eligible(row) && turnOf(row) === selection.turn)
    if (matches?.length === 1) message = matches[0]
  }
  if (!message || (selection.turn && turnOf(message) !== selection.turn)) return null
  const data = { ...extractWebSources(message), ...extractMemory(message) }
  if (!data.sources.length && !data.memory.length) return null
  const visit = selection.visit
  if (visit) {
    // Recheck the live row, including older ambiguous references, before a
    // browser can mount. Do not derive destinations from titles or snippets.
    const rows = data.sources.filter(Boolean)
    const url = rows[visit.index]?.url
    if (!url || withheldSourceLinks(rows).has(visit.index) || browserSourceAddress(url) !== visit.url) return null
  }
  const key = JSON.stringify([owner, chatId, confirmedId ? selection.messageId : message.id])
  const queryDraft = visit ? undefined : resumableSearch(chat, owner, message, data)
  return { ...data, key, confirmedId, visit, queryDraft, waiting: false } as const
}

// Retain only the selected identity. A fresh render always reads references
// and recalled facts from the current transcript, never from a cached click.
export function useSourcesPanel(owner: string, chat: Conversation | null | undefined) {
  const [selection, setSelection] = useState<Selection | null>(null)
  const chatId = chat?.id ?? null
  const session = authSessionSignal()
  const scope = useMemo(() => ({ owner, chatId, session }), [owner, chatId, session])
  const current = useRef({ scope, chat, selection })
  const selected = useMemo(() => selection && resolve(selection, scope, chat, current.current.chat), [selection, scope, chat])
  useLayoutEffect(() => { current.current = { scope, chat, selection } }, [scope, chat, selection])
  useLayoutEffect(() => () => { current.current = { ...current.current, selection: null } }, [])
  const close = useCallback(() => setSelection(null), [])
  const dismiss = useCallback(() => setSelection(active => active === selection ? null : active), [selection])
  useLayoutEffect(() => {
    if (!selection) return
    if (!selected || session.aborted) return dismiss()
    if (!selected.waiting && selected.confirmedId && !selection.confirmedId) {
      setSelection(active => active === selection ? { ...active, confirmedId: selected.confirmedId } : active)
    }
    session.addEventListener("abort", dismiss, { once: true })
    return () => session.removeEventListener("abort", dismiss)
  }, [selection, selected, session, dismiss])

  const open = useCallback((messageId?: string) => {
    if (!messageId || current.current.scope !== scope) return false
    const live = current.current.chat
    const message = live?.messages?.find(row => row?.id === messageId)
    if (!message) return false
    const target = { scope, messageId, turn: turnOf(message) }
    if (!resolve(target, scope, live)) return false
    setSelection(target)
    return true
  }, [scope])

  const visit = useCallback((index: number, url: string) => {
    const live = current.current
    if (!selection || live.selection !== selection || selection.visit || !Number.isSafeInteger(index) || !url) return false
    const next = { ...selection, visit: { index, url } }
    const data = resolve(next, live.scope, live.chat)
    if (!data || data.waiting) return false
    current.current = { ...live, selection: next }
    setSelection(next)
    return true
  }, [selection])
  const returnToSources = useCallback(() => {
    setSelection(row => row === selection && row?.visit ? { ...row, visit: undefined } : row)
  }, [selection])

  const bindChat = useCallback((id: string, temporaryId: string | null) => {
    if (!temporaryId || !isUnboundComposerQueueChatId(temporaryId) || isUnboundComposerQueueChatId(id)) return
    setSelection(active => active && !active.acceptedId && active.scope.owner === owner &&
      active.scope.session === session && !session.aborted && active.scope.chatId === temporaryId
      ? { ...active, acceptedId: id } : active)
  }, [owner, session])

  const data = selected && !selected.waiting ? selected : null
  const readSearch = data?.queryDraft ? () => {
    const live = current.current
    if (!selection || live.selection !== selection || live.scope !== scope || live.chat !== chat) return
    const latest = resolve(selection, live.scope, live.chat)
    if (latest && !latest.waiting && latest.key === data.key && latest.queryDraft === data.queryDraft) return latest.queryDraft
  } : undefined
  // One identity for this open sources panel only, discarded with the
  // selected turn, conversation or account. Never store an embed URL.
  const citationSession = useMemo<CitationSession>(() => ({ current: null }), [scope, data?.key, selection?.turn])
  return { data, citationSession, open, close, dismiss, visit, returnToSources, bindChat, readSearch }
}
