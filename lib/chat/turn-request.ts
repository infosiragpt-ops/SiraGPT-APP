// What a message carries to the server. The same request leaves now, later from
// the composer's queue, or from the cloud when no page is open.
import type { PictureIntent } from "../api"
import { aiService, shouldUseExistingDocumentFileContext } from "../ai-service"
import { mentionPayloadForGenerate } from "../apps-mentions"
import { buildDocumentChatRequest } from "../document-chat-request"
import { looksLikeExplicitDocumentEdit } from "../document-sandbox-client"
import { buildPendingGeneratePayload, type PendingAIRequestEnvelope, type PendingGeneratePayload } from "../pending-messages"
import { isActiveCatalogSelection, resolveCatalogModel } from "./catalog-model"
import { buildAgentFileMetadata, snapshotComposerFilesForMessage } from "./composer-files"
import type { PersistedComposerQueueItem } from "./composer-queue"
import { composerGenerateFlags } from "./composer-session"

/** What the person chose for one message, besides its words and files. */
export interface TurnChoices {
  /** Summaries must not start a tool action based on the supplied text. */
  answerOnly?: boolean
  /** A pasted excerpt for a text-only review of an already bound project. */
  codeReviewProjectId?: string
  readingExcerpts?: true
  codingWorkspace?: boolean
  workspaceMode?: "chat" | "coding"
  /** Those it was written with, when the picker is now that of another chat. */
  model?: string
  effort?: string
  imageModel?: string
  imageProvider?: string
  imageQuality?: string
  mentionedApps?: string[]
  /** Persistent app pins — included in the turn payload so the agentic
      loop loads those apps' tools on every message, not just when the
      user types an explicit @mention. */
  pinnedAppIds?: string[]
  /** «Búsqueda web» chip on a non-academic ask: the turn searches the web
      before answering, whatever the wording. */
  webSearchMode?: "dedicated"
  /** What the picked model said the message wants with a picture (lib/chat/picture-intent). */
  pictureIntent?: PictureIntent | "ask"
  /** Agent Skills picked in the composer («+ → Skills») for this turn. */
  skills?: string[]
  /** Said in a voice call: answered at once and for the ear. */
  voiceCall?: true
}

/** The model picker as it is now. */
export interface TurnPicker {
  model: string
  provider: string
  effort: string
  catalog: any[]
}

const DOCUMENT_CONTEXT_EXT_RE = /\.(?:docx?|pdf|xlsx?|csv|pptx?|txt|md)$/i;
const DOCUMENT_CONTEXT_MIME_RE =
  /(?:application\/(?:pdf|msword|vnd\.openxmlformats-officedocument|vnd\.ms-|vnd\.oasis\.opendocument)|text\/(?:plain|markdown|csv)|application\/csv)/i;

const resolveAttachmentId = (file: any): string | null => {
  if (!file) return null;
  if (typeof file === 'string') return file;
  return file.id || file.fileId || file.attachmentId || null;
};

export const normalizeMessageAttachment = (file: any) => {
  if (!file || typeof file === 'string') return file;
  const [snapshot] = snapshotComposerFilesForMessage([file]);
  return snapshot || file;
};

