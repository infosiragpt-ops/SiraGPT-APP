'use strict';

// Version history for the DocumentEditingService. Each successful surgical
// edit records a FileVersion pointing at the immutable artifact holding the
// edited bytes. The ORIGINAL upload is never mutated, so "restore" is simply
// re-serving an earlier artifact. Best-effort by contract: a versioning
// failure must NEVER fail the edit itself (the user already has the file).

const { lockVersionFile } = require('./version-lock');

// Record a new version. Returns the created row, or null on any failure
// (missing prisma / model / write error) — the caller ignores null.
// `content` (optional, MVP): the edited Markdown for human manual edits. Kept
// optional so existing background-editor callers stay untouched.
async function recordFileVersion(prisma, {
  fileId,
  userId,
  artifactId,
  filename,
  summary = '',
  editPlan = null,
  validationPassed = true,
  createdByChatId = null,
  content = null,
  upload = null,
  signal,
} = {}) {
  // Invalid candidates are never versions. This defensive guard protects
  // callers beyond the source-preserving editor as well as legacy code paths.
  if (!prisma?.fileVersion || !fileId || !userId || validationPassed !== true) return null;
  const delivery = editPlan?.type === 'document_edit';
  const append = async tx => {
    if (delivery) {
      const { file } = await lockVersionFile(tx, { fileId, userId, chatId: createdByChatId });
      if (!file) return null;
      if (upload) {
        const { projectId, path, size, originalName } = upload;
        if (projectId !== file.projectId) return null;
        const same = await tx.file.findFirst({
          where: { id: fileId, userId, deletedAt: null, projectId, path, size, originalName }, select: { id: true },
        });
        if (same?.id !== fileId) return null;
      }
    }
    const last = await tx.fileVersion.findFirst({
      where: { fileId }, orderBy: { version: 'desc' }, select: { version: true },
    });
    const version = (last?.version || 0) + 1;
    if (signal?.aborted || version > 2147483647) return null;
    return tx.fileVersion.create({
      data: {
        fileId, userId, version,
        artifactId: artifactId || null,
        filename: String(filename || 'documento').slice(0, 255),
        summary: summary ? String(summary).slice(0, 2000) : null,
        editPlan: editPlan || undefined,
        validationPassed: true,
        createdByChatId: createdByChatId || null,
        content: content != null ? String(content).slice(0, 2_000_000) : undefined,
      },
    });
  };

  // A PostgreSQL conflict aborts the transaction. Re-open it only for
  // known rollbacks, not after a lost acknowledgement or other I/O error.
  for (let attempt = 0; attempt < 3 && !signal?.aborted; attempt++) {
    try {
      if (!delivery) return await append(prisma);
      return await prisma.$transaction(append, { isolationLevel: 'ReadCommitted' });
    } catch (error) {
      if (error?.code !== 'P2002' && error?.code !== 'P2034') return null;
    }
  }
  return null;
}

// List versions for a file, newest first, scoped to the owner.
async function listFileVersions(prisma, { fileId, userId } = {}) {
  if (!prisma?.fileVersion || !fileId || !userId) return [];
  try {
    return await prisma.fileVersion.findMany({
      where: { fileId, userId, validationPassed: true },
      orderBy: { version: 'desc' },
      select: {
        id: true, version: true, artifactId: true, filename: true,
        summary: true, validationPassed: true, createdByChatId: true, createdAt: true, content: true,
      },
    });
  } catch {
    return [];
  }
}

// Resolve a single version by id, ownership-checked. Returns the row or null.
async function getFileVersion(prisma, { versionId, userId } = {}) {
  if (!prisma?.fileVersion || !versionId || !userId) return null;
  try {
    const row = await prisma.fileVersion.findFirst({ where: { id: versionId, userId, validationPassed: true } });
    return row || null;
  } catch {
    return null;
  }
}

const { restoreFileVersion } = require('./binary-restore');

module.exports = {
  getFileVersion,
  listFileVersions,
  recordFileVersion,
  restoreFileVersion,
};
