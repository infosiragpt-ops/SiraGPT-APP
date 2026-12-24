'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn, parseStream, assertTerminal } = require('./helpers/generate-http-app');
const { frames } = require('./helpers/word-http-app');
const { word, p, run } = require('./helpers/synthetic-word');

const prompt = 'Revisa la última versión del Word sin hacer cambios.';
const originalPrompt = 'Revisa el Word original sin modificar el archivo.';
const compare = 'Compara el Word original con la última copia y señala las diferencias.';
const options = { userId: 'owner', chatId: 'chat-1', prompt, files: [] };

test('HTTP reads only the selected Word revision through chat and the local task worker', async t => {
  const agentCalls = [];
  const h = await generateHttpApp(() => {}, { completion: async input => {
    agentCalls.push(JSON.stringify(input.messages));
    return { choices: [{ message: { content: 'En este ejercicio la copia contiene la última anotación solicitada.' } }] };
  } });
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const revisions = [];
  const source = word(p(run('Plan ficticio con las metas propuestas para este periodo y su referencia DATO-15.')));
  const id = await h.upload(source, 'Plan.docx');
  for (const [from, to] of [[15, 25], [25, 35]]) {
    const result = (await frames(await h.edit('Cambia «DATO-' + from + '» por «DATO-' + to + '».',
      from === 15 ? [id] : [], 'revision-' + to))).at(-1);
    assert.equal(result.ok, true, result.content);
    assert.equal(result.files.length, 1);
    revisions.push(result.files[0]);
  }

  const { checkWordReview, readWordReview, ERROR } = require('../src/services/document-editor/word-review-source');
  const pin = await checkWordReview(h.prisma, options);
  assert.equal(pin.artifactId, revisions[1].artifactId);
  assert.equal(await checkWordReview(h.prisma, { ...options, files: [id] }), null);
  const materials = [
    [prompt, ['DATO-35']],
    [originalPrompt, ['DATO-15']],
    [compare, ['DATO-15', 'DATO-35']],
    ['¿Qué cambiarías del último Word?', ['DATO-35']],
    ['Revisa el párrafo sin modificar el archivo.', ['DATO-35']],
    ['No cambies nada; solo confirma que lo lees.', ['DATO-35']],
    ['Confírmame si lo lees.', ['DATO-35']],
    ['Confírmame si puedes leerlo.', ['DATO-35']],
  ];
  const generate = (question, key) => h.generate(turn('historical-' + key,
    { prompt: question, webSearchMode: 'auto' }));
  const expectContext = async (question, expected, key) => {
    const before = h.generations.length;
    const response = await generate(question, key);
    assert.equal(response.status, 200, question);
    assertTerminal(parseStream(await response.text()));
    assert.equal(h.generations.length, before + 1);
    assert.equal(h.generations.at(-1).tools, 'none');
    assert.deepEqual(h.generations.at(-1).context.match(/DATO-\d+/g), expected);
  };
  for (const [i, [question, expected]] of materials.entries()) await expectContext(question, expected, i);


  // The word-turn fixture models a different lock query and literal role.
  // Extend only its in-memory store for the worker's existing message pair.
  const messages = h.db.message.findMany;
  h.db.message.findMany = async ({ where, ...rest }) => {
    const roles = where.role?.in;
    if (!roles) return messages({ where, ...rest });
    const { role, ...query } = where;
    return (await messages({ where: query, ...rest })).filter(row => roles.includes(row.role));
  };
  const lock = h.db.$queryRaw;
  h.db.$queryRaw = async (sql, ...args) => {
    const statement = sql.join('?');
    if (/FROM chats/.test(statement)) {
      const [chatId, owner] = args.slice(-2);
      return h.db.chats.has(chatId) && owner === 'owner' ? [{ id: chatId }] : [];
    }
    return lock(sql, ...args);
  };
  // Both the SDK and the network boundary are stubbed by generateHttpApp.
  // The worker in test mode requires opt-in even for the in-memory client.
  process.env.DEEPSEEK_API_KEY = 'offline-constructor-test';
  process.env.AGENT_TASK_LLM_RECOVERY = '1';
  const agent = await h.post('/api/agent/task', {
    chatId: options.chatId, goal: prompt, model: 'deepseek-v4-flash', files: [],
    permission: 'default', scopeMode: 'chat',
    wordReview: { artifactId: revisions[0].artifactId },
  });
  const events = await agent.text();
  assert.equal(agent.status, 200);
  assert.match(events, /attachment_chat_fast_path/);
  assert.equal(agentCalls.length, 1);
  assert.deepEqual(agentCalls[0].match(/DATO-\d+/g), ['DATO-35']);
  assert.equal(h.counts.engine, 2);
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.unexpected, []);

  const denied = { code: ERROR };
  for (const changed of [{ userId: 'other' }, { chatId: 'elsewhere' }, { files: [id] }, { prompt: originalPrompt }]) {
    await assert.rejects(readWordReview(h.prisma, { ...options, ...changed }, pin), denied);
  }
  const withProject = (projectId, fileProject, valid) => ({
    ...h.prisma,
    chat: { findFirst: async () => ({ id: options.chatId, projectId }) },
    project: { findFirst: async ({ where }) => valid && where.userId === 'owner' && where.deletedAt === null
      ? { id: projectId } : null },
    file: { findMany: async query => (await h.prisma.file.findMany(query)).map(row => ({ ...row, projectId: fileProject })) },
  });
  const a = withProject('a', 'a', true);
  const bound = await checkWordReview(a, options);
  assert.match(await readWordReview(a, options, bound), /DATO-35/);
  for (const changed of [withProject('b', 'b', true), withProject('a', 'b', true), withProject('a', 'a', false)]) {
    await assert.rejects(readWordReview(changed, options, bound), denied);
  }

  // Both an unreadable latest binary and missing metadata must stop a review.
  // Neither can silently rebase to the first edit or the original upload.
  const artifactDir = process.env.AGENT_ARTIFACT_DIR;
  const sidecar = path.join(artifactDir, pin.artifactId + '.json');
  const metadata = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
  const binary = path.join(artifactDir, metadata.storedRelPath);
  const good = fs.readFileSync(binary);
  const refused = async (question, key) => {
    const before = { ...h.counts };
    const count = h.generations.length;
    const response = await generate(question, key);
    assert.equal(response.status, 409);
    const notice = await response.json();
    assert.equal(notice.error, ERROR);
    assert.match(notice.message, /No usé otra versión/);
    assert.equal(h.generations.length, count);
    assert.deepEqual(h.counts, before);
  };
  await refused('Revisa la versión anterior del Word sin modificarla.', 'previous');
  await refused('Revisa «Contrato.docx» sin modificar el archivo.', 'named');
  fs.writeFileSync(binary, source);
  await refused(prompt, 'mismatch');
  fs.writeFileSync(binary, good);
  fs.unlinkSync(sidecar);
  await refused(compare, 'missing');
  await expectContext(originalPrompt, ['DATO-15'], 'explicit-original');
  assert.deepEqual(fs.readFileSync((await h.prisma.file.findMany({ where: { id: { in: [id] } } }))[0].path), source);

  // These documents have identical style definitions and ordinary editable
  // body text. Only the second one uses the derived hidden character style.
  for (const hidden of [false, true]) {
    const detail = run('Texto de prueba').replace('<w:rPr>', hidden ? '<w:rPr><w:rStyle w:val="Inherited"/>' : '<w:rPr>');
    const archive = new (require('pizzip'))(word(p(run('Texto DATO-15')) + p(detail)));
    archive.file('word/styles.xml', archive.file('word/styles.xml').asText().replace('</w:styles>',
      '<w:style w:type="character" w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Inherited"><w:basedOn w:val="Hidden"/></w:style></w:styles>'));
    const next = await h.upload(archive.generate({ type: 'nodebuffer' }), 'Estilo-' + hidden + '.docx');
    const result = (await frames(await h.edit('Cambia «DATO-15» por «DATO-35».', [next],
      'style-' + hidden, { sourceVersion: 'attached' }))).at(-1);
    assert.equal(result.ok, true);
    if (hidden) await refused(prompt, 'hidden');
    else await expectContext(prompt, ['DATO-35'], 'visible');
  }
});
