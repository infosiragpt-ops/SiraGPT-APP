'use strict';

/** Who may program is read from the account before every use of a project: a database with that account in it. */
const accountOf = (user) => ({ user: { findUnique: async ({ where }) => (user ? { id: where.id, isAdmin: false, isSuperAdmin: false, deletedAt: null, ...user } : null) } });
const PROGRAMMER = accountOf({ isAdmin: true });

module.exports = { accountOf, PROGRAMMER };
