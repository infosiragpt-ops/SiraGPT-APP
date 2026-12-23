'use strict';

const { automaticMemoryAllowed } = require('../memory/automatic');

// Explicit project instructions, files and notes are available independently
// of learned facts. Never pass automatic facts to the file/RAG pipeline.
function projectTurn(chat, userId, chatId) {
  const linked = chat?.project;
  if (!userId || !chatId || chat?.id !== chatId || chat.userId !== userId || chat.deletedAt ||
      !linked?.id || linked.id !== chat.projectId || linked.userId !== userId || linked.deletedAt) return null;
  const files = (linked.files || []).filter(f => f.userId === userId && f.projectId === linked.id && !f.deletedAt);
  const project = { ...linked, files, memories: [], _count: { ...linked._count, memories: 0 } };
  const receipt = {
    userId, chatId, projectId: project.id, updatedAt: project.updatedAt,
    fileIds: files.map(f => f.id), factIds: [],
    documents: Object.fromEntries((project.documents || []).map(d => [d.id, d.updatedAt.getTime()])),
  };
  return { project, receipt };
}

// Query only once the authenticated profile, request and lease permit it.
// Project facts have immutable IDs (insert or delete only). Keep just their
// IDs in the receipt, never a second copy of the content or a permission.
async function readFacts(db, receipt) {
  const { projectId, userId, chatId } = receipt;
  return db.projectMemory.findMany({
    where: { projectId, project: { is: {
      userId, deletedAt: null, chats: { some: { id: chatId, userId, deletedAt: null } },
    } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 30,
    select: { id: true, fact: true },
  });
}

// One fresh statement per hand-off for the account, active chat, project
// revision, selected files/notes and any facts placed in the prompt. New
// facts are fine, a missing source isn't. No project query on ordinary chat.
// The final transaction also serializes the per-project dedup + cap and
// holds all inputs against edits/deletion until the insert has committed.
// All values are bound parameters. Only fixed lock clauses vary here.
async function currentProjectTurn(db, receipt, { automatic = true, source = null, writing = false } = {}) {
  if (!receipt?.userId || !receipt.chatId || !receipt.projectId || !receipt.updatedAt) return false;
  const { userId, chatId, projectId, fileIds, documents } = receipt;
  const facts = automatic ? receipt.factIds : [];
  if (!Array.isArray(facts) || (writing && (!automatic || !source))) return false;
  if (source && (!source.userMessageId || !source.assistantMessageId || !source.question || !source.answer)) return false;
  const lock = writing ? 'FOR SHARE' : '';
  const [row] = await db.$queryRawUnsafe(`
    SELECT u.id AS "userId", c.id AS "chatId", p.id AS "projectId", p."updatedAt", u.settings,
      ARRAY(SELECT f.id FROM files f WHERE f."projectId" = p.id AND f."userId" = u.id
            AND f."deletedAt" IS NULL AND f.id = ANY($4::text[]) ${lock}) AS files,
      ARRAY(SELECT m.id FROM project_memories m WHERE m."projectId" = p.id
            AND m.id = ANY($5::text[]) ${lock}) AS memories,
      ARRAY(SELECT d.id FROM project_documents d WHERE d."projectId" = p.id
            AND d.id = ANY($6::text[]) AND (EXTRACT(epoch FROM d."updatedAt") * 1000)::bigint
              = ($7::jsonb ->> d.id)::bigint ${lock}) AS documents
    FROM chats c JOIN projects p ON p.id = c."projectId" AND p."userId" = c."userId"
    JOIN users u ON u.id = c."userId"
    WHERE u.id = $1 AND c.id = $2 AND p.id = $3 AND c."deletedAt" IS NULL AND p."deletedAt" IS NULL
      AND ($8::text IS NULL OR (
        EXISTS (SELECT 1 FROM messages q WHERE q.id = $8 AND q."chatId" = c.id AND q.role = 'USER'
          AND q."deletedAt" IS NULL AND encode(sha256(convert_to(q.content, 'UTF8')), 'hex') = $9 ${lock})
        AND EXISTS (SELECT 1 FROM messages a WHERE a.id = $10 AND a."chatId" = c.id AND a.role = 'ASSISTANT'
          AND a."deletedAt" IS NULL AND encode(sha256(convert_to(a.content, 'UTF8')), 'hex') = $11 ${lock})
      ))
    ${writing ? 'FOR SHARE OF u, c FOR UPDATE OF p' : ''}`,
    userId, chatId, projectId, fileIds, facts, Object.keys(documents), JSON.stringify(documents),
    source?.userMessageId ?? null, source?.question ?? null, source?.assistantMessageId ?? null, source?.answer ?? null,
  );
  return row?.userId === userId && row.chatId === chatId && row.projectId === projectId &&
    row.updatedAt.getTime() === receipt.updatedAt.getTime() &&
    row.files.length === fileIds.length && row.documents.length === Object.keys(documents).length &&
    row.memories.length === facts.length && (!automatic || automaticMemoryAllowed(row));
}

module.exports = { projectTurn, readFacts, currentProjectTurn };
