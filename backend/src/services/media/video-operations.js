'use strict';

/**
 * media/video-operations — the videos the server is making, and the line each
 * one has in its chat.
 *
 * A render takes minutes and ends on the server with or without a page open.
 * The server keeps its line up to date: the provider's request while it runs,
 * so a restart goes on with the same paid render, and then how it ended. The
 * first end is the one that stays.
 */

const { createKeyMutex } = require('../../utils/key-mutex');

const FINAL = new Set(['completed', 'failed', 'cancelled']);
const STOPPED = 'Generación de video detenida por el usuario.';
const LOST = 'El servidor se reinició mientras se creaba el video. Pídelo otra vez.';

/** What the server knows of each render, by operation id. */
const operations = new Map();
const lines = createKeyMutex();
/** The state of a render that its line already shows. */
const written = new WeakMap();

const isFinal = (value) => FINAL.has(String(value?.status || '').toLowerCase());

function filesOf(row) {
  try {
    const files = typeof row.files === 'string' ? JSON.parse(row.files) : row.files;
    return Array.isArray(files) ? files : [];
  } catch {
    return [];
  }
}

/** The person's message that holds this render, and its entry in `files`. */
async function findVideoLine({ prisma, userId, chatId, operationId }) {
  const rows = await prisma.message.findMany({
    where: { role: 'ASSISTANT', deletedAt: null, ...(chatId ? { chatId } : {}), chat: { userId } },
    orderBy: { timestamp: 'desc' },
    take: 200,
    select: { id: true, chatId: true, files: true },
  });
  for (const row of rows) {
    const entry = filesOf(row).find((file) => file && file.operationId === operationId);
    if (entry) return { row, entry };
  }
  return null;
}

function finished(entry, operation) {
  const result = operation.result || {};
  const filename = operation.filename || entry.filename;
  return {
    status: 'completed',
    filename,
    video_url: result.video_url || `/video/watch/${filename}`,
    download_url: result.download_url || `/video/download/${filename}`,
    duration: result.duration || entry.duration,
    file_size: result.file_size,
    resolution: result.resolution || entry.resolution,
    aspect_ratio: result.aspect_ratio || entry.aspect_ratio,
    fal_video_url: result.fal_video_url,
    // What the next clip of this chat continues from.
    enhanced_prompt: result.enhanced_prompt || entry.enhanced_prompt || null,
    continuityMode: result.continuityMode || entry.continuityMode || null,
    audio: typeof result.audio === 'boolean' ? result.audio : entry.audio,
    model: result.model || entry.model || null,
    sourceImageUrl: result.sourceImageUrl || entry.sourceImageUrl,
    sourceImageUrls: result.sourceImageUrls || entry.sourceImageUrls,
    imageCount: result.imageCount || entry.imageCount,
    generationType: result.generationType || entry.generationType,
    // Asked for as a GIF, it is a picture of the chat from here on.
    ...(result.picture ? { ...result.picture, download_url: undefined } : {}),
  };
}

/** The words of a line while its video is being made. */
const startedText = (prompt) => `Creando video: «${prompt}»`;

/**
 * What the line says about a render, in words and in its card. No end is
 * shorter than the start: a page keeps its own copy of a chat when it holds
 * more text than the server's.
 */
function lineOf(operation, entry) {
  const at = operation.updatedAt || new Date().toISOString();
  const asked = `«${entry.originalPrompt || entry.prompt || ''}»`;
  switch (operation.status) {
    case 'completed':
      return { content: operation.result?.picture?.url || `Video terminado: ${asked}`, changes: finished(entry, operation) };
    case 'cancelled':
      return {
        content: `Video detenido: ${asked}`,
        changes: { status: 'cancelled', error: STOPPED, cancelledAt: operation.cancelledAt || at },
      };
    case 'failed': {
      const error = operation.error || 'Inténtalo de nuevo.';
      return {
        content: `No se pudo crear el video ${asked}. ${error}`,
        changes: { status: 'failed', error, errorDetails: operation.errorDetails, failedAt: at },
      };
    }
    default:
      return {
        changes: {
          renderRequest: operation.renderRequest,
          enhanced_prompt: operation.enhancedPrompt,
          continuityMode: operation.continuityMode,
        },
      };
  }
}

/** Is the server making a video for this chat now? */
const isMakingVideo = (userId, chatId) => [...operations.values()]
  .some((operation) => operation.chatId === chatId && operation.userId === userId && !isFinal(operation));

/** The part of a render worth writing: its end, or the provider's request while it runs. */
const stateOf = (operation) => (isFinal(operation) ? operation.status : operation.renderRequest?.id || null);

/**
 * Brings the line of a render up to date. It does nothing when the line is not
 * there yet, already says the same or already ended, so anyone may call it.
 */
function saveVideoLine({ prisma, operation }) {
  const { operationId } = operation;
  return lines.withLock(operationId, async () => {
    const state = operation.chatId && stateOf(operation);
    if (!state || written.get(operation) === state) return;
    const found = await findVideoLine({ prisma, ...operation });
    if (!found) return;
    if (!isFinal(found.entry)) {
      const { content, changes } = lineOf(operation, found.entry);
      const files = filesOf(found.row)
        .map((file) => (file?.operationId === operationId ? { ...file, ...changes } : file));
      await prisma.message.update({
        where: { id: found.row.id },
        data: { ...(content ? { content } : {}), files: JSON.stringify(files) },
      });
    }
    written.set(operation, state);
  });
}

/** A render the server no longer has in memory: it restarted, or it was hours ago. Its chat still knows it. */
async function restoreVideoOperation({ prisma, userId, chatId, operationId }) {
  const found = await findVideoLine({ prisma, userId, chatId, operationId });
  if (!found) return null;
  const { row, entry } = found;
  return {
    ...entry,
    enhancedPrompt: entry.enhanced_prompt,
    userId,
    chatId: row.chatId,
    createdAt: new Date().toISOString(),
    // A copied chat brings the line of a render that belongs to the first one.
    copied: Boolean(entry.renderRequest) && entry.renderRequest.chatId !== row.chatId,
  };
}

module.exports = { operations, saveVideoLine, restoreVideoOperation, isMakingVideo, startedText, isFinal, STOPPED, LOST };
