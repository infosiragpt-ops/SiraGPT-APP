'use strict';

// FileVersion history for the DocumentEditingService: each edit records an
// immutable version; the original upload is never mutated; best-effort so a
// versioning failure never breaks the edit.

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const {
  getFileVersion,
  listFileVersions,
  recordFileVersion,
  restoreFileVersion,
} = require('../src/services/document-editing/versioning');

// In-memory fake of the subset of prisma.fileVersion the service uses.
function makeFakePrisma({ failCreate = false } = {}) {
  const rows = [];
  let auto = 0;
  return {
    _rows: rows,
    fileVersion: {
      async findFirst({ where, orderBy, select } = {}) {
        let match = rows.filter((r) => (!where?.fileId || r.fileId === where.fileId)
          && (!where?.userId || r.userId === where.userId)
          && (!where?.id || r.id === where.id)
          && (where?.validationPassed === undefined || r.validationPassed === where.validationPassed));
        if (orderBy?.version === 'desc') match = match.sort((a, b) => b.version - a.version);
        return match[0] || null;
      },
      async findMany({ where, orderBy } = {}) {
        let match = rows.filter((r) => (!where?.fileId || r.fileId === where.fileId)
          && (!where?.userId || r.userId === where.userId)
          && (where?.validationPassed === undefined || r.validationPassed === where.validationPassed));
        if (orderBy?.version === 'desc') match = match.sort((a, b) => b.version - a.version);
        return match;
      },
      async create({ data }) {
        if (failCreate) { const e = new Error('boom'); throw e; }
        if (rows.some((r) => r.fileId === data.fileId && r.version === data.version)) {
          const e = new Error('unique'); e.code = 'P2002'; throw e;
        }
        const row = { id: `fv_${++auto}`, createdAt: new Date(), ...data };
        rows.push(row);
        return row;
      },
    },
  };
}

