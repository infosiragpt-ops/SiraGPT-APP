'use strict';

// Local tests only. The caller owns the temporary volume, database and any
// HTTP listener. Identity and the transcription worker are synthetic.
// Mount the returned Express app at / so an outer middleware can drop an ACK.
const path = require('node:path');
const { load } = require('./private-store.cjs');

function createUploadApp({ db, owner, sessionId, dir, chunked = false }) {
  if (process.env.NODE_ENV !== 'test' || !db || !owner || !sessionId || !path.isAbsolute(dir)) {
    throw new Error('Expected an isolated upload fixture');
  }
  const app = load('express')();
  const enqueued = [];
  const originals = new Map();
  const replace = (name, value) => {
    const filename = load.resolve(name);
    originals.set(filename, require.cache[filename]);
    if (value === undefined) delete require.cache[filename];
    else require.cache[filename] = { id: filename, filename, loaded: true, exports: value };
  };
  const previous = process.env.UPLOAD_DIR;
  try {
    // Multer captures the target root when the module is loaded. Each router
    // must capture its own client and root, even in one Playwright worker.
    process.env.UPLOAD_DIR = dir;
    replace('./src/config/database', db);
    replace('./src/middleware/auth', {
      authenticateToken(req, _res, next) {
        req.user = { id: owner };
        req.userSession = { id: sessionId, userId: owner };
        next();
      },
    });
    replace('./src/middleware/upload');
    const media = './src/services/media-transcription-queue';
    replace(media, {
      ...load(media),
      async enqueueMediaTranscription({ fileId, userId }) {
        enqueued.push({ fileId, userId });
        return { stage: 'uploaded' };
      },
    });
    replace('./src/routes/files');
    if (chunked) app.use('/api/files/upload/chunked', load('express').json({ limit: '16kb' }));
    app.use('/api/files', (req, res, next) => {
      if (chunked && req.path.startsWith('/upload/chunked/')) return next();
      if ((req.method === 'POST' && req.path === '/upload') ||
          (req.method === 'GET' && ['/upload/receipt', '/processing-status'].includes(req.path))) return next();
      return res.sendStatus(404);
    }, load('./src/routes/files'));
  } finally {
    if (previous === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = previous;
    for (const [file, entry] of originals) {
      if (entry) require.cache[file] = entry;
      else delete require.cache[file];
    }
  }
  return { app, enqueued };
}

module.exports = { createUploadApp };
