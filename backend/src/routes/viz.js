/**
 * /api/viz: charts and diagrams.
 *
 * POST /generate  { prompt, chatId, model, background: true } → 202 with the
 * task that makes it (services/agents/piece-task.js). Its answer carries one
 * file of type 'viz' whose `format` says how the page draws it
 * (components/viz/viz-artifact-display.tsx).
 */

const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const { launchPiece, pieceRequestRules } = require('../services/agents/piece-task');

const router = express.Router();
router.use(authenticateToken);

router.post('/generate', pieceRequestRules, launchPiece('viz'));

module.exports = router;