describe('versioning', () => {
  test('records monotonic versions 1..N per file', async () => {
    const prisma = makeFakePrisma();
    const v1 = await recordFileVersion(prisma, { fileId: 'file-a', userId: 'u1', artifactId: 'art1', filename: 'x_editado.docx', summary: 'recolor' });
    const v2 = await recordFileVersion(prisma, { fileId: 'file-a', userId: 'u1', artifactId: 'art2', filename: 'x_editado2.docx', summary: 'texto' });
    const other = await recordFileVersion(prisma, { fileId: 'file-b', userId: 'u1', artifactId: 'art3', filename: 'y.xlsx' });
    assert.equal(v1.version, 1);
    assert.equal(v2.version, 2);
    assert.equal(other.version, 1, 'per-file counter is independent');
  });

  test('document deliveries re-lock before retrying rolled-back writes and never retry an uncertain commit', async () => {
    const input = { fileId: 'file-a', userId: 'u1', createdByChatId: 'chat-1', filename: 'copy.docx',
      artifactId: 'a10bba0aaca11a40', editPlan: { type: 'document_edit' } };
    for (const conflict of [true, false]) {
      const db = makeFakePrisma();
      const events = [];
      let attempts = 0;
      db.$transaction = async work => {
        const n = ++attempts;
        const row = await work({
          async $queryRaw(parts, id, owner) {
            assert.equal(owner, 'u1');
            const sql = parts.join('?');
            if (sql.includes('FROM files')) {
              assert.match(sql, /FOR UPDATE/);
              events.push('lock ' + id);
            } else {
              assert.match(sql, /FROM chats[\s\S]*FOR SHARE/);
              events.push('scope ' + id);
            }
            return [{ id, projectId: null }];
          },
          fileVersion: {
            async findFirst() { return { version: n - 1 }; },
            async create(query) {
              events.push('write ' + query.data.version);
              if (conflict && n < 3) throw Object.assign(Error('rolled back'), { code: n === 1 ? 'P2002' : 'P2034' });
              return db.fileVersion.create(query);
            },
          },
        });
        if (!conflict) throw new Error('acknowledgement lost after commit');
        return row;
      };
      const result = await recordFileVersion(db, input);
      const expected = conflict ? [1, 2, 3] : [1];
      assert.equal(attempts, expected.length);
      assert.deepEqual(events, expected.flatMap(n => ['lock file-a', 'scope chat-1', 'write ' + n]));
      assert.equal(db._rows.length, 1);
      assert.equal(db._rows[0].version, expected.at(-1));
      assert.equal(result?.version ?? null, conflict ? 3 : null);
    }
  });

  test('manual text may omit chat while direct deliveries lock the active project, chat and receipt', async () => {
    const { save } = require('../src/services/document-editing/text-versions');
    const { indexDelivery } = require('../src/services/document-editing/index-delivery');
    const db = makeFakePrisma();
    const fileId = 'notes', userId = 'owner', chatId = 'mine', projectId = 'north';
    const turn = { userId, chatId, idempotencyKey: 'direct-key' };
    const message = { id: 'reply', role: 'ASSISTANT', chatId,
      metadata: { source: 'document-editor', idempotencyKey: turn.idempotencyKey, documentResult: { ok: true } },
      files: [{ type: 'doc', artifactId: 'f'.repeat(16), filename: 'Notas.docx', validation: {
        passed: true, inputSha256: 'a'.repeat(64), outputSha256: 'b'.repeat(64), documentEdit: { sourceFileId: fileId },
      } }],
    };
    const locks = [];
    let active = true, linked = true;
    db.$transaction = work => work(db);
    db.$queryRaw = async (parts, id, scope) => {
      const query = parts.join('?');
      const table = query.match(/FROM (\w+)/)[1];
      locks.push(table);
      assert.match(query, table === 'files' ? /FOR UPDATE/ : /FOR SHARE/);
      assert.equal(scope, table === 'messages' ? chatId : userId);
      if (table === 'files') return [{ id: fileId, projectId, originalName: 'Notas.docx' }];
      if (table === 'projects') return active && id === projectId ? [{ id }] : [];
      if (table === 'chats') return [{ id, projectId: id === chatId ? projectId : 'south' }];
      if (table === 'messages') return linked && id === message.id ? [{ id }] : [];
      throw Error('unexpected read');
    };
    const manual = body => save(db, { fileId, userId, body: { content: 'Nota', ...body } });
    assert.equal((await manual({})).status, 201);
    assert.deepEqual(locks.splice(0), ['files', 'projects']);
    assert.equal((await manual({ chatId: 'another' })).status, 404);
    active = false;
    assert.equal((await manual({})).status, 404);
    await indexDelivery(db, turn, message);
    active = true;
    linked = false;
    await indexDelivery(db, turn, message);
    assert.equal(db._rows.length, 1);
    linked = true;
    locks.length = 0;
    await indexDelivery(db, turn, message);
    assert.deepEqual(locks, ['files', 'projects', 'chats', 'messages']);
    await indexDelivery(db, turn, message);
    assert.deepEqual(db._rows.map(row => [row.version, row.createdByChatId]), [[1, null], [2, chatId]]);
  });

  test('listFileVersions returns newest-first, ownership-scoped', async () => {
    const prisma = makeFakePrisma();
    await recordFileVersion(prisma, { fileId: 'file-a', userId: 'u1', artifactId: 'a', filename: 'a.docx' });
    await recordFileVersion(prisma, { fileId: 'file-a', userId: 'u1', artifactId: 'b', filename: 'b.docx' });
    await recordFileVersion(prisma, { fileId: 'file-a', userId: 'other', artifactId: 'c', filename: 'c.docx' });
    const list = await listFileVersions(prisma, { fileId: 'file-a', userId: 'u1' });
    assert.equal(list.length, 2, 'only the owner\'s versions');
    assert.deepEqual(list.map((v) => v.version), [2, 1]);
  });

  test('getFileVersion enforces ownership', async () => {
    const prisma = makeFakePrisma();
    const v = await recordFileVersion(prisma, { fileId: 'file-a', userId: 'u1', artifactId: 'a', filename: 'a.docx' });
    assert.ok(await getFileVersion(prisma, { versionId: v.id, userId: 'u1' }));
    assert.equal(await getFileVersion(prisma, { versionId: v.id, userId: 'intruder' }), null);
  });

  test('invalid candidates are neither recorded nor exposed as versions', async () => {
    const prisma = makeFakePrisma();
    const rejected = await recordFileVersion(prisma, {
      fileId: 'file-a', userId: 'u1', artifactId: 'invalid-new', filename: 'invalid.docx', validationPassed: false,
    });
    assert.equal(rejected, null);
    assert.equal(prisma._rows.length, 0, 'a failed validation must not create a version row');

    prisma._rows.push({
      id: 'legacy-invalid', fileId: 'file-a', userId: 'u1', version: 7,
      artifactId: 'legacy-invalid-artifact', filename: 'legacy-invalid.docx',
      validationPassed: false, createdAt: new Date(),
    });
    assert.deepEqual(await listFileVersions(prisma, { fileId: 'file-a', userId: 'u1' }), []);
    assert.equal(await getFileVersion(prisma, { versionId: 'legacy-invalid', userId: 'u1' }), null);
    assert.equal(await restoreFileVersion(prisma, {
      fileId: 'file-a', versionId: 'legacy-invalid', userId: 'u1',
    }), null);
    assert.equal(prisma._rows.length, 1, 'restoring a legacy invalid row must not create a new head');
  });

  test('restore creates a new head pointing at the selected immutable artifact', async t => {
    const prisma = makeFakePrisma();
    const fs = require('node:fs');
    const path = require('node:path');
    const { createHash } = require('node:crypto');
    const { word, p, run } = require('./helpers/synthetic-word');
    const bytes = word(p(run('Versión revisada')));
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'restore-example-'));
    const prior = process.env.AGENT_ARTIFACT_DIR;
    process.env.AGENT_ARTIFACT_DIR = root;
    t.after(() => {
      if (prior === undefined) delete process.env.AGENT_ARTIFACT_DIR;
      else process.env.AGENT_ARTIFACT_DIR = prior;
      fs.rmSync(root, { recursive: true, force: true });
    });
    const artifactId = 'a10bba0aaca11a40';
    const storedRelPath = artifactId + '-tesis.docx';
    fs.writeFileSync(path.join(root, storedRelPath), bytes);
    fs.writeFileSync(path.join(root, artifactId + '.json'), JSON.stringify({
      id: artifactId, filename: 'tesis.docx', sizeBytes: bytes.length, storedRelPath,
      ownerUserId: 'u1', chatId: 'chat-1', validation: { passed: true,
        outputSha256: createHash('sha256').update(bytes).digest('hex'), documentEdit: { sourceFileId: 'file-a' } },
    }));
    // This unit fixture models the locked rows. Concurrent transactions,
    // ownership changes and post-commit failures run in file-restore-postgres.
    const file = { id: 'file-a', projectId: null };
    prisma.file = { findFirst: async () => file };
    prisma.$transaction = work => work(prisma);
    prisma.$queryRaw = async sql => {
      if (sql[0].includes('FROM files')) return [file];
      if (sql[0].includes('FROM chats')) return [{ id: 'chat-1', projectId: null }];
      if (sql[0].includes('FROM file_versions')) return [prisma._rows[0]];
      throw Error('unexpected query');
    };
    const first = await recordFileVersion(prisma, {
      fileId: 'file-a', userId: 'u1', artifactId, filename: 'tesis.docx', summary: 'Versión revisada',
    });
    await recordFileVersion(prisma, {
      fileId: 'file-a', userId: 'u1', artifactId: 'artifact-second-edit', filename: 'tesis.docx', summary: 'Cambios posteriores',
    });

    const result = await restoreFileVersion(prisma, {
      fileId: 'file-a', versionId: first.id, userId: 'u1', createdByChatId: 'chat-1',
    });

    assert.equal(result.source.version, 1);
    assert.equal(result.restored.version, 3);
    assert.equal(result.restored.artifactId, artifactId);
    assert.equal(result.restored.editPlan.type, 'restore');
    assert.match(result.restored.summary, /Restaurada desde la versión 1/);
    assert.equal(await restoreFileVersion(prisma, {
      fileId: 'file-a', versionId: first.id, userId: 'intruder',
    }), null);
  });

  test('best-effort: create failure returns null, never throws', async () => {
    const prisma = makeFakePrisma({ failCreate: true });
    assert.equal(await recordFileVersion(prisma, { fileId: 'f', userId: 'u', filename: 'x' }), null);
  });

  test('no-op when prisma lacks the fileVersion model (pre-migration safety)', async () => {
    assert.equal(await recordFileVersion({}, { fileId: 'f', userId: 'u', filename: 'x' }), null);
    assert.deepEqual(await listFileVersions({}, { fileId: 'f', userId: 'u' }), []);
  });
});
