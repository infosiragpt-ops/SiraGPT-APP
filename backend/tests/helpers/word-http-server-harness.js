'use strict';

/**
 * Isolated localhost-only test harness process for testing real frontend
 * HTTP/SSE auto-recovery against the real Express routers (`wordHttpApp`).
 *
 * Uses synthetic fictitious `.docx` documents and in-memory Prisma/auth doubles
 * (`word-http-app.js`). Never reads real user files, `.env` or external services.
 */

const fs = require('node:fs');
const http = require('node:http');
const express = require('express');
const F = require('./synthetic-word');
const { wordHttpApp } = require('./word-http-app');

(async () => {
  const h = await wordHttpApp();
  const httpCounts = { postDocumentEdit: 0, getPendingStream: 0, postStopStream: 0, getChat: 0 };
  let gateRelease = null;
  let beforeEditStartedResolve = null;
  let beforeEditStartedPromise = null;
  let uploadedFileId = null;
  let originalHash = null;

  // Control endpoints strictly for the parent Vitest runner on 127.0.0.1.
  h.app.post('/_test/hold', (_req, res) => {
    beforeEditStartedPromise = new Promise((resolve) => { beforeEditStartedResolve = resolve; });
    const hold = new Promise((resolve) => { gateRelease = resolve; });
    h.control.beforeEdit = async () => {
      if (beforeEditStartedResolve) beforeEditStartedResolve();
      await hold;
    };
    res.json({ ok: true });
  });

  h.app.get('/_test/wait-before-edit', async (_req, res) => {
    if (beforeEditStartedPromise) await beforeEditStartedPromise;
    res.json({ ok: true });
  });

  h.app.post('/_test/release', (_req, res) => {
    const release = gateRelease;
    gateRelease = null;
    h.control.beforeEdit = null;
    if (release) release();
    res.json({ ok: true });
  });

  h.app.get('/_test/metrics', (_req, res) => {
    const currentOriginalHash = uploadedFileId && h.filesDb.files.get(uploadedFileId)?.path
      ? F.digest(fs.readFileSync(h.filesDb.files.get(uploadedFileId).path))
      : null;
    res.json({
      http: httpCounts,
      counts: h.counts,
      messages: h.db.rows.map((r) => ({
        id: r.id,
        role: r.role,
        content: r.content,
        files: typeof r.files === 'string' ? JSON.parse(r.files) : (r.files || []),
        agentMetadata: r.agentMetadata || null,
        metadata: r.metadata || null,
      })),
      originalHash,
      currentOriginalHash,
    });
  });

  h.app.post('/_test/upload-fictitious', async (_req, res) => {
    const body = [
      F.heading('Informe Ficticio de Recuperación'),
      F.p(F.run('Prioridad ') + F.run('alta', '<w:b/>') + F.run(' con alerta ') + F.run('alta', '<w:i/>') + F.run(' en el turno.')),
      F.p(F.run('Referencia externa: alta.')),
      F.last,
    ].join('');
    const bytes = F.word(body);
    originalHash = F.digest(bytes);
    uploadedFileId = await h.upload(bytes, 'Recuperacion_Ficticia.docx');
    res.json({ fileId: uploadedFileId, originalHash });
  });

  h.app.post('/_test/inspect-docx', express.raw({ type: 'application/octet-stream', limit: '4mb' }), (req, res) => {
    const PizZip = require('pizzip');
    const zip = new PizZip(Buffer.from(req.body));
    const xml = zip.file('word/document.xml')?.asText() || '';
    const paragraphs = (xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || []).map((p) =>
      (p.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join(''),
    );
    res.json({ xml, paragraphs });
  });

  // Wrap Express with a real Node HTTP server listener that counts every real TCP HTTP request.
  const countedServer = http.createServer((req, res) => {
    const pathOnly = String(req.url || '').split('?')[0];
    if (req.method === 'POST' && pathOnly === '/api/ai/document-edit') httpCounts.postDocumentEdit += 1;
    else if (req.method === 'GET' && /^\/api\/chats\/[^/]+\/pending-stream$/.test(pathOnly)) httpCounts.getPendingStream += 1;
    else if (req.method === 'POST' && pathOnly === '/api/ai/stop-stream') httpCounts.postStopStream += 1;
    else if (req.method === 'GET' && /^\/api\/chats\/[^/]+$/.test(pathOnly)) httpCounts.getChat += 1;
    h.app(req, res);
  });

  await new Promise((resolve, reject) => {
    countedServer.listen(0, '127.0.0.1', resolve);
    countedServer.once('error', reject);
  });
  const countedOrigin = 'http://127.0.0.1:' + countedServer.address().port;

  const token = String(h.auth.authHeader || '').replace(/^Bearer\s+/i, '');
  process.stdout.write(`READY ${JSON.stringify({ origin: countedOrigin, token, chatId: 'chat-1' })}\n`);

  const shutdown = async () => {
    try { if (gateRelease) gateRelease(); } catch { /* noop */ }
    try {
      await new Promise((resolve) => { countedServer.close(resolve); countedServer.closeAllConnections(); });
    } catch { /* noop */ }
    try { await h.close(); } catch { /* noop */ }
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
})();
