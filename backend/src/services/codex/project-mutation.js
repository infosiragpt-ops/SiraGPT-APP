'use strict';

// Call after acquiring the per-project advisory lock. A project could have
// been archived or transferred while this operation was waiting. Holding a
// shared row lock until the end of the transaction also orders the runner
// operation with lifecycle updates that do not use that advisory lock.
async function lockOwnedProject(db, projectId, userId, lookup) {
  if (!projectId || !userId) return false;
  if (typeof db?.$queryRaw === 'function') {
    const rows = await db.$queryRaw`
      SELECT "id" FROM "codex_projects"
      WHERE "id" = ${projectId} AND "userId" = ${userId} AND "deletedAt" IS NULL
      FOR SHARE
    `;
    return rows.length === 1 && rows[0].id === projectId;
  }
  // Lightweight/in-memory adapters may only implement a scoped read.
  const project = lookup ? await lookup() : await db.codexProject.findFirst({
    where: { id: projectId, userId, deletedAt: null }, select: { id: true },
  });
  return project?.id === projectId;
}

module.exports = { lockOwnedProject };
