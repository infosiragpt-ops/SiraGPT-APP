'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ENGINE = '../src/services/codex/engine';
const { readCommand } = require(`${ENGINE}/command`);
const { applyEdit, createProjectFiles } = require(`${ENGINE}/files`);
const { claimsIn, createFinishCheck } = require(`${ENGINE}/finish-check`);
const { forgetUnused, projectStore, rootOf, saidSince } = require(`${ENGINE}/store`);

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const temporary = (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-engine-parts-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
};

// ── What a command is ──

test('a command is known by what it runs, not by how it is written', () => {
  const kinds = (command) => readCommand(command).checks.map(({ kind, masked }) => (masked ? `${kind}?` : kind)).join(' ');
  for (const [command, expected] of [
    ['npm test', 'tests'], ['npx vitest run', 'tests'], ['node --test app.test.js', 'tests'], ['CI=1 timeout 60 npx tsc --noEmit', 'types'],
    ['npm run build && npm test', 'build tests'], ['npm test || true', 'tests?'], ['npm test | tail -5', 'tests?'], ['npm test; echo fin', 'tests?'],
    ['npx eslint .', 'lint'], ['cat package.json', ''], ['echo "npm test"', ''], ['cat <<EOF\nnpm test\nEOF', ''], ['npm test --help', ''],
  ]) assert.equal(kinds(command), expected, command);
});

test('a server is told apart from a command that ends', () => {
  for (const command of ['npm run dev', 'npx vite', 'next start', 'npx serve dist', 'tsc -w', 'npm start &']) assert.equal(readCommand(command).endless, true, command);
  for (const command of ['npm run build', 'npx vite build', 'node server.js & sleep 1; node check.js; kill $!', 'npm run dev & sleep 3; node check.js', 'echo "npm run dev"']) assert.equal(readCommand(command).endless, false, command);
});

test('installing and checking may take long; looking changes nothing', () => {
  assert.equal(readCommand('npm install express').long, true);
  assert.equal(readCommand('npm test').long, true);
  assert.equal(readCommand('ls -la').long, false);
  for (const command of ['ls -la', 'git status', 'grep -r hola src', 'sed -n 1,5p a.js', 'npm test', 'cat a > /dev/null', 'node --test 2>&1']) assert.equal(readCommand(command).mayChange, false, command);
  for (const command of ['echo a > b', 'git commit -m x', 'sed -i s/a/b/ a.js', 'npm install', 'npx eslint --fix .', 'node script.js']) assert.equal(readCommand(command).mayChange, true, command);
});

test('a command that would show or write the keys of the project is told apart', () => {
  for (const command of ['cat .env', 'cat ./config/.env.local', 'export $(cat .env | xargs)', 'x=$(grep A= .env); echo $x', 'wc -l < .env', 'echo A=1 >> .env',
    'cp .env.example .env', 'source .env && node app.js', 'head -c 9 certs/server.key', 'cat .env*', 'git add .env', 'echo `cat .env`', 'echo "a $(cat a; cat .env) b"']) assert.equal(readCommand(command).keys, true, command);
  for (const command of ['cat .env.example', 'echo .env >> .gitignore', 'ls -la .env*', 'node --env-file=.env app.js', "find . -path ./.git -prune -o -name '*.js'", 'rm -rf .git/hooks',
    `node -p "require('./a.json').key"`, 'cat app.js', "cat > README.md <<'EOF'\nCopia .env.example a .env\nEOF", 'test -f .env && echo si', `git commit -m "usa .env"`]) assert.equal(readCommand(command).keys, false, command);
});

// ── Files ──

