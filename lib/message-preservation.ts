import { mergeMessageFileLists, parseMessageFiles, resolveUploadFileId } from './chat/composer-files';
import { showUnanswered } from './chat/unanswered-turns';

export type ChatMessageLike = {
  id?: string;
  role?: string;
  content?: unknown;
  files?: unknown;
  metadata?: unknown;
  [key: string]: unknown;
};

export type ChatLike<TMessage extends ChatMessageLike = ChatMessageLike> = {
  id?: string;
  messages?: TMessage[];
  [key: string]: unknown;
};

const isUserMessage = (message: Pick<ChatMessageLike, 'role'> | undefined) =>
  String(message?.role || '').toUpperCase() === 'USER';

const asText = (value: unknown) =>
  typeof value === 'string' ? value : value == null ? '' : String(value);

const hasText = (value: unknown) => asText(value).trim().length > 0;

/**
 * Optimistic placeholder sentinels the composer inserts while a job runs
 * ("[GENERATING_IMAGE]", "[GENERATING_PPT]", "[PROCESSING_GMAIL]", …). They
 * are never real content: a server refresh must not treat them as richer
 * than the persisted turn (that grafted "Generando…" onto the finished
 * image and showed the card twice) nor keep them as orphans once the server
 * has the turn.
 */
const PLACEHOLDER_SENTINEL_RE = /^\s*\[(?:GENERATING|PROCESSING|THESIS_GENERATING)[A-Z_]*\]/;
export const isPlaceholderSentinel = (value: unknown) => PLACEHOLDER_SENTINEL_RE.test(asText(value));

const AGENT_TASK_STATE_RE = /^```agent-task-state\s*\n([\s\S]*?)\n```\s*/;

// A streamed chat answer can include a completed progress card while the
// persisted message stores only the prose. Accept that representation change
// only if the final text and the entire visible suffix both match the row.
export function sameDeliveredAssistantText(local: string, saved: string): boolean {
  if (typeof local !== 'string' || typeof saved !== 'string' || !saved.trim()) return false;
  if (local === saved) return true;
  const match = local.match(AGENT_TASK_STATE_RE);
  if (!match || local.slice(match[0].length) !== saved) return false;
  try {
    const card = JSON.parse(match[1]);
    return card?.done === true && (card.status == null || card.status === 'completed') &&
      !card.error && !card.errorCode && !card.stoppedReason && card.finalText === saved &&
      Array.isArray(card.artifacts) && card.artifacts.length === 0;
  } catch { return false; }
}

export type AgentTaskContentInfo = {
  hasEnvelope: boolean;
  done: boolean;
  error: boolean;
  taskId?: string;
  stoppedReason?: string;
  mediaDeliveryHandoff?: string;
  transcriptionFileIds?: string[];
  finalTextLength: number;
  trailingTextLength: number;
  visibleTextLength: number;
};

export const parseAgentTaskContent = (value: unknown): AgentTaskContentInfo => {
  const raw = asText(value);
  const match = raw.match(AGENT_TASK_STATE_RE);
  if (!match) {
    return {
      hasEnvelope: false,
      done: false,
      error: false,
      finalTextLength: 0,
      trailingTextLength: 0,
      visibleTextLength: raw.trim().length,
    };
  }

  let state: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(match[1]);
    if (parsed && typeof parsed === 'object') {
      state = parsed as Record<string, unknown>;
    }
  } catch {
    // Keep the envelope classification; malformed state should not crash merges.
  }

  const trailingText = raw.slice(match[0].length).trim();
  const finalText = typeof state?.finalText === 'string' ? state.finalText.trim() : '';
  const status = typeof state?.status === 'string' ? state.status.toLowerCase() : '';
  const done = state?.done === true || ['completed', 'failed', 'error', 'cancelled', 'canceled'].includes(status);
  const error = Boolean(state?.error) || ['failed', 'error', 'cancelled', 'canceled'].includes(status);
  const meta = state?.meta && typeof state.meta === 'object'
    ? state.meta as Record<string, unknown>
    : null;
  const taskId = typeof state?.taskId === 'string'
    ? state.taskId
    : typeof meta?.taskId === 'string'
      ? meta.taskId
      : undefined;
  const visibleText = trailingText || (done && !error ? finalText : '');

  return {
    hasEnvelope: true,
    done,
    error,
    taskId,
    ...(typeof state?.stoppedReason === 'string' ? { stoppedReason: state.stoppedReason } : {}),
    ...(typeof (state?.mediaDeliveryHandoff ?? meta?.mediaDeliveryHandoff) === 'string'
      ? { mediaDeliveryHandoff: (state?.mediaDeliveryHandoff ?? meta?.mediaDeliveryHandoff) as string } : {}),
    ...(Array.isArray(state?.transcriptionFileIds ?? meta?.transcriptionFileIds)
      ? { transcriptionFileIds: ((state?.transcriptionFileIds ?? meta?.transcriptionFileIds) as unknown[])
        .filter((id): id is string => typeof id === 'string') }
      : {}),
    finalTextLength: finalText.length,
    trailingTextLength: trailingText.length,
    visibleTextLength: visibleText.length,
  };
};

