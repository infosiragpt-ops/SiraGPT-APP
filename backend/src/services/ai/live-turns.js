'use strict';

// The answer being written in each chat. Any page of its owner can show it from
// the start: after a reload, on another device, or when nobody was looking. The
// text and the steps so far live in memory: an answer does not outlive its process.

const TRAIL_CHARS = 2_000_000;
const live = new Map(); // scope -> open turns, oldest first

const scope = (userId, chatId) => JSON.stringify([String(userId), String(chatId)]);

// Consecutive pieces of one thought, one tool call or one progress line are one
// frame. Each tells how much it added, or null when the two are different things.
const JOINED = {
  reasoning_delta(last, next) {
    if (typeof last.reasoning !== 'string' || typeof next.reasoning !== 'string') return null;
    last.reasoning += next.reasoning;
    return next.reasoning.length;
  },
  tool_call_delta(last, next) {
    if (last.index !== next.index || next.name) return null;
    last.argsDelta = (last.argsDelta || '') + (next.argsDelta || '');
    return String(next.argsDelta || '').length;
  },
  stage(last, next) {
    if (!next.stageId || last.stageId !== next.stageId || last.step !== 'tool_progress' || next.step !== last.step) return null;
    Object.assign(last, next);
    return 0;
  },
};

function read(payload) {
  if (typeof payload !== 'string' || !payload.startsWith('data:')) return null;
  const raw = payload.slice(5).trim();
  if (!raw || raw === '[DONE]') return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/**
 * @param {{ userId: string, chatId: string, request: object, cursor: string, replay: 'get'|'post' }} spec
 *        request is what its page sent; cursor is the signed start of its stream
 */
function openLiveTurn({ userId, chatId, request, cursor, replay }) {
  const at = scope(userId, chatId);
  const trail = [];
  let size = 0;
  let text = '';
  const turn = {
    request, cursor, replay, startedAt: Date.now(),
    /** Every payload of the answer goes through here, whether its page is open or not. */
    record(payload) {
      const frame = read(payload);
      if (!frame || frame.type === 'start') return;
      if (typeof frame.content === 'string' && (frame.content || frame.replace === true)) {
        text = frame.replace === true ? frame.content : text + frame.content;
        return;
      }
      const last = trail.at(-1);
      const added = last?.type === frame.type ? JOINED[frame.type]?.(last, frame) ?? null : null;
      if (added === null) trail.push(frame);
      size += added ?? payload.length;
      while (size > TRAIL_CHARS && trail.length > 1) size -= JSON.stringify(trail.shift()).length;
    },
    /** What a page that arrives now has missed: its steps in order and the text so far, at this position. */
    story(position) {
      return trail.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('')
        + (text ? `id: ${position}\ndata: ${JSON.stringify({ replace: true, content: text })}\n\n` : '');
    },
    close() {
      const open = live.get(at);
      if (!open?.delete(turn)) return;
      if (!open.size) live.delete(at);
    },
  };
  if (!live.has(at)) live.set(at, new Set());
  live.get(at).add(turn);
  return turn;
}

/** The latest answer still being written in this chat of this person, or null. */
const findLiveTurn = (userId, chatId) => [...live.get(scope(userId, chatId)) || []].at(-1) || null;

module.exports = { openLiveTurn, findLiveTurn };
