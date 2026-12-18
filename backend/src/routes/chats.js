const express = require('express');
const crypto = require('crypto');
const { body, validationResult } = require('express-validator');
const { authenticateToken } = require('../middleware/auth');
const { requireScope } = require('../middleware/require-scope');
const prisma = require('../config/database');
const conversationCompactor = require('../services/conversation-compactor');
const OpenAI = require('openai');
const { v4: uuidv4 } = require('uuid');
const { serializeChat, serializeBigIntFields } = require('../utils/bigint-serializer');
const { hydrateChatMessageAttachments } = require('../services/message-attachments');
const { withoutMediaDeliveryState } = require('../utils/copied-message-metadata');
const streamCache = require('../services/stream-cache');
const taskStore = require('../services/agents/task-store');
const { buildChatListWhere, parseBoolean, parsePositiveInt } = require('../services/chat-scope');
const feedbackLedger = require('../services/agents/feedback-ledger');
const { loadPreferenceRows } = require('../services/agents/feedback-durable');
const {
  REASON_CODES,
  mergeRlhfMetadata,
  exportFromRows,
  preferenceStats,
} = require('../services/agents/preference-chat-export');
const { resolveFeedbackReasons } = require('../services/rlhf/reason-codes');
const rag = require('../services/rag-service');
const chatExport = require('../services/chat-export');
const triggers = require('../services/trigger-registry');
const apps = require('../services/apps');
const appPins = require('../services/apps/pins');
const {
  MESSAGE_IDEMPOTENCY_HASH_FIELD,
  buildMessageIdempotencyScopeKey,
  buildMessageRequestFingerprint,
  createKeyedSerialExecutor,
  createMessageIdempotencyCoordinator,
  getStoredMessageRequestFingerprint,
  normalizeTurnKey,
} = require('../services/chat-turn-idempotency');
const {
  CHAT_MESSAGE_ROLES,
  MAX_CHAT_TITLE_CHARS,
  MAX_IDEMPOTENCY_KEY_CHARS,
  MAX_MESSAGE_CONTENT_CHARS,
  MAX_MODEL_ID_CHARS,
} = require('../schemas/chats');

const router = express.Router();
const chatCreateIdempotencyCache = new Map();
const chatCreateIdempotencyExecutor = createKeyedSerialExecutor();
const messageIdempotencyCoordinator = createMessageIdempotencyCoordinator();

function pruneChatCreateIdempotencyCache() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [key, value] of chatCreateIdempotencyCache.entries()) {
    if (!value || value.createdAtMs < cutoff) chatCreateIdempotencyCache.delete(key);
  }
}

function resolveRequestIdempotencyKey(req, metadata = null) {
  const candidates = [];
  const pushCandidate = (source, path, raw, present) => {
    if (!present) return null;
    if (typeof raw !== 'string') {
      return { source, path, reason: 'must be a string' };
    }
    const value = raw.trim();
    if (!value || value.length > MAX_IDEMPOTENCY_KEY_CHARS) {
      return { source, path, reason: `must contain 1-${MAX_IDEMPOTENCY_KEY_CHARS} characters` };
    }
    candidates.push({ source, path, value });
    return null;
  };

  const bodyPresent = Object.prototype.hasOwnProperty.call(req.body || {}, 'idempotencyKey');
  let error = pushCandidate('body', 'idempotencyKey', req.body?.idempotencyKey, bodyPresent);
  if (error) return { value: null, error };

  const headerPresent = Object.prototype.hasOwnProperty.call(req.headers || {}, 'idempotency-key');
  error = pushCandidate('header', 'Idempotency-Key', req.headers?.['idempotency-key'], headerPresent);
  if (error) return { value: null, error };

  const metadataPresent = metadata
    && Object.prototype.hasOwnProperty.call(metadata, 'idempotencyKey');
  error = pushCandidate(
    'body',
    'metadata.idempotencyKey',
    metadata?.idempotencyKey,
    Boolean(metadataPresent),
  );
  if (error) return { value: null, error };

  const distinctValues = new Set(candidates.map((candidate) => candidate.value));
  if (distinctValues.size > 1) {
    return {
      value: null,
      error: {
        source: 'request',
        path: 'idempotencyKey',
        reason: 'body, header, and metadata idempotency keys must match',
      },
    };
  }
  return { value: candidates[0]?.value || null, error: null };
}

