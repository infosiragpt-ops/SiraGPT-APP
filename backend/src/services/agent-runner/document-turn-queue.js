'use strict';

const { deadlineRemaining, ExecutionLimit } = require('./execution-limits');
const MAX_DOCUMENT_TURNS_PER_CHAT = 16;

function cancelled() {
  const error = new Error('document turn cancelled before start');
  error.name = 'AbortError';
  return error;
}

function queueFull() {
  const error = new Error('Hay demasiadas ediciones pendientes en este chat. Espera a que terminen y vuelve a enviar el mensaje.');
  error.code = 'E_QUOTA';
  error.reason = 'document_turn_queue_full';
  error.status = 429;
  return error;
}

/**
 * A small FIFO per user and chat covers file lookup, sandbox work and
 * persistence. New chats share a per-user bucket until assigned an id.
 * Only pending work can withdraw. Once started, an operation must settle
 * before the next producer can read its outputs or write the next version.
 */
function createDocumentTurnQueue() {
  const queues = new Map();

  function run({ userId, chatId, signal, startedAtMs, turnDeadlineMs } = {}, operation) {
    if (typeof operation !== 'function') throw new TypeError('operation is required');
    const key = userId
      ? JSON.stringify([String(userId), chatId ? 'chat' : 'new', chatId ? String(chatId) : ''])
      : Symbol();
    const queue = queues.get(key) || [];
    const now = Date.now();
    const timing = { startedAtMs: Number.isSafeInteger(startedAtMs) && startedAtMs > 0 ? Math.min(startedAtMs, now) : now,
      turnDeadlineMs };
    if (signal?.aborted) return Promise.reject(cancelled());
    if (deadlineRemaining(timing, now) <= 0) return Promise.reject(new ExecutionLimit('turn_deadline'));
    if (queue.length >= MAX_DOCUMENT_TURNS_PER_CHAT) return Promise.reject(queueFull());

    return new Promise((resolve, reject) => {
      let timer;
      function detach() {
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', abort);
      }
      function leave() {
        const index = queue.indexOf(start);
        if (index < 0) return;
        queue.splice(index, 1);
        if (!queue.length) queues.delete(key);
        else if (!index) queueMicrotask(queue[0]);
      }
      function withdraw(error) {
        detach();
        leave();
        reject(error);
      }
      function abort() { withdraw(cancelled()); }
      function checkDeadline() {
        const left = deadlineRemaining(timing);
        if (left <= 0) withdraw(new ExecutionLimit('turn_deadline'));
        else if (Number.isFinite(left)) timer = setTimeout(checkDeadline, Math.min(left, 2_147_483_647));
      }
      async function start() {
        if (queue[0] !== start) return; // withdrawn before this microtask
        detach();
        try {
          if (signal?.aborted) throw cancelled();
          if (deadlineRemaining(timing) <= 0) throw new ExecutionLimit('turn_deadline');
          resolve(await operation());
        } catch (error) {
          reject(error);
        } finally {
          leave();
        }
      }

      queues.set(key, queue);
      queue.push(start);
      if (queue.length === 1) queueMicrotask(start);
      signal?.addEventListener?.('abort', abort, { once: true });
      checkDeadline();
    });
  }

  return { run };
}

module.exports = { createDocumentTurnQueue, MAX_DOCUMENT_TURNS_PER_CHAT };
