'use strict';

// Real multipart upload, OOXML edits, history queries and SQL transactions.
// Account, meter and model are fixtures. An independent Prisma client reads
// the durable rows. No external connection, queue or hosted model is used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { backend, load, postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');

test('the owner can read the saved DOCX chain from a separate PostgreSQL client', { timeout: 150_000 }, async t => {
  const start = await postgres(t);
  const { db, client, sql } = await start(t, 'qa_word_history');
  await seedConversation(sql);
  await sql.query(fs.readFileSync(path.join(backend, 'prisma/migrations',
    '20260508140000_add_document_nodes', 'migration.sql'), 'utf8'));
  for (const migration of ['20260703230000_add_file_versions', '20260811000000_add_file_version_content']) {
    await sql.query(fs.readFileSync(path.join(backend, 'prisma/migrations', migration, 'migration.sql'), 'utf8'));
  }
  const observer = client();
  t.after(() => observer.$disconnect());
  const { generateHttpApp, turn, parseStream, assertTerminal } = load('./tests/helpers/generate-http-app');
  const { frames } = load('./tests/helpers/word-http-app');
  const { word, p, run } = load('./tests/helpers/synthetic-word');
  const h = await generateHttpApp(() => {}, { traceDatabase: db });
  t.mock.method(load('./src/services/documentRenderer'), 'isConvertible', () => false);
  try {
    for (const name of ['message', 'chat', 'file', 'fileVersion', 'project', 'agentStep', 'documentAnalysis',
      'documentChunk', 'documentTable', 'documentNode']) h.prisma[name] = db[name];
    h.prisma.$transaction = db.$transaction.bind(db);
    h.prisma.$queryRaw = db.$queryRaw.bind(db);
    const chatId = 'chat-1';
    const userId = 'owner';
    const source = word(p(run('Parte de inspección local para una revisión de texto. Total de la muestra QAX-15.')));
    const id = await h.upload(source, 'Muestra.docx');
    const record = await observer.file.findUnique({ where: { id } });
    assert.equal(record.userId, userId);
    assert.equal(record.originalName, 'Muestra.docx');
    const edits = [];
    for (const [from, to] of [[15, 25], [25, 35]]) {
      const res = await h.edit('Cambia «QAX-' + from + '» por «QAX-' + to + '».',
        from === 15 ? [id] : [], 'docx-review-' + to);
      assert.equal(res.status, 200);
      const frame = (await frames(res)).at(-1);
      assert.equal(frame.ok, true, frame.content || frame.error);
      assert.equal(frame.files.length, 1);
      edits.push(frame.files[0]);
    }
    const messages = () => observer.message.findMany({
      where: { chatId, deletedAt: null }, orderBy: { timestamp: 'asc' },
      select: { role: true, content: true, files: true, id: true },
    });
    const analysis = await observer.documentAnalysis.findUnique({
      where: { fileId: id }, include: { chunks: { orderBy: { ordinal: 'asc' } } },
    });
    assert.equal(analysis?.status, 'ready');
    assert.equal(analysis.userId, userId);
    assert.equal(analysis.chunkCount, analysis.chunks.length);
    assert.match(analysis.chunks.map(c => c.text).join(' '), /QAX-15/);
    const rows = await messages();
    assert.equal(rows.length, 4);
    const cards = rows.filter(r => r.role === 'ASSISTANT').map(r => JSON.parse(r.files)[0]);
    assert.deepEqual(cards.map(r => r.artifactId), edits.map(r => r.artifactId));
    assert.equal(cards[1].validation.documentEdit.sourceFileId, id);
    assert.equal(cards[1].validation.documentEdit.parentArtifactId, cards[0].artifactId);
    assert.equal(cards[1].validation.inputSha256, cards[0].validation.outputSha256);
    assert.notEqual(cards[1].validation.outputSha256, cards[0].validation.outputSha256);
    // The separate binary index points to the actual upload, never an
    // artifact: URL. Only a delivered assistant row can publish a version.
    const versions = () => observer.fileVersion.findMany({ orderBy: { version: 'asc' } });
    const committed = await versions();
    assert.equal(committed.length, 2, 'expected two direct deliveries in history');
    for (const [index, row] of committed.entries()) {
      const card = cards[index];
      assert.equal(row.fileId, id);
      assert.equal(row.version, index + 1);
      assert.equal(row.userId, userId);
      assert.equal(row.createdByChatId, chatId);
      assert.equal(row.artifactId, card.artifactId);
      assert.equal(row.validationPassed, true);
      assert.equal(row.editPlan.messageId, rows[index * 2 + 1].id);
      assert.equal(row.editPlan.type, 'document_edit');
      assert.equal(row.editPlan.inputSha256, card.validation.inputSha256);
      assert.equal(row.editPlan.outputSha256, card.validation.outputSha256);
    }
    const versionPath = '/api/files/' + id + '/versions';
    const list = await h.api(versionPath);
    assert.equal(list.status, 200);
    const listing = await list.json();
    assert.equal(listing.latestVersion, 2);
    assert.deepEqual(listing.versions.map(v => v.id), [committed[1].id, committed[0].id]);
    // Restore changes the index only. The request for the last copy
    // delivered in this chat must still inspect version B, not A.
    const restore = await h.post(versionPath + '/' + committed[0].id + '/restore', {
      expectedVersion: 2, requestId: require('node:crypto').randomUUID(),
    });
    assert.equal(restore.status, 201);
    const restored = await restore.json();
    assert.equal(restored.version.version, 3);
    const recovered = await h.api(restored.version.downloadUrl);
    assert.equal(recovered.status, 200);
    assert.equal(require('node:crypto').createHash('sha256').update(Buffer.from(await recovered.arrayBuffer())).digest('hex'),
      cards[0].validation.outputSha256);
    const afterRestore = await versions();
    assert.deepEqual(afterRestore.slice(0, 2), committed);
    assert.equal(afterRestore[2].artifactId, cards[0].artifactId);
    assert.deepEqual(await messages(), rows);
    const checks = [
      ['Revisa la última versión del Word sin hacer cambios.', ['QAX-35']],
      ['No cambies nada, solo confirma que lo lees.', ['QAX-35']],
      ['Revisa el Word original sin modificar el archivo.', ['QAX-15']],
      ['Compara el Word original con la última copia y señala las diferencias.', ['QAX-15', 'QAX-35']],
    ];
    const { checkWordReview, readWordReview, ERROR } = load('./src/services/document-editor/word-review-source');
    const input = { chatId, userId, files: [], prompt: checks[0][0] };
    const pin = await checkWordReview(observer, input);
    assert.equal(pin.artifactId, edits[1].artifactId);
    const calls = h.generations.length;
    h.control.reply = async ({ send }) => {
      const answer = 'La revisión solicitada ha concluido.';
      send(answer);
      return answer;
    };
    for (const [i, [prompt, expected]] of checks.entries()) {
      const request = turn('word-history-' + i, { chatId, prompt, webSearchMode: 'auto' });
      const response = await h.generate(request);
      assert.equal(response.status, 200);
      assertTerminal(parseStream(await response.text()));
      assert.equal(h.generations.length, calls + i + 1);
      assert.equal(h.generations.at(-1).tools, 'none');
      assert.deepEqual(h.generations.at(-1).context.match(/QAX-\d+/g), expected);
    }
    const saved = await messages();
    assert.equal(saved.length, 12);
    assert.equal(saved.filter(r => r.role === 'ASSISTANT').length, 6);
    assert.ok(saved.slice(4).every(row => !/QAX-/.test(row.content)));
    const before = { ...h.counts };
    for (const wrong of [{ userId: 'other' }, { chatId: 'other-chat' }]) {
      await assert.rejects(readWordReview(observer, { ...input, ...wrong }, pin), { code: ERROR });
    }
    // A recoverable copy was delivered twice. Removing only its index
    // used to edit the first copy or original silently. The exact bytes
    // below are artificial. The new instruction matches all three versions.
    const root = path.join(h.root, 'artifacts');
    const sidecar = path.join(root, pin.artifactId + '.json');
    const indexBytes = fs.readFileSync(sidecar);
    const meta = JSON.parse(indexBytes.toString('utf8'));
    const dataPath = path.resolve(root, meta.storedRelPath);
    assert.ok(dataPath.startsWith(root + path.sep));
    const dataBytes = fs.readFileSync(dataPath);
    const identities = () => fs.readdirSync(root).filter(item => /^[a-f0-9]{16}\.json$/.test(item)).sort();
    assert.deepEqual(identities(), edits.map(e => e.artifactId + '.json').sort());
    const nextInstruction = 'Cambia «Parte de inspección» por «Nota de campo».';
    for (const [fault, change] of [
      ['missing-index', () => fs.unlinkSync(sidecar)],
      ['stale-owner', () => fs.writeFileSync(sidecar, JSON.stringify({ ...meta, ownerUserId: 'other' }))],
      ['wrong-bytes', () => fs.writeFileSync(dataPath, source)],
      ['lost-copy', () => fs.unlinkSync(dataPath)],
    ]) {
      change();
      const key = 'history-follow-' + fault;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const attemptResult = await h.edit(nextInstruction, [], key);
          if (attemptResult.status === 200) await attemptResult.text();
          const effects = {
            status: attemptResult.status,
            extraMessages: (await messages()).length - saved.length,
            quota: h.counts.quota - before.quota,
            engine: h.counts.engine - before.engine,
            usage: h.counts.usage - before.usage,
          };
          assert.deepEqual(effects, { status: 409, extraMessages: 0, quota: 0, engine: 0, usage: 0 }, fault);
          const reason = await attemptResult.json();
          assert.equal(reason.error, 'DOCUMENT_VERSION_UNCERTAIN');
          assert.equal(typeof reason.message, 'string');
          assert.doesNotMatch(reason.message, /QAX-|\.json|\/[\w-]+\/|inspecci[oó]n/i);
        }
        // The receipt describes the previous delivery, not a new edit or
        // proof that its file is currently available. An exact retry must
        // return that same receipt. A different instruction cannot reuse it.
        const previousKey = 'docx-review-35';
        const receipt = await h.api('/api/chats/chat-1/document-edit/receipt', {
          headers: { 'Idempotency-Key': previousKey },
        });
        assert.equal(receipt.status, 200);
        const delivered = await receipt.json();
        assert.equal(delivered.replayed, true);
        assert.deepEqual(delivered.files, [edits[1]]);
        const retry = await h.edit('Cambia «QAX-25» por «QAX-35».', [], previousKey);
        assert.equal(retry.status, 200, fault);
        const replay = (await frames(retry)).at(-1);
        assert.equal(replay.replayed, true);
        assert.deepEqual(replay.files, delivered.files);
        assert.equal(replay.assistantMessageId, delivered.assistantMessageId);
        const mismatch = await h.edit(nextInstruction, [], previousKey);
        assert.equal(mismatch.status, 409);
        assert.equal((await mismatch.json()).error, 'DOCUMENT_EDIT_CONFLICT');
        assert.deepEqual(h.counts, before);
      } finally {
        fs.writeFileSync(sidecar, indexBytes);
        fs.writeFileSync(dataPath, dataBytes);
      }
      assert.deepEqual(await messages(), saved);
      assert.deepEqual(identities(), edits.map(e => e.artifactId + '.json').sort());
    }
    // Changing the owner or moving the original out of the chat's scope
    // also invalidates a reference resolved before the change.
    for (const change of [{ userId: 'other' }, { projectId: 'project-2' }]) {
      await observer.file.update({ where: { id }, data: change });
      await assert.rejects(readWordReview(db, input, pin), { code: ERROR });
      await observer.file.update({ where: { id }, data: { userId, projectId: null } });
    }
    await observer.file.update({ where: { id }, data: { deletedAt: new Date() } });
    await assert.rejects(readWordReview(db, input, pin), { code: ERROR });
    const refused = await h.generate(turn('removed-revision', { prompt: input.prompt, webSearchMode: 'auto' }));
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).error, ERROR);
    assert.deepEqual(await messages(), saved);
    assert.deepEqual(h.counts, before);
    assert.equal(h.generations.length, calls + checks.length);
    assert.equal(h.counts.engine, 2);
    assert.deepEqual(await versions(), afterRestore);
    assert.equal((await h.api(versionPath)).status, 404);
    assert.deepEqual(fs.readFileSync(record.path), source);
    assert.deepEqual(h.unexpected, []);
    assert.deepEqual(h.reads, []);
    t.diagnostic('1 upload, 2 indexed deliveries, 1 restore, 4 tool-free reviews, 12 messages, 8 rejected edits, 4 exact retries and 4 conflicts with no extra effects');
  } finally {
    await h.close();
  }
});
