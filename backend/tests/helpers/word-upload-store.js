'use strict';

// Shared in-memory storage boundary for offline multipart upload tests.
function installInMemoryPrisma(prisma) {
  const files = new Map();
  const versions = [];
  const analyses = new Map();
  const chunks = [];
  const tables = [];
  const restores = [];
  const sessionId = require('node:crypto').randomUUID();
  let fileCounter = 0;
  let versionCounter = 0;
  let analysisCounter = 0;

  const patch = (target, key, replacement) => {
    const original = target[key];
    target[key] = replacement;
    restores.push(() => { target[key] = original; });
  };
  const matches = (row, where = {}) => {
    if (where.id && typeof where.id === 'string' && row.id !== where.id) return false;
    if (where.id?.in && !where.id.in.map(String).includes(String(row.id))) return false;
    // Receipt admission looks for IDs in one upload key's inclusive range.
    if (typeof where.id?.gte === 'string' && String(row.id) < where.id.gte) return false;
    if (typeof where.id?.lte === 'string' && String(row.id) > where.id.lte) return false;
    if (typeof where.id?.startsWith === 'string' && !String(row.id).startsWith(where.id.startsWith)) return false;
    if (where.userId && String(row.userId) !== String(where.userId)) return false;
    if (where.deletedAt === null && row.deletedAt != null) return false;
    if (where.fileId && String(row.fileId) !== String(where.fileId)) return false;
    if (where.validationPassed !== undefined && row.validationPassed !== where.validationPassed) return false;
    return true;
  };

  patch(prisma.file, 'create', async ({ data }) => {
    const now = new Date();
    const row = { id: `http-upload-${sessionId}-${++fileCounter}`, createdAt: now, updatedAt: now, ...data };
    files.set(row.id, row);
    return { ...row };
  });
  patch(prisma.file, 'update', async ({ where, data }) => {
    const current = files.get(String(where.id));
    if (!current) throw new Error('file not found');
    const next = { ...current, ...data, updatedAt: new Date() };
    files.set(next.id, next);
    return { ...next };
  });
  patch(prisma.file, 'updateMany', async ({ where = {}, data = {} } = {}) => {
    let count = 0;
    for (const [id, row] of files.entries()) {
      if (matches(row, where)) {
        files.set(id, { ...row, ...data, updatedAt: new Date() });
        count += 1;
      }
    }
    return { count };
  });
  patch(prisma.file, 'findMany', async ({ where = {} } = {}) => (
    Array.from(files.values()).filter((row) => matches(row, where)).map((row) => ({ ...row }))
  ));
  patch(prisma.file, 'findFirst', async ({ where = {} } = {}) => {
    const row = Array.from(files.values()).find((candidate) => matches(candidate, where));
    return row ? { ...row } : null;
  });
  patch(prisma.file, 'findUnique', async ({ where = {} } = {}) => {
    const row = files.get(String(where.id));
    return row ? { ...row } : null;
  });
  patch(prisma.file, 'count', async ({ where = {} } = {}) => (
    Array.from(files.values()).filter((row) => matches(row, where)).length
  ));

  patch(prisma.fileVersion, 'findFirst', async ({ where = {}, orderBy } = {}) => {
    let found = versions.filter((row) => matches(row, where));
    if (orderBy?.version === 'desc') found = found.sort((a, b) => b.version - a.version);
    return found[0] ? { ...found[0] } : null;
  });
  patch(prisma.fileVersion, 'findMany', async ({ where = {}, orderBy } = {}) => {
    let found = versions.filter((row) => matches(row, where));
    if (orderBy?.version === 'desc') found = found.sort((a, b) => b.version - a.version);
    return found.map((row) => ({ ...row }));
  });
  patch(prisma.fileVersion, 'create', async ({ data }) => {
    const row = { id: `http-version-${++versionCounter}`, createdAt: new Date(), ...data };
    versions.push(row);
    return { ...row };
  });

  patch(prisma.documentAnalysis, 'findUnique', async ({ where = {} } = {}) => {
    const row = analyses.get(String(where.fileId));
    return row ? { ...row } : null;
  });
  patch(prisma.documentAnalysis, 'findFirst', async ({ where = {} } = {}) => {
    const row = Array.from(analyses.values()).find((candidate) => matches(candidate, where));
    return row ? { ...row } : null;
  });
  patch(prisma.documentAnalysis, 'upsert', async ({ where, create, update }) => {
    const existing = analyses.get(String(where.fileId));
    const row = existing
      ? { ...existing, ...update, updatedAt: new Date() }
      : { id: `http-analysis-${++analysisCounter}`, createdAt: new Date(), updatedAt: new Date(), ...create };
    analyses.set(String(row.fileId), row);
    return { ...row };
  });

  patch(prisma.documentChunk, 'deleteMany', async ({ where = {} } = {}) => {
    for (let index = chunks.length - 1; index >= 0; index -= 1) {
      if (!where.analysisId || chunks[index].analysisId === where.analysisId) chunks.splice(index, 1);
    }
    return { count: 0 };
  });
  patch(prisma.documentChunk, 'createMany', async ({ data = [] }) => {
    chunks.push(...data.map((row, index) => ({ id: `http-chunk-${chunks.length + index + 1}`, ...row })));
    return { count: data.length };
  });
  patch(prisma.documentChunk, 'findMany', async ({ where = {}, take } = {}) => (
    chunks.filter((row) => !where.analysisId || row.analysisId === where.analysisId).slice(0, take || chunks.length)
  ));
  patch(prisma.documentTable, 'deleteMany', async ({ where = {} } = {}) => {
    for (let index = tables.length - 1; index >= 0; index -= 1) {
      if (!where.analysisId || tables[index].analysisId === where.analysisId) tables.splice(index, 1);
    }
    return { count: 0 };
  });
  patch(prisma.documentTable, 'createMany', async ({ data = [] }) => {
    tables.push(...data.map((row, index) => ({ id: `http-table-${tables.length + index + 1}`, ...row })));
    return { count: data.length };
  });
  patch(prisma.documentTable, 'findMany', async ({ where = {}, take } = {}) => (
    tables.filter((row) => !where.analysisId || row.analysisId === where.analysisId).slice(0, take || tables.length)
  ));
  patch(prisma, '$transaction', async (operationsOrCallback) => (
    typeof operationsOrCallback === 'function'
      ? operationsOrCallback(prisma)
      : Promise.all(operationsOrCallback)
  ));

  patch(prisma.generatedArtifact, 'findMany', async () => []);
  patch(prisma.message, 'findMany', async () => []);

  return {
    files,
    versions,
    restore() {
      for (const restore of restores.reverse()) restore();
    },
  };
}

module.exports = { installInMemoryPrisma };
