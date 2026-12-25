'use strict';

// Messages written while their chat was still working. An open page sends them
// itself. With no page they leave from here, in order, each one as the request
// that its page would have made: same session, same checks, same limits.
// They wait in memory: after a restart only the browser that wrote them has them.

const http = require('node:http');

const TICK_MS = 3000;
// How long the chat must be free with no word from a page. An open one sends
// the next message well before.
const FREE_MS = 15_000;
const KEEP_MS = 24 * 60 * 60_000;
const MAX_PER_CHAT = 20;
const MAX_PER_PERSON = 50;
/** Of all the messages of one browser in a chat, written as JSON. A page keeps the rest. */
const MAX_WAITING = 1_000_000;
const MAX_TRIES = 20;
const MAX_REMEMBERED = 100;

const scope = (userId, chatId) => JSON.stringify([String(userId), String(chatId)]);

/** Where each kind of message goes. Its page chose the kind. */
const ROUTES = { answer: '/api/ai/generate', document: '/api/doc/generate' };

/**
 * @param {object} deps
 * @param {(who: { userId: string, chatId: string }) => Promise<boolean>} deps.busy  is something working in this chat?
 * @param {(turn: { userId: string, chatId: string, key: string }) => Promise<'running'|'done'|null>} deps.find
 *        what the chat itself says of a message: being answered, answered, or nothing
 */
function createChatQueue({ busy, find, now = () => Date.now(), every = setInterval, stop = clearInterval,
  pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); }) }) {
  const chats = new Map(); // scope -> { waiting, started, running, taken, halted, freeSince, lastAt }
  let timer = null;

  /**
   * Replaces the messages that one browser (`holder`) has waiting in this chat:
   * `turns` are `{ to, request }`. Those no longer in the list do not leave.
   * `sending` is one that its page sends itself now: the rest waits for its answer.
   */
  async function sync({ userId, chatId, holder, turns, sending = null, send }) {
    // A page can be busy with something that this server does not see, such as
    // an upload. Then it keeps its messages and asks again.
    const working = turns.length > 0 && await busy({ userId, chatId }).catch(() => false);
    const at = scope(userId, chatId);
    const chat = chats.get(at) || { userId, chatId, waiting: [], started: new Map(), freeSince: 0 };
    const known = new Map(chat.waiting.map((turn) => [turn.key, turn]));
    const others = chat.waiting.filter((turn) => turn.holder !== holder);
    const elsewhere = [...chats.values()].reduce((total, item) => (
      total + (item !== chat && item.userId === userId ? item.waiting.length : 0)), 0);
    const accepts = working || chat.waiting.length > 0 || Boolean(chat.running);
    const mine = [];
    for (const { to, request } of turns) {
      const key = request.idempotencyKey;
      if (chat.started.has(key) || others.some((turn) => turn.key === key)) continue;
      const total = others.length + mine.length;
      // One that does not fit holds back those after it: none goes ahead of another.
      if (!known.has(key) && (!accepts || total >= MAX_PER_CHAT || elsewhere + total >= MAX_PER_PERSON)) break;
      mine.push({ key, holder, to, request, send, since: known.get(key)?.since ?? now() });
    }
    if (sending && known.has(sending)) chat.taken = sending;
    else if (working || mine.some((turn) => turn.key === chat.taken)) chat.taken = null;
    chat.waiting = [...others, ...mine].sort((a, b) => a.since - b.since);
    chat.halted = false;
    chat.freeSince = 0;
    if (chat.waiting.length) {
      chats.set(at, chat);
      timer ||= every(tick, TICK_MS);
      timer.unref?.();
    }
  }

  /**
   * What a browser needs to know of this chat: its messages that will leave from
   * here (`held`), what became of those that left and, of `keys`, what the chat
   * itself says (`left`), and whether something is working in it (`busy`).
   */
  async function look({ userId, chatId, holder, keys = [] }) {
    const left = Object.fromEntries(chats.get(scope(userId, chatId))?.started || []);
    for (const key of keys) {
      const became = !left[key] && await find({ userId, chatId, key });
      if (became) left[key] = became;
    }
    const working = await busy({ userId, chatId });
    const chat = chats.get(scope(userId, chatId));
    // Its page sent it after all. It does not wait here any more.
    if (chat) chat.waiting = chat.waiting.filter((turn) => !left[turn.key]);
    const held = chat && !chat.halted ? chat.waiting.filter((turn) => turn.holder === holder) : [];
    return { held: held.map((turn) => turn.key), left, busy: working };
  }

  async function step(chat) {
    if (chat.running || chat.looking) return;
    chat.looking = true;
    try {
      // The page can have sent its message and got the answer between two looks.
      if (await busy(chat) || (chat.taken && await find({ ...chat, key: chat.taken }))) {
        chat.taken = null;
        chat.freeSince = 0;
        return;
      }
    } catch {
      return; // unknown is not free
    } finally {
      chat.looking = false;
    }
    chat.freeSince ||= now();
    chat.waiting = chat.waiting.filter((turn) => now() - turn.since < KEEP_MS);
    if (!chat.waiting.length || chat.taken || chat.halted || now() - chat.freeSince < FREE_MS) return;
    void leave(chat, chat.waiting.shift());
  }

  async function leave(chat, turn) {
    chat.running = turn.key;
    chat.started.set(turn.key, 'running');
    if (chat.started.size > MAX_REMEMBERED) chat.started.delete(chat.started.keys().next().value);
    let answer;
    let answered;
    for (let tries = 1; ; tries += 1) {
      answer = await turn.send(turn.request, turn.to).catch(() => ({ failed: true }));
      answered = await find({ ...chat, key: turn.key }).catch(() => null) === 'done';
      if (answered || !answer.later || tries >= MAX_TRIES) break;
      await pause(FREE_MS);
    }
    chat.started.set(turn.key, answered ? 'done' : 'failed');
    // After a failure the person decides whether the next ones still make sense.
    chat.halted = answer.failed || !answered;
    chat.running = null;
    chat.freeSince = 0;
    chat.lastAt = now();
  }

  function tick() {
    for (const [at, chat] of chats) {
      if (chat.waiting.length) void step(chat);
      else if (!chat.running && now() - (chat.lastAt || 0) > KEEP_MS) chats.delete(at);
    }
    if (!chats.size && timer) { stop(timer); timer = null; }
  }

  return { sync, look, tick };
}