function respondInvalidIdempotencyKey(res, error) {
  return res.status(400).json({
    error: 'Invalid idempotency key',
    code: 'INVALID_IDEMPOTENCY_KEY',
    errors: [{
      msg: error?.reason || 'Invalid idempotency key',
      path: error?.path || 'idempotencyKey',
      location: error?.source === 'header' ? 'headers' : 'body',
    }],
  });
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function buildChatCreateRequestFingerprint({
  title,
  model,
  isWordConnectorChat,
  isExcelConnectorChat,
  projectId,
}) {
  return crypto
    .createHash('sha256')
    .update(stableStringify({
      title,
      model,
      isWordConnectorChat: Boolean(isWordConnectorChat),
      isExcelConnectorChat: Boolean(isExcelConnectorChat),
      projectId: projectId || null,
    }))
    .digest('hex');
}

function isPlainMetadataObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseMessageMetadata(metadata) {
  if (typeof metadata === 'string') {
    try {
      const parsed = JSON.parse(metadata);
      return isPlainMetadataObject(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }
  return isPlainMetadataObject(metadata) ? metadata : {};
}

function isValidMessageMetadata(value) {
  if (typeof value !== 'string') return isPlainMetadataObject(value);
  try {
    return isPlainMetadataObject(JSON.parse(value));
  } catch (_) {
    return false;
  }
}

const projectChatSelect = {
  id: true,
  name: true,
  description: true,
  instructions: true,
  isStarred: true,
  shareId: true,
  createdAt: true,
  updatedAt: true,
  files: {
    select: {
      id: true,
      originalName: true,
      mimeType: true,
      size: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 30,
  },
  documents: {
    select: {
      id: true,
      title: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: 'desc' },
    take: 30,
  },
  _count: { select: { files: true, chats: true, memories: true, documents: true } },
};

const NON_TERMINAL_CHAT_RUN_STATUSES = ['pending', 'running'];

function summarizeChatRun(run) {
  return {
    runId: run.id,
    chatId: run.chatId,
    status: run.status,
    model: run.model,
    provider: run.provider || null,
    messageId: run.messageId || null,
    startedAt: run.startedAt,
    lastChunkAt: run.lastChunkAt,
    completedAt: run.completedAt,
    cancelledAt: run.cancelledAt,
    cancelReason: run.cancelReason || null,
    attempt: run.attempt,
    snippet: run.partialContent ? String(run.partialContent).slice(0, 240) : '',
  };
}

function writeSse(res, event, payload) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// GET /api/chats/:chatId/pending-stream
// Returns the server-side cached partial content for an in-flight
// stream so the UI can resume after a tab reload / reconnect.
// See services/stream-cache.js for the lifecycle + TTL.
router.get('/:chatId/pending-stream', authenticateToken, requireScope('chats:read'), async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  let documentEdit;
  try {
    documentEdit = await require('../services/document-editor/document-turn').pendingDocumentEdit(prisma,
      { userId: req.user.id, chatId: req.params.chatId });
  } catch {
    return res.status(503).json({ ok: false, error: 'DOCUMENT_STATUS_UNAVAILABLE' });
  }
  const snapshot = await streamCache.resume(req.user.id, req.params.chatId);
  const activeTasks = taskStore.listActiveTasksForChat(req.params.chatId, req.user.id, { limit: 3 });
  const latestTask = taskStore.getLatestTaskForChat(req.params.chatId, req.user.id);
  if (!documentEdit && !snapshot && !activeTasks.length && !latestTask) {
    return res.json({ ok: true, pending: null, activeTasks: [], latestTask: null });
  }
  return res.json({
    ok: true,
    pending: snapshot,
    documentEdit,
    activeTasks: activeTasks.map((t) => ({
      taskId: t.taskId,
      status: t.status,
      displayGoal: t.displayGoal || t.agentGoal,
      updatedAt: t.updatedAt,
    })),
    latestTask: latestTask ? {
      taskId: latestTask.taskId,
      status: latestTask.status,
      displayGoal: latestTask.displayGoal || latestTask.agentGoal,
      updatedAt: latestTask.updatedAt,
    } : null,
  });
});

// Get user's chats
router.get('/', authenticateToken, requireScope('chats:read'), async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1, { min: 1, max: 10000 });
    const limit = parsePositiveInt(req.query.limit, 20, { min: 1, max: 100 });
    const includeProjects = parseBoolean(req.query.includeProjects);
    const includeArchived = parseBoolean(req.query.includeArchived);
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const skip = (page - 1) * limit;

    if (projectId) {
      const ownsProject = await prisma.project.findFirst({
        where: { id: projectId, userId: req.user.id },
        select: { id: true },
      });
      if (!ownsProject) return res.status(404).json({ error: 'Project not found' });
    }

    const where = buildChatListWhere({
      userId: req.user.id,
      projectId: projectId || null,
      includeProjects,
      includeArchived,
      search,
    });

    const [chats, total] = await Promise.all([
      prisma.chat.findMany({
        where,
        // Server-only Text/Json columns no list row reads (compaction
        // summary, calendar context, composer draft) only cost transfer.
        omit: { contextSummary: true, contextSummaryMeta: true, googleCalendarContext: true, draftText: true },
        include: {
          messages: {
            orderBy: { timestamp: 'asc' },
            take: 1, // Get only the first message for preview
            // The row keeps exactly these fields (see the map below); without
            // `select` Postgres shipped files/metadata/reasoning blobs per chat.
            select: { id: true, chatId: true, role: true, timestamp: true, content: true },
          },
          customGpt: {
            select: {
              id: true,
              creatorId: true,
              name: true,
              description: true,
              iconUrl: true,
              instructions: true,
              greetingMessage: true,
              modelName: true,
              temperature: true,
              capabilities: true,
              conversationStarters: true,
              visibility: true,
              shareId: true,
            }
          },
          project: { select: projectChatSelect },
        },
        skip: parseInt(skip),
        take: parseInt(limit),
        orderBy: { updatedAt: 'desc' }
      }),
      prisma.chat.count({
        where
      })
    ]);

    // Serialize BigInt fields before sending response.
    // The single preview message is trimmed to what a list row can show:
    // agent reasoning blobs (agent-task-state JSON) and file snapshots ran
    // to tens of KB per chat and were shipped 20x per page for nothing.
    // ONE read of the task index for the whole page: it was re-read and
    // re-parsed once per listed chat (~126 ms of event-loop blocking per
    // sidebar page with 5k indexed tasks).
    const activeTasksByChat = taskStore.listActiveTasksForChats(
      chats.map((chat) => chat.id),
      req.user.id,
      { limitPerChat: 1 },
    );
    const serializedChats = chats.map((chat) => {
      const row = serializeChat(chat);
      if (Array.isArray(row.messages)) {
        row.messages = row.messages.map((m) => ({
          id: m.id,
          chatId: m.chatId,
          role: m.role,
          timestamp: m.timestamp,
          content: String(m.content || '').slice(0, 240),
        }));
      }
      const activeTasks = activeTasksByChat.get(String(chat.id)) || [];
      row.activeTask = activeTasks[0] ? {
        taskId: activeTasks[0].taskId,
        status: activeTasks[0].status,
        displayGoal: activeTasks[0].displayGoal || activeTasks[0].agentGoal,
      } : null;
      return row;
    });

    res.json({
      chats: serializedChats,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get chats error:', error);
    res.status(500).json({ error: 'Failed to fetch chats' });
  }
});

// GET /api/chats/active-runs
// Returns lightweight durable generation state for sidebar/resume UI.
router.get('/active-runs', authenticateToken, async (req, res) => {
  try {
    const runs = await prisma.chatRun.findMany({
      where: {
        userId: req.user.id,
        status: { in: NON_TERMINAL_CHAT_RUN_STATUSES },
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });

    res.json({ runs: runs.map(summarizeChatRun) });
  } catch (error) {
    console.error('Get active chat runs error:', error);
    res.status(500).json({ error: 'Failed to load active runs' });
  }
});

// Create new chat
router.post('/', [
  body('title').isString().trim().isLength({ min: 1, max: MAX_CHAT_TITLE_CHARS }).withMessage('Title is required'),
  body('model').isString().trim().isLength({ min: 1, max: MAX_MODEL_ID_CHARS }).withMessage('Model is required'),
  body('isWordConnectorChat').optional().isBoolean().toBoolean(),
  body('isExcelConnectorChat').optional().isBoolean().toBoolean(),
  body('projectId').optional().isString(),
  body('idempotencyKey').optional().isString().trim().isLength({ min: 1, max: MAX_IDEMPOTENCY_KEY_CHARS })
], authenticateToken, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { title, model, isWordConnectorChat, isExcelConnectorChat, projectId } = req.body;
    const idempotencyIdentity = resolveRequestIdempotencyKey(req);
    if (idempotencyIdentity.error) {
      return respondInvalidIdempotencyKey(res, idempotencyIdentity.error);
    }
    const createKey = idempotencyIdentity.value
      ? `chat-create:${req.user.id}:${idempotencyIdentity.value}`
      : null;
    const requestFingerprint = createKey ? buildChatCreateRequestFingerprint({
      title,
      model,
      isWordConnectorChat,
      isExcelConnectorChat,
      projectId,
    }) : null;
    const result = await chatCreateIdempotencyExecutor.run(createKey, async () => {
      pruneChatCreateIdempotencyCache();
      if (createKey && chatCreateIdempotencyCache.has(createKey)) {
        const cached = chatCreateIdempotencyCache.get(createKey);
        if (cached.requestFingerprint && cached.requestFingerprint !== requestFingerprint) {
          return { outcome: 'conflict' };
        }
        const existingChat = await prisma.chat.findFirst({
          where: { id: cached.chatId, userId: req.user.id, deletedAt: null },
          include: {
            messages: true,
            project: { select: projectChatSelect },
          },
        });
        if (existingChat) {
          return { outcome: 'duplicate', chat: existingChat };
        }
        chatCreateIdempotencyCache.delete(createKey);
      }

      // If a projectId is supplied, verify ownership before associating.
      // Silently dropping a bogus id would create chats orphaned from
      // any project the user actually owns; returning 400 forces the
      // client to surface the error.
      if (projectId) {
        const ownsProject = await prisma.project.findFirst({
          where: { id: projectId, userId: req.user.id },
          select: { id: true },
        });
        if (!ownsProject) return { outcome: 'invalid_project' };
      }

      const chat = await prisma.chat.create({
        data: {
          userId: req.user.id,
          title,
          model,
          isWordConnectorChat: isWordConnectorChat || false,
          isExcelConnectorChat: isExcelConnectorChat || false,
          projectId: projectId || null,
        },
        include: {
          messages: true,
          project: { select: projectChatSelect },
        }
      });
      if (createKey) {
        chatCreateIdempotencyCache.set(createKey, {
          chatId: chat.id,
          createdAtMs: Date.now(),
          requestFingerprint,
        });
      }
      return { outcome: 'created', chat };
    });

    if (result.outcome === 'conflict') {
      return res.status(409).json({
        error: 'Idempotency key already used with a different chat payload',
        code: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
      });
    }
    if (result.outcome === 'invalid_project') {
      return res.status(400).json({ error: 'projectId does not belong to the current user' });
    }
    if (result.outcome === 'duplicate') {
      return res.status(200).json({ chat: result.chat, duplicate: true });
    }

    const chat = result.chat;
    res.status(201).json({ chat });
    // Fire-and-forget trigger publish; never block response.
    triggers.publish('chat.created', {
      chatId: chat.id,
      title: chat.title,
      model: chat.model,
      projectId: chat.projectId || null,
    }, req.user.id).catch((err) => {
      console.warn('[chats] trigger chat.created failed:', err?.message || err);
    });
  } catch (error) {
    console.error('Create chat error:', error);
    res.status(500).json({ error: 'Failed to create chat' });
  }
});

// GET /api/chats/:chatId/run/active
// Returns the latest non-terminal durable generation for one chat.
router.get('/:chatId/run/active', authenticateToken, async (req, res) => {
  try {
    const chat = await prisma.chat.findFirst({
      where: { id: req.params.chatId, userId: req.user.id, deletedAt: null },
      select: { id: true },
    });

    if (!chat) return res.status(404).json({ error: 'Chat not found' });

    const run = await prisma.chatRun.findFirst({
      where: {
        chatId: chat.id,
        userId: req.user.id,
        status: { in: NON_TERMINAL_CHAT_RUN_STATUSES },
      },
      orderBy: { updatedAt: 'desc' },
    });

    res.json({ run: run ? summarizeChatRun(run) : null });
  } catch (error) {
    console.error('Get active chat run error:', error);
    res.status(500).json({ error: 'Failed to load active run' });
  }
});

// POST /api/chats/:chatId/run/:runId/cancel
router.post('/:chatId/run/:runId/cancel', authenticateToken, async (req, res) => {
  try {
    const { chatId, runId } = req.params;
    const run = await prisma.chatRun.findFirst({
      where: { id: runId, chatId, userId: req.user.id },
    });

    if (!run) return res.status(404).json({ error: 'Run not found' });

    if (!NON_TERMINAL_CHAT_RUN_STATUSES.includes(run.status)) {
      return res.json({ ok: true, run: summarizeChatRun(run), noop: true });
    }

    const updated = await prisma.chatRun.update({
      where: { id: runId },
      data: {
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelReason: req.body?.reason ? String(req.body.reason).slice(0, 256) : 'user_cancel',
      },
    });

    res.json({ ok: true, run: summarizeChatRun(updated) });
  } catch (error) {
    console.error('Cancel chat run error:', error);
    res.status(500).json({ error: 'Failed to cancel run' });
  }
});

// GET /api/chats/:chatId/run/:runId/stream
// Durable SSE tail for a ChatRun. Emits the current DB snapshot first,
// then polls for partialContent/status changes until terminal.
router.get('/:chatId/run/:runId/stream', authenticateToken, async (req, res) => {
  const { chatId, runId } = req.params;
  let heartbeat = null; // hoisted so the catch can clear it on the error path

  try {
    const run = await prisma.chatRun.findFirst({
      where: { id: runId, chatId, userId: req.user.id },
    });

    if (!run) return res.status(404).json({ error: 'Run not found' });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    writeSse(res, 'snapshot', {
      runId: run.id,
      chatId: run.chatId,
      status: run.status,
      model: run.model,
      partialContent: run.partialContent || '',
      messageId: run.messageId || null,
      lastChunkAt: run.lastChunkAt,
    });

    if (!NON_TERMINAL_CHAT_RUN_STATUSES.includes(run.status)) {
      writeSse(res, 'done', {
        status: run.status,
        completedAt: run.completedAt,
        cancelledAt: run.cancelledAt,
        error: run.error || null,
      });
      res.end();
      return;
    }

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    heartbeat = setInterval(() => {
      if (!closed) res.write(': ping\n\n');
    }, 15_000);
    heartbeat.unref?.();

    let lastSnapshotKey = `${run.status}:${run.partialContent?.length || 0}`;
    let lastChunkAtMs = run.lastChunkAt ? new Date(run.lastChunkAt).getTime() : 0;

    while (!closed) {
      await new Promise((resolve) => setTimeout(resolve, 750));
      if (closed) break;

      const fresh = await prisma.chatRun.findUnique({ where: { id: runId } });
      if (!fresh) break;

      const key = `${fresh.status}:${fresh.partialContent?.length || 0}`;
      const freshChunkAtMs = fresh.lastChunkAt ? new Date(fresh.lastChunkAt).getTime() : 0;
      if (key !== lastSnapshotKey || freshChunkAtMs !== lastChunkAtMs) {
        writeSse(res, 'chunk', {
          partialContent: fresh.partialContent || '',
          status: fresh.status,
          lastChunkAt: fresh.lastChunkAt,
        });
        lastSnapshotKey = key;
        lastChunkAtMs = freshChunkAtMs;
      }

      if (!NON_TERMINAL_CHAT_RUN_STATUSES.includes(fresh.status)) {
        writeSse(res, 'done', {
          status: fresh.status,
          completedAt: fresh.completedAt,
          cancelledAt: fresh.cancelledAt,
          error: fresh.error || null,
        });
        break;
      }
    }

    clearInterval(heartbeat);
    if (!closed) res.end();
  } catch (error) {
    // The polling loop awaits prisma.chatRun.findUnique each tick; a DB error
    // there jumps here before the in-try clearInterval, so clear it on the
    // error path too (the timer isn't unref-immortal but must not leak).
    clearInterval(heartbeat);
    console.error('Stream chat run error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Stream failed' });
    } else {
      try { res.end(); } catch { /* already closed */ }
    }
  }
});