const isCompletedAgentTaskContentInfo = (info: AgentTaskContentInfo) =>
  info.hasEnvelope && info.done && !info.error && info.visibleTextLength > 0;

export const hasCompletedAgentTaskContent = (value: unknown) =>
  isCompletedAgentTaskContentInfo(parseAgentTaskContent(value));

const hasCompletedAgentTaskAssistantContent = (messages: DedupeMessageLike[] = []) =>
  messages.some((message) =>
    message?.role &&
    !isUserMessage(message) &&
    hasCompletedAgentTaskContent(message.content)
  );

/**
 * The answers on the page say more than the saved ones: the last turn is not
 * saved yet. The card of a task that ended is the same one however each side
 * wrote it: a song a few letters longer here hid the video that came after it.
 */
export function pageIsAhead(local: DedupeMessageLike[] = [], saved: DedupeMessageLike[] = []): boolean {
  const ended = new Set(saved.filter(({ id, content }) => {
    const { hasEnvelope, done } = parseAgentTaskContent(content);
    return id && hasEnvelope && done;
  }).map(({ id }) => id));
  const said = (messages: DedupeMessageLike[]) => messages.reduce((sum, message) => (
    message?.role && !isUserMessage(message) && !ended.has(message.id) ? sum + asText(message.content).length : sum
  ), 0);
  return said(local) > said(saved) && !hasCompletedAgentTaskAssistantContent(saved);
}

const shouldPreserveLocalAssistantContent = (incomingContent: unknown, localContent: unknown) => {
  const incomingText = asText(incomingContent);
  const localText = asText(localContent);
  if (!hasText(localText)) return false;
  if (isPlaceholderSentinel(localText)) return false;

  const incomingTask = parseAgentTaskContent(incomingText);
  const localTask = parseAgentTaskContent(localText);
  const incomingCompleted = isCompletedAgentTaskContentInfo(incomingTask);
  const localCompleted = isCompletedAgentTaskContentInfo(localTask);
  const sameAgentTask = Boolean(
    incomingTask.taskId
    && localTask.taskId
    && incomingTask.taskId === localTask.taskId
  );

  // Durable task completion can reach the event log just before the final
  // assistant message is committed. A refresh during that narrow window must
  // not replace a terminal bubble (including errors/cancellation) with the
  // older pending copy of the very same task, regardless of payload length.
  if (sameAgentTask && localTask.done && !incomingTask.done) return true;
  if (sameAgentTask && incomingTask.done && !localTask.done) return false;
  if (incomingTask.taskId && localTask.taskId && !sameAgentTask) return false;

  if (incomingCompleted && !localCompleted) return false;
  if (incomingCompleted && localCompleted) {
    return localTask.visibleTextLength > incomingTask.visibleTextLength + 20;
  }

  if (!incomingTask.hasEnvelope && hasText(incomingText) && localTask.hasEnvelope && !localCompleted) {
    return false;
  }

  if (incomingTask.hasEnvelope || localTask.hasEnvelope) {
    const incomingVisible = incomingTask.hasEnvelope ? incomingTask.visibleTextLength : incomingText.trim().length;
    const localVisible = localTask.hasEnvelope ? localTask.visibleTextLength : localText.trim().length;
    if (incomingVisible > 0 || localVisible > 0) {
      return localVisible > incomingVisible + 20;
    }
  }

  return !hasText(incomingText) || localText.length > incomingText.length;
};

// A document reply is saved whole and once. A longer local notice about a
// lost connection is never the better copy.
const isSavedDocument = (message: ChatMessageLike) => parseTurnMetadata(message.metadata).documentResult != null;

const hasFiles = (value: unknown) => {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== 'string') return false;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
};


/**
 * Backend refreshes can race with optimistic UI updates or return partial
 * records after tool pipelines. User turns are source-of-truth for the UI:
 * once the user sees their own text, a later server payload must not erase it.
 */
const mediaDeliveryKey = (message: ChatMessageLike) => {
  const metadata = parseTurnMetadata(message.metadata);
  return metadata.source === 'media-delivery'
    ? String(metadata.mediaDelivery || message.id || 'media-delivery') : '';
};

