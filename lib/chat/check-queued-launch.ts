import { isConfirmedAgentStopReason } from "../../backend/src/services/agents/react-run-outcome"
import { launchDigest, taskLaunchPath } from "../agent-task-recovery-key"
import { apiClient } from "../api"
import { getSameOriginApiBaseUrl } from "../api-base-url"
import { authenticatedFetch, authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "../authenticated-fetch"
import type { Chat } from "../chat-context-integrated"
import { confirmedEditReceipt } from "../document-edit-stream"
import { interruptible } from "../document-stream"
import { parseQueuedLaunch, type QueuedLaunch } from "./queued-launch"

type Ticket = {
  owner: string; chatId: string; key: string; prompt: string; launch: QueuedLaunch; signal?: AbortSignal
}
type Row = Record<string, unknown>
type Pair = { history: Chat; q: number; a: number }

function parse(value: unknown) {
  return typeof value === "string" ? JSON.parse(value) as unknown : value
}
function row(value: unknown): Row | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined
}
function text(value: unknown): value is string { return typeof value === "string" && !!value.trim() }

// The two endpoints use different identifiers for the same artifact. Verify
// both identity and its download link without visiting or resolving any URL.
function files(value: unknown, edit = false) {
  const list = parse(value)
  if (!Array.isArray(list)) return
  const seen = new Set<string>()
  const names: string[] = []
  for (const item of list) {
    const file = row(item)
    if (!file) return
    const id = edit ? file.artifactId : file.id
    const url = file.downloadUrl ?? file.url
    const validation = row(file.validation)
    if (typeof id !== "string" || !/^[a-f0-9]{8,40}$/.test(id) || seen.has(id) ||
        !text(url) || url.split("?")[0] !== "/api/agent/artifact/" + id ||
        (file.url != null && file.url !== url) || validation?.ok === false || validation?.passed === false) return
    seen.add(id)
    names.push(JSON.stringify([id, url, file.filename, file.format]))
  }
  return JSON.stringify(names)
}

function pairFor(history: Chat, ticket: Ticket, field: "taskId" | "idempotencyKey", id: string) {
  if (!history || history.id !== ticket.chatId || history.userId !== ticket.owner ||
      row(history)?.deletedAt || !Array.isArray(history.messages)) return
  const indices: number[] = []
  const metadata = history.messages.map((entry, index) => {
    const meta = row(parse(entry?.metadata))
    if (meta?.[field] === id) indices.push(index)
    return meta
  })
  if (indices.length !== 2) return
  const [q, a] = indices
  const question = history.messages[q], answer = history.messages[a]
  const user = metadata[q], reply = metadata[a]
  if (a !== q + 1 || !user || !reply || question.role !== "USER" || answer.role !== "ASSISTANT" ||
      question.id === answer.id || !text(question.content) || !text(answer.content)) return
  for (const index of indices) {
    const entry = row(history.messages[index])!
    const meta = metadata[index]!
    if (!text(entry.id) || entry.chatId !== ticket.chatId || entry.deletedAt || entry.isError || entry.error ||
        entry.isStreaming || entry.turnReview || meta.error || meta.stoppedByUser || meta.errorCode ||
        (meta.idempotencyKey != null && meta.idempotencyKey !== ticket.key)) return
  }
  return { q, a, question, answer, user, reply }
}

function successfulCard(state: Row, taskId: string, answerId: string) {
  const meta = row(state.meta)
  if (state.done !== true || state.error || state.errorCode || typeof state.finalText !== "string" ||
      !Array.isArray(state.artifacts) || !(state.finalText.trim() || state.artifacts.length) ||
      !files(state.artifacts) || (meta?.taskId != null && meta.taskId !== taskId) ||
      (meta?.assistantMessageId != null && meta.assistantMessageId !== answerId)) return false
  if (row(state.documentPolicy)?.mode === "doc_required" && !state.artifacts.length) return false
  if (isConfirmedAgentStopReason(state.stoppedReason)) return true
  // A deterministic file-producing runner uses its own success code. A
  // partial delivery, later handoff or mere clarification stays for review.
  return state.stoppedReason === "agent_runner" && state.artifacts.length > 0
}