// Get specific chat with messages
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    // ETag short-circuit: compute a cheap fingerprint from chat metadata
    // (latest message timestamp + message count) before pulling the full
    // payload. If If-None-Match matches, return 304 immediately.
    try {
      const fingerprintRow = await prisma.chat.findFirst({
        where: { id: req.params.id, userId: req.user.id, deletedAt: null },
        select: {
          id: true,
          updatedAt: true,
          _count: { select: { messages: true } },
          messages: {
            orderBy: { timestamp: 'desc' },
            take: 1,
            select: { id: true, timestamp: true, content: true, metadata: true },
          },
        },
      });
      if (fingerprintRow) {
        const latestMessage = fingerprintRow.messages[0] || null;
        const latestTs = latestMessage?.timestamp
          ? new Date(latestMessage.timestamp).getTime()
          : new Date(fingerprintRow.updatedAt || 0).getTime();
        const count = fingerprintRow._count?.messages || 0;
        const latestContent = typeof latestMessage?.content === 'string' ? latestMessage.content : '';
        const latestMetadata = latestMessage?.metadata ? stableStringify(latestMessage.metadata) : '';
        const latestDigest = crypto
          .createHash('sha1')
          .update(`${latestMessage?.id || ''}:${latestContent}:${latestMetadata}`)
          .digest('hex')
          .slice(0, 16);
        // Agent-task updates often replace the content of the same assistant
        // row without changing message count or timestamp. Include a digest
        // so browser HTTP cache cannot keep showing the stale placeholder.
        const etag = `W/"chat-${fingerprintRow.id}-${count}-${latestTs}-${latestDigest}"`;
        res.setHeader('ETag', etag);
        const ifNoneMatch = req.headers['if-none-match'];
        if (ifNoneMatch && ifNoneMatch === etag) {
          return res.status(304).end();
        }
      }
    } catch (e) {
      // Fingerprint failure is non-fatal — fall through to full read.
    }

    const chat = await prisma.chat.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.id,
        deletedAt: null,
      },
      include: {
        messages: {
          where: { deletedAt: null },
          orderBy: { timestamp: 'asc' },
          // The raw signed thinking chain is replayed to the provider only;
          // don't even read it from Postgres (the delete below stays as the
          // contract for rows other code paths may still attach).
          omit: { reasoningDetails: true },
        },
        customGpt: {
          select: {
            id: true,
            creatorId: true,
            name: true,
            description: true,
            iconUrl: true,
            instructions: true,
            greetingMessage: true,
            modelName: true,
            temperature: true,
            capabilities: true,
            conversationStarters: true,
            visibility: true,
            shareId: true,
            // Never the extracted text: gpts.js forbids exposing a GPT's
            // knowledge base to non-owners, and no client reads it here —
            // GPT chats shipped MBs of it after every turn.
            knowledgeFiles: {
              select: {
                id: true,
                originalName: true,
                mimeType: true,
                size: true,
              }
            }
          }
        },
        project: { select: projectChatSelect },
      }
    });

    if (!chat) {
      return res.status(404).json({ error: 'Chat not found' });
    }

    // Serialize BigInt fields before sending response
    const serializedChat = serializeChat(chat);
    if (serializedChat?.messages?.length) {
      // `reasoningDetails` is the raw signed thinking chain replayed to the
      // provider server-side; the client never reads it, and on long chats
      // it was the bulk of a payload the UI downloads after every turn.
      for (const message of serializedChat.messages) {
        if (message && typeof message === 'object' && 'reasoningDetails' in message) delete message.reasoningDetails;
      }
      serializedChat.messages = await hydrateChatMessageAttachments(prisma, {
        userId: req.user.id,
        messages: serializedChat.messages,
      });
    }
    res.json({ chat: serializedChat });
  } catch (error) {
    console.error('Get chat error:', error);
    res.status(500).json({ error: 'Failed to fetch chat' });
  }
});