test('an edit is exact, keeps the line endings and never guesses', () => {
  assert.deepEqual(applyEdit('a\r\nb\r\n', { oldString: 'a\nb', newString: 'a\nc' }), { ok: true, content: 'a\r\nc\r\n' });
  assert.equal(applyEdit('a\nb\r\n', { oldString: 'a', newString: 'c' }).code, 'mixed_line_endings');
  assert.equal(applyEdit('uno', { oldString: 'Uno', newString: 'dos' }).code, 'text_not_found');
  assert.equal(applyEdit('a a', { oldString: 'a', newString: 'b' }).code, 'text_repeated');
  assert.deepEqual(applyEdit('a a', { oldString: 'a', newString: 'b', replaceAll: true }), { ok: true, content: 'b b' });
  assert.equal(applyEdit('a', { oldString: 'a', newString: 'a' }).code, 'no_change');
  assert.deepEqual(applyEdit('$1', { oldString: '$1', newString: '$& $$' }), { ok: true, content: '$& $$' }, 'the new text is not a pattern');
});

/** A project of one file that somebody else can also change. */
function disk(content) {
  const project = { content };
  return { project, runner: { async readEditorFile() {
    if (project.content === null) throw Object.assign(new Error('no'), { body: { error: 'file_not_found' } });
    return { ok: true, content: project.content, revision: sha(project.content) };
  } } };
}

test('a file that exists is replaced only by who read its current version', async () => {
  const { project, runner } = disk('uno');
  const files = createProjectFiles({ runner, projectId: 'p1' });
  const replace = () => files.write('a.txt', { content: 'dos' }).refuses();
  assert.equal((await replace()).code, 'read_required');
  files.know('a.txt');
  assert.equal(await replace(), null);
  project.content = 'otro lo cambió';
  assert.equal((await replace()).code, 'read_required');
  project.content = null;
  assert.equal(await replace(), null, 'a new file replaces nothing');
});

test('Protegido writes exactly what the user read, or nothing', async () => {
  const { project, runner } = disk('valor = 1\n');
  const files = createProjectFiles({ runner, projectId: 'p1' });
  const change = files.edit('a.txt', { oldString: '1', newString: '2' });
  const review = await change.reviewer.prepareEditReview({ chatId: 'c1' }, async () => true);
  const shown = await review.load();
  assert.deepEqual([shown.before, shown.after], ['valor = 1\n', 'valor = 2\n']);
  assert.equal(await change.refuses(review.display), null);
  project.content = 'valor = 1\n# otro\n';
  assert.equal(await review.load(), null, 'what is shown is never older than the file');
  assert.ok((await change.refuses(review.display)).code);
  project.content = 'valor = 3\n';
  assert.ok(await change.written(review.display), 'something else was written');
  project.content = 'valor = 2\n';
  assert.equal(await change.written(review.display), null);
});

// ── Memory ──

const chat = (...said) => said.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content }));

test('the session goes on from what it heard, and only from there', () => {
  assert.deepEqual(saidSince({ heard: ['uno'] }, chat('uno', 'A')), []);
  assert.deepEqual(saidSince({ heard: ['uno'] }, chat('uno', 'A', 'dos', 'B')), chat('dos', 'B'), 'what was said without it');
  assert.equal(saidSince({ heard: ['uno', 'dos'] }, chat('uno', 'A')), null, 'the last message was asked again');
  assert.equal(saidSince({ heard: ['uno'] }, chat('editado', 'A')), null);
  assert.equal(saidSince(null, chat('uno', 'A')), null);
  assert.equal(saidSince({ heard: ['uno'] }, []), null);
  assert.deepEqual(saidSince({ heard: ['cero', 'uno', 'dos'] }, chat('uno', 'A', 'dos', 'B')), [], 'a long chat comes without its beginning');
});

