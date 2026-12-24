'use strict';

const { isDeepStrictEqual } = require('node:util');
const erasure = require('./erasure');

const object = value => value && typeof value === 'object' && !Array.isArray(value);

function settingsChanged() {
  return Object.assign(new Error('Settings changed'), { code: 'settings_changed' });
}

function overlaps(before, current, patch) {
  if (isDeepStrictEqual(before, current)) return false;
  // The merge replaces arrays, scalars and whole subtrees changed to null.
  if (!object(patch) || !object(current) || (before !== undefined && !object(before))) return true;
  return Object.keys(patch).some(key => overlaps(before?.[key], current[key], patch[key]));
}

// Match both SQL NULL and JSON null, which Prisma reads as null. A stored
// opt-out, including an opt-out in a newly created JSON object, never matches.
function settingsSnapshot(userId, settings) {
  const expected = settings ?? require('@prisma/client').Prisma.AnyNull;
  return { id: userId, settings: { equals: expected } };
}

// A delayed settings or notification save must not restore an earlier
// memory grant. Retry once only when the first write provably matched no
// row and the other writer changed disjoint keys. No transport retries.
async function updateSettings(prisma, userId, { patch, merge, select = { settings: true }, scalarUpdates = {} }) {
  let baseline;
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await prisma.user.findUnique({ where: { id: userId }, select: { settings: true } });
    if (!current) throw settingsChanged();
    const settings = object(current.settings) ? current.settings : {};
    if (attempt && overlaps(baseline, settings, patch)) throw settingsChanged();
    baseline = settings;
    const next = merge(settings, patch);
    const save = () => prisma.user.update({
      where: settingsSnapshot(userId, current.settings),
      data: { settings: next, ...scalarUpdates },
      select,
    });
    const turningOff = next.capabilities?.memories === false && settings.capabilities?.memories !== false;
    try {
      // Revoke work on this replica. Keep all entries available for manual review.
      return await (turningOff ? erasure.erase(userId, save) : save());
    } catch (error) {
      if (error?.message === 'memory_clear_in_progress') throw settingsChanged();
      if (error?.code !== 'P2025') throw error;
    }
  }
  throw settingsChanged();
}

module.exports = { settingsSnapshot, updateSettings };