// Export chat — Markdown / HTML / JSON / PDF.
// Honors soft-delete + ownership. Format defaults to md.
router.get('/:id/export', authenticateToken, async (req, res) => {
  try {
    const format = String(req.query.format || 'md').toLowerCase();
    if (!chatExport.FORMATS.includes(format)) {
      return res.status(400).json({ error: 'invalid format', allowed: chatExport.FORMATS });
    }

    const chat = await prisma.chat.findFirst({
      where: { id: req.params.id, userId: req.user.id, deletedAt: null },
      include: {
        messages: {
          where: { deletedAt: null },
          orderBy: { timestamp: 'asc' },
        },
      },
    });

    if (!chat) return res.status(404).json({ error: 'Chat not found' });

    // BigInt-safe: drop tokens via serializeChat is overkill — handle in renderers.
    const serializable = serializeChat(chat);

    const filename = chatExport.filenameFor(serializable, format);
    res.setHeader('Content-Type', chatExport.contentTypeFor(format));
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    if (format === 'md') return res.send(chatExport.buildMarkdown(serializable));
    if (format === 'html') return res.send(chatExport.buildHtml(serializable));
    if (format === 'json') return res.send(chatExport.buildJson(serializable));
    if (format === 'pdf') {
      const stream = chatExport.buildPdfStream(serializable);
      stream.on('error', (err) => {
        console.error('[chats/export] pdf stream error:', err.message);
        if (!res.headersSent) res.status(500).json({ error: 'pdf generation failed' });
      });
      return stream.pipe(res);
    }
    return res.status(400).json({ error: 'unsupported format' });
  } catch (error) {
    console.error('Export chat error:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to export chat' });
  }
});

// Update chat
router.put('/:id', [
  body('title').optional().trim().isLength({ min: 1 }),
  body('model').optional().trim().isLength({ min: 1 })
], authenticateToken, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const updateData = {};
    if (req.body.title) updateData.title = req.body.title;
    if (req.body.model) updateData.model = req.body.model;

    const chat = await prisma.chat.updateMany({
      where: {
        id: req.params.id,
        userId: req.user.id,
        deletedAt: null,
      },
      data: updateData
    });

    if (chat.count === 0) {
      return res.status(404).json({ error: 'Chat not found' });
    }

    const updatedChat = await prisma.chat.findUnique({
      where: { id: req.params.id },
      include: {
        messages: {
          orderBy: { timestamp: 'asc' }
        },
        project: { select: projectChatSelect },
      }
    });

    res.json({ chat: updatedChat });
  } catch (error) {
    console.error('Update chat error:', error);
    res.status(500).json({ error: 'Failed to update chat' });
  }
});

// Persistent app pins — read the effective pins of a conversation.
// Pins are per-conversation; connections live in app_connections.
router.get('/:id/pins', authenticateToken, async (req, res) => {
  try {
    const chat = await prisma.chat.findFirst({
      where: { id: req.params.id, userId: req.user.id, deletedAt: null },
      select: { pinnedAppIds: true, pinRevision: true },
    });
    if (!chat) {
      return res.status(404).json({ error: 'Chat not found', code: 'CHAT_NOT_FOUND' });
    }
    const pins = appPins.publicPins(chat);
    res.setHeader('ETag', `"pins-${pins.revision}"`);
    return res.json(pins);
  } catch (error) {
    console.error('Get chat pins error:', error);
    return res.status(500).json({ error: 'Failed to load chat pins' });
  }
});

// Persistent app pins — replace the pin list. Server-side validation is
// the source of truth: unknown apps, unavailable apps and apps without an
// active connection are rejected with the failing app's code. Unpinning
// never disconnects the underlying OAuth connection.
// Concurrency (spec v2 §6.5): If-Match "pins-<revision>" is required for
// writes; a stale revision returns 412 PIN_SET_STALE with the canonical
// state so the client can rebase once and retry.
router.put('/:id/pins', authenticateToken, async (req, res) => {
  try {
    const chat = await prisma.chat.findFirst({
      where: { id: req.params.id, userId: req.user.id, deletedAt: null },
      select: { id: true, pinnedAppIds: true, pinRevision: true },
    });
    if (!chat) {
      return res.status(404).json({ error: 'Chat not found', code: 'CHAT_NOT_FOUND' });
    }
    const current = appPins.publicPins(chat);
    const ifMatch = req.headers['if-match'];
    if (!ifMatch) {
      return res.status(428).json({
        error: 'Se requiere If-Match para actualizar los pins.',
        code: 'PRECONDITION_REQUIRED',
        details: { effectiveRevision: current.revision, effectivePinnedAppIds: current.pinnedAppIds },
      });
    }
    const match = String(ifMatch).match(/"pins-(\d+)"/);
    const expectedRevision = match ? Number(match[1]) : null;
    if (expectedRevision === null || !Number.isFinite(expectedRevision)) {
      return res.status(428).json({
        error: 'If-Match inválido.',
        code: 'PRECONDITION_REQUIRED',
        details: { effectiveRevision: current.revision, effectivePinnedAppIds: current.pinnedAppIds },
      });
    }
    if (expectedRevision !== current.revision) {
      return res.status(412).json({
        error: 'El conjunto de apps cambió en otro dispositivo.',
        code: appPins.PIN_ERRORS.PIN_SET_STALE,
        details: { effectiveRevision: current.revision, effectivePinnedAppIds: current.pinnedAppIds },
      });
    }
    const result = await appPins.validatePins(prisma, req.user.id, req.body?.pinnedAppIds);
    if (!result.ok) {
      const first = result.errors[0];
      return res.status(first.code === appPins.PIN_ERRORS.PIN_LIMIT ? 422 : 409).json({
        error: first.message,
        code: first.code,
        appId: first.appId,
        errors: result.errors,
      });
    }
    const isNoOp = result.pins.length === current.pinnedAppIds.length
      && result.pins.every((id, index) => id === current.pinnedAppIds[index]);
    const next = {
      pinnedAppIds: result.pins,
      pinRevision: isNoOp ? current.revision : current.revision + 1,
      updatedAt: new Date(),
    };
    // Compare-and-set at the database boundary: a second writer can advance
    // the revision while app availability/connection checks are in flight.
    const updated = await prisma.chat.updateMany({
      where: { id: req.params.id, userId: req.user.id, deletedAt: null, pinRevision: expectedRevision },
      data: next,
    });
    if (updated.count !== 1) {
      const fresh = await prisma.chat.findFirst({
        where: { id: req.params.id, userId: req.user.id, deletedAt: null },
        select: { pinnedAppIds: true, pinRevision: true },
      });
      if (!fresh) return res.status(404).json({ error: 'Chat not found', code: 'CHAT_NOT_FOUND' });
      const effective = appPins.publicPins(fresh);
      return res.status(412).json({
        error: 'El conjunto de apps cambió en otro dispositivo.',
        code: appPins.PIN_ERRORS.PIN_SET_STALE,
        details: { effectiveRevision: effective.revision, effectivePinnedAppIds: effective.pinnedAppIds },
      });
    }
    const saved = appPins.publicPins(next);
    res.setHeader('ETag', `"pins-${saved.revision}"`);
    return res.json(saved);
  } catch (error) {
    if (error instanceof Error && error.code === appPins.PIN_ERRORS.PIN_LIMIT) {
      return res.status(422).json({ error: error.message, code: error.code });
    }
    console.error('Put chat pins error:', error);
    return res.status(500).json({ error: 'Failed to save chat pins' });
  }
});

// Delete chat
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const chat = await prisma.chat.findFirst({
      where: { id: req.params.id, userId: req.user.id, deletedAt: null },
      select: { id: true },
    });

    if (!chat) {
      return res.status(404).json({ error: 'Chat not found' });
    }

    const deletedAt = new Date();
    const updatedChat = await prisma.$transaction(async (tx) => {
      await tx.message.updateMany({
        where: { chatId: chat.id, deletedAt: null },
        data: { deletedAt },
      });

      return tx.chat.update({
        where: { id: chat.id },
        data: {
          deletedAt,
          isArchived: true,
          updatedAt: deletedAt,
        },
        select: { id: true, deletedAt: true, isArchived: true },
      });
    });

    res.json({
      ok: true,
      success: true,
      message: 'Chat deleted successfully',
      chat: updatedChat,
    });
  } catch (error) {
    console.error('Delete chat error:', error);
    res.status(500).json({ error: 'Failed to delete chat' });
  }
});

