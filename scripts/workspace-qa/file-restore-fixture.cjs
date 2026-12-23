'use strict';

// A disposable original, two real synthetic DOCX files, and the same
// per-owner version rows in the HTTP/PG and browser/PG scenarios.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { load } = require('./private-store.cjs');
const { createTextTables } = require('./file-text-tables.cjs');
const { word, p, run } = load('./tests/helpers/synthetic-word');
const { storedArtifactIdentity } = load('./src/services/agents/artifact-identity');
const { recordFileVersion } = load('./src/services/document-editing/versioning');

async function createRestoreFixture(t, sql, db) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-restore-'));
  const old = process.env.AGENT_ARTIFACT_DIR;
  process.env.AGENT_ARTIFACT_DIR = root;
  t.after(() => {
    if (old === undefined) delete process.env.AGENT_ARTIFACT_DIR;
    else process.env.AGENT_ARTIFACT_DIR = old;
    fs.rmSync(root, { recursive: true, force: true });
  });
  await createTextTables(sql);
  await sql.query(`
    INSERT INTO files (id, "userId", filename, "originalName", "extractedText")
      VALUES ('notes','owner','notes.docx','Notas.docx','Original'), ('twin','owner','twin.docx','Notas.docx','Otro');
    INSERT INTO chats (id, "userId") VALUES ('mine', 'owner'), ('foreign', 'peer'), ('second', 'owner');
    INSERT INTO projects (id, "userId") VALUES ('project', 'owner');
  `);
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const files = [];
  const source = word(p(run('Original')));
  for (const label of ['Primero', 'Segundo']) {
    const bytes = word(p(run(label)));
    const base = { filename: label + '.docx', chatId: 'mine', ownerUserId: 'owner' };
    const identity = storedArtifactIdentity(base);
    identity.update(bytes);
    const id = identity.finish();
    const outputSha256 = hash(bytes);
    const metadata = { ...base, id, format: 'docx', sizeBytes: bytes.length, storedRelPath: id + '-' + base.filename,
      validation: { passed: true, inputSha256: hash(source), outputSha256,
        documentEdit: { sourceFileId: 'notes', sourceFilename: 'Notas.docx', parentArtifactId: null } } };
    const index = path.join(root, id + '.json');
    const data = path.join(root, metadata.storedRelPath);
    fs.writeFileSync(index, JSON.stringify(metadata));
    fs.writeFileSync(data, bytes);
    const row = await recordFileVersion(db, { fileId: 'notes', userId: 'owner', filename: base.filename,
      artifactId: id, createdByChatId: base.chatId, editPlan: { type: 'document_edit', outputSha256 } });
    assert.ok(row);
    files.push({ row, metadata, index, data, bytes });
  }
  return files;
}

module.exports = { createRestoreFixture };