function taskPair(history: Chat, ticket: Ticket, taskId: string, events: Row): Pair | undefined {
  const pair = pairFor(history, ticket, "taskId", taskId)
  if (!pair) return
  const { q, a, question, answer, user, reply } = pair
  const state = row(events.streamState)
  if (user.source !== "agent-task-user" || reply.source !== "agent-task" || reply.status !== "completed" ||
      reply.displayGoal !== question.content || !state || !successfulCard(state, taskId, answer.id) ||
      reply.stoppedReason !== state.stoppedReason || reply.mediaDeliveryHandoff || reply.mediaDeliveryAmended) return
  const prompt = ticket.prompt.trim().replace(/\s+/g, " ")
  if (ticket.launch.kind === "document-cycle") {
    // The professional-cycle endpoint persists its generated display goal.
    if (!question.content.startsWith("Documento profesional: ") || !question.content.includes(' sobre "' + prompt + '" (campo: ')) return
    const formats = (state.artifacts as Row[]).map(artifact => artifact.format)
    if (!formats.includes("docx") || !formats.includes("pdf")) return
  } else if (question.content !== prompt) return

  const match = /^\x60{3}agent-task-state\n([^\n]+)\n\x60{3}([\s\S]*)$/.exec(answer.content)
  const card = match && row(parse(match[1]))
  if (!match || !card || !successfulCard(card, taskId, answer.id) ||
      card.stoppedReason !== state.stoppedReason || card.finalText !== state.finalText ||
      match[2] !== (state.finalText ? "\n\n" + state.finalText : "")) return
  const expected = files(state.artifacts)
  if (![events.artifacts, card.artifacts, reply.artifacts].every(value => files(value) === expected)) return
  const closing = Array.isArray(events.events) ? events.events.findLast(event => event?.type === "done") : undefined
  if (closing && ((closing.dbMessageId != null && closing.dbMessageId !== answer.id) ||
      (closing.taskId != null && closing.taskId !== taskId) || closing.stoppedReason !== state.stoppedReason)) return
  return { history, q, a }
}

async function read(path: string, signal: AbortSignal, headers: Record<string, string> = {}) {
  signal.throwIfAborted()
  const response = await authenticatedFetch(getSameOriginApiBaseUrl() + path, {
    method: "GET", credentials: "include", signal, cache: "no-store", redirect: "error",
    headers: { Accept: "application/json", ...headers },
  }, { singleDispatch: true, csrfSignal: signal })
  if (signal.aborted || response.status !== 200 || response.redirected) return
  return row(await response.json())
}

/** One read-only check, including after a page reload that saw no ACK. A
 * missing, pending or inconsistent receipt never authorizes another launch. */
export async function checkQueuedLaunch(ticket: Ticket): Promise<Pair | undefined> {
  try {
    const { owner, chatId, key, prompt } = ticket
    const launch = parseQueuedLaunch(ticket.launch, chatId)
    if (!launch || !text(owner) || !text(prompt) || !/^[A-Za-z0-9._~:/+=@-]{1,200}$/.test(key)) return
    const session = captureAuthSession()
    const signals = [authSessionSignal(), AbortSignal.timeout(15_000)]
    if (ticket.signal) signals.push(ticket.signal)
    const signal = AbortSignal.any(signals)
    const valid = () => !signal.aborted && isAuthSessionCurrent(session)
    const history = async (): Promise<Chat> => (await apiClient.getChat(chatId, {
      signal, cache: "no-store", readOnly: true,
    })).chat
    if (!valid()) return
    const result = await interruptible(signal, (async (): Promise<Pair | undefined> => {
      if (launch.kind === "document-edit") {
        const suffix = await launchDigest([owner, chatId, key])
        if (!valid()) return
        const receipt = await read("/chats/" + encodeURIComponent(chatId) + "/document-edit/receipt", signal, { "Idempotency-Key": key })
        if (!valid() || !confirmedEditReceipt(receipt, { chatId, idempotencyKey: key, streamId: launch.streamId }, "deu" + suffix)) return
        const chat = await history()
        const pair = pairFor(chat, ticket, "idempotencyKey", key)
        if (!pair) return
        const { q, a, question, answer, user, reply } = pair
        const outcome = row(reply.documentResult)
        const links = files(receipt.files, true)
        if (user.source !== "document-editor" || reply.source !== "document-editor" ||
            row(user.documentEdit)?.state !== "closed" || outcome?.ok !== true || outcome.code || outcome.partial ||
            user.streamId !== launch.streamId || reply.streamId !== launch.streamId ||
            question.id !== receipt.userMessageId || answer.id !== receipt.assistantMessageId ||
            question.content !== prompt || answer.content !== receipt.content || !links || files(answer.files, true) !== links) return
        return { history: chat, q, a }
      }
      if (await launchDigest(key) !== launch.keyHash || !valid()) return
      const found = await read(taskLaunchPath(launch), signal)
      const taskId = found?.taskId
      if (!valid() || found?.ok !== true || typeof taskId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(taskId)) return
      const events = await read("/agent/task/" + encodeURIComponent(taskId) + "/events?after=0", signal)
      if (!valid() || events?.ok !== true || events.taskId !== taskId || events.chatId !== chatId ||
          events.status !== "completed" || events.lastError || events.error) return
      return taskPair(await history(), ticket, taskId, events)
    })())
    if (valid()) return result
  } catch { /* Leave the review in place. Never expose credentials, query parameters or content. */ }
}
