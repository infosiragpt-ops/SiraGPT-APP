'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const siraCode = require('../src/services/sira-code');
const { destroySession, getSession } = require('../src/services/sira-code/session-store');
const { projectDir } = require('../src/services/sira-code/project-store');

let persistRoot;

async function persistEnv() {
  if (!persistRoot) {
    persistRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-code-persist-'));
  }
  return { SIRAGPT_SIRACODE_PROJECTS_DIR: persistRoot };
}

after(async () => {
  siraCode._resetForTests();
  if (persistRoot) await fs.rm(persistRoot, { recursive: true, force: true });
});

test('files survive session destroy and restore on the same user+chat', async () => {
  siraCode._resetForTests();
  const env = await persistEnv();
  const first = await siraCode.create({ userId: 'owner-1', chatId: 'chat-web-1', persistEnv: env });
  await siraCode.prompt(first.id, 'escribe index.html', {
    userId: 'owner-1',
    persistEnv: env,
    llmTurn: async () => ({
      text: '',
      toolCalls: [{ name: 'write', arguments: { path: 'index.html', content: '<h1>hola</h1>' } }],
    }),
  });
  await destroySession(getSession(first.id));

  const second = await siraCode.create({ userId: 'owner-1', chatId: 'chat-web-1', persistEnv: env });
  const file = await siraCode.readFile(second.id, 'index.html', 'owner-1');
  assert.equal(file.content, '<h1>hola</h1>');
});

test('another user cannot restore the same chat key', async () => {
  siraCode._resetForTests();
  const env = await persistEnv();
  const first = await siraCode.create({ userId: 'owner-1', chatId: 'chat-web-2', persistEnv: env });
  await siraCode.prompt(first.id, 'escribe secret.txt', {
    userId: 'owner-1',
    llmTurn: async () => ({
      text: '',
      toolCalls: [{ name: 'write', arguments: { path: 'secret.txt', content: 'privado' } }],
    }),
  });
  await destroySession(getSession(first.id));

  const other = await siraCode.create({ userId: 'intruder', chatId: 'chat-web-2', persistEnv: env });
  await assert.rejects(() => siraCode.readFile(other.id, 'secret.txt', 'intruder'));
  assert.ok(!projectDir('intruder', 'chat-web-2', env).includes('owner-1'));
});

function writeTurn(content) {
  return async ({ step }) => step === 0
    ? { toolCalls: [{ name: 'write', arguments: { path: 'main.txt', content } }] }
    : { text: 'Hecho' };
}

test('owner and chat keys with punctuation or long common prefixes have distinct snapshots', async () => {
  const env = await persistEnv();
  const chatId = 'plan:inicial';
  const userId = 'u.01';
  const long = 'a'.repeat(64);
  assert.notEqual(projectDir(userId, long + 'x', env), projectDir(userId, long + 'y', env));
  assert.notEqual(projectDir(userId, chatId, env), projectDir('u01', chatId, env));
  assert.notEqual(projectDir(userId, chatId, env), projectDir(userId, 'planinicial', env));
  const create = (owner, chat) => siraCode.create({ userId: owner, chatId: chat, persistEnv: env });
  const first = await create(userId, chatId);
  await siraCode.prompt(first.id, 'escribe main.txt', { userId, llmTurn: writeTurn('original') });
  const other = await create('u01', chatId);
  const chat = await create(userId, 'planinicial');
  const own = await create(userId, chatId);
  await assert.rejects(siraCode.readFile(other.id, 'main.txt', 'u01'));
  await assert.rejects(siraCode.readFile(chat.id, 'main.txt', userId));
  assert.equal((await siraCode.readFile(own.id, 'main.txt', userId)).content, 'original');
});

test('approved edits are saved before the response and opening a second session preserves them', async () => {
  const env = await persistEnv();
  const userId = 'approval';
  const create = () => siraCode.create({ userId, chatId: 'protected', persistEnv: env });
  const first = await create();
  await siraCode.prompt(first.id, 'escribe main.txt', { userId, permission: 'protected', llmTurn: writeTurn('revisado') });
  const [pending] = siraCode.get(first.id, userId).pendingPermissions;
  const before = await create();
  await assert.rejects(siraCode.readFile(before.id, 'main.txt', userId));
  await siraCode.resolvePermission(first.id, pending.permissionId, 'allow', userId);
  const after = await create();
  assert.equal((await siraCode.readFile(after.id, 'main.txt', userId)).content, 'revisado');
});

