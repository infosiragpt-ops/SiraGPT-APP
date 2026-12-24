'use strict';

// Forked for document-attachment-copy.spec.ts. Exercise multipart parsing,
// the render route (LibreOffice when explicitly requested), original
// bytes and local disk. Session, database and indexing are test doubles.
if (process.env.NODE_ENV !== 'test' || !process.send) throw new Error('Isolated copy test only');
const http = require('node:http');
const { wordHttpApp } = require('./word-http-app');

async function main() {
  const useOffice = process.env.SIRA_TEST_LIBREOFFICE === '1';
  const legacy = useOffice && process.env.SIRA_TEST_LEGACY === '1';
  const h = await wordHttpApp();
  const fixtures = {};
  if (legacy) {
    const { makeLegacyFixtures, mockWorkerTransport } = require('./synthetic-legacy-office');
    const data = await makeLegacyFixtures();
    require('../../src/services/doc-agent/sandbox').createSandbox = mockWorkerTransport(data);
    for (const [ext, bytes] of Object.entries(data)) fixtures[ext] = bytes.toString('base64');
  }
  if (!useOffice) require('../../src/services/documentRenderer').isConvertible = () => false;
  require('../../src/services/document-intelligence').analyzeFile = async () => null;
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.writeHead(403).end();
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    const allowed = req.method === 'POST' && req.url === '/api/files/upload' ||
      legacy && req.method === 'POST' && /^\/api\/files\/[\w-]+\/editable-copy$/.test(req.url) ||
      req.method === 'GET' && /^\/api\/files\/[\w-]+\/(?:original|processing-status|render\?target=pdf)$/.test(req.url);
    if (!allowed || req.headers['x-copy-test'] !== 'loopback') return res.writeHead(404).end();
    req.headers.authorization = h.auth.authHeader;
    delete req.headers.cookie;
    const url = req.url;
    res.once('finish', () => process.send?.({ method: req.method, url, status: res.statusCode, engine: res.getHeader('X-Render-Engine') }));
    h.app(req, res);
  });
  server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port, fixtures }));
  process.once('disconnect', async () => {
    server.closeAllConnections();
    server.close();
    await h.close();
    process.exit(0);
  });
}
main().catch(error => {
  // Report the failed setup stage without disclosing paths or fixture content.
  const command = String(error?.cmd || '');
  const format = /--convert-to (doc|xls|ppt):/.exec(command)?.[1];
  console.error('Local attachment fixture could not start', {
    step: format || 'initialization', timedOut: !!error?.killed,
    code: typeof error?.code === 'number' ? error.code : error?.name,
  });
  process.exit(1);
});
