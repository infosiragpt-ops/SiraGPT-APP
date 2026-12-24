'use strict';

// The history belongs to the account. A read failure during a mutation must
// never be treated as permission to replace an unknown history with [].
const MAX_REPORTS = 5;
const storageKey = userId => 'memory.consolidation.' + userId;

async function read(db, userId) {
  if (!userId) throw new Error('missing_owner');
  const row = await db.systemSettings.findUnique({ where: { key: storageKey(userId) } });
  if (!row) return [];
  const value = JSON.parse(row.value);
  if (!Array.isArray(value?.reports)) throw new Error('invalid_history');
  return value.reports.slice(0, MAX_REPORTS);
}

async function save(db, userId, reports) {
  if (!userId) throw new Error('missing_owner');
  const key = storageKey(userId);
  const value = JSON.stringify({ reports: reports.slice(0, MAX_REPORTS) });
  await db.systemSettings.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function clear(db, userId) {
  if (!userId) throw new Error('missing_owner');
  await db.systemSettings.deleteMany({ where: { key: storageKey(userId) } });
}

// An empty vault after deletion is not a new account. This receipt carries
// no memory text. It prevents a legacy mirror from replaying forgotten facts
// during the next process startup.
const legacyReceipt = userId => 'memory.legacy-imported.' + userId;
async function wasImported(db, userId) {
  return !!(await db.systemSettings.findUnique({ where: { key: legacyReceipt(userId) }, select: { id: true } }));
}
async function retireLegacy(db, userId) {
  const key = legacyReceipt(userId);
  await db.systemSettings.upsert({ where: { key }, create: { key, value: '1' }, update: { value: '1' } });
}

function atomic(db, operation) {
  // PostgreSQL must arbitrate concurrent writes across instances. The model
  // and other services stay outside this transaction.
  return db.$transaction(operation, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 25000 });
}

module.exports = { read, save, clear, atomic, wasImported, retireLegacy };
