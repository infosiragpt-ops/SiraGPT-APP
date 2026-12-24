'use strict';

// Mount the actual routes with a private Prisma client and a fixed test
// identity. Restore all temporary module bindings after creating each app.
const { load } = require('./private-store.cjs');
const express = load('express');
const request = load('supertest');

function router(db, userId) {
  const app = express();
  app.use(express.json());
  const saved = new Map();
  const replace = (name, value) => {
    const filename = load.resolve(name);
    saved.set(filename, require.cache[filename]);
    if (!value) delete require.cache[filename];
    else require.cache[filename] = { id: filename, filename, loaded: true, exports: value };
  };
  try {
    replace('./src/config/database', db);
    replace('./src/middleware/auth', { authenticateToken(req, res, next) { req.user = { id: userId }; next(); } });
    replace('./src/routes/public');
    replace('./src/routes/chats');
    app.use('/public', load('./src/routes/public'));
    app.use('/chats', load('./src/routes/chats'));
  } finally {
    for (const [file, original] of saved) {
      if (original) require.cache[file] = original;
      else delete require.cache[file];
    }
  }
  return {
    list: page => request(app).get('/chats').query({ page, limit: 20 }),
    work: ids => request(app).get('/chats/work/summary').query({ ids: ids.join(',') }),
    grant: type => request(app).post('/chats/chat-1/' + (type === 'message' ? 'messages/r/share' : 'share')),
    read: type => request(app).get('/public/share/' + (type === 'message' ? 'message/pair' : 'full')),
    save: data => request(app).post('/chats/save-shared').send({ shareType: data.type, shareData: data }),
  };
}

module.exports = { router };