export function mergeMessagesPreservingUserContent<TMessage extends ChatMessageLike>(
  incomingMessages: TMessage[] = [],
  localMessages: TMessage[] = [],
): TMessage[] {
  const localById = new Map<string, TMessage>();
  const localUsersByOrdinal: TMessage[] = [];
  const localUsersByTurn = new Map<string, TMessage>();
  const matchedUsers = new Map<TMessage, TMessage>();
  const knownIds = new Set<string>();
  const knownTurns = new Set<string>();

  for (const message of localMessages) {
    if (message?.id) localById.set(message.id, message);
    if (!isUserMessage(message)) continue;
    localUsersByOrdinal.push(message);
    const key = turnIdentityKey(message);
    if (key) localUsersByTurn.set(key, message);
  }
  for (const incoming of incomingMessages) {
    if (!isUserMessage(incoming)) continue;
    if (incoming.id) knownIds.add(incoming.id);
    const key = turnIdentityKey(incoming);
    if (key) knownTurns.add(key);
  }

  // A composer placeholder and its streamed answer can coexist locally.
  // Server persistence collapses them into one message, so assistant ordinals
  // alone do not identify a turn once the next user prompt has been sent.
  const localAssistantsByOrdinal: TMessage[] = [];
  const localAssistantsByTurn = new Map<string, TMessage>();
  for (const message of localMessages) {
    if (!message?.role || isUserMessage(message)) continue;
    if (!mediaDeliveryKey(message)) localAssistantsByOrdinal.push(message);
    const turn = turnIdentityKey(message);
    if (!turn) continue;
    const key = `${String(message.role).toUpperCase()}:${turn}`;
    const existing = localAssistantsByTurn.get(key);
    if (!existing || shouldPreserveLocalAssistantContent(existing.content, message.content)) {
      localAssistantsByTurn.set(key, message);
    }
  }

  // A receipt or the persisted message id wins over position. Reserve known
  // matches first so a partial refresh cannot borrow a newer upload from a
  // different turn. Legacy records may have only text or an empty echo.
  let userOrdinal = -1;
  let asstOrdinal = -1;
  const enriched: TMessage[] = incomingMessages.map((incoming) => {
    if (isUserMessage(incoming)) {
      userOrdinal += 1;
      const key = turnIdentityKey(incoming);
      const byId = incoming.id ? localById.get(incoming.id) : undefined;
      const byTurn = key ? localUsersByTurn.get(key) : undefined;
      const legacy = (candidate: TMessage | undefined) => {
        if (!candidate || matchedUsers.has(candidate) || candidate.id && knownIds.has(candidate.id)) return false;
        const otherKey = turnIdentityKey(candidate);
        if (otherKey && (key || knownTurns.has(otherKey))) return false;
        return attachmentsCompatible(candidate, incoming);
      };
      let localMatch = byId && isUserMessage(byId) ? byId : byTurn;
      if (!localMatch) {
        const ordinal = localUsersByOrdinal[userOrdinal];
        if (legacy(ordinal) && (!hasText(incoming.content) || sameContentNormalized(ordinal, incoming))) {
          localMatch = ordinal;
        } else if (hasText(incoming.content)) {
          localMatch = localUsersByOrdinal.find(candidate =>
            sameContentNormalized(candidate, incoming) && legacy(candidate));
        }
      }

      if (!localMatch) return incoming;
      const next: TMessage = { ...incoming };
      matchedUsers.set(localMatch, next);

      const incomingText = asText(next.content);
      const localText = asText(localMatch.content);
      // Defensive: pick the LONGER non-empty content. This prevents the
      // "text disappears after assistant responds" regression where a
      // server refresh returned the same user turn with content="" while
      // local still had the original text.
      if (hasText(localText) && (!hasText(incomingText) || localText.length > incomingText.length)) {
        next.content = localText as TMessage['content'];
      }

      if (parseMessageFiles(localMatch.files).length > 0 || parseMessageFiles(next.files).length > 0) {
        next.files = mergeMessageFileLists(next.files, localMatch.files) as TMessage['files'];
      }

      return next;
    }

    // ── Pass 1b - preserve assistant content / files when the server's
    // copy is empty or shorter (mid-persistence race). Mirrors the
    // user-side logic above: if local rendered a real answer and the
    // refresh arrived before the backend finished saving, keep the
    // local content so the bubble doesn't flash and vanish. Also
    // guards against partial saves where the server returns a
    // truncated version of the assistant message.
    if (incoming?.role) {
      const incomingDelivery = mediaDeliveryKey(incoming);
      if (!incomingDelivery) asstOrdinal += 1;
      const incomingTurn = turnIdentityKey(incoming);
      const byId = incoming.id ? localById.get(incoming.id) : undefined;
      const byTurn = incomingTurn
        ? localAssistantsByTurn.get(`${String(incoming.role).toUpperCase()}:${incomingTurn}`)
        : undefined;
      const byOrdinal = incomingDelivery ? undefined : localAssistantsByOrdinal[asstOrdinal];
      const compatibleTurn = (candidate: TMessage | undefined) => candidate
        && incomingDelivery === mediaDeliveryKey(candidate)
        && (!incomingTurn || !turnIdentityKey(candidate) || turnIdentityKey(candidate) === incomingTurn);
      // Keep legacy ordinal recovery for messages without turn metadata, but
      // never graft an earlier answer or its files onto a different known turn.
      const localMatch = (compatibleTurn(byId) ? byId : undefined)
        || (compatibleTurn(byTurn) ? byTurn : undefined)
        || (compatibleTurn(byOrdinal) ? byOrdinal : undefined);
      if (!localMatch) return incoming;

      const next: TMessage = { ...incoming };
      const incomingText = asText(next.content);
      const localText = asText(localMatch.content);
      if (!isSavedDocument(next) && shouldPreserveLocalAssistantContent(incomingText, localText)) {
        next.content = localText as TMessage['content'];
      }
      if (!(next as { model?: unknown }).model && (localMatch as { model?: unknown }).model) {
        (next as { model?: unknown }).model = (localMatch as { model?: unknown }).model;
      }
      if (parseMessageFiles(localMatch.files).length > 0 || parseMessageFiles(next.files).length > 0) {
        next.files = mergeMessageFileLists(next.files, localMatch.files) as TMessage['files'];
      }
      return next;
    }

    return incoming;
  });

  // Pass 2 - re-insert any local user message that was DROPPED by the server.
  // This guards against the bug where a server refresh returns the assistant
  // turn but omits the user message that triggered it (race condition,
  // partial backend save, transcription pipeline replacing the turn, etc.).
  // A user message the user already SAW must never disappear from the UI.
  if (localUsersByOrdinal.length === 0) {
    // No local user messages to re-stitch, but Pass 3 still needs to run
    // for orphan assistant tail preservation (e.g. seed-assistant-only
    // chats where the user hasn't typed yet but a stream just finished).
    return preserveOrphanAssistantMessages(enriched, localMessages);
  }

  const orphans: { localIndex: number; message: TMessage }[] = [];
  for (let i = 0; i < localMessages.length; i++) {
    const local = localMessages[i];
    if (!isUserMessage(local) || matchedUsers.has(local)) continue;
    if (local.id && knownIds.has(local.id)) continue;
    const key = turnIdentityKey(local);
    if (key && knownTurns.has(key)) continue;
    orphans.push({ localIndex: i, message: local });
  }

  if (orphans.length === 0) {
    // No orphan users to re-insert, but Pass 3 still applies for the
    // assistant-tail race (the common case when the server merely lags
    // on persisting the just-completed assistant turn).
    return preserveOrphanAssistantMessages(enriched, localMessages);
  }

  // Re-stitch: for each orphan, insert it before the assistant message that
  // immediately follows it in the local order (so the rendered timeline
  // stays consistent with what the user actually saw).
  const result: TMessage[] = [...enriched];
  for (const { localIndex, message } of orphans) {
    // Prefer the next surviving row. An earlier upload may still be in
    // flight when a partial history response already includes its successor.
    let insertIdx = result.length;
    for (let j = localIndex + 1; j < localMessages.length; j++) {
      const row = localMessages[j];
      const matched = matchedUsers.get(row);
      const idx = matched ? result.indexOf(matched)
        : row?.id && !isUserMessage(row) ? result.findIndex(m => m.id === row.id) : -1;
      if (idx >= 0) { insertIdx = idx; break; }
    }
    if (insertIdx === result.length) {
      const localAssistantCountBefore = localMessages
        .slice(0, localIndex)
        .filter(m => !isUserMessage(m) && !!m?.role).length;
      let assistantOrdinal = -1;
      const idx = result.findIndex(m => {
        if (isUserMessage(m) || !m?.role) return false;
        assistantOrdinal += 1;
        return assistantOrdinal >= localAssistantCountBefore;
      });
      if (idx >= 0) insertIdx = idx;
    }
    result.splice(insertIdx, 0, message);
  }
  // Pass 3 - tail-preserve recent assistant turns. See
  // preserveOrphanAssistantMessages for the rationale (closes the
  // "answer flashes then disappears" race after stream completion).
  return preserveOrphanAssistantMessages(result, localMessages);
}

