'use strict';

// One identity covers a user's turn in one chat. A process-local claim
// avoids launching the same discovery twice while running. The Message
// primary keys and chat row lock protect persisted pairs across workers.
// Do not keep a DB transaction open during provider I/O.
const { createHash } = require('node:crypto');
const claims = new Set();

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Providers use this in query strings and User-Agent headers. Nothing in
// an account profile or a request body is a service contact.
function serviceContact() {
  const address = (process.env.SEARCH_BRAIN_MAILTO || process.env.OPENALEX_MAILTO || '').trim();
  return address.length <= 120 && /^[^\s@()<>]+@[^\s@()<>]+$/.test(address) ? address : undefined;
}

function researchTurn({ prisma, userId, chatId, query, key, options }) {
  const owner = { id: chatId, userId, deletedAt: null };
  const scope = key && chatId ? digest(['academic-chat-v1', userId, chatId, key]) : null;
  const question = scope && 'research-q-' + scope;
  const answer = scope && 'research-a-' + scope;
  const requestHash = scope ? digest([query, options]) : null;
  let claimed = false;

  async function prior(tx) {
    if (!scope) return null;
    const response = await tx.message.findFirst({ where: { id: answer, chatId } });
    if (!response) return null;
    // Never re-create or replay a deleted or subsequently edited exchange.
    const prompt = await tx.message.findFirst({ where: { id: question, chatId, deletedAt: null } });
    if (response.deletedAt || response.role !== 'ASSISTANT' || prompt?.role !== 'USER' ||
        prompt.content !== query || response.metadata?.source !== 'agentic-search' ||
        response.metadata.requestHash !== requestHash || response.metadata.answerHash !== digest(response.content)) {
      return { status: 409 };
    }
    return { response };
  }

  async function begin() {
    if (!userId) return { status: 401 };
    if (!chatId) return {};
    const chat = await prisma.chat.findFirst({ where: owner, select: { id: true } });
    if (!chat) return { status: 404 };
    if (!scope) return {};
    if (claims.has(scope)) return { status: 409 };
    claims.add(scope);
    claimed = true;
    return await prior(prisma) || {};
  }

  async function commit({ markdown, selectedSources, stats, signal }) {
    if (!chatId) return null;
    return prisma.$transaction(async tx => {
      signal.throwIfAborted();
      // Lock the live, owned chat for this short write. Re-read the pair
      // after acquiring the lock in case a second worker committed first.
      const clock = Date.now();
      const updated = await tx.chat.updateMany({ where: owner, data: { updatedAt: new Date(clock) } });
      if (updated.count !== 1) throw new Error('chat unavailable');
      const previous = await prior(tx);
      if (previous?.status) throw new Error('search conflict');
      if (previous) return previous.response;
      const identity = scope ? { idempotencyKey: key, requestHash } : {};
      const questionRow = await tx.message.create({ data: {
        ...(scope ? { id: question } : {}), chatId, role: 'USER', content: query,
        timestamp: new Date(clock), metadata: { source: 'agentic-search', ...identity },
      } });
      const response = await tx.message.create({ data: {
        ...(scope ? { id: answer } : {}), chatId, role: 'ASSISTANT', content: markdown,
        tokens: Math.ceil(markdown.length / 4), timestamp: new Date(clock + 1),
        metadata: { source: 'agentic-search', ...identity, questionId: questionRow.id,
          ...(scope ? { answerHash: digest(markdown) } : {}), selectedSources, stats },
      } });
      signal.throwIfAborted();
      return response;
    });
  }

  return {
    begin, commit,
    release() {
      if (claimed) claims.delete(scope);
      claimed = false;
    },
  };
}

module.exports = { serviceContact, researchTurn };
