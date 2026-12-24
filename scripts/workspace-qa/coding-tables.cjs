'use strict';

// Apply the actual Codex base migration and the additive project/run columns
// needed by this fixture. Other product schemas are outside these tests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function migration(name) {
  return fs.readFileSync(path.join(__dirname, '../../backend/prisma/migrations', name, 'migration.sql'), 'utf8');
}

function columns(name, table) {
  const sql = migration(name).split(';').map(text => text.replace(/^--.*$/gm, '').trim())
    .filter(text => text.startsWith('ALTER TABLE "' + table + '"') && /\bADD COLUMN\b/.test(text));
  assert.equal(sql.length, 1, name);
  return sql[0] + ';';
}

async function installTables(sql) {
  await sql.query("CREATE TABLE users (id text PRIMARY KEY); INSERT INTO users VALUES ('code-user'), ('peer-user');");
  await sql.query(migration('20260612120000_add_codex_tables'));
  await sql.query(migration('20260613100000_add_codex_run_prompt'));
  await sql.query(columns('20260722190000_add_codex_project_database_foundation', 'codex_projects'));
  await sql.query(columns('20260727230000_add_company_codex_tenant_links', 'codex_projects'));
  await sql.query(columns('20260728210000_add_codex_run_pool_usage_ledger', 'codex_runs'));
  await sql.query(migration('20260803123000_add_codex_run_reasoning_effort'));
  await sql.query('INSERT INTO codex_projects (id, "userId", name, status, brief, "updatedAt") ' +
    "VALUES ('code-project','code-user','Mi aplicación','ready',$1,now())", [{ chatId: 'code-chat' }]);
}

module.exports = { installTables };
