'use strict';

// Independent web process. No credentials, shared auth or real customers.
// Only document production, the HTTP route, idempotency stores and the
// queue are under test. The transcript uses PostgreSQL when provided by
// the QA parent, and a local double for the standalone Redis group.
const { load } = require('./private-store.cjs');
const [mode, socket] = process.argv.slice(2);
if (mode !== 'http' || typeof process.send !== 'function' || process.env.NODE_ENV !== 'test' ||
    process.env.REDIS_URL !== socket || !/^\/tmp\/sira-redis-[a-zA-Z0-9]{6}\/redis\.sock$/.test(socket)) {
  throw Error('Expected the private QA parent.');
}
process.env.AGENT_RUNNER_ASYNC = '1';
process.env.AGENT_RUNNER_QUEUE_NAME = 'officehttp';
process.env.SIRAGPT_AGENT_ORCHESTRATOR = '0';
const runtime = load('./src/services/doc-agent/llm-runtime');
runtime.resolveDocAgentCandidates = () => [{ provider: 'test', model: 'scripted' }];
runtime.createFailoverClient = () => { throw Error('must not invoke a model in the HTTP server'); };
const runner = load('./src/services/agent-runner');
const { documentApp } = load('./tests/helpers/document-chat-http.cjs');
const { app, control, rows, executions, pipeline, quota, db } = documentApp(undefined, { useEditor: Boolean(process.env.SIRA_QA_PG_SOCKET) });
const prisma = process.env.SIRA_QA_PG_SOCKET
  ? require('./private-store.cjs').documentClient(process.env.SIRA_QA_PG_SOCKET) : null;
if (prisma) {
  Object.assign(db, { file: prisma.file, chat: prisma.chat, message: prisma.message, $transaction: prisma.$transaction.bind(prisma) });
  app.use('/api/agent', load('./src/routes/agent-task'));
}
control.runDocument = args => runner.runAgentRunnerForDocRoute(args);
const server = require('node:http').createServer((req, res) => {
  const pathname = req.url.split('?')[0];
  const origin = req.headers.origin;
  if (origin && origin === 'http://127.0.0.1:' + process.env.SIRA_QA_PORT) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
  }
  const allowed = (req.method === 'POST' && pathname === '/api/doc/generate') ||
    (req.method === 'GET' && /^\/api\/(?:doc\/receipt|agent\/artifact\/[a-f0-9]{16})$/.test(pathname));
  if (!allowed || req.headers['x-sira-fixture'] !== 'loopback') return res.writeHead(404).end();
  return app(req, res);
});
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
process.on('message', request => {
  if (request === 'counts') process.send({
    counts: [executions.length, pipeline.length, rows.length, quota.length],
    healthy: !load('./src/services/agents/redis-resilience').isRedisRecentlyUnhealthy(),
  });
});
process.on('disconnect', () => {
  server.closeAllConnections();
  server.close(async () => { await prisma?.$disconnect(); process.exit(0); });
});