const OPTIMISTIC_ID_RE = /^msg-(?:user|ai|temp|assistant-processing)-/;

function parseTurnMetadata(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

// Per-message memo for the identity key and the whitespace-normalised text.
// dedupeMessages runs on EVERY stream flush (~60 Hz) over the whole chat, and
// Pass B compares each optimistic bubble against every stable row: without
// the memo that was a JSON.parse of the metadata plus a regex pass over every
// historical answer per frame — the chat got slower the longer it ran.
// Historical rows are reference-stable, so the memo hits; the live bubble is
// a new object each frame and is normalised once per frame (its own length).
type IdentityMemo = { metadata: unknown; key: string };
type NormalizedMemo = { content: unknown; text: string };
const identityMemo = new WeakMap<object, IdentityMemo>();
const normalizedMemo = new WeakMap<object, NormalizedMemo>();

function computeTurnIdentityKey(metadata: unknown): string {
  const parsed = parseTurnMetadata(metadata);
  const key = parsed.idempotencyKey || parsed.streamId || parsed.turnKey;
  return typeof key === 'string' ? key.trim() : '';
}

export function turnIdentityKey(message?: { metadata?: unknown } | null): string {
  if (!message || typeof message !== 'object') return '';
  const hit = identityMemo.get(message);
  if (hit && hit.metadata === message.metadata) return hit.key;
  const key = computeTurnIdentityKey(message.metadata);
  identityMemo.set(message, { metadata: message.metadata, key });
  return key;
}

function normalizedText(message: { content?: unknown } | null | undefined): string {
  if (!message || typeof message !== 'object') return '';
  const hit = normalizedMemo.get(message);
  if (hit && hit.content === message.content) return hit.text;
  const text = asText(message.content).trim().replace(/\s+/g, ' ');
  normalizedMemo.set(message, { content: message.content, text });
  return text;
}

// Minimal structural shape for dedupe — deliberately WITHOUT ChatMessageLike's
// `[key: string]: unknown` index signature, so concrete app message types
// (e.g. the frontend `Message`) are assignable without a cast.
type DedupeMessageLike = {
  metadata?: unknown;
  id?: string;
  role?: string;
  content?: unknown;
  timestamp?: unknown;
  createdAt?: unknown;
  files?: unknown;
};

const sameContentNormalized = (a: DedupeMessageLike, b: DedupeMessageLike) => {
  // Tolerate trivial whitespace differences (server may collapse newlines).
  const ta = normalizedText(a);
  if (!ta) return false;
  const tb = normalizedText(b);
  if (!tb) return false;
  return ta === tb;
};

const richerMessage = <T extends DedupeMessageLike>(a: T, b: T): T => {
  // Prefer the copy with more content; on a tie prefer the stable
  // (non-optimistic) id because that's the server's source-of-truth record.
  // Files are merged onto the winner so an optimistic audio chip is not
  // dropped when the server twin has the same text but empty/id-only files.
  const la = asText(a?.content).length;
  const lb = asText(b?.content).length;
  let winner: T
  if (lb > la) winner = b;
  else if (la > lb) winner = a;
  else {
    const aOptimistic = a?.id ? OPTIMISTIC_ID_RE.test(String(a.id)) : true;
    const bOptimistic = b?.id ? OPTIMISTIC_ID_RE.test(String(b.id)) : true;
    winner = aOptimistic && !bOptimistic ? b : a;
  }
  const other = winner === a ? b : a
  const winnerModel = (winner as { model?: unknown }).model
  const otherModel = (other as { model?: unknown }).model
  const graftedModel = winnerModel || otherModel
  const needsFiles = parseMessageFiles(a?.files).length > 0 || parseMessageFiles(b?.files).length > 0
  if (!needsFiles && !(!winnerModel && otherModel)) {
    return winner
  }
  return {
    ...winner,
    ...(graftedModel ? { model: graftedModel } : {}),
    ...(needsFiles ? { files: mergeMessageFileLists(winner.files, other.files) } : {}),
  } as T
};

export const isStableMessage = (message?: DedupeMessageLike) => {
  const id = message?.id ? String(message.id) : '';
  return Boolean(id) && !OPTIMISTIC_ID_RE.test(id);
};

const messageTimeMs = (message?: DedupeMessageLike) => {
  const raw = message?.timestamp ?? message?.createdAt;
  if (typeof raw !== 'string' && typeof raw !== 'number' && !(raw instanceof Date)) {
    return NaN;
  }
  const parsed = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : NaN;
};

const isRole = (message: DedupeMessageLike | undefined, role: string) =>
  String(message?.role || '').toUpperCase() === role;

// One attachment → a stable identity: the upload id when the row carries one,
// otherwise name + size + url. Used to tell «the same turn persisted by the
// server» from «a new turn that happens to repeat the composer's automatic
// prompt» («Analiza los archivos adjuntos…» with a different video).
const attachmentIdentity = (file: unknown): string => {
  const uploadId = resolveUploadFileId(file);
  if (uploadId) return `id:${uploadId}`;
  if (!file || typeof file !== 'object') return '';
  const meta = file as { name?: unknown; originalName?: unknown; size?: unknown; url?: unknown };
  const name = typeof meta.name === 'string' ? meta.name : typeof meta.originalName === 'string' ? meta.originalName : '';
  const url = typeof meta.url === 'string' ? meta.url : '';
  if (!name && !url) return '';
  const size = typeof meta.size === 'number' ? String(meta.size) : '';
  return 'meta:' + JSON.stringify([name, size, url]);
};

// A common file does not establish identity: two distinct turns can refer
// to the same template with different data. Match unordered complete sets.
// An optimistic echo can lack file metadata until the upload resolves.
const attachmentsCompatible = (a: DedupeMessageLike, b: DedupeMessageLike, allowMissing = true) => {
  if (!a.files && !b.files) return true;
  const left = parseMessageFiles(a.files);
  const right = parseMessageFiles(b.files);
  if (!left.length || !right.length) return allowMissing || left.length === right.length;
  if (left.length !== right.length) return false;
  const ids = new Set(left.map(attachmentIdentity));
  if (ids.has('') || ids.size !== left.length) return false;
  return right.every(file => ids.delete(attachmentIdentity(file)));
};

const samePersistedCopy = (a: DedupeMessageLike, b: DedupeMessageLike) => {
  if (!sameContentNormalized(a, b)) return false;
  const key = turnIdentityKey(a);
  return key === turnIdentityKey(b) && attachmentsCompatible(a, b, !!key);
};

// A stable assistant row that already holds an answer: plain text, or an
// agent-task envelope that reached a terminal state. A running envelope or an
// empty placeholder is not an answer yet.
//
// Memoised per row object (invalidated when `content` changes): Pass B asks
// this for every row between an optimistic bubble and each stable candidate
// with the same text, on every stream flush. Agent-task rows are a JSON
// envelope, so without the memo a long chat re-parsed every historical
// envelope per frame — the «se pone lento» of 2026-10-02 in another guise.
type AnsweredMemo = { content: unknown; answered: boolean };
const answeredMemo = new WeakMap<object, AnsweredMemo>();

const computeAnsweredAssistant = (message: DedupeMessageLike) => {
  const text = asText(message.content);
  if (!hasText(text) || isPlaceholderSentinel(text)) return false;
  const task = parseAgentTaskContent(text);
  return task.hasEnvelope ? task.done : true;
};

const isAnsweredAssistant = (message: DedupeMessageLike | undefined) => {
  if (!message || !isStableMessage(message) || !isRole(message, 'ASSISTANT')) return false;
  const hit = answeredMemo.get(message);
  if (hit && hit.content === message.content) return hit.answered;
  const answered = computeAnsweredAssistant(message);
  answeredMemo.set(message, { content: message.content, answered });
  return answered;
};

const answeredTurnBetween = (messages: DedupeMessageLike[], indexA: number, indexB: number) => {
  const lo = Math.min(indexA, indexB);
  const hi = Math.max(indexA, indexB);
  for (let index = lo + 1; index < hi; index += 1) {
    if (isAnsweredAssistant(messages[index])) return true;
  }
  return false;
};

/**
 * Final safety net against the optimistic-UI message-duplication bug — the
 * same turn surviving twice in the rendered list. Two failure modes collapse
 * here:
 *
 *  1. **Exact id collision** — two entries share an id (e.g. an AI placeholder
 *     that was both replaced in place AND re-stitched as an orphan). We keep
 *     the richer copy in the slot where the id first appeared.
 *  2. **Optimistic / server twins** — an optimistic message
 *     (`msg-user-…` / `msg-ai-…` / `msg-temp-…`) sitting next to its
 *     server-persisted copy (stable id, same role, same text). The server
 *     copy is canonical, so the optimistic twin is dropped. This is the
 *     exact "sigue duplicando los mensajes" case: the content-/ordinal-based
 *     merge couldn't align the two ids, so both ended up in the list.
 *
 * Insertion order is preserved and, when nothing is duplicated, the original
 * array reference is returned so React bails out of needless re-renders.
 */
export function dedupeMessages<TMessage extends DedupeMessageLike>(
  messages: TMessage[] = [],
): TMessage[] {
  if (!Array.isArray(messages) || messages.length < 2) return messages;

  // Pass A — collapse exact-id duplicates, keeping the richer copy in the
  // earliest slot the id appeared.
  const slotById = new Map<string, number>();
  const collapsed: TMessage[] = [];
  for (const message of messages) {
    const id = message?.id ? String(message.id) : '';
    if (id && slotById.has(id)) {
      const slot = slotById.get(id)!;
      collapsed[slot] = richerMessage(collapsed[slot], message);
      continue;
    }
    if (id) slotById.set(id, collapsed.length);
    collapsed.push(message);
  }

  // Pass B — drop optimistic twins whose stable-id sibling is already present.
  // Graft files from the optimistic copy onto the surviving server row first
  // so an audio attachment that only existed locally does not vanish.
  const isStableTwinOf = (candidate: TMessage, candidateIndex: number, other: TMessage, otherIndex: number, candidateKey: string) => {
    if (!other?.id || OPTIMISTIC_ID_RE.test(String(other.id))) return false;
    if (String(other.role || '').toUpperCase() !== String(candidate.role || '').toUpperCase()) return false;
    const otherKey = turnIdentityKey(other);
    // Live placeholder is `msg-ai-…` (empty). DB row is `cmti…` with the
    // same idempotencyKey. Match by turn identity even when content differs
    // so getChat replaces Pensando without a reload.
    if (candidateKey && otherKey) return candidateKey === otherKey;
    if (!sameContentNormalized(other, candidate)) return false;
    // Same text is not the same turn when the attachments differ (a second
    // video sent with the composer's automatic «Analiza los archivos
    // adjuntos…» prompt) or when the stable row was already answered before
    // this optimistic send («resume esto» asked again later). Dropping the
    // new bubble there made the user's request vanish until the server
    // persisted it («subí un video y desaparece… luego vuelve a aparecer»).
    if (!attachmentsCompatible(candidate, other)) return false;
    return !answeredTurnBetween(collapsed, candidateIndex, otherIndex);
  };

  const optimisticTwinIndexes = new Map<number, number>();
  collapsed.forEach((message, index) => {
    const id = message?.id ? String(message.id) : '';
    if (!id || !OPTIMISTIC_ID_RE.test(id)) return;
    const candidateKey = turnIdentityKey(message);
    const twinIndex = collapsed.findIndex((other, j) => j !== index && isStableTwinOf(message, index, other, j, candidateKey));
    if (twinIndex >= 0) optimisticTwinIndexes.set(index, twinIndex);
  });
  for (const [optimisticIndex, stableIndex] of optimisticTwinIndexes) {
    const optimistic = collapsed[optimisticIndex];
    const stable = collapsed[stableIndex];
    if (parseMessageFiles(optimistic.files).length > 0 || parseMessageFiles(stable.files).length > 0) {
      collapsed[stableIndex] = {
        ...stable,
        files: mergeMessageFileLists(stable.files, optimistic.files),
      } as TMessage;
    }
  }

  const deduped = collapsed.filter((_, index) => !optimisticTwinIndexes.has(index));

  // Pass C — collapse ADJACENT same-role twins where BOTH carry a stable
  // (non-optimistic) server id and identical visible content. This closes the
  // one "sigue duplicando los mensajes" gap that Pass A/B can't: a turn the
  // backend persisted TWICE (two distinct cuids) — so there is no id collision
  // for Pass A and no optimistic twin for Pass B, yet the user sees the line
  // rendered twice. We require BOTH ids to be stable on purpose: two optimistic
  // sends are intentionally preserved (see message-dedupe tests — a genuine
  // rapid double-send is the user's choice, not our duplication artifact), and
  // the optimistic-vs-stable case is already Pass B's job. Restricting to
  // *adjacent* turns means a message legitimately repeated later in the
  // conversation — always separated by an assistant turn — is never swallowed.
  // Empty content never matches (sameContentNormalized bails on blanks), so
  // streaming/assistant placeholders are left untouched. Pairs with the backend
  // `persistUserMessageOnce` guard, which stops NEW double-writes at the source;
  // Pass C cleans up rows already duplicated in existing conversations.
  const collapsedAdjacent: TMessage[] = [];
  for (const message of deduped) {
    const prev = collapsedAdjacent[collapsedAdjacent.length - 1];
    const bothStable =
      !!prev && !!prev.id && !!message.id &&
      !OPTIMISTIC_ID_RE.test(String(prev.id)) &&
      !OPTIMISTIC_ID_RE.test(String(message.id));
    if (
      bothStable &&
      String(prev.role || '').toUpperCase() === String(message.role || '').toUpperCase() &&
      samePersistedCopy(prev, message)
    ) {
      collapsedAdjacent[collapsedAdjacent.length - 1] = richerMessage(prev, message);
      continue;
    }
    collapsedAdjacent.push(message);
  }

  // Pass D — collapse duplicated *turn pairs* persisted as
  // USER/ASSISTANT/USER/ASSISTANT within a tiny window. The previous backend
  // guard only caught "same user row while unanswered"; production showed a
  // second request arriving milliseconds after the first fast assistant reply,
  // so the duplicate was no longer adjacent by role. Timestamps are required
  // to avoid swallowing intentional later repeats.
  const DUPLICATE_PAIR_WINDOW_MS = 1_500;
  const collapsedPairs: TMessage[] = [];
  for (let i = 0; i < collapsedAdjacent.length; i += 1) {
    const userA = collapsedAdjacent[i];
    const assistantA = collapsedAdjacent[i + 1];
    const userB = collapsedAdjacent[i + 2];
    const assistantB = collapsedAdjacent[i + 3];
    // Cheap shape checks first; the timestamp parse and the content
    // comparison only run for a USER/ASSISTANT/USER/ASSISTANT window.
    const pairShaped =
      isStableMessage(userA) &&
      isStableMessage(assistantA) &&
      isStableMessage(userB) &&
      isStableMessage(assistantB) &&
      isRole(userA, 'USER') &&
      isRole(userB, 'USER') &&
      isRole(assistantA, 'ASSISTANT') &&
      isRole(assistantB, 'ASSISTANT');
    const userGapMs = pairShaped ? messageTimeMs(userB) - messageTimeMs(userA) : NaN;
    if (
      pairShaped &&
      Number.isFinite(userGapMs) &&
      userGapMs >= 0 &&
      userGapMs <= DUPLICATE_PAIR_WINDOW_MS &&
      samePersistedCopy(userA, userB) &&
      samePersistedCopy(assistantA, assistantB) &&
      isAnsweredAssistant(assistantA)
    ) {
      collapsedPairs.push(richerMessage(userA, userB), richerMessage(assistantA, assistantB));
      i += 3;
      continue;
    }
    collapsedPairs.push(userA);
  }

  // Reference-stable when no duplicate was found (lengths can only differ if
  // Pass A, B, C or D actually removed something).
  return collapsedPairs.length === messages.length ? messages : collapsedPairs;
}

function shouldAdoptTempLocalChat<TChat extends ChatLike>(
  incomingChat: TChat | null | undefined,
  localChat: TChat | null | undefined,
): boolean {
  return Boolean(
    incomingChat &&
    localChat &&
    incomingChat.id !== localChat.id &&
    String(localChat.id).startsWith('temp-chat-') &&
    !String(incomingChat.id).startsWith('temp-chat-'),
  );
}

export function mergeChatPreservingUserMessages<TChat extends ChatLike>(
  incomingChat: TChat,
  localChat: TChat | null | undefined,
): TChat {
  if (!incomingChat) return incomingChat;
  incomingChat = showUnanswered(incomingChat, localChat);
  if (!localChat) return incomingChat;
  const idsMatch = incomingChat.id === localChat.id;
  if (!idsMatch && !shouldAdoptTempLocalChat(incomingChat, localChat)) {
    return incomingChat;
  }

  return {
    ...incomingChat,
    messages: dedupeMessages(
      mergeMessagesPreservingUserContent(
        incomingChat.messages || [],
        localChat.messages || [],
      ),
    ),
  };
}

/**
 * Pass 3 - preserve LOCAL assistant messages the server hasn't echoed
 * back yet. Closes the "answer flashes then disappears" race:
 *
 *   1. Stream completes → optimistic assistant message added locally
 *   2. selectChat() refreshes from API while the backend is still
 *      persisting the turn
 *   3. Server response is missing the freshly-completed assistant turn
 *   4. Without this pass, the merge silently drops the local message
 *      and the bubble vanishes from the user's screen
 *
 * The orphan match is purely positional: a local assistant turn
 * counts as orphan when its index is BEYOND the count of assistant
 * turns the server returned (i.e. "the last one or two we added that
 * the server hasn't caught up on yet"). We never re-insert older
 * assistant messages — if the server now lists 5 assistants and local
 * has 6, only #6 (the orphan tail) is preserved. The next refresh
 * will then have an authoritative #6 from the server and we'll match
 * it by id/content, so no duplication.
 */
export function preserveOrphanAssistantMessages<TMessage extends ChatMessageLike>(
  enriched: TMessage[],
  localMessages: TMessage[],
): TMessage[] {
  if (!localMessages.length) return enriched;

  // A slower GET can still omit a durable delivery already shown locally.
  // Restore only its explicit service identity, before the next surviving
  // local row, so it cannot disappear or start its handoff polling again.
  const visibleById = new Map(enriched.filter(m => m.id).map(m => [m.id, m]));
  const visibleDeliveries = new Map(enriched.filter(m => mediaDeliveryKey(m))
    .map(m => [mediaDeliveryKey(m), m]));
  let nextVisible: TMessage | undefined;
  let restoredDelivery = false;
  for (let index = localMessages.length - 1; index >= 0; index--) {
    const local = localMessages[index];
    const deliveryKey = mediaDeliveryKey(local);
    const visible = (local.id ? visibleById.get(local.id) : undefined)
      || (deliveryKey ? visibleDeliveries.get(deliveryKey) : undefined);
    if (visible) {
      nextVisible = visible;
    } else if (deliveryKey) {
      if (!restoredDelivery) enriched = [...enriched];
      restoredDelivery = true;
      const at = nextVisible ? enriched.indexOf(nextVisible) : -1;
      enriched.splice(at >= 0 ? at : enriched.length, 0, local);
      visibleDeliveries.set(deliveryKey, local);
      if (local.id) visibleById.set(local.id, local);
      nextVisible = local;
    }
  }

  // Durable media messages arrive independently of normal reply ordinals.
  // Counting them as replies would discard a newer optimistic answer.
  const isTurnAssistant = (m: TMessage) => m?.role && !isUserMessage(m) && !mediaDeliveryKey(m);
  const incomingAssistantCount = enriched.filter(isTurnAssistant).length;
  const localAssistants: TMessage[] = [];
  for (const m of localMessages) {
    if (isTurnAssistant(m)) localAssistants.push(m);
  }

  // Pass 3a: If the server returned the same number of assistant messages
  // but one of them has significantly less content than the local version,
  // graft the richer local content into the enriched list. This catches
  // the race where the backend saved a partial/stub assistant message
  // (e.g. just the first few tokens) while the client has the full stream.
  if (localAssistants.length === incomingAssistantCount && incomingAssistantCount > 0) {
    const incomingAssistants = enriched.filter(isTurnAssistant);
    let patched = false;
    const patchedEnriched = enriched.map((m) => {
      if (!isTurnAssistant(m)) return m;
      const idx = incomingAssistants.indexOf(m);
      if (idx === -1) return m;
      const localVersion = localAssistants[idx];
      if (!localVersion) return m;
      const incomingTurn = turnIdentityKey(m);
      const localTurn = turnIdentityKey(localVersion);
      if (incomingTurn && localTurn && incomingTurn !== localTurn) return m;
      const incomingText = asText(m.content);
      const localText = asText(localVersion.content);
      // If the local version has substantially more content, use it.
      if (!isSavedDocument(m) && shouldPreserveLocalAssistantContent(incomingText, localText)) {
        patched = true;
        return { ...m, content: localText as TMessage['content'] };
      }
      return m;
    });
    if (patched) return patchedEnriched;
  }

  if (localAssistants.length <= incomingAssistantCount) return enriched;

  const incomingIds = new Set<string>();
  for (const m of enriched) {
    if (m?.id && m?.role && !isUserMessage(m)) incomingIds.add(String(m.id));
  }

  const incomingAssistantTurnKeys = new Set<string>();
  for (const m of enriched) {
    if (!m?.role || isUserMessage(m)) continue;
    const key = turnIdentityKey(m as { metadata?: unknown });
    if (key) incomingAssistantTurnKeys.add(key);
  }

  const orphans = localAssistants.slice(incomingAssistantCount).filter((local) => {
    if (!local) return false;
    // Skip orphans whose id already exists incoming (paranoid dedupe).
    if (local.id && incomingIds.has(String(local.id))) return false;
    if ((hasText(local.content) && !isPlaceholderSentinel(local.content)) || hasFiles(local.files)) return true;
    // An EMPTY placeholder is the live stream's landing spot. Drop it only
    // once the server has an assistant row for the same turn; otherwise a
    // refresh racing the first token deletes the message the chunks are
    // addressed to and the UI sits on Pensando.
    const turnKey = turnIdentityKey(local as { metadata?: unknown });
    return Boolean(turnKey) && !incomingAssistantTurnKeys.has(turnKey);
  });

  if (orphans.length === 0) return enriched;
  return [...enriched, ...orphans];
}
