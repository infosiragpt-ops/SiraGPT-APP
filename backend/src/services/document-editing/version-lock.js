'use strict';

// All version writers take locks in the same order, before consulting the
// head. Use separate reads so changes committed during a wait are visible.
// The caller owns the transaction, error mapping, receipt and actual write.
async function lockVersionFile(tx, { fileId, userId, chatId, manualText = false }) {
  const [file] = await tx.$queryRaw`SELECT id, filename, "originalName", "projectId" FROM files
    WHERE id = ${fileId} AND "userId" = ${userId} AND "deletedAt" IS NULL FOR UPDATE`;
  if (file?.id !== fileId) return { missing: 'file' };
  if (file.projectId) {
    const [project] = await tx.$queryRaw`SELECT id FROM projects WHERE id = ${file.projectId}
      AND "userId" = ${userId} AND "deletedAt" IS NULL FOR SHARE`;
    if (project?.id !== file.projectId) return { missing: 'file' };
  }

  // Studio saves manual text by file ID, including project files.
  if (!chatId) return manualText || !file.projectId ? { file } : { missing: 'chat' };
  const [chat] = await tx.$queryRaw`SELECT id, "projectId" FROM chats WHERE id = ${chatId}
    AND "userId" = ${userId} AND "deletedAt" IS NULL FOR SHARE`;
  if (chat?.id !== chatId || chat.projectId !== file.projectId) return { missing: 'chat' };
  return { file };
}

module.exports = { lockVersionFile };
