'use strict';

// Isolated Express fixture. Keep the actual files router and inject only
// the database client and a local identity gate. No tokens or providers.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

function fileTextApp(t, db, { globalLimit = false } = {}) {
  const express = require('express');
  const request = require('supertest');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'file-text-http-'));
  const uploadDir = process.env.UPLOAD_DIR;
  process.env.UPLOAD_DIR = root;
  const reset = [];
  const replace = (mod, exports) => {
    const file = require.resolve('../../src/' + mod);
    const prior = require.cache[file];
    reset.push(() => { if (prior) require.cache[file] = prior; else delete require.cache[file]; });
    if (exports) require.cache[file] = { id: file, filename: file, loaded: true, exports };
    else delete require.cache[file];
  };
  t.after(() => {
    for (const undo of reset.reverse()) undo();
    if (uploadDir === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = uploadDir;
    fs.rmSync(root, { recursive: true, force: true });
  });
  replace('middleware/auth', {
    authenticateToken(req, res, next) {
      const id = req.get('x-fixture-actor');
      if (!id) return res.sendStatus(401);
      req.user = { id };
      next();
    },
  });
  replace('config/database', db);
  replace('routes/files');
  const app = express();
  if (globalLimit) {
    const validatePayloadSize = require('../../src/middleware/validate-payload-size');
    app.use(validatePayloadSize({ jsonBytes: 1024 * 1024, multipartBytes: 250 * 1024 * 1024 }));
  }
  app.use(express.json({ limit: '15mb' }));
  app.use('/api/files', require('../../src/routes/files'));
  async function call(method, url, actor, body, query) {
    // Bind the transient supertest socket explicitly to IPv4 loopback.
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const req = request(server)[method](url);
      if (actor) req.set('x-fixture-actor', actor);
      if (query) req.query(query);
      if (body !== undefined) req.send(body);
      return await req.timeout({ deadline: 15000 });
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
  return {
    call,
    edit: (data, actor = 'owner', fileId = 'notes') =>
      call('post', '/api/files/' + fileId + '/edit', actor, data),
    list: (requestId, actor = 'owner', fileId = 'notes') =>
      call('get', '/api/files/' + fileId + '/text-versions', actor, undefined,
        requestId === undefined ? undefined : { requestId }),
    read: (id, actor = 'owner', fileId = 'notes') =>
      call('get', '/api/files/' + fileId + '/versions/' + id + '/content', actor),
  };
}

module.exports = { fileTextApp };