test('a stale session cannot overwrite a newer active revision, even on close', async () => {
  const env = await persistEnv();
  const userId = 'concurrent';
  const create = () => siraCode.create({ userId, chatId: 'edits', persistEnv: env });
  const write = (id, text) => siraCode.prompt(id, 'escribe main.txt', { userId, llmTurn: writeTurn(text) });
  const original = await create();
  await write(original.id, 'original');
  const stale = await create();
  const second = await create();
  const [a, b] = await Promise.all([write(original.id, 'uno'), write(second.id, 'dos')]);
  const saved = [a, b].filter(r => r.toolResults[0].persistence?.ok);
  const conflicts = [a, b].filter(r => r.toolResults[0].persistence?.reason === 'project_conflict');
  assert.equal(saved.length, 1);
  assert.equal(conflicts.length, 1);
  const expected = saved[0] === a ? 'uno' : 'dos';
  await destroySession(getSession(stale.id));
  const next = await create();
  assert.equal((await siraCode.readFile(next.id, 'main.txt', userId)).content, expected);
});

test('closing an unchanged session does not invalidate an editor, and saved deletions stay deleted', async () => {
  const env = await persistEnv();
  const userId = 'edit-after-close';
  const create = () => siraCode.create({ userId, chatId: 'unchanged', persistEnv: env });
  const writer = await create();
  await siraCode.prompt(writer.id, 'escribe main.txt', { userId, llmTurn: writeTurn('primero') });
  const reader = await create();
  await destroySession(getSession(reader.id));
  const result = await siraCode.prompt(writer.id, 'actualiza main.txt', { userId, llmTurn: writeTurn('segundo') });
  assert.equal(result.toolResults[0].ok, true);
  const current = await create();
  assert.equal((await siraCode.readFile(current.id, 'main.txt', userId)).content, 'segundo');
  await getSession(current.id).workspace.removeFile('main.txt');
  await destroySession(getSession(current.id));
  const empty = await create();
  await assert.rejects(siraCode.readFile(empty.id, 'main.txt', userId));
});

test('a failed oversized edit cannot publish a partial tree or leak local paths', async () => {
  const env = await persistEnv();
  const userId = 'oversize';
  const create = () => siraCode.create({ userId, chatId: 'size', persistEnv: env });
  const first = await create();
  await siraCode.prompt(first.id, 'escribe main.txt', { userId, llmTurn: writeTurn('estable') });
  const folder = getSession(first.id).workspace.root;
  await fs.writeFile(path.join(folder, 'big.bin'), Buffer.alloc(512 * 1024 + 1));
  const attempt = await siraCode.prompt(first.id, 'edita main.txt', { userId, llmTurn: writeTurn('copia local') });
  assert.equal(attempt.toolResults[0].code, 'project_limit');
  assert.equal(attempt.toolResults[0].localOnly, true);
  assert.ok(!JSON.stringify(attempt).includes(folder));
  assert.equal((await siraCode.readFile(first.id, 'main.txt', userId)).content, 'copia local');
  const clean = await create();
  assert.equal((await siraCode.readFile(clean.id, 'main.txt', userId)).content, 'estable');
  assert.equal((await fs.readdir(projectDir(userId, 'size', env))).some(name => name.startsWith('.stage-')), false);
});

test('conventional keys restore legacy files and never follow a linked project directory', async () => {
  const env = await persistEnv();
  const userId = 'legacy';
  const root = path.join(env.SIRAGPT_SIRACODE_PROJECTS_DIR, userId);
  await fs.mkdir(path.join(root, 'classic'), { recursive: true });
  await fs.writeFile(path.join(root, 'classic', 'main.txt'), 'anterior');
  await fs.symlink(path.join(root, 'classic'), path.join(root, 'other'), 'dir');
  const create = chatId => siraCode.create({ userId, chatId, persistEnv: env });
  await assert.rejects(create('other'), { code: 'unsafe_project_path' });
  const first = await create('classic');
  assert.equal((await siraCode.readFile(first.id, 'main.txt', userId)).content, 'anterior');
  await siraCode.prompt(first.id, 'actualiza main.txt', { userId, llmTurn: writeTurn('nuevo') });
  const clean = await create('classic');
  assert.equal((await siraCode.readFile(clean.id, 'main.txt', userId)).content, 'nuevo');
});
