

const express = require('express');
const { randomUUID } = require('node:crypto');
const prisma = require('../config/database');
const { readSharedTranscript } = require('../services/shared-transcript');
const router = express.Router();

function share(type) {
  return async (req, res) => {
    // A fresh visit is a new copy intent. Intermediaries must never replay
    // a transcript after revocation, edit or soft deletion.
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const data = await readSharedTranscript(prisma, type, req.params.shareId);
      if (!data) {
        return res.status(404).json({ error: type === 'message' ? 'Shared message not found.' : 'Shared chat not found.' });
      }
      return res.json({ ...data, copyIntentId: randomUUID() });
    } catch {
      return res.status(500).json({ error: 'Error fetching shared content.' });
    }
  };
}

router.get('/share/:shareId', share('complete'));
router.get('/share/message/:shareId', share('message'));

module.exports = router;
