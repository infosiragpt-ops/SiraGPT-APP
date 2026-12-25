'use strict';

// A search asked in a chat is a task of that chat (direct-task.js): it goes on
// with the page closed. Each step is an event of the task, which the card of the
// chat draws live or when the person comes back; the report is its reply.
const { startDirectTask, nameChat } = require('../agents/direct-task');
const { publicTopic, runSearch } = require('./chat-stream');

const MAX_RUNTIME_MS = 6 * 60 * 1000;

/** What the card draws of a step. The report and all its sources are saved with the reply. */
function cardStep({ markdown, screeningDecisions, ...event }) {
  if (event.sources) {
    event.sources = event.sources.slice(0, 5).map(({ title, year, journal, volume, issue, pages, source, doi, url }) =>
      ({ title, year, journal, volume, issue, pages, source, doi, url }));
  }
  return event;
}

function searchInCloud(req, res, { prisma, runAgenticBatch, options }) {
  const { query } = options;
  const { chatId, userMessageId } = req.body;
  const userId = req.user.id;
  if (!publicTopic(query)) {
    return res.status(400).json({ code: 'invalid_query', error: 'Revisa la consulta pública. Quita direcciones, enlaces y datos privados antes de buscar.' });
  }
  return startDirectTask(req, res, {
    kind: 'research', chatId, goal: query, questionId: userMessageId || undefined,
    tool: 'academic_search',
    labels: ['Buscando en índices académicos', 'Investigación completada'],
    asked: ['topK', 'target', 'batchSize'],
    maxRuntimeMs: MAX_RUNTIME_MS,
    prepare: async () => {
      const chat = await prisma.chat.findFirst({ where: { id: chatId, userId, deletedAt: null }, select: { id: true } });
      return chat ? {} : { refusal: { status: 404, body: { error: 'Esta conversación ya no está disponible.' } } };
    },
    work: async (signal, report) => {
      const found = await runSearch({ runAgenticBatch, options, signal,
        tell: (event) => report({ type: 'research', step: cardStep(event) }) });
      if (!found) throw new Error('the search ended without a report');
      const { markdown, selectedSources, stats } = found;
      return { reply: markdown, metadata: { selectedSources, stats } };
    },
    explain: () => ({ code: 'E_RESEARCH' }),
    settle: () => nameChat({ userId, chatId, prompt: query }),
  });
}

module.exports = { searchInCloud };
