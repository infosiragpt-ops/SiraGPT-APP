'use strict';

/** Whether a chat is the person's own, before a tool reads it or writes there. A turn without a chat has none to check. */
async function isOwnChat(prisma, chatId, userId) {
  if (!chatId) return true;
  return Boolean(await prisma.chat.findFirst({ where: { id: String(chatId), userId, deletedAt: null }, select: { id: true } }));
}

module.exports = { isOwnChat };
