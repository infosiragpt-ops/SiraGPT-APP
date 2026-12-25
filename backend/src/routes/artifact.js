/**
 * /api/artifact: mini apps that run inside the chat.
 *
 * POST /generate  { prompt, chatId, model, background: true } → 202 with the
 * task that writes it (services/agents/piece-task.js). Its answer carries one
 * file of type 'artifact' with the component that the page runs in a sandboxed
 * iframe (components/artifact/interactive-artifact-display.tsx).
 */

const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const { launchPiece, pieceRequestRules } = require('../services/agents/piece-task');

const router = express.Router();
router.use(authenticateToken);

router.post('/generate', pieceRequestRules, launchPiece('artifact'));

module.exports = router;
