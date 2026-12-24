'use strict';

// Loopback browser fixture. Real search, task and optional document routes,
// isolated identity, transactional store double, no cloud storage.
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const report = event => { if (process.connected) process.send(event); };
const isExport = process.argv.includes('--documents');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-search-ui-'));
process.env.AGENT_TASK_STORE_DIR = path.join(dir, 'tasks');
const fixture = isExport
  ? require('./research-render.cjs').renderApp(dir, report)
  : require('./academic-http-app.cjs').researchApp(report);
const { app, control } = fixture;
const unblock = Promise.withResolvers();
if (isExport) {
  if (process.argv.includes('--document-set')) {
    control.decline = false;
    control.produce = async ({ chatId, userId }) => {
      const { Document, Paragraph, Packer } = require('docx');
      const { Workbook } = require('exceljs');
      const book = new Workbook();
      book.addWorksheet('Gastos').addRow(['Material de oficina', 418]);
      const word = new Document({ sections: [{ children: [new Paragraph('Gasto verificado 418')] }] });
      const files = [];
      for (const [format, data] of [['docx', await Packer.toBuffer(word)], ['xlsx', await book.xlsx.writeBuffer()]]) {
        const artifactId = (files.length + 100).toString(16).padStart(16, '0');
        const filename = (format === 'docx' ? 'Informe' : 'Detalle') + '.' + format;
        fixture.saved.set(artifactId, { ownerUserId: userId, chatId, base64: Buffer.from(data).toString('base64') });
        files.push({ type: 'doc', filename, artifactId, format, url: '/api/agent/artifact/' + artifactId + '?name=' + filename });
      }
      const partial = process.argv.includes('--partial-set');
      return { files, partial, file: files[0], format: files[0].format,
        content: partial ? 'Entrega parcial. Guardé 2 de 3 archivos.' : 'Informe y detalle disponibles para descargar.' };
    };
  }
  const real = control.render;
  control.render = async function* (params) {
    params.signal.addEventListener('abort', () => {
      report({ renderAborted: params.chatId });
      unblock.resolve();
    }, { once: true });
    for await (const frame of real(params)) {
      yield frame;
      if (frame.type === 'stage' && frame.label === 'Verificando el esquema y las citas') {
        report({ verifying: params.chatId });
        if (process.argv.includes('--hold-doc')) await unblock.promise;
      }
    }
  };
  app.get('/api/agent/artifact/:id', (req, res) => {
    const record = fixture.saved.get(req.params.id);
    if (record?.ownerUserId !== 'owner' || record.chatId !== 'followup-queue-chat') return res.sendStatus(404);
    res.type('application/octet-stream').send(Buffer.from(record.base64, 'base64'));
  });
}
// What a page reads to follow a task or to find it again, its Stop, and a question edited or asked again.
app.use('/api/agent', require('../../src/routes/agent-task'));
app.use('/api/chats', require('../../src/routes/chats'));
const releases = new Map();
const commit = Promise.withResolvers();
control.beforeSummary = ({ query, signal }) => new Promise(resolve => {
  releases.set(query, failed => { control.failProvider = failed; resolve(); });
  signal.addEventListener('abort', resolve, { once: true });
});
control.failReply = process.argv.includes('--rollback');
if (process.argv.includes('--hold-commit')) {
  control.beforeReply = async () => {
    report({ saving: true });
    await commit.promise;
  };
}

// What POST /api/ai/stop-stream does for a document.
async function stopDocument() {
  const { metadata, chatId } = fixture.rows.find(row => row.metadata?.documentEdit?.state === 'active');
  const who = { userId: 'owner', chatId, streamId: metadata.streamId };
  await require('../../src/services/document-editor/document-turn').updateDocumentTurn(fixture.db, who, { stop: true });
  require('../../src/services/document-creation-turn').abortCreation(who);
}

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'content-type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, PUT, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const doc = isExport && req.method === 'POST' && req.url === '/api/doc/generate';
  const read = isExport && req.method === 'GET' && /^\/api\/(?:doc\/receipt\?|agent\/artifact\/[a-f0-9]{16}(?:\?|$))/.test(req.url);
  const search = req.url === '/api/search/agentic' && req.method === 'POST';
  const task = /^\/api\/(?:agent\/task\/[\w-]+\/(?:events|cancel)|chats\/(?:[\w-]+\/pending-stream|messages\/[\w-]+))(?:\?|$)/.test(req.url);
  if ((!doc && !read && !search && !task) || req.headers['x-sira-fixture'] !== 'loopback') {
    return res.writeHead(404).end();
  }
  delete req.headers.cookie;
  delete req.headers.authorization;
  if (doc) {
    control.failAssistant = process.argv.includes('--rollback-doc');
    const write = res.write.bind(res);
    res.write = (raw, ...args) => {
      const s = String(raw);
      if (s.startsWith('data: ')) {
        const frame = JSON.parse(s.slice(6));
        if (['final', 'error'].includes(frame.type)) {
          report({ terminalDoc: frame.type, fileCount: fixture.saved.size, renders: fixture.pipeline.length,
            metered: fixture.quota.length, models: fixture.executions.length, meta: fixture.meta,
            passed: frame.file?.metrics?.passed, persistenceError: frame.persistenceError?.code });
          if (frame.type === 'final' && process.argv.includes('--drop-doc')) {
            // Cut the stream AFTER the real commit and before its final frame.
            report({ cutAfterCommit: true });
            res.destroy();
            return false;
          }
        }
      }
      return write(raw, ...args);
    };
  }
  app(req, res);
});
server.listen(0, '127.0.0.1', () => report({ port: server.address().port }));
process.on('message', msg => {
  if (msg === 'stop-doc') void stopDocument();
  else if (msg === 'release-doc') unblock.resolve();
  else if (msg === 'persist') commit.resolve();
  else releases.get(msg.fail || msg)?.(Boolean(msg.fail));
});
process.once('disconnect', () => {
  for (const release of releases.values()) release();
  commit.resolve();
  server.closeAllConnections();
  unblock.resolve();
  server.close(() => fs.rmSync(dir, { recursive: true, force: true }));
});
