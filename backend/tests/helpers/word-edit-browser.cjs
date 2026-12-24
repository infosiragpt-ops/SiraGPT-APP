'use strict';

// Loopback only. The upload parser, Word engine, history routes, SSE and
// storage/download handlers run unchanged. Users, DB and usage are fixtures.
if (!process.send || process.env.NODE_ENV !== 'test') throw new Error('Isolated browser test only');
const { createServer } = require('node:http');
const { wordHttpApp } = require('./word-http-app');
const { word, p, run } = require('./synthetic-word');
const report = message => { if (process.connected) process.send(message); };

async function salesWorkbook() {
  const { Workbook } = require('exceljs');
  const book = new Workbook();
  const sheet = book.addWorksheet('Ventas Perú');
  sheet.addRow(['Unidades', 4, 'Importe', 'Total', null, 7]);
  for (let row = 2; row <= 20; row++) {
    sheet.addRow([row, 21 - row, null, { formula: 'C' + row + '+2', result: 999 }]);
    sheet.getCell('C' + row).numFmt = '#,##0.00';
    sheet.getCell('C' + row).font = { bold: true };
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** The real /api/doc handlers. Only the agent that writes the workbook is local. */
function mountNewDocuments(app, finish) {
  const { saveArtifact } = require('../../src/services/agents/task-tools');
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  require('../../src/services/agent-runner').runAgentRunnerForDocRoute = async ({ chatId, userId, onStage, signal }) => {
    app.counts.engine++;
    onStage({ label: 'Escribiendo las hojas de gastos', tool: 'execute_python', callId: 'sheet-1', status: 'running' });
    report({ creating: true, chatId });
    signal.addEventListener('abort', () => report({ aborted: true }), { once: true });
    await finish;
    if (signal.aborted) throw signal.reason;
    const saved = saveArtifact({ filename: 'Gastos.xlsx', mime, ownerUserId: userId, chatId,
      base64: (await salesWorkbook()).toString('base64') });
    const file = { type: 'doc', format: 'xlsx', title: 'Gastos.xlsx', filename: 'Gastos.xlsx', artifactId: saved.id,
      url: saved.downloadUrl, dataUrl: null, mime, size: saved.sizeBytes };
    return { content: 'Tu Excel de gastos está listo.', format: 'xlsx', file, artifacts: [saved] };
  };
  app.app.use('/api/doc', require('../../src/routes/doc'));
}

async function citiesPresentation() {
  const PptxGenJS = require('pptxgenjs');
  const deck = new PptxGenJS();
  deck.author = 'QA';
  deck.company = 'QA';
  for (let page = 1; page <= 3; page++) {
    const slide = deck.addSlide();
    slide.addText([
      { text: 'Antes: Lima · ' },
      { text: 'Li', options: { bold: true, color: '005599' } },
      { text: 'ma', options: { italic: true, color: 'A34322' } },
      { text: ' · Lima. Después.' },
    ], { x: 1, y: 1, w: 8, h: 1, fontSize: 20 });
    slide.addNotes('Nota ' + page + ': Lima / Lima.');
  }
  return Buffer.from(await deck.write({ outputType: 'nodebuffer' }));
}

async function main() {
  const app = await wordHttpApp();
  const xlsx = process.argv[2] === 'xlsx';
  const pptx = process.argv[2] === 'pptx';
  if (xlsx || pptx) {
    // A fresh local sandbox for synthetic formula and speaker notes edits.
    // The background PDF preview is unrelated to either operation.
    const driver = require('../../src/services/doc-agent/sandbox');
    const create = driver.createSandbox;
    driver.createSandbox = options => create({ ...options, driver: 'local' });
  }
  const repeated = process.argv[2] === 'repeated-word';
  if (xlsx || pptx || repeated) require('../../src/services/documentRenderer').isConvertible = () => false;
  app.db.chats.add('workspace-chat');
  const uploadsDir = require('node:path').join(app.root, 'uploads');
  const { createUploadStaticAccessGuard } = require('../../src/middleware/upload-static-access');
  const prisma = require('../../src/config/database');
  const guard = createUploadStaticAccessGuard({ uploadsDir, prisma });
  app.app.use(['/uploads', '/api/uploads'], guard, require('express').static(uploadsDir));
  const gate = Promise.withResolvers();
  let output;
  if (process.argv[2] === 'create') mountNewDocuments(app, gate.promise);
  app.control.beforeEdit = options => {
    report({ editing: true, fileIds: options.fileIds, chatId: options.chatId,
      ...(xlsx || pptx ? { localFormula: Boolean(options.formulaTarget), localSlideText: Boolean(options.slideTarget),
        modelClient: Boolean(options.llm.client), ...snapshot() } : {}) });
    return gate.promise;
  };
  const snapshot = () => ({
    counts: { ...app.counts }, rows: app.db.rows.map(row => ({
      role: row.role, id: row.id, source: row.metadata?.source, state: row.metadata?.documentEdit?.state,
      steps: row.agentMetadata?.activityTrace?.length, ok: row.metadata?.documentResult?.ok,
      code: row.metadata?.documentResult?.code, files: row.files ? JSON.parse(row.files).length : 0,
    })),
  });
  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.writeHead(403).end();
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    const path = req.url.split('?')[0];
    const allowed = req.method === 'POST' && ['/api/ai/document-edit', '/api/ai/stop-stream', '/api/files/upload', '/api/doc/generate'].includes(path)
      || req.method === 'GET' && /^\/api\/(?:doc\/receipt|agent\/artifact\/[a-f0-9]{16}|files\/processing-status|files\/[\w-]+\/(?:original|processing-status|render)|chats\/workspace-chat(?:\/(?:pending-stream|document-edit\/receipt))?)$/.test(path)
      || req.method === 'GET' && /^\/(?:api\/)?uploads\/owner\/[\w-]+\.(?:docx|pdf|xlsx|pptx)$/.test(path);
    if (!allowed || req.headers['x-sira-fixture'] !== 'loopback') return res.writeHead(404).end();
    req.headers.authorization = app.auth.authHeader;
    delete req.headers.cookie;
    if (path === '/api/ai/document-edit' || path === '/api/doc/generate') output = res;
    res.once('finish', () => report({ path, status: res.statusCode, ...snapshot() }));
    app.app(req, res);
  });
  process.on('message', action => {
    if (action === 'cut') output?.destroy();
    if (action === 'release') gate.resolve();
    if (action === 'snapshot') report({ snapshot: true, ...snapshot() });
  });
  const bytes = xlsx ? await salesWorkbook() : pptx ? await citiesPresentation()
    : repeated ? word(p(run('Plazo: 15 días')) + p(run('Referencia única')) + p(run('Plazo: 15 días')))
    : process.argv[2] === 'pdf' ? await require('./synthetic-pdf.cjs').documentPdf() : word();
  server.listen(0, '127.0.0.1', () => report({ port: server.address().port, source: bytes.toString('base64') }));
  process.once('disconnect', async () => {
    gate.resolve();
    server.closeAllConnections();
    server.close();
    await app.close();
    process.exit(0);
  });
}

main().catch(error => { console.error(error.message); process.exit(1); });
