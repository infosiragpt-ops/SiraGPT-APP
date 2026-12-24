'use strict';

// Real Next /apps and server routes on one ephemeral port, an Express
// workspace-step handler on another. Only fixtures provide identity, model
// output and the usage ledger. Never load a developer's environment file.
const { existsSync, readdirSync } = require('node:fs');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { join } = require('node:path');
const express = require('express');
const { responseCompression } = require('../../src/middleware/response-compression');
const { createWorkspaceStep } = require('../../src/services/agents/workspace-step');

const report = data => { if (process.connected) process.send(data); };
const usage = { choices: [], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } };
const file = 'informe/datos.txt';
function action(id, name, args) {
  return { choices: [{ delta: {
    tool_calls: [{ id, index: 0, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  }, finish_reason: 'tool_calls' }] };
}

async function* model(body, { signal }) {
  const prompt = body.messages[1].content;
  const first = body.messages.length === 2;
  report({ step: true, first, plan: !body.tools, canWrite: Boolean(body.tools?.some(x => x.function.name === 'write')) });
  if (!body.tools) {
    yield { choices: [{ delta: { content: 'Plan para Nimbo' }, finish_reason: 'stop' }] };
  } else if (prompt === 'Lectura') {
    yield { choices: [{ delta: { content: 'Revisión de Nimbo' }, finish_reason: 'stop' }] };
  } else if (prompt === 'Sin cambios') {
    yield { choices: [{ delta: { content: 'Sin archivos nuevos' }, finish_reason: 'stop' }] };
  } else if (prompt === 'Edición') {
    if (first) yield action('open', 'read', { file_path: file });
    else if (body.messages.length === 4) yield action('revise', 'edit', { file_path: file, old_string: 'Marzo', new_string: 'Abril $&' });
    else yield { choices: [{ delta: { content: 'Texto corregido' }, finish_reason: 'stop' }] };
  } else if (first) {
    yield action('first', 'write', { file_path: file, content: 'Marzo · Nimbo 🌊' });
  } else if (prompt === 'Pausa') {
    yield { choices: [{ delta: { content: 'Archivo guardado, revisando' } }] };
    if (!signal.aborted) await once(signal, 'abort');
    report({ stopped: true });
    yield action('late', 'write', { file_path: 'late.txt', content: 'Esta escritura no debe ocurrir' });
  } else {
    yield { choices: [{ delta: { content: 'Documento listo para revisar.' }, finish_reason: 'stop' }] };
  }
  yield usage;
}

async function main() {
  if (!process.send || !existsSync('.next/BUILD_ID') || !process.env.TMPDIR) throw Error('Missing isolated QA setup');
  for (const folder of ['.', 'backend']) {
    if (readdirSync(folder).some(name => /^\.env(?:\.(?:production|local|production\.local))?$/.test(name))) {
      throw Error('Use a clean QA checkout');
    }
  }
  const backend = express();
  backend.use(responseCompression(), express.json(), (req, res, next) => {
    if (req.headers.authorization !== 'Bearer workspace-fixture') return res.sendStatus(401);
    req.user = { id: 'workspace-owner' };
    next();
  });
  backend.get('/api/auth/me', (req, res) => res.json({ user: req.user }));
  backend.post('/api/agent/workspace-step', createWorkspaceStep({
    configFor: () => ({ model: 'fixture-model', enabled: true, tierEligible: true, maxTokens: 500 }),
    complete: model,
    record: async item => { report({ recorded: item.tokens }); },
  }));
  const server = backend.listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.env.BACKEND_INTERNAL_URL = 'http://127.0.0.1:' + server.address().port;
  const next = require(join(process.cwd(), 'node_modules/next'));
  const app = next({ dev: false, dir: process.cwd(), hostname: '127.0.0.1', quiet: true });
  await app.prepare();
  const http = createServer(app.getRequestHandler());
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  process.once('disconnect', async () => {
    for (const listener of [server, http]) {
      listener.closeAllConnections();
      listener.close();
    }
    await app.close();
    process.exit(0);
  });
  report({ port: http.address().port });
}

main().catch(error => { console.error(error.message); process.exit(1); });