test('what is remembered of a project stays in its own folder and is forgotten when nobody needs it', async (t) => {
  const env = { UPLOAD_DIR: temporary(t) };
  const now = Date.now();
  for (const id of ['used', 'gone', 'deleted', 'old']) {
    const store = projectStore(id, { env });
    assert.equal(await store.read(), null);
    await store.write({ sessionID: `s-${id}`, history: chat('uno', 'A'), text: ' dos\n' });
    assert.deepEqual((await store.read()).heard, ['uno', 'dos']);
  }
  const old = path.join(rootOf(env), 'old', 'state.json');
  fs.writeFileSync(old, JSON.stringify({ ...JSON.parse(fs.readFileSync(old, 'utf8')), usedAt: now - 40 * 86_400_000 }));
  const rows = [{ id: 'used', deletedAt: null }, { id: 'old', deletedAt: null }, { id: 'deleted', deletedAt: new Date(now) }];
  const db = { codexProject: { findMany: async ({ where }) => rows.filter((row) => where.id.in.includes(row.id) && row.deletedAt === where.deletedAt) } };
  assert.equal(await forgetUnused(db, { env, now }), 3);
  assert.deepEqual(fs.readdirSync(rootOf(env)), ['used']);
  assert.match(path.basename(rootOf(env)), /^\./, 'a dot directory is never served');
  assert.throws(() => projectStore('../otro', { env }), { code: 'invalid_project' });
});

// ── What may be said at the end ──

const wrote = { tool: 'project_edit', args: { path: 'app.js' }, observation: { ok: true } };
const ran = (command, exitCode, output = '') => ({ tool: 'project_exec', args: {}, reading: readCommand(command), observation: { ok: exitCode === 0, exitCode, output } });
const verdictOf = (query, actions, answer, more) => createFinishCheck({ query, actions, ...more })(answer);

test('an answer claims only what an action shows', () => {
  const passed = '# tests 1\n# pass 1\n# fail 0';
  assert.equal(verdictOf('Cambia el valor', [wrote, ran('npm test', 0, passed)], 'Cambié el valor y las pruebas pasan.').ok, true);
  const refused = verdictOf('Cambia el valor', [wrote], 'Cambié el valor y las pruebas pasan.');
  assert.equal(refused.category, 'E_VERIFICATION_REJECTED');
  assert.match(refused.message, /las pruebas/);
  assert.equal(verdictOf('Cambia el valor', [ran('npm test', 0, passed), wrote], 'Las pruebas pasan.').ok, false, 'they ran before the change');
  assert.equal(verdictOf('Cambia el valor', [wrote, ran('npm test || true', 0, '')], 'Las pruebas pasan.').ok, false, 'the exit code was hidden');
  assert.equal(verdictOf('Cambia el valor', [wrote, ran('npm test', 0, 'no tests found')], 'Las pruebas pasan.').ok, false);
  assert.equal(verdictOf('¿Qué hace app.js?', [], 'Exporta un número.').ok, true);
  assert.equal(verdictOf('Publica la web', [wrote, ran('npm test', 0, passed)], 'Ya está publicada en producción.').ok, false, 'nothing here publishes');
});

test('what is missing is asked once; a claim nobody can prove goes out with its warning', () => {
  const check = createFinishCheck({ query: 'Cambia el valor a 2', actions: [] });
  assert.match(check('Podría cambiarse.').message, /No cambiaste ningún archivo/);
  assert.equal(check('No se puede: el archivo no existe.').ok, true);
  const liar = createFinishCheck({ query: '¿Todo bien?', actions: [] });
  for (let i = 0; i < 3; i++) assert.equal(liar('Las pruebas pasan.').ok, false);
  assert.deepEqual(liar('Las pruebas pasan.'), { ok: true, answer: 'Las pruebas pasan.\n\n**Sin comprobar:** las pruebas.' });
});

test('a wish, a negation or a command is not a claim', () => {
  for (const answer of ['No ejecuté las pruebas.', 'Ejecuta `npm test` para ver si las pruebas pasan.', 'Falta que la compilación pase.', 'Cuando las pruebas pasen, avísame.', '¿Quieres que cambie el valor?']) {
    assert.deepEqual(claimsIn(answer), [], answer);
  }
  assert.deepEqual(claimsIn('Cambié el valor.'), ['files']);
  assert.deepEqual(claimsIn('Abrí el PR y lo publiqué.'), ['pullRequest', 'deploy']);
});
