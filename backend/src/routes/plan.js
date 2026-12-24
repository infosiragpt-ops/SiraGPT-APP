/**
 * /api/plan: architectural floor plans.
 *
 * POST /generate  { prompt, chatId, model, background: true } → 202 with the
 * task that draws it (services/agents/piece-task.js). Its answer carries one
 * file of type 'plan': the SVG that the page shows, the DXF to download and
 * the plan itself.
 *
 * POST /generate  { brief, model } → { plan, dxf }, for the page /plan, which
 * has no chat and waits for its drawing.
 */

const express = require('express');
const prisma = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { launchPiece, pieceRequestRules } = require('../services/agents/piece-task');
const { resolvePickedModelLabel } = require('../services/ai/picked-model-label');
const { publicGenerationError } = require('../services/ai/structured-generation');
const { generatePlan } = require('../services/plan-generator');
const { tryConsumePlanQuota } = require('../services/plan-quota');
const { bindRequestAbort } = require('../utils/abort-signal');

const router = express.Router();
router.use(authenticateToken);

router.post('/generate', async (req, res, next) => {
  const { brief, model } = req.body || {};
  if (typeof brief !== 'string' || !brief.trim()) return next();
  const { signal } = bindRequestAbort(req, res);
  try {
    const quota = await tryConsumePlanQuota({ userId: req.user.id, prisma, user: req.user });
    if (!quota.ok) return res.status(quota.status).json(quota.body);
    const { file: { plan, dxf } } = await generatePlan({ prompt: brief.trim(), model, signal });
    return res.json({ plan, dxf });
  } catch (error) {
    if (signal.aborted) return undefined;
    return res.status(502).json(publicGenerationError(error, signal, await resolvePickedModelLabel({ model, prisma })));
  }
});

router.post('/generate', pieceRequestRules, launchPiece('plan'));

module.exports = router;