router.post('/:id/messages', [
  body('role').isIn(CHAT_MESSAGE_ROLES).withMessage('Invalid role'),
  body('content')
    .isString()
    .trim()
    .isLength({ min: 1 })
    .withMessage('Content is required')
    .isLength({ max: MAX_MESSAGE_CONTENT_CHARS })
    .withMessage(`Content exceeds ${MAX_MESSAGE_CONTENT_CHARS} characters`),
  body('tokens').optional().isInt({ min: 0 }).toInt(),
  body('files').optional().isArray(),
  body('metadata')
    .optional()
    .custom(isValidMessageMetadata)
    .withMessage('Metadata must be a plain object or a JSON string containing a plain object'),
  body('idempotencyKey').optional().isString().trim().isLength({ min: 1, max: MAX_IDEMPOTENCY_KEY_CHARS }),
  body('pinnedAppIds').optional().isArray().withMessage('pinnedAppIds must be an array'),
  body('pinnedAppIds.*').optional().isString().trim().isLength({ min: 1, max: 64 })
], authenticateToken, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Verify chat belongs to user
    const chat = await prisma.chat.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.id,
        deletedAt: null,
      }
    });

    if (!chat) {
      return res.status(404).json({ error: 'Chat not found' });
    }

    const { role, content, tokens, files } = req.body;
    const metadata = parseMessageMetadata(req.body.metadata);
    const idempotencyIdentity = resolveRequestIdempotencyKey(req, metadata);
    if (idempotencyIdentity.error) {
      return respondInvalidIdempotencyKey(res, idempotencyIdentity.error);
    }
    const explicitIdempotencyKey = normalizeTurnKey(idempotencyIdentity.value);
    const requestFingerprint = explicitIdempotencyKey
      ? buildMessageRequestFingerprint({ role, content, tokens, files, metadata })
      : null;
    const scopeKey = buildMessageIdempotencyScopeKey({
      userId: req.user.id,
      chatId: req.params.id,
      idempotencyKey: explicitIdempotencyKey,
    });

    const result = await messageIdempotencyCoordinator.execute({
      scopeKey,
      requestFingerprint,
      findExisting: () => prisma.message.findFirst({
        where: {
          chatId: req.params.id,
          deletedAt: null,
          metadata: { path: ['idempotencyKey'], equals: explicitIdempotencyKey },
        },
        orderBy: { timestamp: 'desc' },
      }),
      getExistingFingerprint: (message) => getStoredMessageRequestFingerprint(
        message,
        parseMessageMetadata,
      ),
      create: async () => {
        const persistedMetadata = { ...metadata };
        delete persistedMetadata[MESSAGE_IDEMPOTENCY_HASH_FIELD];
        if (explicitIdempotencyKey) {
          persistedMetadata.idempotencyKey = explicitIdempotencyKey;
          persistedMetadata[MESSAGE_IDEMPOTENCY_HASH_FIELD] = requestFingerprint;
        }

        // Commit the dependent writes all-or-nothing: a Message must not
        // persist with a stale chat.updatedAt, and the apiUsage ledger must
        // not diverge from the user.apiUsage counter.
        const writes = [
          prisma.message.create({
            data: {
              chatId: req.params.id,
              role,
              content,
              tokens,
              files: files || null,
              metadata: persistedMetadata,
            }
          }),
          prisma.chat.update({
            where: { id: req.params.id },
            data: { updatedAt: new Date() }
          }),
        ];

        // First-party app pins: the first USER turn of a draft migrates the
        // client-side pin list into the conversation (draft -> conversation
        // migration). Invalid pins are dropped silently — the client syncs
        // back from the response's pinnedAppIds. Draft migration starts at
        // revision 1 (the draft never had a server revision).
        const rawPins = req.body?.pinnedAppIds;
        if (Array.isArray(rawPins)) {
          const pinResult = await appPins.validatePins(prisma, req.user.id, rawPins);
          const effectivePins = pinResult.pins;
          writes.push(
            prisma.chat.update({
              where: { id: req.params.id },
              data: { pinnedAppIds: effectivePins, pinRevision: 1 },
            })
          );
          req._effectivePinnedAppIds = effectivePins;
        }

        if (role === 'ASSISTANT' && tokens) {
          writes.push(
            prisma.apiUsage.create({
              data: {
                userId: req.user.id,
                model: chat.model,
                tokens,
                cost: tokens * 0.001
              }
            }),
            prisma.user.update({
              where: { id: req.user.id },
              data: {
                apiUsage: {
                  increment: tokens
                }
              }
            })
          );
        }

        const [createdMessage] = await prisma.$transaction(writes);
        return createdMessage;
      },
    });

    if (result.outcome === 'conflict') {
      return res.status(409).json({
        error: 'Idempotency key already used with a different message payload',
        code: 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
      });
    }
    if (result.outcome === 'duplicate') {
      return res.status(200).json({ message: result.message, duplicate: true });
    }

    const message = result.message;

    res.status(201).json({
      message,
      ...(req._effectivePinnedAppIds
        ? { pinnedAppIds: req._effectivePinnedAppIds }
        : {}),
    });

    // Trigger chat.message_sent — debounced 1s per chat in the registry
    // so a rapid stream of partial saves doesn't spam subscribers.
    triggers.publishDebounced('chat.message_sent', {
      chatId: req.params.id,
      messageId: message.id,
      role: message.role,
      contentLength: typeof content === 'string' ? content.length : 0,
    }, req.user.id, { dedupeKey: `msg:${req.params.id}`, delayMs: 1000 }).catch((err) => {
      console.warn('[chats] trigger chat.message_sent failed:', err?.message || err);
    });
  } catch (error) {
    console.error('Create message error:', error);
    res.status(500).json({ error: 'Failed to create message' });
  }
});

router.patch('/:id/pin', authenticateToken, async (req, res) => {
  try {
    const pinned = parseBoolean(req.body?.pinned ?? req.body?.isPinned);
    const chat = await prisma.chat.findFirst({
      where: { id: req.params.id, userId: req.user.id, deletedAt: null },
      select: { id: true },
    });

    if (!chat) return res.status(404).json({ error: 'Chat not found' });

    const updated = await prisma.chat.update({
      where: { id: chat.id },
      data: {
        isPinned: pinned,
        pinnedAt: pinned ? new Date() : null,
      },
      select: { id: true, isPinned: true, pinnedAt: true },
    });

    res.json({ chat: updated });
  } catch (error) {
    console.error('Pin chat error:', error);
    res.status(500).json({ error: 'Failed to pin chat' });
  }
});

router.patch('/:id/archive', authenticateToken, async (req, res) => {
  try {
    const archived = parseBoolean(req.body?.archived ?? req.body?.isArchived);
    const chat = await prisma.chat.findFirst({
      where: { id: req.params.id, userId: req.user.id, deletedAt: null },
      select: { id: true },
    });

    if (!chat) return res.status(404).json({ error: 'Chat not found' });

    const updated = await prisma.chat.update({
      where: { id: chat.id },
      data: { isArchived: archived, updatedAt: new Date() },
      select: { id: true, isArchived: true },
    });

    res.json({ chat: updated });

    if (archived) {
      triggers.publish('chat.archived', { chatId: req.params.id }, req.user.id).catch((err) => {
        console.warn('[chats] trigger chat.archived failed:', err?.message || err);
      });
    }
  } catch (error) {
    console.error('Archive chat error:', error);
    res.status(500).json({ error: 'Failed to archive chat' });
  }
});

// Archive a chat — fires chat.archived trigger.
router.post('/:id/archive', authenticateToken, async (req, res) => {
  try {
    const chat = await prisma.chat.findFirst({
      where: { id: req.params.id, userId: req.user.id, deletedAt: null },
      select: { id: true },
    });

    if (!chat) return res.status(404).json({ error: 'Chat not found' });

    const updated = await prisma.chat.update({
      where: { id: chat.id },
      data: { isArchived: true, updatedAt: new Date() },
      select: { id: true, isArchived: true },
    });

    res.json({ ok: true, chat: updated });
    triggers.publish('chat.archived', { chatId: req.params.id }, req.user.id).catch((err) => {
      console.warn('[chats] trigger chat.archived failed:', err?.message || err);
    });
  } catch (error) {
    console.error('Archive chat error:', error);
    res.status(500).json({ error: 'Failed to archive chat' });
  }
});


// const openai = new OpenAI(
//   { apiKey: process.env.OPENAI_API_KEY }
// );

// router.post('/:id/messages', [
//   body('role').isIn(['USER', 'ASSISTANT']).withMessage('Invalid role'),
//   body('content').trim().isLength({ min: 1 }).withMessage('Content is required'),
//   body('tokens').optional().isInt({ min: 0 }),
//   body('files').optional().isArray()
// ], authenticateToken, async (req, res) => {
//   try {
//     const errors = validationResult(req);
//     if (!errors.isEmpty()) {
//       return res.status(400).json({ errors: errors.array() });
//     }

