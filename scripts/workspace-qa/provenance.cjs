'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

// Hash only selected source files. Do not crawl application data, dotenv
// files, dependency trees, Git internals, generated output or symlinks.
const inputDirs = ['app', 'components', 'lib', 'hooks', 'types', 'messages', 'styles', 'services', 'server'];
// These runtime modules are shared with the web client. Include local
// dependencies (e.g. section-request -> document-output-intent) as well as
// declarations. Server-only changes do not need another Next compilation.
const sharedSources = [
  'config/document-batch-policy.js',
  'modules/doc-sandbox/shared/pdf-highlight-intent.js',
  'modules/doc-sandbox/shared/pdf-selection.js',
  'services/agent-harness/activity-kinds.json',
  'services/agents/public-step-labels.js',
  'services/agents/react-run-outcome.js',
  'services/computer/web-search-directive.js',
  'services/document-editing/client-policy.json',
  'services/document-editing/document-output-intent.js',
  'services/document-editing/docx-picture-parts.js',
  'services/document-editing/office-picture-parts.js',
  'services/document-editing/pdf-highlight-appearance.js',
  'services/document-editing/pptx-picture-parts.js',
  'services/document-editing/review-intent.js',
  'services/docx-engine/section-request.js',
].flatMap(name => name.endsWith('.js') ? [name, name.slice(0, -3) + '.d.ts'] : [name])
  .map(name => 'backend/src/' + name);
const configs = [
  'next.config.mjs', 'middleware.ts', 'instrumentation.ts', 'tailwind.config.js',
  'postcss.config.js', 'postcss.config.mjs', 'tsconfig.json', 'package.json', 'package-lock.json',
];
const marker = '.next/sira-local-build.json';

function digest(root, names) {
  const hash = createHash('sha256');
  let count = 0;
  function visit(name) {
    const file = path.join(root, name);
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink()) return;
    if (info.isDirectory()) {
      for (const part of fs.readdirSync(file).sort()) {
        if (!part.startsWith('.') && !['node_modules', 'dist', 'coverage', '__pycache__'].includes(part)) {
          visit(name + '/' + part);
        }
      }
    } else if (info.isFile() && (/\.(?:[cm]?[jt]sx?|css|scss|py|prisma)$/.test(name) ||
        (/^(?:messages|lib|backend\/src)\/.+\.json$/.test(name)) || names.includes(name))) {
      hash.update(name).update('\0').update(String(info.size)).update('\0').update(fs.readFileSync(file));
      count++;
    }
  }
  for (const name of names) {
    // Explicit file paths may include intermediate links. Recursing from
    // the top-level source folders already checks each visited directory.
    const parts = name.split('/');
    let dir = root;
    if (parts.slice(0, -1).every(part => {
      dir = path.join(dir, part);
      return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();
    })) visit(name);
  }
  return { sha256: hash.digest('hex'), files: count };
}

function frontend(root) {
  return digest(root, [...inputDirs, ...configs, ...sharedSources]);
}

function sources(root) {
  const git = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: root, encoding: 'utf8', timeout: 5000,
    env: { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const revision = git.stdout?.trim();
  return {
    revision: /^[a-f0-9]{40,64}$/.test(revision) ? revision : null,
    frontend: frontend(root),
    backend: digest(root, ['backend/src', 'backend/prisma/schema.prisma', 'backend/package-lock.json', 'backend/package.json']),
    tests: digest(root, ['tests', 'e2e', 'backend/tests', 'scripts/workspace-qa',
      'scripts/workspace-qa/backend.txt', 'scripts/workspace-qa/ui.txt', 'scripts/workspace-qa/historical.txt']),
  };
}

function fail(hint) {
  throw Object.assign(new Error(hint), { qaHint: hint });
}

function buildId(root) {
  const file = path.join(root, '.next/BUILD_ID');
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > 512) fail('Run the build group first.');
  const id = fs.readFileSync(file, 'utf8').trim();
  if (!id) fail('Missing build id.');
  return id;
}

function record(root, start) {
  const end = frontend(root);
  if (!start.files || end.sha256 !== start.sha256) fail('Source changed while compiling. Repeat the build.');
  const stamp = { id: buildId(root), ...end };
  const tmp = fs.mkdtempSync(path.join(root, '.next/sira-qa-'));
  try {
    fs.writeFileSync(path.join(tmp, 'stamp'), JSON.stringify(stamp), { mode: 0o600, flag: 'wx' });
    fs.renameSync(path.join(tmp, 'stamp'), path.join(root, marker));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return stamp;
}

function verify(root, required = false) {
  const id = buildId(root);
  const file = path.join(root, marker);
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info && !required) return { id, verified: false };
  if (!info?.isFile() || info.size > 1024) fail('No matching build record. Repeat the build.');
  const stamp = JSON.parse(fs.readFileSync(file, 'utf8'));
  const current = frontend(root);
  if (stamp.id !== id || stamp.sha256 !== current.sha256 || stamp.files !== current.files || !current.files) {
    fail('The Next build does not match the selected source files. Repeat the build.');
  }
  return { id, ...current, verified: true };
}

module.exports = { frontend, sources, record, verify };
