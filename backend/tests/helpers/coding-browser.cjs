'use strict';

// Browser -> real HTTP handlers -> temporary local workspace. The identity,
// model, database and provider remain isolated fixtures throughout.
const { createServer } = require('node:http');
const fs = require('node:fs');
const { codingHttpApp, initial, update, editSteps } = require('./coding-http-app');
const report = value => { if (process.connected) process.send(value); };

async function main() {
  const h = await codingHttpApp(report, 'workspace-chat');
  if (process.argv.includes('--edit')) h.script.steps = editSteps;
  h.control.reply = async ({ send }) => {
    const reply = 'El archivo exporta el número 1. El fragmento no muestra más operaciones.';
    send(reply);
    return reply;
  };
  h.app.use('/api/codex', require('../../src/routes/codex'));
  const snapshot = () => {
    const file = fs.readFileSync(h.file, 'utf8');
    return {
      version: file === initial ? 'initial' : file === update ? 'updated' : file === 'module.exports = 88;\n' ? 'other' : 'unexpected',
      writes: h.effects.filter(x => x.action === 'save').length,
      tests: h.effects.filter(x => x.action === 'test').length,
      calls: h.calls.length, rows: h.db.rows.map(row => row.role), counts: h.counts,
      generations: h.generations.length, sources: h.db.rows.map(row => row.metadata?.source),
      reviewed: h.generations.length === 1 && h.generations[0].tools === 'none' &&
        JSON.parse(h.generations[0].context)[0].at(-1)?.content === h.db.rows[0]?.content,
      unexpected: [...h.failures, ...h.unexpected], leaked: /module\.exports|exports two|--test/.test(JSON.stringify([h.db.rows, h.trace])),
    };
  };
  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.writeHead(403).end();
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'X-Stream-Cursor, X-Stream-Id');
    }
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    const url = req.url.split('?')[0];
    const allowed = req.method === 'POST' && ['/api/ai/generate', '/api/agent/permission', '/api/ai/stop-stream'].includes(url) ||
      req.method === 'GET' && (['/api/chats/workspace-chat', '/api/codex/projects', '/api/codex/access',
        '/api/codex/projects/by-chat/workspace-chat', '/api/codex/projects/code-project',
        '/api/codex/projects/code-project/files', '/api/codex/projects/code-project/file'].includes(url)
        || /^\/api\/agent\/permission\/[a-f\d-]+\/project-review$/.test(url));
    if (!allowed || req.headers['x-sira-fixture'] !== 'loopback') return res.writeHead(404).end();
    req.headers.authorization = h.auth.authHeader;
    delete req.headers.cookie;
    report({ request: url, method: req.method });
    res.once('finish', () => report({ finished: url, status: res.statusCode, ...snapshot() }));
    h.app(req, res);
  });
  server.listen(0, '127.0.0.1', () => report({ port: server.address().port }));
  process.on('message', message => {
    if (message === 'conflict') fs.writeFileSync(h.file, 'module.exports = 88;\n');
    if (message === 'inspect' || message === 'conflict') report({ snapshot: message, ...snapshot() });
  });
  process.once('disconnect', async () => {
    server.closeAllConnections();
    server.close();
    await h.close();
    process.exit(0);
  });
}
main().catch(error => { console.error(error.message); process.exit(1); });