//     // Check if chat belongs to user
//     const chat = await prisma.chat.findFirst({
//       where: {
//         id: req.params.id,
//         userId: req.user.id
//       }
//     });

//     if (!chat) {
//       return res.status(404).json({ error: 'Chat not found' });
//     }

//     const { role, content, tokens, files } = req.body;
//     let newMessage;

//     if (role === 'USER') {
//       // Save user's original message
//       newMessage = await prisma.message.create({
//         data: {
//           chatId: req.params.id,
//           role,
//           content,
//           tokens: tokens || 0,
//           files: files || null
//         }
//       });

//       // Check if user wants an image
//       const lowerContent = content.toLowerCase();
//       if (lowerContent.includes('image') || lowerContent.includes('photo') || lowerContent.includes('draw')) {
//         // Generate image from OpenAI
//         const imgRes = await openai.images.generate({
//           prompt: content,
//           n: 1,
//           size: '512x512'
//         });
//         const imageUrl = imgRes.data[0].url;

//         // Save assistant image message
//         await prisma.message.create({
//           data: {
//             chatId: req.params.id,
//             role: 'ASSISTANT',
//             content: imageUrl,
//             tokens: 0,
//             tools: [{ type: "image_generation" }]
//           }
//         });
//       } else {
//         // Normal text completion from OpenAI
//         const completion = await openai.chat.completions.create({
//           model: chat.model || 'gpt-4o',
//           messages: await getChatHistoryAsOpenAIMessages(req.params.id)
//         });

//         const replyContent = completion.choices[0].message.content;

//         // Save assistant reply message
//         await prisma.message.create({
//           data: {
//             chatId: req.params.id,
//             role: 'ASSISTANT',
//             content: replyContent,
//             tokens: completion.usage.total_tokens,
//             tools: null
//           }
//         });

//         // Track usage
//         await prisma.apiUsage.create({
//           data: {
//             userId: req.user.id,
//             model: chat.model,
//             tokens: completion.usage.total_tokens,
//             cost: completion.usage.total_tokens * 0.001
//           }
//         });

//         await prisma.user.update({
//           where: { id: req.user.id },
//           data: { apiUsage: { increment: completion.usage.total_tokens } }
//         });
//       }
//     }

//     // Update chat's updatedAt timestamp
//     await prisma.chat.update({
//       where: { id: req.params.id },
//       data: { updatedAt: new Date() }
//     });

//     res.status(201).json({ message: newMessage });
//   } catch (error) {
//     console.error('Create message error:', error);
//     res.status(500).json({ error: 'Failed to create message' });
//   }
// });

async function getChatHistoryAsOpenAIMessages(chatId) {
  const history = await prisma.message.findMany({
    where: { chatId },
    orderBy: { createdAt: 'asc' }
  });
  return history.map(m => ({
    role: m.role === 'USER' ? 'user' : 'assistant',
    content: m.content
  }));
}


// Clear chat messages
router.delete('/:id/messages', authenticateToken, async (req, res) => {
  try {
    // Verify chat belongs to user
    const chat = await prisma.chat.findFirst({
      where: {
        id: req.params.id,
        userId: req.user.id
      }
    });

    if (!chat) {
      return res.status(404).json({ error: 'Chat not found' });
    }

    // Delete all messages
    await prisma.message.deleteMany({
      where: { chatId: req.params.id }
    });

    // Update chat (and drop the rolling context summary — nothing left to cover)
    await prisma.chat.update({
      where: { id: req.params.id },
      data: {
        title: 'New Chat',
        updatedAt: new Date(),
        contextSummary: null,
        contextSummaryUntil: null,
        contextSummaryMeta: null,
      }
    });

    res.json({ message: 'Chat cleared successfully' });
  } catch (error) {
    console.error('Clear chat error:', error);
    res.status(500).json({ error: 'Failed to clear chat' });
  }
});


router.post('/messages/:messageId/feedback', [
  body('feedback').isIn(['liked', 'disliked']).withMessage('Invalid feedback value'),
  body('reason').optional({ nullable: true }).isString().isLength({ max: 500 }),
  body('reasonCode').optional({ nullable: true }).isIn(REASON_CODES),
  body('notes').optional({ nullable: true }).isString().isLength({ max: 500 }),
], authenticateToken, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { messageId } = req.params;
    const { feedback } = req.body;
    const reasons = resolveFeedbackReasons({
      reason: req.body.reason,
      reasonCode: req.body.reasonCode,
      notes: req.body.notes,
    });
    const reason = reasons.reasonCode || null;

    // Primero verificar que el mensaje pertenezca a un chat del usuario
    const message = await prisma.message.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        chatId: true,
        role: true,
        content: true,
        timestamp: true,
        metadata: true,
        agentMetadata: true,
        chat: {
          select: {
            userId: true
          }
        }
      }
    });

    if (!message || message.chat.userId !== req.user.id) {
      return res.status(404).json({ error: 'Message not found or access denied' });
    }

    // Actualizar el feedback
    const rlhfPatch = {
      feedback,
      at: new Date().toISOString(),
    };
    if (feedback === 'disliked' && reasons.reasonCode) rlhfPatch.reason = reasons.reasonCode;
    else if (feedback === 'liked') rlhfPatch.reason = null;
    if (feedback === 'disliked' && reasons.notes) rlhfPatch.notes = reasons.notes;
    const updatedMessage = await prisma.message.update({
      where: { id: messageId },
      data: {
        feedback,
        metadata: mergeRlhfMetadata(message.metadata, rlhfPatch),
      },
    });

    if (message.role === 'ASSISTANT') {
      setImmediate(async () => {
        try {
          const priorUser = await prisma.message.findFirst({
            where: {
              chatId: message.chatId,
              role: 'USER',
              timestamp: { lt: message.timestamp },
            },
            orderBy: { timestamp: 'desc' },
            select: { content: true, files: true },
          });

          const { preferenceAgent } = require('../services/document-analysis-rlhf');
          await feedbackLedger.record({
            userId: req.user.id,
            runId: message.id,
            chatId: message.chatId,
            agent: preferenceAgent({
              files: priorUser?.files,
              prompt: priorUser?.content,
            }),
            request: priorUser?.content || '',
            response: message.content || updatedMessage.content || '',
            helpful: feedback === 'liked',
            reason: req.body.reason,
            reasonCode: reasons.reasonCode,
            notes: feedback === 'disliked' ? (reasons.notes || reasons.reasonCode || null) : null,
            embedder: texts => rag.embed(texts),
            metadata: parseMessageMetadata(message.metadata),
          });
          try {
            const meta = parseMessageMetadata(message.metadata);
            const agentMeta = parseMessageMetadata(message.agentMetadata);
            require('../services/rlhf/routing-bridge').recordFromThumb({
              feedback,
              metadata: meta,
              agentMetadata: agentMeta,
            });
            // RLCD: a thumb is the ground truth for the turn's typed decisions.
            require('../services/rlcd').recordThumb({ messageId: message.id, feedback, metadata: meta });
          } catch (_rfErr) { /* routing-feedback is fail-open */ }
        } catch (ledgerErr) {
          console.warn('[chats] feedback ledger update failed:', ledgerErr.message || ledgerErr);
        }
      });

      // PR-2: misunderstanding signal — negative_feedback_in_60s
      // Solo si el dislike llega dentro de la ventana corta tras la
      // respuesta del asistente. Fire-and-forget, no bloquea la
      // respuesta del endpoint.
      if (feedback === 'disliked') {
        // A 👎 with a reason («demasiado largo», «inventó datos») teaches the
        // per-user preference store (services/learned-preferences).
        if (reasons.reasonCode) {
          setImmediate(() => {
            try {
              const learned = require('../services/learned-preferences');
              const trait = learned.traitFromReason(reasons.reasonCode);
              // Keyed by message: re-submitting a 👎 never adds weight twice.
              if (trait) learned.recordSignals({ prisma, userId: req.user.id, traits: [trait], source: 'dislike', dedupeKey: message.id }).catch(() => {});
            } catch (_learnErr) { /* learning never affects feedback */ }
          });
        }
        setImmediate(() => {
          try {
            const __misSignals = require('../services/agents/misunderstanding-signals');
            const msSinceResponse = Date.now() - new Date(message.timestamp).getTime();
            __misSignals.recordFromContext({
              userId: req.user.id,
              sessionId: message.chatId,
              turnId: message.id,
              feedback: 'disliked',
              msSinceResponse,
              messageId: message.id,
            });
          } catch (e) {
            // Mirror the sibling feedback-ledger catch above: detached via
            // setImmediate and never awaited, so logging is purely additive.
            console.warn('[chats] misunderstanding-signal record failed:', e?.message || e);
          }
        });
        // Turn failure tracker: a thumbs-down is the user telling us the
        // answer failed them — it lands in Admin → Logs as «usuario_reporto».
        setImmediate(async () => {
          try {
            const priorUser = await prisma.message.findFirst({
              where: { chatId: message.chatId, role: 'USER', timestamp: { lt: message.timestamp } },
              orderBy: { timestamp: 'desc' },
              select: { content: true },
            }).catch(() => null);
            const meta = parseMessageMetadata(message.metadata) || {};
            const model = meta.selectedModel || meta.model || meta.runtimeModel || meta.modelDisplayName || null;
            await require('../services/observability/turn-failures').recordFeedbackFailure({
              userId: req.user.id,
              userEmail: req.user.email || null,
              chatId: message.chatId,
              messageId: message.id,
              reasonCode: reasons.reasonCode || null,
              notes: reasons.notes || null,
              prompt: priorUser?.content || '',
              response: message.content || '',
              model: typeof model === 'string' ? model : null,
            });
          } catch (_) { /* observability never affects feedback */ }
        });
      }
    }

    res.status(200).json({ message: updatedMessage });

  } catch (error) {
    console.error('Add feedback error:', error);
    res.status(500).json({ error: 'Failed to add feedback' });
  }
});

