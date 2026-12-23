'use strict';

// Synthetic workspace and GitHub transport. No child processes, clones,
// credentials, API calls or persistent Git state in these fixtures.
const { createHash } = require('node:crypto');
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const committed = 'c'.repeat(40);
const NS = 'M\0src/a.ts\0A\0src/new.ts\0';
const NUM = '3\t1\tsrc/a.ts\x0010\t0\tsrc/new.ts\0';
const DIFF = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,3 @@\n-old\n+new\n';

function fakeRunner({ dirty = true, ahead = 0, files = {} } = {}) {
  const calls = [];
  const state = { base: baseSha, head: headSha, branch: 'production-main', mode: '100644', diff: DIFF, files, branches: new Set() };
  const content = path => Buffer.from(state.files[path] ?? 'console.log(1)\n');
  const raw = (status, path, mode) => {
    const bytes = content(path);
    const oid = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    const old = status === 'A' ? ':000000 ' + mode + ' ' + '0'.repeat(40) : ':100644 ' + mode + ' ' + baseSha;
    return old + ' ' + oid + ' ' + status + '\0' + path + '\0';
  };
  return {
    calls, state,
    async readBinaryFile(_projectId, path) {
      const bytes = content(path);
      return { ok: true, path, bytes: bytes.length, contentBase64: bytes.toString('base64') };
    },
    async initWorkspace() {
      return { ok: true };
    },
    async exec(_projectId, argv) {
      const joined = argv.join(' ');
      calls.push(joined);
      if (joined.startsWith('git rev-parse --verify --quiet ')) return { exitCode: 0, stdout: state.base, stderr: '' };
      if (joined.startsWith('git rev-parse --abbrev-ref HEAD')) return { exitCode: 0, stdout: state.branch, stderr: '' };
      if (joined.startsWith('git rev-parse HEAD')) return { exitCode: 0, stdout: state.head, stderr: '' };
      if (joined.startsWith('git rev-parse production-main')) return { exitCode: 0, stdout: state.base, stderr: '' };
      if (joined.startsWith('git rev-list --count')) return { exitCode: 0, stdout: `${ahead}\n`, stderr: '' };
      if (joined.startsWith('git checkout -b ')) {
        const branch = argv.at(-1);
        if (state.branches.has(branch)) return { exitCode: 128, stdout: '' };
        state.branches.add(branch);
        state.branch = branch;
      }
      if (argv.includes('commit')) {
        state.head = committed;
        state.afterCommit?.();
      }
      if (joined.startsWith('git diff --raw')) {
        const added = state.untracked && !joined.includes('...') ? '' : raw('A', 'src/new.ts', '100644');
        return { exitCode: 0, stdout: dirty ? raw('M', 'src/a.ts', state.mode) + added : '' };
      }
      if (joined.startsWith('git diff --name-status -z')) return { exitCode: 0, stdout: dirty ? (state.untracked ? 'M\0src/a.ts\0' : NS) : '', stderr: '' };
      if (joined.startsWith('git diff --numstat -z')) return { exitCode: 0, stdout: dirty ? NUM : '', stderr: '' };
      if (joined.startsWith('git status --porcelain')) return { exitCode: 0, stdout: dirty ? (' M src/a.ts\0' + (state.untracked ? '?? ' : 'A  ') + 'src/new.ts\0') : '', stderr: '' };
      if (joined.startsWith('git diff --no-index')) return { exitCode: 1, stdout: 'new file mode 100644\n+++ b/src/new.ts\n+x\n', stderr: '' };
      if (joined.startsWith('git diff --name-only')) {
        if (joined.includes('--diff-filter=D')) return { exitCode: 0, stdout: '', stderr: '' };
        return { exitCode: 0, stdout: dirty ? 'src/a.ts\0src/new.ts\0' : '', stderr: '' };
      }
      if (argv[1] === 'diff' && argv.includes('production-main')) return { exitCode: 0, stdout: dirty ? state.diff : '', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async readFile(_projectId, path) {
      if (Object.hasOwn(files, path)) return { content: files[path] };
      return { content: 'console.log(1)\n' };
    },
  };
}

function repoRow(overrides = {}) {
  return {
    id: 'p1',
    userId: 'u-1',
    name: 'App',
    status: 'ready',
    brief: {
      kind: 'repo-private',
      repository: { url: 'https://github.com/acme/app.git', webUrl: 'https://github.com/acme/app', fullName: 'acme/app', private: true, defaultBranch: 'production-main' },
      sourceBranch: 'production-main',
      chatId: 'chat_1',
    },
    ...overrides,
  };
}

function simulatedPublication(publisher, { onStart, record }) {
  return {
    ...publisher,
    async publishSelfHostedPullRequest(args) {
      return publisher.publishSelfHostedPullRequest({
        ...args,
        allowedRepositories: [args.repositoryUrl],
        octokitFactory: async () => {
          await onStart?.(args);
          return { rest: {
            git: {
              async getRef() { return { data: { object: { sha: args.runner.state.base } } }; },
              async getCommit() { return { data: { tree: { sha: headSha } } }; },
              async createBlob() { return { data: { sha: headSha } }; },
              async createTree() { return { data: { sha: headSha } }; },
              async createCommit() { return { data: { sha: committed } }; },
              async updateRef() { await record('ref'); },
            },
            pulls: {
              async create() {
                await record('pr');
                return { data: { number: 12, html_url: 'https://github.com/acme/app/pull/12', state: 'open' } };
              },
            },
          } };
        },
      });
    },
  };
}

module.exports = { fakeRunner, repoRow, simulatedPublication, DIFF, baseSha, headSha };
