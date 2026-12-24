'use strict';

// Only Playwright forks this loopback fixture. The editor routes, validation,
// CAS helper, file bytes and Node syntax checks run for real. Auth and runner transport
// are doubles. The optional socket-only fixture runs project lookup and
// transaction locks through Prisma and PostgreSQL. Never evaluate a request
// as code or accept a command, directory or program from the browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const express = require('express');
const { safeReadEditorFile, safeSaveEditorFile } = require('../../../scripts/code-runner-fs-helper');
const { mockResolvedModule } = require('../http-test-utils');

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(typeof process.send, 'function');
const socket = process.env.SIRA_QA_PG_SOCKET;
const db = socket ? require('../../../scripts/workspace-qa/private-store.cjs').codingClient(socket) : null;
const root = db ? path.join(process.cwd(), 'workspace-pg') : fs.mkdtempSync(path.join(process.cwd(), 'workspace-'));
if (db) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
// A disposable repository (no network, user config, templates or remotes)
// exercises Git's own quoting, byte delimiters and ignore rules.
function git(args) {
  const result = spawnSync('git', args, {
    env: { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LANG: 'C.UTF-8' },
    cwd: root, encoding: 'utf8', timeout: 4000,
  });
  assert.equal(result.status, 0);
  return { ok: true, exitCode: 0, stdout: result.stdout, stderr: result.stderr };
}
if (!fs.existsSync(path.join(root, '.git'))) git(['init', '-q', '--template=']);
const project = 'code-project';
const owner = 'code-user';

mockResolvedModule(require.resolve('../../src/middleware/auth'), {
  authenticateToken(req, res, next) {
    const user = req.headers['x-editor-fixture'];
    if (!user) return res.sendStatus(401);
    req.user = { id: user, isAdmin: true };
    next();
  },
});
if (db) {
  mockResolvedModule(require.resolve('../../src/config/database'), db);
} else {
  mockResolvedModule(require.resolve('../../src/services/codex/project-service'), {
    getProject: async ({ userId, id }) => userId === owner && id === project ? { id, status: 'ready' } : null,
  });
  mockResolvedModule(require.resolve('../../src/services/codex/run-service'), { hasActiveRun: async () => false });
  mockResolvedModule(require.resolve('../../src/services/codex/checkpoint-service'), {
    withProjectMutationLock: async (_db, id, work) => {
      assert.equal(id, project);
      return work(null);
    },
  });
}

function fileAction(id, action) {
  assert.equal(id, project);
  try { return { ok: true, ...action() }; }
  catch (error) {
    if (error.publicCode) error.body = { error: error.publicCode };
    throw error;
  }
}

// The search transport uses the real client and sidecar plan but replaces
// its network and UID handoff. Run the fixed helper process over a private
// temporary directory on stdin. Never launch arbitrary request arguments.
const { editorSearchPlan } = require('../../../scripts/code-runner-utils');
const { createRunnerClient } = require('../../src/services/codex/runner-client');
const searchClient = createRunnerClient({
  baseUrl: 'http://runner.test', controlToken: '',
  async fetchImpl(url, init) {
    assert.equal(url, 'http://runner.test/workspace/editor/search');
    assert.equal(init.method, 'POST');
    const plan = editorSearchPlan(JSON.parse(init.body));
    assert.equal(plan?.id, project);
    assert.equal(plan.runId, null);
    assert.deepEqual(plan.args, ['search-editor']);
    const result = spawnSync(process.execPath, [require.resolve('../../../scripts/code-runner-fs-helper'), 'search-editor'], {
      encoding: 'utf8', input: plan.input, cwd: root, env: { LANG: 'C.UTF-8' }, timeout: 8000,
    });
    return Response.json(JSON.parse(result.stdout), { status: result.status === 0 ? 200 : 400 });
  },
});

mockResolvedModule(require.resolve('../../src/services/codex/runner-client'), {
  createRunnerClient: () => ({
    searchEditorFiles: searchClient.searchEditorFiles,
    // Only the ownership race test can reach this endpoint. A real write
    // here would indicate the server failed to revalidate the project.
    async writeFiles() { throw Error('unexpected import'); },
    readEditorFile: (id, file) => fileAction(id, () => safeReadEditorFile(root, file)),
    saveEditorFile: (id, file) => fileAction(id, () => safeSaveEditorFile(root, file)),
    exec(id, args) {
      assert.equal(id, project);
      if (args[0] === 'git') {
        assert.deepEqual(args, ['git', 'ls-files', '-co', '--exclude-standard', '-z']);
        return git(args.slice(1));
      }
      assert.deepEqual(args, ['node', '--check', 'app.js']);
      const out = spawnSync(process.execPath, ['--check', 'app.js'], {
        cwd: root, env: {}, encoding: 'utf8', timeout: 4000,
      });
      return { ok: out.status === 0, exitCode: out.status, stdout: out.stdout, stderr: out.stderr };
    },
  }),
});

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.sendStatus(403);
  if (origin) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Credentials', 'true');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'content-type, x-editor-fixture');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use('/api/codex', (req, res, next) => {
  const readProject = db && req.method === 'GET'
    && (req.path === '/projects/by-chat/code-chat' || req.path === '/projects');
  const importProject = db && req.method === 'POST' && req.path === '/projects/code-project/files';
  if (!readProject && !importProject && !['GET /files', 'GET /file', 'PUT /file', 'POST /exec', 'POST /editor/search'].includes(
    req.method + ' ' + req.path.replace(/^\/projects\/code-project\//, '/'),
  )) return res.sendStatus(404);
  if (db) res.on('finish', () => {
    if (process.connected) process.send({ method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode });
  });
  next();
}, require('../../src/routes/codex'));
const server = app.listen(0, '127.0.0.1', () => process.send({ port: server.address().port, root }));
process.on('disconnect', () => server.close(async () => {
  if (db) await db.$disconnect();
  process.exit(0);
}));
