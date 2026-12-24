'use strict';

const { automaticMemoryAllowed } = require('./automatic');

// Also used inside the vault's existing serializable history transaction.
async function lockAutomaticMemory(tx, userId) {
  if (!userId) return false;
  const [user] = await tx.$queryRawUnsafe(
    'SELECT id, settings FROM users WHERE id = $1 FOR SHARE', userId,
  );
  return user?.id === userId && automaticMemoryAllowed(user);
}

// Only the final database mutation belongs here. Finish extraction, network
// calls, embeddings, and any application locks before entering this function.
// FOR SHARE conflicts with the ordinary UPDATE used by /users/settings.
// At READ COMMITTED a waiter sees the winner's updated settings. Other
// readers may proceed and a different owner has an independent lock.
async function commitAutomaticMemory(prisma, userId, write, denied, transaction = null) {
  if (!userId) return denied;
  const commit = async tx => {
    if (!await lockAutomaticMemory(tx, userId)) return denied;
    return write(tx);
  };
  if (transaction) return commit(transaction);
  if (typeof prisma?.$transaction !== 'function') return denied;
  // A failure must never fall through to a second, unguarded mutation.
  return prisma.$transaction(commit, { isolationLevel: 'ReadCommitted', maxWait: 2000, timeout: 5000 });
}

module.exports = { commitAutomaticMemory, lockAutomaticMemory };
