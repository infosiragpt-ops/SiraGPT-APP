'use strict';

const { admittedTransaction, TransactionAdmissionError } = require('./transaction-admission');

const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { sharedFiles, sharedMetadata } = require('../utils/copied-message-metadata');

const fields = { role: true, content: true, files: true, metadata: true };
const messageFields = { ...fields, id: true, timestamp: true };
const orderBy = [{ timestamp: 'asc' }, { id: 'asc' }];
const consistent = { isolationLevel: 'RepeatableRead' };
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

function visibleMessage(row) {
  return {
    id: row.id, role: row.role, content: row.content, timestamp: row.timestamp,
    files: sharedFiles(row.files),
    metadata: row.role === 'ASSISTANT' ? sharedMetadata(row.metadata) : null,
  };
}

// Both public reads and imports resolve the same current grant. MessageShare
// references two scalar IDs, not foreign keys to the messages themselves.
function readSharedTranscript(db, type, shareId) {
  // Prisma can issue separate queries for a relation and its parent.
  return db.$transaction(tx => readSnapshot(tx, type, shareId), consistent);
}

async function readSnapshot(db, type, shareId) {
  if (!validId(shareId)) return null;
  if (type === 'complete') {
    const chat = await db.chat.findUnique({
      where: { shareId, isShared: true, deletedAt: null },
      select: {
        id: true, title: true, model: true, createdAt: true,
        messages: { where: { deletedAt: null }, orderBy, select: messageFields },
      },
    });
    if (!chat) return null;
    return {
      type, sharedAt: new Date(),
      chat: {
        id: chat.id, title: chat.title, model: chat.model, createdAt: chat.createdAt,
        messages: chat.messages.map(visibleMessage), originalShareId: shareId,
      },
    };
  }
  if (type !== 'message') return null;
  const link = await db.messageShare.findUnique({
    where: { id: shareId },
    include: { chat: { select: { title: true, model: true, deletedAt: true } } },
  });
  if (!link?.chat || link.chat.deletedAt || !link.chatId || !link.userMessageId || !link.assistantMessageId) return null;
  const read = (id, role) => db.message.findFirst({
    where: { id, role, chatId: link.chatId, deletedAt: null, chat: { deletedAt: null } },
    select: messageFields,
  });
  const [user, assistant] = await Promise.all([read(link.userMessageId, 'USER'), read(link.assistantMessageId, 'ASSISTANT')]);
  if (!user || !assistant) return null;
  return {
    type, userMessage: visibleMessage(user), assistantMessage: visibleMessage(assistant),
    chatTitle: link.chat.title, chatModel: link.chat.model, originalChatId: link.chatId,
    shareId, sharedAt: link.sharedAt,
  };
}

// Hold the grant, parent and visible source rows through the commit. Readers
// can still share these locks. A concurrent edit or revocation either waits
// until the copy commits or invalidates its snapshot. No lock spans HTTP.
async function lockOrigin(tx, type, shareId) {
  if (type === 'message') {
    const pair = await tx.$queryRaw`
      SELECT c.id FROM message_shares s JOIN chats c ON c.id = s."chatId"
      JOIN messages u ON u.id = s."userMessageId" AND u."chatId" = c.id AND u.role = 'USER'
      JOIN messages a ON a.id = s."assistantMessageId" AND a."chatId" = c.id AND a.role = 'ASSISTANT'
      WHERE s.id = ${shareId} AND c."deletedAt" IS NULL AND u."deletedAt" IS NULL AND a."deletedAt" IS NULL
      FOR SHARE OF c, s, u, a`;
    return pair.length === 1;
  }
  const [chat] = await tx.$queryRaw`
    SELECT id FROM chats WHERE "shareId" = ${shareId} AND "isShared" AND "deletedAt" IS NULL FOR SHARE`;
  if (!chat) return false;
  await lockVisibleMessages(tx, chat.id);
  return true;
}

function lockVisibleMessages(tx, chatId) {
  return tx.$queryRaw`
    SELECT id, role::text AS role FROM messages
    WHERE "chatId" = ${chatId} AND "deletedAt" IS NULL ORDER BY "timestamp", id FOR SHARE`;
}

// Serialize link creation on the owner's live chat. READ COMMITTED lets a
// second request see the first grant after waiting for the row lock.
async function grantShare(db, userId, chatId, messageId) {
  if (!userId || !chatId) return { status: 404, error: 'Chat not found' };
  return db.$transaction(async tx => {
    const [chat] = await tx.$queryRaw`
      SELECT id, "shareId", "isShared" FROM chats
      WHERE id = ${chatId} AND "userId" = ${userId} AND "deletedAt" IS NULL FOR UPDATE`;
    if (!chat) return { status: 404, error: 'Chat not found' };
    if (messageId === undefined) {
      if (chat.isShared && chat.shareId) return { shareableLink: chat.shareId };
      // A disabled link must stay disabled if the owner shares again.
      const shareId = randomUUID();
      await tx.chat.update({ where: { id: chatId }, data: { isShared: true, shareId } });
      return { shareableLink: shareId };
    }
    const messages = await lockVisibleMessages(tx, chatId);
    const index = messages.findIndex(row => row.id === messageId);
    if (index < 0) return { status: 404, error: 'Message not found' };
    // Never cross an intervening turn to force a pair. With two USERs or
    // two ASSISTANTs in sequence only the actual adjacent pair can be shared.
    const start = messages[index].role === 'ASSISTANT' ? index - 1 : index;
    const user = messages[start], assistant = messages[start + 1];
    if (user?.role !== 'USER' || assistant?.role !== 'ASSISTANT') {
      return { status: 400, error: 'Cannot share incomplete message pair' };
    }
    const pair = { chatId, messageId, userMessageId: user.id, assistantMessageId: assistant.id };
    const existing = await tx.messageShare.findFirst({ where: pair, select: { id: true } });
    if (existing) return { shareableLink: existing.id };
    const link = await tx.messageShare.create({ data: { id: randomUUID(), ...pair }, select: { id: true } });
    return { shareableLink: link.id };
  }, { isolationLevel: 'ReadCommitted' });
}

