'use strict';

/**
 * A chart, a calculation, a floor plan or a mini app is made here, by the model
 * the person chose and with the conversation in view, as a task of its chat
 * (direct-task.js): the page can be closed meanwhile.
 */

const { body, validationResult } = require('express-validator');
const prisma = require('../../config/database');
const { startDirectTask, recordGeneratedTurn } = require('./direct-task');
const { tryConsumePlanQuota } = require('../plan-quota');
const { readChat } = require('../media/chat-pictures');
const { conversationText, pieceRequest } = require('../chat-pieces');
const { publicGenerationError } = require('../ai/structured-generation');
const { getContextLimit } = require('../context-window');
const { resolvePickedModelLabel } = require('../ai/picked-model-label');
const { leansOnTheLast } = require('../media/whole-request');
const { KIND_OF, styleNote } = require('../style-notes');

const MAX_RUNTIME_MS = 10 * 60 * 1000;
const MESSAGES_IN_VIEW = 8;
const LONGEST_CONVERSATION = 40_000;

const MAKERS = {
  viz: {
    tool: 'create_chart',
    labels: ['Dibujando el gráfico', 'Gráfico listo'],
    make: (request) => require('../viz-generator').generateViz(request),
  },
  math: {
    tool: 'solve_math',
    labels: ['Resolviendo el cálculo', 'Cálculo resuelto'],
    make: (request) => require('../math-solver').solveMath(request),
  },
  plan: {
    tool: 'create_floor_plan',
    labels: ['Dibujando el plano', 'Plano listo'],
    make: (request) => require('../plan-generator').generatePlan(request),
  },
  artifact: {
    tool: 'create_mini_app',
    labels: ['Creando la mini app', 'Mini app lista'],
    make: (request) => require('../artifact-generator').generateArtifact(request),
  },
};

/** The text of the documents that the person sent in these messages, by file. */
async function documentsOf(messages, userId) {
  const ids = [...new Set(messages.filter(({ role }) => role === 'USER').flatMap(({ fileIds }) => fileIds))].slice(0, 20);
  if (!ids.length) return new Map();
  const files = await prisma.file.findMany({
    where: { id: { in: ids }, userId, deletedAt: null },
    select: { id: true, originalName: true, extractedText: true },
  });
  return new Map(files.map(({ id, originalName, extractedText }) => [id, `[file «${originalName}»]\n${String(extractedText || '').trim() || '(no text could be read from it)'}`]));
}

/**
 * What the generator receives: the request with what the chat says and shows before it, the documents
 * sent with it (`fileIds`), and how the person likes new ones.
 */
async function withConversation(kind, { prompt, userId, chatId, questionId, model, fileIds = [] }) {
  const messages = await readChat(prisma, { userId, chatId, before: questionId, take: MESSAGES_IN_VIEW });
  messages.unshift({ role: 'USER', content: '', fileIds });
  const inView = messages.find(({ piece }) => piece)?.piece || null;
  const conversation = conversationText(messages, {
    documents: await documentsOf(messages, userId),
    inView,
    // As many characters as the model reads tokens: about a third of its window.
    room: Math.min(LONGEST_CONVERSATION, getContextLimit(model)),
  });
  const orChange = inView?.kind === kind;
  return {
    goesOn: orChange && leansOnTheLast(prompt),
    request: [styleNote(userId, KIND_OF[kind], { orChange }), pieceRequest(kind, { prompt, conversation, piece: inView })].filter(Boolean).join('\n\n'),
  };
}

function launchPiece(kind) {
  const { tool, labels, make } = MAKERS[kind];
  return async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'El pedido no es válido.', errors: errors.array() });
    // A page opened before this version reads the answer from this same request.
    if (req.body.background !== true) {
      return res.status(409).json({ code: 'page_outdated', error: 'Hay una versión nueva de SiraGPT. Recarga la página y vuelve a enviar tu mensaje.' });
    }
    const { chatId, model, provider } = req.body;
    const prompt = req.body.prompt.trim();
    const userId = req.user.id;
    const questionId = req.body.regenerate === true ? req.body.userMessageId : undefined;
    let read;
    return startDirectTask(req, res, {
      kind, chatId, goal: prompt, tool, labels, model, questionId,
      maxRuntimeMs: MAX_RUNTIME_MS,
      prepare: async () => {
        const quota = await tryConsumePlanQuota({ userId, prisma, user: req.user });
        if (!quota.ok) return { refusal: { status: quota.status, body: quota.body } };
        const chat = await prisma.chat.findFirst({ where: { id: chatId, userId, deletedAt: null }, select: { id: true } });
        if (!chat) return { refusal: { status: 404, body: { error: 'Esta conversación ya no está disponible.' } } };
        // Read now: the question that is about to be saved is not part of it.
        read = await withConversation(kind, { prompt, userId, chatId, questionId, model });
        return { goesOn: read.goesOn };
      },
      work: async (signal) => {
        try {
          const { content, file } = await make({ prompt: read.request, model, signal });
          return { reply: content, files: file ? [file] : [] };
        } catch (error) {
          signal.throwIfAborted();
          // The person reads which of their models could not, and why.
          const label = await resolvePickedModelLabel({ model, provider, prisma });
          const { code, error: reply } = publicGenerationError(error, signal, label);
          throw Object.assign(new Error(error.message), { code, reply });
        }
      },
      explain: ({ code, reply }) => ({ code, reply }),
      settle: (_made, content) => recordGeneratedTurn({ userId, chatId, prompt, content, model }),
    });
  };
}

const pieceRequestRules = [
  body('prompt').isString().trim().notEmpty(),
  body('chatId').isString().trim().notEmpty(),
  body('model').isString().trim().notEmpty(),
  body('provider').optional().isString(),
  body('userMessageId').optional().isString(),
];

module.exports = { launchPiece, pieceRequestRules, documentsOf, withConversation };
