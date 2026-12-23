'use strict';

// A restored version is an immutable reference. Verify its bytes outside
// the DB lock. Once locked, check the same owner, project and source again
// before assigning a new ordinal. No migration or new public file URL.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { lockVersionFile } = require('./version-lock');

const UUID4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const receiptId = (userId, fileId, key) => 'restore-' + digest([userId, fileId, key.toLowerCase()]);
const failure = (status, code, error) => ({ status, body: { code, error } });
const invalid = () => failure(409, 'DOCUMENT_VERSION_INVALID',
  'No pude verificar la copia seleccionada. Vuelve al historial y elige otra versión.');
const unavailable = () => failure(404, 'DOCUMENT_VERSION_UNAVAILABLE',
  'Esta copia ya no está disponible. Revisa el historial o vuelve a adjuntar el archivo.');
const badRequest = () => failure(400, 'INVALID_VERSION_REQUEST', 'La solicitud de restauración está incompleta.');
const conflict = () => failure(409, 'VERSION_CONFLICT',
  'La versión actual cambió. Actualiza el historial y revisa los cambios antes de restaurar.');
const same = (a, b) => Boolean(a && b && a.id === b.id && a.version === b.version &&
  a.filename === b.filename && a.artifactId === b.artifactId && a.createdByChatId === b.createdByChatId &&
  a.editPlan?.outputSha256 === b.editPlan?.outputSha256);

function fileIdentity(path) {
  if (!path) return null;
  try {
    const file = fs.statSync(path, { bigint: true });
    return [file.dev, file.ino, file.ctimeNs, file.size].join(':');
  } catch { return undefined; }
}

async function verify(source, file, requestedChat) {
  const { artifactDirectory, readArtifactMetadata, hasDocumentEdit, materializeArtifactSource,
    resolveLocalArtifactPath } = require('../agents/artifact-local-source');
  const id = source.artifactId;
  if (!/^[a-f0-9]{16}$/.test(id)) return invalid();
  const dir = artifactDirectory();
  const metadata = readArtifactMetadata(id, dir);
  if (!metadata || metadata.deletedAt || metadata.ownerUserId !== source.userId) return unavailable();
  if (!hasDocumentEdit(metadata) || metadata.id !== id || metadata.filename !== source.filename ||
      metadata.validation.documentEdit?.sourceFileId !== file.id) return invalid();
  const chatId = metadata.chatId ?? null;
  if ((source.createdByChatId && source.createdByChatId !== chatId) ||
      (requestedChat && requestedChat !== chatId)) return invalid();
  const local = resolveLocalArtifactPath(metadata, dir, id);
  const stamp = fileIdentity(local);
  const result = await materializeArtifactSource({ id, artifactDir: dir, ownerUserId: source.userId,
    expectedEditHash: metadata.validation.outputSha256 ?? null });
  if (!result.ok) {
    if (result.code) return failure(result.status, result.code, result.error);
    return unavailable();
  }
  try {
    const outputSha256 = result.contentHash;
    if (!/^[a-f0-9]{64}$/.test(outputSha256) || digest(metadata) !== digest(result.metadata) ||
        (source.editPlan?.outputSha256 !== undefined && source.editPlan.outputSha256 !== outputSha256)) {
      return invalid();
    }
    return { outputSha256, chatId,
      // Only compare small local metadata while holding a write lock.
      current: () => stamp !== undefined && fileIdentity(local) === stamp &&
        digest(readArtifactMetadata(id, dir)) === digest(metadata) };
  } finally { await result.cleanup(); }
}

