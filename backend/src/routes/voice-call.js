'use strict';

/**
 * POST /api/voice/call/speech — one sentence of a voice call as MP3.
 * The text is never logged or stored. 503 `voice_unavailable` tells the
 * browser to say it with its own voice.
 */

const express = require('express');
const { body, validationResult } = require('express-validator');
const { authenticateToken } = require('../middleware/auth');
const { slidingWindowRateLimitMiddleware } = require('../utils/sliding-window-rate-limiter');
const { SPEECH_MAX_CHARS, createCallSpeaker } = require('../services/voice-call');

function createVoiceCallRouter({ speak = createCallSpeaker(), authenticate = authenticateToken, perMinute = 90 } = {}) {
  const router = express.Router();
  router.post(
    '/speech',
    authenticate,
    slidingWindowRateLimitMiddleware({ windowMs: 60_000, max: perMinute, identifier: (req) => `voice-call:${req.user.id}` }),
    [
      body('text').isString().trim().isLength({ min: 1, max: SPEECH_MAX_CHARS }),
      body('language').optional().isString().isLength({ max: 16 }),
    ],
    async (req, res) => {
      if (!validationResult(req).isEmpty()) return res.status(400).json({ error: 'E_PARAMS' });
      // An interrupted answer is not worth finishing.
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableFinished) controller.abort(); });
      try {
        const { buffer, mime } = await speak({ text: req.body.text, language: req.body.language, signal: controller.signal });
        if (controller.signal.aborted) return undefined;
        res.set({ 'Content-Type': mime, 'Cache-Control': 'no-store' });
        return res.send(buffer);
      } catch (error) {
        if (controller.signal.aborted) return undefined;
        console.warn('[voice-call] speech unavailable:', String(error?.message || error).slice(0, 160));
        return res.status(503).json({ error: 'voice_unavailable', code: 'voice_unavailable' });
      }
    },
  );
  return router;
}

module.exports = createVoiceCallRouter();
module.exports.createVoiceCallRouter = createVoiceCallRouter;
