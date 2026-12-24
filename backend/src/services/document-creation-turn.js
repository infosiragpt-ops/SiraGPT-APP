'use strict';

// A new document belongs to its chat, not to the tab that asked for it. The
// question is saved before the work starts (the reservation a document edit
// uses), the reply is committed once, and only Stop, the time limit or a
// restart ends the work.
const turns = require('./document-editor/document-turn');
const { fingerprintBody } = require('./document-operation-idempotency');

const SOURCE = 'doc.generate';
const BUDGET_MS = 10 * 60_000;
const SYNC_MS = 2000;
// The file took minutes to make: outlive a short restart of the database.
const SAVE_WAITS = [0, 250, 750, 2000, 5000];
const TIMED_OUT = 'La creación tardó demasiado y la detuve. Vuelve a pedirlo o divide el pedido.';

// Work of this process by question, so Stop and a restart reach it at once.
const here = new Map();

const submitted = body => ({ prompt: fingerprintBody(body) });

/** What the chat already knows about this request, or null if it never started. */
async function readCreation(prisma, who, body) {
  if (!who.chatId || !who.idempotencyKey) return null;
  const read = () => turns.documentEditReceipt(prisma, who, body && turns.requestFingerprint(submitted(body)));
  let receipt = await read();
  if (receipt.body.code === 'DOCUMENT_EDIT_INTERRUPTED') {
    // Its process died. Close what ran out of time, so the chat has an answer.
    await turns.pendingDocumentEdit(prisma, who);
    receipt = await read();
  }
  const { status, body: saved } = receipt;
  if (status === 202) return { outcome: 'in_progress', progress: saved };
  if (status === 409) return { outcome: saved.code === 'DOCUMENT_EDIT_CONFLICT' ? 'conflict' : 'unconfirmed' };
  if (status !== 200) return null;
  const row = await prisma.message.findFirst({ where: { id: saved.assistantMessageId, chatId: who.chatId } });
  if (row?.metadata?.source !== SOURCE) return { outcome: 'conflict' };
  const { files, content } = saved;
  return {
    outcome: files.length ? 'replay' : 'replay_error',
    key: who.idempotencyKey,
    result: {
      chatId: who.chatId, content, file: files[0] || null, format: row.metadata.format,
      ...(files.length > 1 ? { files } : {}), ...(row.metadata.partial === true ? { partial: true } : {}),
      assistantMessage: {
        id: row.id, chatId: row.chatId, role: row.role, timestamp: row.timestamp, content, files, metadata: row.metadata,
        ...(row.agentMetadata ? { agentMetadata: row.agentMetadata } : {}),
      },
    },
  };
}

/** Saves the question and keeps the chat for this document. */
function claimCreation(prisma, { userId, chatId, idempotencyKey, streamId, body, question, attachments = [] }) {
  return turns.claimDocumentTurn(prisma, {
    source: SOURCE, userId, chatId, idempotencyKey, streamId, prompt: question,
    fileIds: [], processedFiles: attachments, budgetMs: BUDGET_MS, submitted: submitted(body),
  }, async () => ({ ok: true }));
}

/** Follows one claimed creation until its single reply is saved. */
function trackCreation(prisma, turn, { controller, trace }) {
  const who = { userId: turn.userId, chatId: turn.chatId, idempotencyKey: turn.idempotencyKey };
  let timedOut = false, changed = false, syncing = false, saving = false;
  const abort = reason => {
    controller.__siraStopReason = reason;
    controller.abort();
  };
  const sync = async () => {
    if (syncing || saving || controller.signal.aborted) return;
    syncing = true;
    const dirty = changed;
    changed = false;
    try {
      const state = await turns.updateDocumentTurn(prisma, turn, { trace: dirty ? trace.toMetadata() : null });
      if (state !== 'active' && !saving) abort('closed');
    } catch { changed ||= dirty; } finally { syncing = false; }
  };
  const progress = setInterval(sync, SYNC_MS);
  progress.unref?.();
  const wall = setTimeout(() => { timedOut = true; controller.abort(); }, BUDGET_MS);
  wall.unref?.();
  here.set(turn.id, { prisma, turn, abort });

  return {
    turn,
    start: { type: 'start', streamId: turn.streamId, userMessageId: turn.id, startedAt: turn.startedAt, budgetMs: BUDGET_MS },
    advanced() { changed = true; },
    release() {
      clearInterval(progress);
      clearTimeout(wall);
      if (here.get(turn.id)?.turn === turn) here.delete(turn.id);
    },
    /** Why the work was cut, in words for the chat. Null when it ran to its end. */
    cut() {
      if (!controller.signal.aborted) return null;
      return timedOut ? { code: 'TIMEOUT', message: TIMED_OUT }
        : { code: 'CANCELLED', message: turns.STOPPED_CREATION };
    },
    /** Commits under the chat lock. A lost acknowledgement is read back, never written twice. */
    async save({ content, files, format, partial, code, agentMetadata, documentInput }) {
      // From here the reply closes the turn. That is not a cut.
      saving = true;
      const data = {
        chatId: turn.chatId, role: 'ASSISTANT', content, files: files.length ? JSON.stringify(files) : null,
        metadata: {
          source: SOURCE, idempotencyKey: turn.idempotencyKey, streamId: turn.streamId, questionId: turn.id, documentInput,
          outcome: files.length ? 'final' : 'error', format: format || files[0]?.format || null,
          ...(partial ? { partial: true } : {}), documentResult: { ok: files.length > 0, ...(code ? { code } : {}) },
        },
        ...(agentMetadata ? { agentMetadata } : {}),
      };
      for (const wait of SAVE_WAITS) {
        if (wait) await new Promise(resolve => setTimeout(resolve, wait));
        try { await turns.commitDocumentReply(prisma, turn, data, { documentInput }); }
        catch { /* Read the pair below: the transaction may have committed. */ }
        const saved = await readCreation(prisma, who).catch(() => null);
        if (saved?.result) return saved;
      }
      // The chat cannot keep this reply. Free it instead of waiting for the time limit.
      await turns.closeDocumentTurn(prisma, turn, 'INTERRUPTED').catch(() => {});
      throw new Error('document reply not confirmed');
    },
  };
}

/** Stop already answered in the chat. End the work now instead of at its next progress write. */
function abortCreation({ userId, chatId, streamId }) {
  for (const { turn, abort } of here.values()) {
    if (turn.userId === userId && turn.chatId === chatId && turn.streamId === streamId) abort('user');
  }
}

/** A restart answers what it cuts, so nobody waits for the time limit. */
async function closeCreations() {
  const cut = [...here.values()];
  await Promise.allSettled(cut.map(async ({ prisma, turn, abort }) => {
    try { await turns.closeDocumentTurn(prisma, turn, 'INTERRUPTED'); }
    finally { abort('restart'); }
  }));
  return cut.length;
}

module.exports = { BUDGET_MS, readCreation, claimCreation, trackCreation, abortCreation, closeCreations };
