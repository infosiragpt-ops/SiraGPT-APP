'use strict';

/**
 * /api/agent-runs — observability read surface over the agent_steps trace.
 *
 * GET /:traceId returns every persisted step of one agent run (all rows
 * sharing the trace_id agent-steps-store stamps at persist time), newest
 * runs being discoverable via messages.agent_metadata.traceId. Ownership
 * is enforced by walking step → message → chat.userId; a trace that
 * exists but belongs to someone else answers 404 (not 403) so ids can't
 * be probed.
 */

const express = require('express');
const { authenticateToken } = require('../middleware/auth');

const prisma = (() => {
  try { return require('../config/database'); } catch { return null; }
})();

const router = express.Router();

const { TRACE_ID_RE, MAX_TRACE_STEPS, safeStep } = require('../services/agent-harness/trace-values');

const { actionSummary } = require('../services/agent-harness/activity-summary');
const validKey = key => typeof key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(key);

router.get('/:traceId', authenticateToken, (req, res) => readTrace(req, res, false));
router.get('/:traceId/activity', authenticateToken, (req, res) => readTrace(req, res, true));

async function readTrace(req, res, activity) {
  res.set?.('Cache-Control', 'private, no-store');
  const traceId = String(req.params.traceId || '').trim();
  if (!TRACE_ID_RE.test(traceId)) {
    return res.status(400).json({ error: 'invalid traceId' });
  }
  const owner = String(req.user?.id ?? '').trim();
  if (!owner) return res.status(401).json({ error: 'authentication required' });
  if (activity && (!validKey(req.query?.messageId) || !validKey(req.query?.chatId))) {
    return res.status(400).json({ error: 'invalid trace scope' });
  }
  if (!prisma?.agentStep?.findMany) {
    return res.status(503).json({ error: 'agent trace store unavailable' });
  }
  try {
    const message = { select: {
      id: true, chatId: true, deletedAt: true, role: true,
      chat: { select: { userId: true, deletedAt: true } },
    } };
    const steps = await prisma.agentStep.findMany({
      where: { traceId, message: {
        role: 'ASSISTANT', deletedAt: null, chat: { userId: owner, deletedAt: null },
      } },
      take: MAX_TRACE_STEPS + 1,
      orderBy: { stepIndex: 'asc' },
      // The activity route must not even load tool inputs, results or planning text.
      ...(activity ? { select: {
        message, stepIndex: true, type: true, toolName: true, status: true, durationMs: true, isError: true,
      } } : { include: { message } }),
    });
    if (!steps.length) return res.status(404).json({ error: 'trace not found' });
    const first = steps[0];
    // A trace id is a correlation key, not an authorization boundary. A
    // legacy collision must never join two messages or two conversations.
    if (!first.message?.id || !first.message.chatId ||
      (activity && (req.query.chatId !== first.message.chatId || req.query.messageId !== first.message.id)) ||
      steps.some(step =>
      step.message?.id !== first.message.id || step.message?.chatId !== first.message.chatId ||
      step.message?.role !== 'ASSISTANT' || step.message.deletedAt !== null ||
      step.message.chat?.deletedAt !== null || String(step.message.chat.userId ?? '') !== owner)) {
      return res.status(404).json({ error: 'trace not found' });
    }
    if (steps.length > MAX_TRACE_STEPS) return res.status(413).json({ error: 'trace too large' });
    if (activity) {
      const actions = actionSummary(steps);
      if (!actions) return res.status(409).json({ error: 'incomplete trace' });
      return res.json({
        traceId, messageId: first.message.id, chatId: first.message.chatId, stepCount: steps.length, actions,
      });
    }
    return res.json({
      traceId,
      messageId: first.message?.id || null,
      chatId: first.message?.chatId || null,
      stepCount: steps.length,
      toolCalls: steps.filter((s) => s.type === 'tool_call').length,
      errors: steps.filter((s) => s.isError).length,
      durationMs: steps.reduce((sum, s) => sum + (s.durationMs || 0), 0),
      steps: steps.map(s => ({ ...safeStep(s), createdAt: s.createdAt })),
    });
  } catch {
    console.error('[agent-runs] trace lookup failed');
    return res.status(500).json({ error: 'trace lookup failed' });
  }
}

module.exports = router;
