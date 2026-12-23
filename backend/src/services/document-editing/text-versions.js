'use strict';

// Manual edits are immutable text versions. Uploads and binary artifacts are
// never updated here. The per-file lock serializes writers in this route;
// the existing (fileId, version) unique key also covers external producers.
const { createHash } = require('node:crypto');
const { lockVersionFile } = require('./version-lock');

const MAX_TEXT = 2_000_000; // JavaScript UTF-16 code units
const PAGE_SIZE = 30;
const MAX_VERSION = 2_147_483_647; // PostgreSQL Int
const UUID4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const INVALID_TEXT = /[\u0000\uD800-\uDFFF]/u;
// lib/documents/model.ts checkText disallows these additional characters.
// Old rich-text clients can still read their previous rows by version id.
const EDITOR_CONTROLS = '[\u0001-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]';
const INVALID_EDITOR = new RegExp(EDITOR_CONTROLS, 'u');
const TRIM_CHARS = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
const NON_BMP = '[\u{10000}-\u{10FFFF}]';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const manualId = (userId, fileId, requestId) => 'text-' + digest([userId, fileId, requestId.toLowerCase()]);
const validId = value => typeof value === 'string' && value.length > 0 && !INVALID_TEXT.test(value);
const validContent = value => typeof value === 'string' && value.length <= MAX_TEXT &&
  !INVALID_TEXT.test(value) && value.trim().length > 0;
const clip = (text, length) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
const failure = (status, error) => ({ status, body: { error } });
const conflict = (error, latestVersion) => ({ status: 409, body: { error, latestVersion } });
const metadata = ({ id, version, filename, createdAt }) => ({ id, version, filename, createdAt });
const select = {
  id: true, version: true, filename: true, createdAt: true, content: true,
  validationPassed: true, summary: true, createdByChatId: true, artifactId: true, editPlan: true,
};

function parseEdit(body, userId, fileId) {
  if (!validContent(body?.content)) return failure(400, 'invalid_text_content');
  const keyed = Object.hasOwn(body, 'expectedVersion') || Object.hasOwn(body, 'requestId');
  const { expectedVersion, requestId, content } = body;
  if (keyed && INVALID_EDITOR.test(content)) return failure(400, 'invalid_text_content');
  if (keyed && (typeof requestId !== 'string' || !UUID4.test(requestId) ||
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) return failure(400, 'invalid_text_request');
  const chatId = body.chatId == null || body.chatId === '' ? null : body.chatId;
  if (chatId !== null && !validId(chatId)) return failure(400, 'invalid_chat');
  if (body.summary != null && (typeof body.summary !== 'string' || INVALID_TEXT.test(body.summary))) {
    return failure(400, 'invalid_summary');
  }
  const summary = clip(body.summary?.trim() || 'Edición manual desde el editor de documentos', 500);
  const id = keyed ? manualId(userId, fileId, requestId) : undefined;
  const editPlan = { type: 'manual_edit', source: 'chat-document-editor' };
  if (keyed) editPlan.requestHash = digest([expectedVersion, content, chatId, body.summary ?? null]);
  return { content, chatId, id, editPlan, expectedVersion, requestId, summary };
}

async function save(db, { userId, fileId, body }) {
  if (!validId(userId) || !validId(fileId)) return failure(404, 'File not found');
  const edit = parseEdit(body, userId, fileId);
  if (edit.status) return edit;
  const { content, chatId, id, editPlan, expectedVersion, requestId, summary } = edit;
  const response = (row, reused = false) => {
    const version = metadata(row);
    if (!id) Object.assign(version, { summary: row.summary, validationPassed: true, downloadUrl: null });
    return { status: reused ? 200 : 201, body: {
      fileId, ...(id && { requestId }), version, ...(reused && { reused: true }),
    } };
  };

  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async tx => {
        const { file, missing } = await lockVersionFile(tx, { fileId, userId, chatId, manualText: true });
        if (!file) return failure(404, missing === 'chat' ? 'Chat not found' : 'File not found');
        const last = await tx.fileVersion.findFirst({
          where: { fileId }, orderBy: { version: 'desc' }, select: { version: true },
        });
        const latestVersion = last?.version ?? 0;
        if (id) {
          const existing = await tx.fileVersion.findFirst({ where: { id, fileId, userId }, select });
          if (existing) {
            // An exact replay may refer to an older revision after a later
            // save. It must never append the old text again at the new head.
            if (existing.editPlan?.type !== 'manual_edit' || existing.editPlan.requestHash !== editPlan.requestHash ||
                existing.artifactId || existing.validationPassed !== true || existing.version !== expectedVersion + 1 ||
                existing.content !== content || existing.createdByChatId !== chatId || existing.summary !== summary) {
              return conflict('request_id_conflict', latestVersion);
            }
            return response(existing, true);
          }
          if (latestVersion !== expectedVersion) return conflict('version_conflict', latestVersion);
        }
        if (latestVersion >= MAX_VERSION) return conflict('version_conflict', latestVersion);
        const row = await tx.fileVersion.create({
          data: {
            ...(id && { id }), fileId, userId, version: latestVersion + 1, content, summary, editPlan,
            filename: clip(file.originalName || file.filename || 'documento', 255),
            validationPassed: true, artifactId: null, createdByChatId: chatId,
          }, select,
        });
        if (row.content !== content || !row.validationPassed || row.version !== latestVersion + 1 ||
            !row.id || (id && row.id !== id)) throw Error('text_insert_unconfirmed');
        return response(row);
      });
    } catch (error) {
      // PostgreSQL aborts a transaction on unique violations. Reopen under
      // the owner lock to inspect the winner, never retry the INSERT alone.
      if (error?.code !== 'P2002' || attempt >= 2) throw error;
    }
  }
}