function snapshot(type, data) {
  if (type === 'complete') {
    const chat = data.chat;
    return { id: chat?.id, title: chat?.title, model: chat?.model, messages: chat?.messages };
  }
  return { id: data.originalChatId, title: data.chatTitle, model: data.chatModel, messages: [data.userMessage, data.assistantMessage] };
}

const unavailable = { status: 404, error: 'Shared content is no longer available.' };
const changed = { status: 409, error: 'The shared content or its copy changed. Open the link again to make a new copy.' };
const invalid = { status: 400, error: 'A valid share link and transcript are required.' };

function concurrentChange(error) {
  // PrismaPg wraps a SQLSTATE from a raw lock as P2010 with adapter data.
  const state = error?.meta?.driverAdapterError?.cause?.originalCode || error?.meta?.code || error?.code;
  return error?.code === 'P2034' || state === '40001' || state === '40P01';
}

async function copyTransaction(db, work) {
  try {
    return await admittedTransaction(db, work, consistent);
  } catch (error) {
    if (!(error instanceof TransactionAdmissionError)) throw error;
    return { status: 503, error: 'The copy could not be confirmed. Check your chats.' };
  }
}

async function saveSharedTranscript(db, userId, { shareType: type, shareData: data } = {}) {
  if (!userId || !data || data.type !== type || !['complete', 'message'].includes(type)) return invalid;
  const shareId = type === 'complete' ? data.chat?.originalShareId : data.shareId;
  const intent = data.copyIntentId;
  if (!validId(shareId) || (intent !== undefined && !validId(intent))) return invalid;
  // The POST is evidence of what the recipient saw, never the source of the
  // new rows. A changed transcript requires another explicit visit. Older
  // links return JSON strings for files/metadata and no copyIntentId.
  const expected = snapshot(type, data);
  if (!Array.isArray(expected.messages) || expected.messages.some(m => !m || typeof m !== 'object')) return invalid;
  expected.messages = expected.messages.map(visibleMessage);
  const version = JSON.stringify(expected);

  // A single nested insert is atomic. Its primary key also fences concurrent
  // replicas and survives a lost acknowledgement or a worker restart. The
  // digest is CUID-shaped for existing chat ID validators. A fresh GET gives
  // a new intent, including after someone edits or deletes their own copy.
  const id = 'c' + createHash('sha256').update(JSON.stringify([userId, type, shareId, intent ?? version])).digest('hex').slice(0, 24);
  let attempted = false;
  const transfer = recovery => copyTransaction(db, async tx => {
    if (!await lockOrigin(tx, type, shareId)) return unavailable;
    const current = await readSnapshot(tx, type, shareId);
    if (!current) return unavailable;
    const actual = snapshot(type, current);
    if (JSON.stringify(actual) !== version) return changed;
    const { title, model } = actual;
    const rows = actual.messages.map(({ role, content, files, metadata }) => ({ role, content, files, metadata }));
    if (recovery) {
      // Re-read after the failed transaction is over. A unique constraint
      // violation aborts the entire transaction on PostgreSQL.
      const copy = await tx.chat.findFirst({
        where: { id, userId, deletedAt: null },
        select: { title: true, model: true, messages: { where: { deletedAt: null }, orderBy, select: fields } },
      });
      if (!copy && recovery.code !== 'P2002') throw recovery;
      if (!copy || copy.title !== title || copy.model !== model || !isDeepStrictEqual(copy.messages, rows)) return changed;
      return { status: 200, chatId: id, reused: true };
    }
    const now = Date.now();
    attempted = true;
    await tx.chat.create({
      data: {
        id, userId, title, model,
        ...(rows.length ? { messages: { createMany: {
          data: rows.map((row, i) => ({ ...row, timestamp: new Date(now + i) })),
        } } } : {}),
      },
      select: { id: true },
    });
    return { status: 200, chatId: id, reused: false };
  });
  try {
    return await transfer();
  } catch (error) {
    if (concurrentChange(error)) return changed;
    if (attempted) {
      try { return await transfer(error); }
      catch (readError) {
        if (concurrentChange(readError)) return changed;
        throw readError;
      }
    }
    throw error;
  }
}

module.exports = { grantShare, readSharedTranscript, saveSharedTranscript };
