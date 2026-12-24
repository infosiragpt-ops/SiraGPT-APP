'use strict';

const CONTEXT_CODE = 'E_CONTEXT_UNAVAILABLE';

function stopped() {
  return Object.assign(new Error('Generation stopped'), { name: 'AbortError' });
}

// Scope the linked snapshot again at read time. Missing chats can be new,
// but a conversation that was present at admission must still be active.
async function loadConversationContext(prisma, { userId, chatId, existingChat, orgId, signal }) {
  let onAbort;
  try {
    if (signal?.aborted) throw stopped();
    const reads = Promise.all([
      userId && chatId
        ? prisma.chat.findUnique({
            where: { id: chatId, userId, deletedAt: null },
            select: {
              id: true, userId: true, projectId: true, model: true,
              customGpt: {
                where: { deletedAt: null },
                include: { knowledgeFiles: { where: { deletedAt: null } } },
              },
              project: {
                where: { userId, deletedAt: null },
                include: {
                  // Defer automatic facts until the parallel account read
                  // has confirmed the current memory preference.
                  files: { where: { userId, deletedAt: null } },
                  documents: { orderBy: { updatedAt: 'desc' }, take: 40, select: { id: true, title: true, content: true, updatedAt: true } },
                  _count: {
                    select: {
                      files: { where: { userId, deletedAt: null } }, chats: { where: { userId, deletedAt: null } },
                      documents: true,
                    },
                  },
                },
              },
            },
          })
        : null,
      userId
        ? prisma.user.findUnique({
            where: { id: userId },
            select: { name: true, locale: true, preferredTone: true, customInstructions: true, settings: true },
          })
        : null,
      orgId ? prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true } }) : null,
    ]);
    // The Prisma reads can finish after Stop. Observe their settlement but
    // never send the result downstream or wait for it to close the stream.
    const cancelled = signal && new Promise((_, reject) => {
      onAbort = () => reject(stopped());
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    const data = await (cancelled ? Promise.race([cancelled, reads]) : reads);
    if (signal?.aborted) throw stopped();
    if (existingChat && !data[0]) throw new Error('Missing conversation');
    return data;
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw stopped();
    // SQL, provider-like strings and embedded private values must not
    // participate in the error classifier or in the generated SSE payload.
    throw Object.assign(new Error('Conversation context unavailable'), { code: CONTEXT_CODE });
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

module.exports = { loadConversationContext, CONTEXT_CODE };