// What a request says of its own body and connection, not of who makes it.
const OWN_HEADERS = new Set(['connection', 'keep-alive', 'content-length', 'content-type', 'transfer-encoding',
  'accept-encoding', 'expect', 'te', 'trailer', 'upgrade', 'idempotency-key', 'x-request-id']);

/** Sends a message later as the page behind this request would send it now. */
function asItsPage(req) {
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !OWN_HEADERS.has(name)));
  // A session belongs to the network it is used from, and that is not this server's.
  headers['x-forwarded-for'] ||= req.ip;
  const port = req.socket.localPort;
  return (request, to) => new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(request));
    const out = http.request({
      host: '127.0.0.1', port, method: 'POST', path: ROUTES[to], agent: false,
      headers: { ...headers, 'content-type': 'application/json', 'content-length': body.length },
    }, (res) => {
      let failed = res.statusCode >= 400;
      let tail = '';
      res.setEncoding('utf8');
      res.on('data', (piece) => {
        tail += piece;
        failed ||= tail.includes('data: {"type":"error"');
        tail = tail.slice(-40);
      });
      res.on('end', () => resolve({ failed, later: [409, 429, 503].includes(res.statusCode) }));
      res.on('error', reject);
    });
    out.on('error', reject);
    out.end(body);
  });
}

function connectChatQueue(prisma) {
  const { findLiveTurn } = require('./ai/live-turns');
  const { listActiveTasksForChats } = require('./agents/task-store');
  const { pendingDocumentEdit } = require('./document-editor/document-turn');
  const { isMakingVideo } = require('./media/video-operations');
  return createChatQueue({
    busy: async ({ userId, chatId }) => Boolean(findLiveTurn(userId, chatId)
      || listActiveTasksForChats([chatId], userId).size || isMakingVideo(userId, chatId)
      || await pendingDocumentEdit(prisma, { userId, chatId })),
    async find({ userId, chatId, key }) {
      if (findLiveTurn(userId, chatId)?.request.idempotencyKey === key) return 'running';
      const answer = await prisma.message.findFirst({
        where: { chatId, role: 'ASSISTANT', deletedAt: null, metadata: { path: ['idempotencyKey'], equals: key } },
        select: { id: true },
      });
      return answer ? 'done' : null;
    },
  });
}

module.exports = { createChatQueue, connectChatQueue, asItsPage, ROUTES, MAX_PER_CHAT, MAX_WAITING };
