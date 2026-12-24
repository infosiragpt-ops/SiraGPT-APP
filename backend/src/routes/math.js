/**
 * /api/math: calculations, solved step by step and checked with Python.
 *
 * POST /solve  { prompt, chatId, model, background: true } → 202 with the task
 * that solves it (services/agents/piece-task.js). Its answer is markdown with
 * LaTeX.
 */

const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const { launchPiece, pieceRequestRules } = require('../services/agents/piece-task');

const router = express.Router();
router.use(authenticateToken);

router.post('/solve', pieceRequestRules, launchPiece('math'));

module.exports = router;