async function list(db, { userId, fileId, requestId }) {
  if (!validId(userId) || !validId(fileId)) return failure(404, 'File not found');
  if (requestId !== undefined && (typeof requestId !== 'string' || !UUID4.test(requestId))) {
    return failure(400, 'invalid_text_request');
  }
  const receiptId = requestId ? manualId(userId, fileId, requestId) : null;
  // A single read snapshot binds owner, global revision and receipt. Return
  // no content here, even if a file has hundreds of 2 MB revisions. For the
  // upper half of the size range count non-BMP text as two UTF-16 units.
  const rows = await db.$queryRaw`
    WITH owned AS (
      SELECT id, "userId" FROM files
      WHERE id = ${fileId} AND "userId" = ${userId} AND "deletedAt" IS NULL
    ), manual AS NOT MATERIALIZED (
      SELECT v.id, v.version, v.filename, v."createdAt"
      FROM file_versions v JOIN owned f ON f.id = v."fileId" AND f."userId" = v."userId"
      WHERE v."validationPassed" AND v."artifactId" IS NULL AND v."editPlan"->>'type' = 'manual_edit'
        AND v.content IS NOT NULL AND btrim(v.content, ${TRIM_CHARS}) <> ''
        AND v.content COLLATE "C" !~ ${EDITOR_CONTROLS}
        AND CASE
          WHEN length(v.content) <= 1000000 THEN TRUE
          WHEN length(v.content) > 2000000 THEN FALSE
          ELSE length(regexp_replace(v.content COLLATE "C", ${NON_BMP}, 'xx', 'g')) <= 2000000
        END
    )
    SELECT f.id AS "fileId", COALESCE((SELECT MAX(version) FROM file_versions WHERE "fileId" = f.id), 0)
      AS "latestVersion", page.*
    FROM owned f LEFT JOIN (
      (SELECT * FROM manual ORDER BY version DESC LIMIT ${PAGE_SIZE + 1})
      UNION SELECT * FROM manual WHERE id = ${receiptId}::text
    ) page ON TRUE ORDER BY page.version DESC`;
  if (!rows.length) return failure(404, 'File not found');
  const items = rows.filter(row => row.id).map(metadata);
  return { status: 200, body: {
    fileId, latestVersion: rows[0].latestVersion, versions: items.slice(0, PAGE_SIZE), truncated: items.length > PAGE_SIZE,
    ...(receiptId && { requestId, receipt: items.find(row => row.id === receiptId) || null }),
  } };
}

async function read(db, { userId, fileId, versionId }) {
  if (![userId, fileId, versionId].every(validId)) return failure(404, 'Versión no encontrada');
  const [row] = await db.$queryRaw`
    SELECT v.id, v.version, v.filename, v.content FROM file_versions v
    JOIN files f ON f.id = v."fileId" AND f."userId" = v."userId"
    WHERE f.id = ${fileId} AND f."userId" = ${userId} AND f."deletedAt" IS NULL
      AND v.id = ${versionId} AND v."validationPassed"`;
  if (!row) return failure(404, 'Versión no encontrada');
  if (!validContent(row.content)) return failure(404, 'Esta versión no guarda texto editable');
  return { status: 200, body: { fileId, version: {
    id: row.id, version: row.version, filename: row.filename, content: row.content,
  } } };
}

module.exports = { save, list, read };
