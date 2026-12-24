'use strict';

// Private child of the Playwright test. Supertest runs the two real routes
// on ephemeral local sockets. No browser headers, URLs or tokens cross IPC.
if (process.env.NODE_ENV !== 'test' || !process.send) throw Error('Test IPC required');
const { createRequire } = require('node:module');
const path = require('node:path');
const load = createRequire(path.resolve(__dirname, '../../backend/package.json'));
const express = load('express');
const request = load('supertest');
const { fakeRunner, repoRow, simulatedPublication } = load('./tests/helpers/codex-workspace-review.cjs');
const row = repoRow({ id: 'code-project', userId: 'code-user', name: 'Mi aplicación' });
row.brief.chatId = 'code-chat';
const runner = fakeRunner();
const effects = [];
let attempts = 0;

// Install the synthetic DB adapter before the router or test utilities are
// imported. This process exits with this one scenario, including all doubles.
function stub(file, exports) {
  const id = load.resolve(file);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('./src/config/database', {
  codexProject: {
    async findFirst({ where }) {
      return where.id === row.id && where.userId === row.userId && where.deletedAt === null ? row : null;
    },
  },
  codexRun: { count: async () => 0 },
});
stub('./src/middleware/auth', {
  authenticateToken(req, _res, next) { req.user = { id: row.userId, isAdmin: true }; next(); },
});
stub('./src/services/github/github-api.service', {
  async resolveUserToken() { return { account: { id: 'fixture' }, accessToken: 'synthetic-only' }; },
});
stub('./src/services/codex/sandbox-provider', {
  ...load('./src/services/codex/sandbox-provider'), createSandboxClient: () => runner,
});
stub('./src/services/codex/self-hosting', simulatedPublication(load('./src/services/codex/self-hosting'), {
  onStart() { attempts += 1; },
  record(kind) { effects.push(kind); },
}));

const app = express().use(express.json()).use('/api/codex', load('./src/routes/codex'));
const project = load('./src/services/codex/project-service').publicProject(row);
const endpoint = '/api/codex/projects/' + project.id;

function edit(line) {
  const a = [line, 'segunda', 'tercera'];
  const b = Array.from({ length: 10 }, (_, i) => 'ejemplo ' + i);
  runner.state.files = { 'src/a.ts': a.join('\n') + '\n', 'src/new.ts': b.join('\n') + '\n' };
  runner.state.diff = [
    'diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1,3 @@', '-old',
    ...a.map(text => '+' + text),
    'diff --git a/src/new.ts b/src/new.ts', 'new file mode 100644', '--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1,10 @@',
    ...b.map(text => '+' + text), '',
  ].join('\n');
}
edit('revisado');

async function handle(action, input) {
  if (action === 'project') return { project, chatId: row.brief.chatId };
  if (action === 'edit') { edit('sustituido'); return {}; }
  if (action === 'stats') return {
    attempts, effects, branches: [...runner.state.branches],
    commits: runner.calls.filter(c => c.includes(' commit ')).length,
  };
  let result;
  if (action === 'read') result = await request(app).get(endpoint + '/changes');
  else if (action === 'submit') {
    if (!input || Object.keys(input).some(key => !['title', 'body', 'revision', 'approval', 'confirm'].includes(key))) {
      throw Error('Unexpected request shape');
    }
    result = await request(app).post(endpoint + '/github/publish-workspace').send(input);
  } else throw Error('Unexpected test action');
  return { status: result.status, body: result.body };
}

process.on('message', async ({ id, action, input }) => {
  try {
    const result = await handle(action, input);
    if (process.connected) process.send({ id, result });
  } catch {
    if (process.connected) process.send({ id, failed: true });
  }
});
process.once('disconnect', () => process.exit(0));
