'use strict';

const { createHash } = require('node:crypto');
const { fingerprintBody } = require('./document-operation-idempotency');
const { documentArtifactSet } = require('./document-artifact-reference');

const digest = value => createHash('sha256').update(value).digest('hex');
// Keep compatibility with existing single-file and complete receipts.
const deliveryHash = (json, partial) => digest((partial ? 'partial:' : '') + (json || ''));
const source = 'doc.generate';
const documentInputs = new Set(['request', 'context', 'files', 'sources', 'skills']);
const missing = () => ({ outcome: 'unavailable' });
const conflict = () => ({ outcome: 'conflict' });

// Keep the bytes in the existing Message.files column only. The lease is
// for work in progress. The owned pair is the authoritative result even
// if the worker restarted or the file was delivered inline.
function documentChatTurn({ prisma, userId, key, body, lookup = false }) {
  const { chatId } = body;
  const owner = { id: chatId, userId, deletedAt: null };
  const display = lookup ? '' : (body.displayPrompt || body.prompt).trim();
  const scope = chatId && key && digest(JSON.stringify([source, userId, chatId, key]));
  const question = scope && 'doc-q-' + scope;
  const answer = scope && 'doc-a-' + scope;
  const requestHash = !lookup && scope && fingerprintBody(body);
  const identity = scope ? { source, idempotencyKey: key, requestHash, promptHash: digest(display) } : { source };
  const receipt = (row, files) => ({
    id: row.id, chatId: row.chatId, role: row.role, timestamp: row.timestamp, content: row.content, files,
    metadata: { source, questionId: row.metadata.questionId, outcome: row.metadata.outcome,
      ...(row.metadata.partial === true ? { partial: true } : {}),
      ...(documentInputs.has(row.metadata.documentInput) ? { documentInput: row.metadata.documentInput } : {}),
      ...(key ? { idempotencyKey: key } : {}) },
    ...(row.agentMetadata ? { agentMetadata: row.agentMetadata } : {}),
  });

  async function prior(db) {
    if (!scope) return null;
    const pair = await db.message.findMany({
      where: { id: { in: [question, answer] }, chatId },
      select: { id: true, chatId: true, role: true, timestamp: true, content: true, files: true,
        metadata: true, agentMetadata: true, deletedAt: true },
    });
    if (pair.length === 0) return null;
    const prompt = pair.find(item => item.id === question);
    const row = pair.find(item => item.id === answer);
    // A lookup never sends the original prompt, attachments, or studies.
    // Verify the saved pair against itself and require the prompt digest
    // written at commit. POST replay also compares the complete request.
    const expectedHash = lookup ? prompt?.metadata?.requestHash : requestHash;
    const promptIntact = typeof prompt?.content === 'string' && (lookup
      ? prompt.metadata?.promptHash === digest(prompt.content) && row?.metadata?.promptHash === prompt.metadata.promptHash
      : prompt.content === display);
    if (!prompt || !row || !expectedHash || !promptIntact ||
        pair.some(item => item.deletedAt || item.metadata?.source !== source ||
        item.metadata.idempotencyKey !== key || item.metadata.requestHash !== expectedHash) ||
        prompt.role !== 'USER' || row.role !== 'ASSISTANT' ||
        prompt.metadata.documentInput !== row.metadata.documentInput ||
        (row.metadata.documentInput !== undefined && !documentInputs.has(row.metadata.documentInput)) ||
        row.metadata.questionId !== prompt.id || typeof row.content !== 'string' ||
        (row.files != null && typeof row.files !== 'string') || row.metadata.answerHash !== digest(row.content) ||
        row.metadata.fileHash !== deliveryHash(row.files, row.metadata.partial === true)) return conflict();
    let file = null, files = [];
    const partial = row.metadata.partial === true;
    const failure = row.metadata.outcome === 'error';
    if (!failure) {
      if (row.metadata.outcome !== 'final') return conflict();
      try { files = JSON.parse(row.files); } catch { return conflict(); }
      if (!Array.isArray(files) || !files.length) return conflict();
      file = files[0];
      if (!file || !(file.url || file.dataUrl || file.downloadUrl)) return conflict();
      if (files.length > 1 && !documentArtifactSet(files, file)) return conflict();
    } else if (partial || row.files) return conflict();
    return {
      outcome: failure ? 'replay_error' : 'replay',
      key,
      result: { chatId, content: row.content, file, format: row.metadata.format,
        ...(files.length > 1 ? { files } : {}), ...(partial ? { partial: true } : {}),
        assistantMessage: receipt(row, files) },
    };
  }

  async function inspect() {
    if (!userId) return missing();
    if (!chatId) return null;
    if (!lookup && scope && !requestHash) return conflict();
    const chat = await prisma.chat.findFirst({ where: owner, select: { id: true } });
    if (!chat) return missing();
    const result = await prior(prisma);
    if (lookup && result && !await prisma.chat.findFirst({ where: owner, select: { id: true } })) return missing();
    return result;
  }

  async function persist({ content, file, files: batch, partial = false, format, agentMetadata, signal, documentInput }) {
    if (!chatId) return null;
    if ((batch && !documentArtifactSet(batch, file)) || (partial && !file)) throw new Error('invalid_document_delivery');
    const downloads = batch || (file ? [file] : []);
    const files = file ? JSON.stringify(downloads) : null;
    const requestMetadata = { ...identity, documentInput: documentInputs.has(documentInput) ? documentInput : 'context' };
    const metadata = {
      ...requestMetadata, outcome: file ? 'final' : 'error', format: format || file?.format || null,
      ...(partial ? { partial: true } : {}),
      ...(scope ? { answerHash: digest(content), fileHash: deliveryHash(files, partial) } : {}),
    };
    const reject = outcome => { throw Object.assign(new Error('document turn unavailable'), { documentOutcome: outcome }); };
    return prisma.$transaction(async tx => {
      signal.throwIfAborted();
      // Only the final pair is under the row lock. No provider calls or
      // conversions run while the transcript is locked.
      const now = Date.now();
      const lock = await tx.chat.updateMany({ where: owner, data: { updatedAt: new Date(now + 1) } });
      if (lock.count !== 1) reject(missing());
      const found = await prior(tx);
      if (found) reject(found);
      signal.throwIfAborted();
      const prompt = await tx.message.create({ data: {
        ...(scope ? { id: question } : {}), chatId, role: 'USER', content: display,
        timestamp: new Date(now), metadata: requestMetadata,
      } });
      const row = await tx.message.create({ data: {
        ...(scope ? { id: answer } : {}), chatId, role: 'ASSISTANT', content,
        ...(files ? { files } : {}), timestamp: new Date(now + 1),
        metadata: { ...metadata, questionId: prompt.id },
        ...(agentMetadata ? { agentMetadata } : {}),
      } });
      signal.throwIfAborted();
      return receipt(row, downloads);
    });
  }
  return lookup ? { inspect } : { inspect, persist };
}

module.exports = { documentChatTurn };