export const parseMessageFiles = (files: any): any[] => {
  if (!files) return [];
  if (Array.isArray(files)) return files;
  if (typeof files === 'string') {
    try {
      const parsed = JSON.parse(files);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

const isDocumentContextAttachment = (file: any) => {
  if (!file) return false;
  if (typeof file === 'string') return DOCUMENT_CONTEXT_EXT_RE.test(file);
  const mimeType = String(file.mimeType || file.type || file.contentType || '');
  const name = String(file.name || file.originalName || file.filename || file.path || '');
  if (mimeType.startsWith('image/') || file.type === 'image') return false;
  return DOCUMENT_CONTEXT_EXT_RE.test(name) || DOCUMENT_CONTEXT_MIME_RE.test(mimeType);
};

export const collectRecentDocumentContextIds = (messages: any[] = []) => {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const message of [...messages].reverse()) {
    for (const file of parseMessageFiles(message?.files)) {
      if (!isDocumentContextAttachment(file)) continue;
      const id = resolveAttachmentId(file);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= 4) return ids;
    }
  }
  return ids;
};

export function composeTurn({ content, files, messages, owner, picker, choices = {}, ownFilesOnly = false }: {
  content: string
  files?: unknown[]
  /** The conversation so far. */
  messages: any[]
  owner: string
  picker: TurnPicker
  choices?: TurnChoices
  /** «Resúmelo» right after a document brings that document. Not here. */
  ownFilesOnly?: boolean
}) {
  const displayFiles = Array.isArray(files) ? files.filter(Boolean).map(normalizeMessageAttachment) : []
  const attachedIds = displayFiles.map(resolveAttachmentId).filter((id): id is string => Boolean(id))
  const borrows = !ownFilesOnly && !choices.answerOnly && !choices.codingWorkspace && attachedIds.length === 0
    && shouldUseExistingDocumentFileContext(content, messages)
  const folderFiles = buildAgentFileMetadata(displayFiles).flatMap((file) => (
    file.relativePath ? [{ id: file.id, relativePath: file.relativePath }] : []
  ))
  // One written with a model that is no longer active leaves with the picker's.
  const written = choices.model && isActiveCatalogSelection(choices.model, picker.catalog) ? choices : null
  const model = resolveCatalogModel(written?.model || picker.model, picker.catalog, picker.provider)
  const flags = composerGenerateFlags(owner)
  const envelope: PendingAIRequestEnvelope = {
    provider: model.provider,
    model: model.name,
    ...(choices.imageModel ? { imageModel: choices.imageModel } : {}),
    ...(choices.imageProvider ? { imageProvider: choices.imageProvider } : {}),
    ...(choices.imageQuality ? { imageQuality: choices.imageQuality } : {}),
    reasoningEffort: written?.effort || picker.effort,
    ...(folderFiles.length ? { fileMetadata: folderFiles } : {}),
    ...flags,
    ...(choices.workspaceMode ? { workspaceMode: choices.workspaceMode } : {}),
    ...(choices.codingWorkspace ? { codingWorkspace: true } : {}),
    // Only what the person chose. Whether a message needs tools is the server's to
    // say, which has the conversation: «en rosado» after a presentation changes it.
    ...(choices.answerOnly || flags.disableAgentic ? { disableAgentic: true } : {}),
    ...(choices.codeReviewProjectId || choices.readingExcerpts ? {
      ...(choices.readingExcerpts ? { readingExcerpts: true as const } : { codeReviewProjectId: choices.codeReviewProjectId }),
      disableWebSearch: true, disableAgentic: true,
    } : mentionPayloadForGenerate(content, choices.mentionedApps || [])),
    ...(choices.pinnedAppIds?.length ? { pinnedAppIds: choices.pinnedAppIds.slice(0, 4) } : {}),
    ...(choices.webSearchMode === "dedicated" ? { webSearchMode: "dedicated" } : {}),
    ...(choices.pictureIntent ? { pictureIntent: choices.pictureIntent } : {}),
    ...(choices.voiceCall ? { voiceCall: true as const } : {}),
    ...(choices.skills?.length ? { skills: choices.skills.slice(0, 3) } : {}),
  }
  return { displayFiles, attachedIds, fileIds: borrows ? collectRecentDocumentContextIds(messages) : attachedIds, model, envelope }
}

/** How a message of the queue leaves when its chat is not the open one. */
export const waitingChoices = ({ choices }: PersistedComposerQueueItem): TurnChoices => ({
  model: choices?.model,
  effort: choices?.effort,
  workspaceMode: choices?.workspaceMode,
  webSearchMode: choices?.webSearchMode,
  skills: choices?.skills,
  pinnedAppIds: choices?.pinnedAppIds,
  // Nobody read this one here: the server asks the picked model.
  pictureIntent: "ask",
})

export type WaitingTurn =
  | { to: "answer"; request: PendingGeneratePayload }
  | { to: "document"; request: Record<string, unknown> & { chatId: string; idempotencyKey: string } }

/** The request that a message of the queue will make, whoever makes it. Null without a chat. */
export async function waitingTurn(item: PersistedComposerQueueItem, messages: any[], picker: TurnPicker): Promise<WaitingTurn | null> {
  const { ownerId: owner, chatId, msg: content, idempotencyKey } = item
  if (!chatId) return null
  const choices = waitingChoices(item)
  const intent = await aiService.classifyIntent(content, messages)
  const { attachedIds, fileIds, model, envelope } = composeTurn({ content, files: item.files, messages, owner, picker, choices })
  // A change of a document is asked in the chat, which knows the ones it has.
  if ((intent !== "doc" && intent !== "ppt") || looksLikeExplicitDocumentEdit(content)) {
    return { to: "answer", request: buildPendingGeneratePayload({
      fallbackEnvelope: envelope, prompt: content, chatId, files: fileIds, streamId: item.id, idempotencyKey,
    }) }
  }
  return { to: "document", request: {
    ...buildDocumentChatRequest({ prompt: content, chatId, model: model.name, fileIds }),
    chatId, model: model.name, idempotencyKey,
    ...(choices.skills?.length ? { skills: choices.skills.slice(0, 3) } : {}),
    ...(attachedIds.length ? { attachmentIds: attachedIds } : {}),
    streamId: item.id,
  } }
}
