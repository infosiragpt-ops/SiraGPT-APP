#!/usr/bin/env node
'use strict';

// Hard gate for the coding engine's own lockfile (backend/engines/opencode).
// Same classifier as the backend gate, with no exceptions and no patches:
// any high or critical finding blocks. Fix it with an npm override.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { classifyAuditReport } = require('./audit-backend-production.cjs');
const { auditTimeoutMs, runWithAuditRetries } = require('./lib/npm-audit-retry.cjs');

const ROOT = path.resolve(__dirname, '..');
const ENGINE = 'backend/engines/opencode';

function runEngineAuditGate({ root = ROOT, prefix = ENGINE, run = spawnSync, print = (text) => process.stdout.write(text) } = {}) {
  const audit = run('npm', ['--prefix', prefix, 'audit', '--omit=dev', '--json'],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: auditTimeoutMs(), maxBuffer: 16 * 1024 * 1024 });
  if (audit.error || audit.signal || ![0, 1].includes(audit.status)) throw new Error('npm audit failed or was interrupted');
  const { rawCounts, blocked, patchedCandidates } = classifyAuditReport(JSON.parse(audit.stdout), { exceptions: [] });
  print(`[engine-audit] raw-counts ${JSON.stringify(rawCounts)}\n`);
  const all = [...blocked, ...patchedCandidates];
  if (all.length) {
    const error = new Error(`Unpatched high/critical engine advisories: ${JSON.stringify(all.map((item) => `${item.advisoryPackage || item.package} ${item.url}`))}`);
    error.code = 'BACKEND_AUDIT_BLOCKED';
    throw error;
  }
  print('[engine-audit] passed: no high/critical findings\n');
  return { rawCounts };
}

if (require.main === module) {
  try { runWithAuditRetries(() => runEngineAuditGate(), { label: 'engine-audit' }); }
  catch (error) { console.error(`[engine-audit] ${error.message}`); process.exitCode = 1; }
}
module.exports = { runEngineAuditGate };
