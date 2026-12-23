'use strict';

const { createHash } = require('node:crypto');
const { lockVersionFile } = require('./version-lock');
const HASH = /^[a-f0-9]{64}$/;

// A message is the durable receipt. The secondary file index is optional:
// an unavailable history must not cause a second edit or invalidate a receipt.
// Index by delivery, not by artifact. Restoring or delivering the same artifact
// again under a different message legitimately has its own ordinal.
async function indexDelivery(db, turn, message) {
  if (!db.fileVersion || !message?.id || message.role !== 'ASSISTANT' ||
      message.chatId !== turn.chatId || message.metadata?.source !== 'document-editor' ||
      message.metadata.idempotencyKey !== turn.idempotencyKey || !message.files) return;
  const result = message.metadata.documentResult;
  if (typeof result?.ok !== 'boolean' || result.code === 'CANCELLED') return;
  const files = typeof message.files === 'string' ? JSON.parse(message.files) : message.files;
  if (!Array.isArray(files)) return;
  for (const file of files) {
    const proof = file?.validation;
    const fileId = proof?.documentEdit?.sourceFileId;
    if (file?.type !== 'doc' || typeof fileId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(fileId) ||
        typeof file.artifactId !== 'string' || !/^[a-f0-9]{16}$/.test(file.artifactId) ||
        typeof file.filename !== 'string' || !file.filename || proof.passed !== true ||
        !HASH.test(proof.inputSha256) || !HASH.test(proof.outputSha256) ||
        proof.inputSha256 === proof.outputSha256) continue;
    try {
      await append(db, turn, message.id, fileId, file);
    } catch { /* An index failure affects this delivery only. Never retry the editor. */ }
  }
}

async function append(db, { userId, chatId }, messageId, fileId, { filename, artifactId, validation }) {
  const id = 'delivery-' + createHash('sha256')
    .update(JSON.stringify([userId, chatId, messageId, fileId, artifactId])).digest('hex');
  const editPlan = { type: 'document_edit', messageId, inputSha256: validation.inputSha256,
    outputSha256: validation.outputSha256, parentArtifactId: validation.documentEdit.parentArtifactId || null };
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async tx => {
        // Only after the separate chat reservation has committed and released.
        if (!chatId) return;
        const { file } = await lockVersionFile(tx, { fileId, userId, chatId });
        if (!file) return;
        const [receipt] = await tx.$queryRaw`SELECT id FROM messages
          WHERE id = ${messageId} AND "chatId" = ${chatId} AND "deletedAt" IS NULL FOR SHARE`;
        if (receipt?.id !== messageId) return;
        if (await tx.fileVersion.findFirst({ where: { id }, select: { id: true } })) return;
        const last = await tx.fileVersion.findFirst({ where: { fileId }, orderBy: { version: 'desc' },
          select: { version: true } });
        await tx.fileVersion.create({ data: { id, fileId, userId, artifactId, filename, createdByChatId: chatId,
          validationPassed: true, version: (last?.version || 0) + 1, editPlan } });
      });
    } catch (error) {
      // An older producer may not hold the lock. Reopen the entire
      // transaction after a unique-key conflict, never retry in-place.
      if (error?.code !== 'P2002' || attempt >= 2) throw error;
    }
  }
}

module.exports = { indexDelivery };