router.get('/preferences/stats', authenticateToken, async (req, res) => {
  try {
    const rows = await loadPreferenceRows(prisma, req.user.id, { limit: 200 });
    return res.json({ ok: true, ...preferenceStats(rows) });
  } catch (error) {
    console.error('Preference stats error:', error);
    res.status(500).json({ error: 'Failed to load preference stats' });
  }
});

router.get('/preferences/export', authenticateToken, async (req, res) => {
  try {
    const format = String(req.query.format || 'kto').toLowerCase();
    if (!['sft', 'kto', 'dpo'].includes(format)) {
      return res.status(400).json({ error: "unknown format — use sft, kto or dpo" });
    }
    const agent = typeof req.query.agent === 'string' ? req.query.agent : null;
    const scrubPii = req.query.scrubPii !== 'false';
    const rows = await loadPreferenceRows(prisma, req.user.id, { limit: 200 });
    const out = exportFromRows({
      rows,
      format,
      agent,
      scrubPii,
      aggressive: req.query.aggressive === 'true',
    });
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="preferences-${format}.jsonl"`);
    res.setHeader('X-Export-Count', String(out.count));
    res.setHeader('X-PII-Scrubbed', String(out.scrubbed));
    res.send(out.ndjson);
  } catch (error) {
    console.error('Preference export error:', error);
    res.status(500).json({ error: 'Failed to export preferences' });
  }
});

// Clear specifi messages
router.delete('/messages/:messageId/deleteMessage', authenticateToken, async (req, res) => {
  try {
    const { messageId } = req.params;

    const userId = req.user.id;
    const message = await prisma.message.findUnique({
      where: {
        id: messageId,
      },
      select: {
        chatId: true,
        timestamp: true,
        chat: {
          select: {
            userId: true,
          },
        },
      },
    });

    if (!message) {
      return res.json({
        message: 'Message already deleted or was never persisted.',
        alreadyDeleted: true,
      });
    }

    if (message.chat.userId !== userId) {
      return res.status(404).json({ error: 'Message not found or access denied.' });
    }

    await prisma.message.delete({
      where: {
        id: messageId,
      },
    });
    // A summary that covered this message would describe a reality that no
    // longer exists — drop it so the next turn rebuilds from the live rows.
    await conversationCompactor.invalidateSummaryIfCovered({ prisma, chatId: message.chatId, timestamp: message.timestamp });

    res.json({ message: 'Message cleared successfully' });


  } catch (error) {
    console.error('Error deleting message:', error);
    res.status(500).json({ error: 'Failed to delete the message due to a server error.' });
  }
});


router.post('/:chatId/share', authenticateToken, async (req, res) => {
  try {
    const { chatId } = req.params;

    // Verificar que el chat pertenezca al usuario
    const chat = await prisma.chat.findFirst({
      where: { id: chatId, userId: req.user.id }
    });
    if (!chat) {
      return res.status(404).json({ error: 'Chat not found' });
    }

    let shareId = chat.shareId;
    // Si aún no existe un shareId, generar uno nuevo único
    if (!shareId) {
      shareId = uuidv4();
      await prisma.chat.update({
        where: { id: chatId },
        data: {
          isShared: true,
          shareId: shareId
        }
      });
    }

    // Return just the shareId, let frontend construct the full URL
    const shareableLink = shareId;
    res.json({ shareableLink });

  } catch (error) {
    console.error('Share chat error:', error);
    res.status(500).json({ error: 'Failed to create share link' });
  }
});

// Share individual message with context
router.post('/:chatId/messages/:messageId/share', authenticateToken, async (req, res) => {
  try {
    const { chatId, messageId } = req.params;
    console.log('messageId', messageId, chatId);

    // Check if chat belongs to user. Load messages in conversation order
    // (timestamp asc) and EXCLUDE soft-deleted ones: the adjacency lookup below
    // pairs messages[index-1]/[index+1], so an unordered include could pair the
    // wrong message, and a tombstoned (deletedAt) message must never resurface
    // through a public share.
    const chat = await prisma.chat.findFirst({
      where: { id: chatId, userId: req.user.id },
      include: {
        messages: {
          where: { deletedAt: null },
          orderBy: { timestamp: 'asc' },
        },
      },
    });
    if (!chat) {
      return res.status(404).json({ error: 'Chat not found' });
    }

    // Find the message and get its context (user message + assistant response)
    const messageIndex = chat.messages.findIndex(msg => msg.id === messageId);
    if (messageIndex === -1) {
      return res.status(404).json({ error: 'Message not found' });
    }

    const targetMessage = chat.messages[messageIndex];
    let userMessage, assistantMessage;

    if (targetMessage.role === 'ASSISTANT') {
      // If sharing an assistant message, find the preceding user message
      assistantMessage = targetMessage;
      userMessage = messageIndex > 0 ? chat.messages[messageIndex - 1] : null;
    } else if (targetMessage.role === 'USER') {
      // If sharing a user message, find the following assistant message
      userMessage = targetMessage;
      assistantMessage = messageIndex < chat.messages.length - 1 ? chat.messages[messageIndex + 1] : null;
    }

    if (!userMessage || !assistantMessage) {
      return res.status(400).json({ error: 'Cannot share incomplete message pair' });
    }

    // Create or get existing share record for this message
    let messageShare = await prisma.messageShare.findFirst({
      where: { messageId: targetMessage.id }
    });

    if (!messageShare) {
      const shareId = uuidv4();
      messageShare = await prisma.messageShare.create({
        data: {
          id: shareId,
          messageId: targetMessage.id,
          chatId: chatId,
          userMessageId: userMessage.id,
          assistantMessageId: assistantMessage.id,
          sharedAt: new Date()
        }
      });
    }

    const shareableLink = messageShare.id;
    res.json({ shareableLink });

  } catch (error) {
    console.error('Share message error:', error);
    res.status(500).json({ error: 'Failed to create message share link' });
  }
});



// --- Editar el mensaje de un usuario (versión mejorada) ---
router.put('/messages/:messageId', authenticateToken, async (req, res) => {
  try {
    const { messageId } = req.params;
    const { content } = req.body;
    if (typeof content !== 'string' || content.trim() === "") {
      return res.status(400).json({ error: "Content cannot be empty." });
    }

    // Iniciar una transacción para que todas las operaciones se apliquen atómicamente
    const result = await prisma.$transaction(async (tx) => {
      // Paso 1: Localizar el mensaje y verificar que pertenezca al usuario
      const messageToEdit = await tx.message.findFirst({
        where: {
          id: messageId,
          role: 'USER',
          chat: { userId: req.user.id }
        }
      });

      if (!messageToEdit) {
        // Si el mensaje no existe, lanzar un error para forzar el rollback de la transacción
        throw Object.assign(new Error("Message not found or you can't edit it."), { code: 'MESSAGE_NOT_FOUND' });
      }

      // Paso 2: Eliminar todos los mensajes posteriores a éste
      await tx.message.deleteMany({
        where: {
          chatId: messageToEdit.chatId,
          timestamp: {
            gt: messageToEdit.timestamp // 'gt' significa 'greater than' (mayor que)
          }
        }
      });

      // Paso 3: Actualizar el mensaje original con el nuevo contenido
      const updatedMessage = await tx.message.update({
        where: { id: messageId },
        data: { content: content.trim() }
      });

      // Paso 3b: invalidar el resumen de contexto si cubría este mensaje
      await conversationCompactor.invalidateSummaryIfCovered({ prisma: tx, chatId: messageToEdit.chatId, timestamp: messageToEdit.timestamp });

      // Paso 4: Actualizar también el timestamp 'updatedAt' del chat
      await tx.chat.update({
        where: { id: messageToEdit.chatId },
        data: { updatedAt: new Date() }
      });

      return updatedMessage;
    });

    // Si la transacción se completa con éxito, devolver el mensaje actualizado
    res.json({ message: result });

  } catch (error) {
    if (error.code === 'MESSAGE_NOT_FOUND') {
      return res.status(404).json({ error: error.message });
    }
    console.error('Edit message error:', error);
    res.status(500).json({ error: 'Failed to edit message' });
  }
});

// In-memory cache for deduplication (consider using Redis in production)
const saveOperationCache = new Map();

// Save shared content to user's account
router.post('/save-shared', authenticateToken, async (req, res) => {
  try {
    const { shareType, shareData, title } = req.body;
    const userId = req.user.id;

    if (!shareType || !shareData) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Create a deduplication key based on user, share type, and content hash
    const contentHash = shareType === 'message'
      ? `${shareData.userMessage?.content || ''}${shareData.assistantMessage?.content || ''}`
      : `${shareData.chat?.messages?.map(m => m.content).join('') || ''}`;

    const deduplicationKey = `${userId}-${shareType}-${contentHash.substring(0, 100)}`;

    // Check if this operation was performed recently (within 10 seconds)
    const now = Date.now();
    const recentOperation = saveOperationCache.get(deduplicationKey);

    if (recentOperation && (now - recentOperation.timestamp) < 10000) {
      console.log('Duplicate save operation detected, returning existing result');
      return res.json(recentOperation.result);
    }

    // Create a new chat for the user
    const chatTitle = title || (shareType === 'message' ? 'Shared Message' : 'Shared Conversation');
    const model = shareData.chatModel || shareData.chat?.model || 'gpt-3.5-turbo';

    const newChat = await prisma.chat.create({
      data: {
        userId: userId,
        title: chatTitle,
        model: model,
        createdAt: new Date(),
        updatedAt: new Date()
      }
    });

    // Add messages to the chat based on share type
    let messages = [];
    if (shareType === 'message') {
      // For shared messages, add both user and assistant message
      if (shareData.userMessage) {
        const userMsg = await prisma.message.create({
          data: {
            chatId: newChat.id,
            role: shareData.userMessage.role,
            content: shareData.userMessage.content,
            files: shareData.userMessage.files,
            metadata: withoutMediaDeliveryState(shareData.userMessage.metadata),
            timestamp: new Date()
          }
        });
        messages.push(userMsg);
      }

      if (shareData.assistantMessage) {
        const assistantMsg = await prisma.message.create({
          data: {
            chatId: newChat.id,
            role: shareData.assistantMessage.role,
            content: shareData.assistantMessage.content,
            files: shareData.assistantMessage.files,
            // A pending transcription stays the sharer's (its result, its Stop).
            metadata: withoutMediaDeliveryState(shareData.assistantMessage.metadata),
            timestamp: new Date()
          }
        });
        messages.push(assistantMsg);
      }
    } else if (shareType === 'complete' && shareData.chat?.messages) {
      // For complete chat sharing, batch all messages into a single
      // createMany roundtrip (previously this was a N+1 per-message
      // create loop). We preserve original ordering by spacing the
      // timestamps a millisecond apart so the subsequent findUnique
      // include returns them in deterministic order.
      const baseTs = Date.now();
      const rows = shareData.chat.messages.map((msgData, idx) => ({
        chatId: newChat.id,
        role: msgData.role,
        content: msgData.content,
        files: msgData.files,
        metadata: withoutMediaDeliveryState(msgData.metadata),
        timestamp: new Date(baseTs + idx),
      }));
      if (rows.length > 0) {
        await prisma.message.createMany({ data: rows });
      }
      messages = rows;
    }

    // Return the new chat with its messages
    const chatWithMessages = await prisma.chat.findUnique({
      where: { id: newChat.id },
      include: {
        messages: {
          orderBy: { timestamp: 'asc' }
        }
      }
    });

    const result = {
      success: true,
      chat: chatWithMessages,
      chatId: newChat.id,
      message: `Shared ${shareType === 'message' ? 'message' : 'conversation'} saved to your account successfully!`
    };

    // Cache the result for deduplication
    saveOperationCache.set(deduplicationKey, {
      timestamp: now,
      result: result
    });

    // Evict stale entries unconditionally (time-based, not size-gated): under
    // steady low traffic the map size can sit at/below 100 forever, so the old
    // `size > 100` gate never fired and distinct-content entries (each holding a
    // full cloned chat) leaked indefinitely. The 60s cutoff is well past the 10s
    // dedup window, so no entry that could still be served is ever removed.
    const cutoffTime = now - 60000; // 1 minute ago
    for (const [key, value] of saveOperationCache.entries()) {
      if (value.timestamp < cutoffTime) {
        saveOperationCache.delete(key);
      }
    }

    res.json(result);

  } catch (error) {
    console.error('Save shared content error:', error);
    res.status(500).json({ error: 'Failed to save shared content' });
  }
});

const { createOfficeDraftHandler } = require('../services/document-editor/office-draft');
router.put('/:id/word-content', authenticateToken, createOfficeDraftHandler({ prisma, kind: 'word' }));
router.put('/:id/excel-content', authenticateToken, createOfficeDraftHandler({
  prisma, kind: 'excel', dbNull: require('@prisma/client').Prisma.DbNull,
}));

// ─── POST /api/chats/:id/share-to-org ───────────────────────────────
// Share a chat into an organization workspace. Caller must own the
// chat AND be at least MEMBER of the target organization. Lazy-load
// orgs-service so the test harness can stub it.
router.post('/:id/share-to-org', authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const chatId = req.params.id;
  const orgId = typeof req.body?.organizationId === 'string' ? req.body.organizationId : '';
  if (!orgId) return res.status(400).json({ error: 'organizationId is required' });

  let orgsService;
  let writeAuditLog;
  try {
    // eslint-disable-next-line global-require
    orgsService = require('../services/orgs-service');
    // eslint-disable-next-line global-require
    ({ writeAuditLog } = require('../utils/audit-log'));
  } catch (e) {
    console.error('[chats] share-to-org module load failed:', e.message);
    return res.status(500).json({ error: 'service unavailable' });
  }

  try {
    const membership = await orgsService.assertMembership(prisma, orgId, userId, 'MEMBER');
    if (!orgsService.canShareToOrg(membership.role)) {
      return res.status(403).json({ error: 'insufficient role to share' });
    }

    const chat = await prisma.chat.findFirst({
      where: { id: chatId, userId, deletedAt: null },
      select: { id: true, organizationId: true },
    });
    if (!chat) return res.status(404).json({ error: 'chat not found' });

    const updated = await prisma.chat.update({
      where: { id: chatId },
      data: { organizationId: orgId, sharedAt: new Date() },
      select: { id: true, organizationId: true, sharedAt: true },
    });

    void writeAuditLog(prisma, {
      action: 'chat_share_to_org',
      userId,
      resource: 'chat',
      resourceId: chatId,
      before: { organizationId: chat.organizationId },
      after: { organizationId: orgId },
      metadata: { orgId },
      req,
    });

    res.json({
      id: updated.id,
      organizationId: updated.organizationId,
      sharedAt: updated.sharedAt instanceof Date ? updated.sharedAt.toISOString() : updated.sharedAt,
    });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    console.error('[chats] share-to-org failed:', err.message);
    res.status(500).json({ error: 'failed to share chat' });
  }
});

module.exports = router;
