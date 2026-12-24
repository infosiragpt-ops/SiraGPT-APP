'use strict';

const { researchTurn, serviceContact } = require('./chat-turn');
const { serializeBigIntFields } = require('../../utils/bigint-serializer');
const { canSearch } = require('../web/public-target');
const { redactString } = require('../../utils/secret-redactor');

// DOIs are valid search terms. Check the original text with the redactor
// first, then exempt just a bare DOI or its resolver URL from the reader's
// URL rule. Never exempt a query string, credentials or a fragment.
function publicTopic(input) {
  if (typeof input !== 'string' || redactString(input) !== input) return false;
  const terms = input.replace(/[\r\n\t]+/g, ' ').replace(/(?:^|\s)(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/[-a-z0-9._;()/:]+(?=\s|$)/gi, ' DOI');
  return canSearch(terms);
}

const heartbeatMs = Math.max(250, Number(process.env.SIRAGPT_AGENTIC_HEARTBEAT_MS) || 15_000);

function safeEvent(event) {
  switch (event.type) {
    case 'batch_error':
    case 'rerank_error':
    case 'validation_error':
      return { ...event, error: 'No se pudo completar esta etapa.' };
    case 'aborted':
      return { type: 'aborted', reason: 'cancelled' };
    case 'error':
      return { type: 'error', message: 'No se pudo completar la investigación.' };
    default:
      return event;
  }
}

// A replay may read an existing database row. Only fields used to display
// this turn belong on the wire, never the rest of the message record.
function publicMessage(row) {
  if (!row) return null;
  const { id, chatId, role, content, tokens, timestamp } = row;
  const { source, idempotencyKey, questionId, selectedSources, stats } = row.metadata;
  return serializeBigIntFields({ id, chatId, role, content, tokens, timestamp,
    metadata: { source, idempotencyKey, questionId, selectedSources, stats } });
}

/** The report of a search, telling each step on the way. Null when it has none: its end was told too. */
async function runSearch({ runAgenticBatch, options, signal, tell }) {
  let markdown = '';
  let selectedSources = [];
  for await (const event of runAgenticBatch({ ...options, mailto: serviceContact(), signal })) {
    if (signal.aborted) return null;
    if (event.type === 'done') {
      if (event.stats && markdown.trim()) return { markdown, selectedSources, stats: event.stats };
      break;
    }
    if (event.type === 'summary' && typeof event.markdown === 'string') markdown = event.markdown;
    if (event.type === 'selected' && Array.isArray(event.sources)) selectedSources = event.sources;
    tell(safeEvent(event));
    if (event.type === 'error' || event.type === 'aborted') return null;
  }
  if (!signal.aborted) tell(safeEvent({ type: 'error' }));
  return null;
}

/** Shared lifecycle for the current event protocol and the legacy text
 * adapter. The adapter can translate progress, never authorize a turn or
 * decide whether it was saved. */
async function streamResearch(req, res, { prisma, runAgenticBatch, options, legacy }) {
  const query = req.body.query;
  if (!publicTopic(query) || (query !== options.query && !publicTopic(options.query))) {
    return res.status(400).json({ error: 'invalid_query' });
  }
  const chatId = req.body.chatId;
  const key = req.body.idempotencyKey;
  const turn = researchTurn({ prisma, userId: req.user?.id, chatId, key, query, options });
  const controller = new AbortController();
  const { signal } = controller;
  let heartbeat;
  function disconnect() {
    clearInterval(heartbeat);
    if (!res.writableEnded) controller.abort();
  }
  res.on('close', disconnect);

  const write = text => {
    if (signal.aborted || res.writableEnded || res.destroyed) return;
    try { res.write(text); } catch { controller.abort(); }
  };
  const send = obj => write('data: ' + JSON.stringify(obj) + '\n\n');
  const progress = event => (legacy ? legacy(event, send) : send(event));
  res.setHeader('Cache-Control', 'private, no-store, no-transform');
  try {
    const prior = await turn.begin();
    if (signal.aborted || res.destroyed) return;
    if (prior.status) {
      return res.status(prior.status).json({ error: prior.status === 409 ? 'search_conflict' : 'chat_unavailable' });
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    heartbeat = setInterval(() => write(': ping\n\n'), heartbeatMs);
    heartbeat.unref?.();

    let response = prior.response;
    let found = response?.metadata;
    let persisted = true;
    if (response) {
      const { selectedSources, stats } = found;
      progress({ type: 'selected', topK: selectedSources.length, sources: selectedSources, rerankerWasUsed: !!stats.rerankerWasUsed });
      progress({ type: 'summary', markdown: response.content });
    } else {
      found = await runSearch({ runAgenticBatch, options, signal, tell: progress });
      if (!found) return;
      try {
        response = await turn.commit({ ...found, signal });
      } catch {
        persisted = false;
      }
    }
    const { selectedSources, stats } = found;
    if (signal.aborted) return;
    const dbMessage = publicMessage(response);
    if (!legacy) send({ type: 'done', stats });
    if (!persisted) send({ type: 'persist_error', error: 'No se pudo guardar la búsqueda.' });
    if (legacy) send({ type: 'done', results: selectedSources, dbMessage, stats });
    else if (persisted) send({ type: 'saved', dbMessage });
  } catch {
    if (signal.aborted || res.destroyed) return;
    if (!res.headersSent) return res.status(503).json({ error: 'chat_unavailable' });
    progress(safeEvent({ type: 'error' }));
  } finally {
    turn.release();
    clearInterval(heartbeat);
    res.off('close', disconnect);
    if (res.headersSent && !res.writableEnded && !res.destroyed) res.end();
  }
}

module.exports = { streamResearch, runSearch, publicTopic };