// Existing unkeyed clients keep their create-once-per-request behavior.
// A modern UI sends both fields. Locking the original also serializes
// manual edits, while the unique (fileId, version) key covers old writers.
async function restoreFileVersion(db, {
  fileId, versionId, userId, createdByChatId = null, requestId, expectedVersion,
} = {}) {
  if (!db?.fileVersion || !fileId || !versionId || !userId) return null;
  const keyed = requestId !== undefined || expectedVersion !== undefined;
  if (keyed && (typeof requestId !== 'string' || !UUID4.test(requestId) ||
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion > 2147483647)) return badRequest();
  if (createdByChatId !== null && (typeof createdByChatId !== 'string' ||
      !createdByChatId.trim() || createdByChatId.length > 256)) return badRequest();
  const sourceWhere = { id: versionId, fileId, userId, validationPassed: true };
  const source = await db.fileVersion.findFirst({ where: sourceWhere });
  if (!source?.artifactId || source.validationPassed !== true || source.content != null ||
      source.userId !== userId || source.fileId !== fileId) return null;
  const file = await db.file.findFirst({ where: { id: fileId, userId, deletedAt: null },
    select: { id: true, projectId: true } });
  if (!file) return null;
  const proof = await verify(source, file, createdByChatId);
  if (proof.status) return proof;
  const { outputSha256, chatId } = proof;
  const id = keyed ? receiptId(userId, fileId, requestId) : null;
  const requestHash = keyed ? digest([versionId, expectedVersion, createdByChatId]) : null;
  const editPlan = { type: 'restore', sourceVersionId: versionId, sourceVersion: source.version,
    outputSha256, ...(id ? { requestHash } : {}) };
  const summary = ('Restaurada desde la versión ' + source.version +
    (source.summary ? ': ' + source.summary : '')).slice(0, 2000).replace(/[\uD800-\uDBFF]$/, '');

  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async tx => {
        const { file: current } = await lockVersionFile(tx, { fileId, userId, chatId });
        if (!current || current.projectId !== file.projectId) return null;
        const [pinned] = await tx.$queryRaw`SELECT id, version, filename, "artifactId", "createdByChatId", "editPlan"
          FROM file_versions WHERE id = ${versionId} AND "fileId" = ${fileId} AND "userId" = ${userId}
            AND "validationPassed" AND content IS NULL FOR SHARE`;
        if (!same(pinned, source) || !proof.current()) return invalid();
        if (id) {
          const old = await tx.fileVersion.findFirst({ where: { id, fileId, userId } });
          if (old) {
            if (old.editPlan?.type !== 'restore' || old.editPlan.requestHash !== requestHash ||
                old.editPlan.sourceVersionId !== versionId || old.editPlan.sourceVersion !== source.version ||
                old.editPlan.outputSha256 !== outputSha256 || old.artifactId !== source.artifactId ||
                old.version !== expectedVersion + 1 || old.filename !== source.filename ||
                old.createdByChatId !== chatId || !old.validationPassed || old.content != null) return conflict();
            return { source, restored: old, reused: true };
          }
        }
        const last = await tx.fileVersion.findFirst({ where: { fileId }, orderBy: { version: 'desc' },
          select: { version: true } });
        if (!last || last.version >= 2147483647 || (keyed && last.version !== expectedVersion)) return conflict();
        const restored = await tx.fileVersion.create({ data: {
          ...(id ? { id } : {}), version: last.version + 1, fileId, userId, artifactId: source.artifactId,
          filename: source.filename, summary, editPlan, validationPassed: true, createdByChatId: chatId,
        } });
        if (!restored?.id || (id && restored.id !== id) || restored.version !== last.version + 1 ||
            restored.artifactId !== source.artifactId || !restored.validationPassed) throw Error('restore_not_confirmed');
        return { source, restored };
      });
    } catch (error) {
      if (error?.code !== 'P2002' || attempt >= 2) throw error;
    }
  }
}


// Return the current ordinal and the matching receipt in one read snapshot.
// Do not fetch manual body text, paths or full editing instructions.
async function history(db, { fileId, userId, restoreRequestId }) {
  if (restoreRequestId !== undefined && (typeof restoreRequestId !== 'string' || !UUID4.test(restoreRequestId))) {
    return badRequest();
  }
  const lookup = restoreRequestId ? receiptId(userId, fileId, restoreRequestId) : null;
  const rows = await db.$queryRaw`
    SELECT v.id, v.version, v.filename, v.summary, v."validationPassed", v."createdAt", v."artifactId",
      CASE WHEN v.id=${lookup} AND v."editPlan"->>'type'='restore'
           THEN v."editPlan"->>'sourceVersionId' END AS "sourceVersionId"
    FROM files f LEFT JOIN file_versions v ON v."fileId"=f.id AND v."userId"=f."userId"
    WHERE f.id=${fileId} AND f."userId"=${userId} AND f."deletedAt" IS NULL
    ORDER BY v.version DESC`;
  if (!rows.length) return null;
  const versions = [];
  let restoreReceipt = null;
  for (const row of rows) {
    if (!row.id || !row.validationPassed) continue;
    const { sourceVersionId, artifactId, ...version } = row;
    const downloadUrl = typeof artifactId === 'string' && /^[a-f0-9]{6,40}$/.test(artifactId)
      ? '/api/agent/artifact/' + artifactId : null;
    versions.push({ ...version, ...(downloadUrl ? { artifactId } : {}), downloadUrl });
    if (downloadUrl && row.id === lookup && sourceVersionId) restoreReceipt = { versionId: row.id, sourceVersionId };
  }
  return { status: 200, body: { fileId, latestVersion: rows[0].version ?? 0, versions,
    ...(lookup ? { restoreReceipt } : {}) } };
}

module.exports = { restoreFileVersion, history };
