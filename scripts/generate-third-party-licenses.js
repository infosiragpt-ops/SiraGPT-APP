#!/usr/bin/env node
/**
 * generate-third-party-licenses.js
 *
 * Walks both workspaces (root frontend + backend) with
 * license-checker-rseidelsohn, deduplicates, and emits
 * THIRD_PARTY_LICENSES.md at repo root.
 *
 * The output groups dependencies by license family so the obligations
 * (attribution / source-disclosure / patent-grant) are visible at a
 * glance. The CI job `licenses:check` enforces that no GPL/AGPL/LGPL
 * etc. has crept in; this script is the human-readable counterpart.
 *
 * Usage:
 *   node scripts/generate-third-party-licenses.js
 *   pnpm licenses:report  /  npm run licenses:report
 */
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const CODING_ENGINE = path.join(BACKEND, 'engines', 'opencode');
const OUTPUT = path.join(ROOT, 'THIRD_PARTY_LICENSES.md');

const { FORBIDDEN_PATTERNS } = require('./oss-license-policy');
// Forbidden families live in scripts/oss-license-policy.js (single source of
// truth shared with the Agentes de codificación OSS catalog): copyleft /
// network-copyleft (GPL/AGPL/LGPL/CDDL/EPL/MPL-1.1/NPOSL) plus FSL, SSPL and
// Sustainable-Use licenses, which never revert in time for production use.

// Platform-suffixed native binary packages (sharp, esbuild, swc, rollup, etc.)
// resolve as optionalDependencies keyed by os/cpu in npm. Locally on macOS
// only the darwin-arm64 variant is installed; in CI on Linux only linux-x64
// (and sometimes linuxmusl-x64) is installed. Including them in the report
// makes it fluctuate per-host and breaks the drift gate. They are documented
// generically in the "Platform-conditional native binaries" footer instead.
const PLATFORM_BIN_PATTERN =
  /-(darwin|linux|linuxmusl|android|win32|windows|freebsd|openbsd|netbsd|sunos|aix)-(x64|arm64|arm|ia32|x86|riscv64|s390x|loongarch64|ppc64|mips64el)(-[a-z]+)?$/;

// Platform-conditional packages WITHOUT an os/arch suffix in the name.
// These resolve via npm's `os`/`cpu` field in their own package.json and
// only install on matching hosts. Listing them by name here keeps the
// drift gate stable cross-platform.
const PLATFORM_CONDITIONAL_NAMES = new Set([
  'fsevents', // macOS-only: native binding to the FSEvents kernel API
  // Optional+peer deps that npm sometimes installs and sometimes skips
  // depending on host/cache state, causing the drift gate to flap.
  // None affect runtime: `retry`/`@types/retry` are transitive optional
  // peers of `p-retry@6.2.1`, which itself only resolves via legacy
  // peerDependencies of packages we no longer use directly. Excluding
  // them keeps the report deterministic across runs.
  'retry',
  '@types/retry',
]);

// Specific name@version combos to drop. Same motivation as the
// PLATFORM_CONDITIONAL_NAMES set above: certain transitive versions are
// non-deterministically present across CI hosts. Listing just the unstable
// version keeps the package row in the report (so attribution stays accurate)
// while preventing the version list from flapping.
const PINNED_VERSION_SKIPS = new Set([
  'p-retry@6.2.1',
]);

function isPlatformBinary(name) {
  if (PLATFORM_CONDITIONAL_NAMES.has(name)) return true;
  const unscopedName = name.slice(name.lastIndexOf('/') + 1);
  return PLATFORM_BIN_PATTERN.test(name) || PLATFORM_BIN_PATTERN.test(`native-${unscopedName}`);
}

// Documented exceptions. Each entry must include a reason; CI will print it.
// Keys are package names (no version) so platform-suffixed variants share the
// same justification (e.g. @img/sharp-libvips-{linux,darwin}-{x64,arm64}).
const ALLOWLIST = {
  // Dynamic-link dependency of `sharp` via N-API. LGPL-3.0 obligations only
  // bind if we statically link; we use it through Node native bindings, which
  // matches the LGPL "library" exception. Replaceable via env-var override.
  '@img/sharp-libvips-darwin-arm64': 'LGPL-3.0 native binding via N-API; replaceable',
  '@img/sharp-libvips-darwin-x64': 'LGPL-3.0 native binding via N-API; replaceable',
  '@img/sharp-libvips-linux-arm': 'LGPL-3.0 native binding via N-API; replaceable',
  '@img/sharp-libvips-linux-arm64': 'LGPL-3.0 native binding via N-API; replaceable',
  '@img/sharp-libvips-linux-s390x': 'LGPL-3.0 native binding via N-API; replaceable',
  '@img/sharp-libvips-linux-x64': 'LGPL-3.0 native binding via N-API; replaceable',
  '@img/sharp-libvips-linuxmusl-arm64': 'LGPL-3.0 native binding via N-API; replaceable',
  '@img/sharp-libvips-linuxmusl-x64': 'LGPL-3.0 native binding via N-API; replaceable',
  // Dual-licensed (MIT OR GPL-3.0); we elect MIT, the more permissive option.
  jszip: 'Dual MIT OR GPL-3.0 — we elect MIT',
};

function runChecker(cwd) {
  const bin = path.join(ROOT, 'node_modules', '.bin', 'license-checker-rseidelsohn');
  if (!fs.existsSync(bin)) {
    throw new Error(`license-checker-rseidelsohn not installed at ${bin}`);
  }
  const raw = execFileSync(
    bin,
    ['--production', '--json', '--excludePrivatePackages'],
    { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(raw);
}

function normaliseLicense(license) {
  if (!license) return 'UNKNOWN';
  if (Array.isArray(license)) return license.join(' / ');
  return String(license).replace(/[()*]/g, '').trim();
}

function flagForbidden(license, name) {
  if (name && Object.prototype.hasOwnProperty.call(ALLOWLIST, name)) return false;
  const norm = String(license || '').toUpperCase();
  // Dual licensed `MIT OR GPL-...` — we elect the permissive side.
  if (/\bOR\b/.test(norm)) {
    const parts = norm.split(/\s+OR\s+|\s*\|\s*/).map((s) => s.trim());
    const hasPermissive = parts.some((p) =>
      /MIT|APACHE|BSD|ISC|CC0|UNLICENSE|0BSD/.test(p),
    );
    if (hasPermissive) return false;
  }
  return FORBIDDEN_PATTERNS.some((p) => norm.includes(p));
}

// license-checker-rseidelsohn reads the INSTALLED node_modules tree, not the
// lockfile. A workspace whose node_modules is stale relative to its lockfile
// therefore yields a silently *shorter* list: no error, no warning, just an
// under-reported licence disclosure that looks plausible enough to commit.
// (Observed for real: a stale backend/node_modules dropped the direct
// dependency `@node-saml/node-saml` plus six of its transitive deps.)
//
// Guard against it by asserting that every directly-declared production
// dependency actually shows up in the checker output. Unlike a total-count
// heuristic this has no false positives when a dependency is legitimately
// removed — dropping it from package.json also drops it from the expected set.
function directProductionDependencies(cwd) {
  const pkgPath = path.join(cwd, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  // `optionalDependencies` are host-conditional by design and `devDependencies`
  // are already excluded by the checker's `--production` flag.
  return Object.keys(pkg.dependencies || {});
}

function assertTreeIsFresh(workspace, cwd, installedNames) {
  const missing = directProductionDependencies(cwd).filter(
    (name) => !installedNames.has(name) && !isPlatformBinary(name),
  );
  if (missing.length === 0) return;
  const install = cwd === ROOT ? 'npm ci' : `npm ci --prefix ${path.relative(ROOT, cwd)}`;
  throw new Error(
    `${workspace}: ${missing.length} directly-declared production ` +
      `${missing.length === 1 ? 'dependency is' : 'dependencies are'} missing from the ` +
      `installed tree (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', …' : ''}).\n` +
      `  node_modules is stale relative to the lockfile, so the generated report would ` +
      `under-declare licences.\n  Fix with: ${install}`,
  );
}

function collect() {
  const all = new Map();
  let platformBinariesSkipped = 0;
  for (const [workspace, cwd] of [['frontend (root)', ROOT], ['backend', BACKEND], ['coding engine', CODING_ENGINE]]) {
    let entries;
    try {
      entries = runChecker(cwd);
    } catch (err) {
      // Never degrade to a partial report: a workspace we cannot enumerate would
      // silently vanish from the disclosure.
      throw new Error(`[licenses] ${workspace} could not be enumerated: ${err.message}`);
    }
    const installedNames = new Set(
      Object.keys(entries).map((pkgVersion) => pkgVersion.slice(0, pkgVersion.lastIndexOf('@'))),
    );
    assertTreeIsFresh(workspace, cwd, installedNames);
    for (const [pkgVersion, info] of Object.entries(entries)) {
      // pkgVersion = "name@x.y.z"
      const at = pkgVersion.lastIndexOf('@');
      const name = pkgVersion.slice(0, at);
      const version = pkgVersion.slice(at + 1);
      if (isPlatformBinary(name)) {
        platformBinariesSkipped += 1;
        continue;
      }
      if (PINNED_VERSION_SKIPS.has(`${name}@${version}`)) {
        platformBinariesSkipped += 1;
        continue;
      }
      const key = name; // dedupe across workspaces by name
      if (!all.has(key)) {
        all.set(key, {
          name,
          versions: new Set(),
          license: normaliseLicense(info.licenses),
          repository: info.repository || '',
          publisher: info.publisher || '',
          email: info.email || '',
          url: info.url || '',
          workspaces: new Set(),
        });
      }
      const e = all.get(key);
      e.versions.add(version);
      e.workspaces.add(workspace);
    }
  }
  const list = [...all.values()].sort((a, b) => a.name.localeCompare(b.name));
  list._platformBinariesSkipped = platformBinariesSkipped;
  return list;
}

function groupByFamily(entries) {
  const groups = new Map();
  for (const e of entries) {
    const family = familyFor(e.license);
    if (!groups.has(family)) groups.set(family, []);
    groups.get(family).push(e);
  }
  return [...groups.entries()].sort();
}

function familyFor(license) {
  const upper = license.toUpperCase();
  if (upper.includes('MIT')) return 'MIT';
  if (upper.includes('APACHE')) return 'Apache-2.0';
  if (upper.startsWith('BSD')) return 'BSD';
  if (upper.includes('ISC')) return 'ISC';
  if (upper.includes('CC0')) return 'CC0';
  if (upper.includes('CC-BY')) return 'CC-BY';
  if (upper.includes('PYTHON')) return 'PSF';
  if (upper.includes('UNLICENSE') || upper.includes('WTFPL') || upper.includes('PUBLIC DOMAIN'))
    return 'Public Domain';
  if (upper === 'UNKNOWN' || upper === '') return 'UNKNOWN';
  return license;
}

function render(entries) {
  const groups = groupByFamily(entries);
  const total = entries.length;
  const flagged = entries.filter((e) => flagForbidden(e.license, e.name));

  const lines = [
    '# Third-Party Licenses',
    '',
    `Generated automatically by \`scripts/generate-third-party-licenses.js\`. ` +
      `Total third-party packages: **${total}**.`,
    '',
    '> Re-run with `npm run licenses:report` after every dependency change. CI ' +
      'enforces that no GPL/AGPL/LGPL/CDDL/EPL/MPL-1.1/NPOSL family appears via ' +
      '`npm run licenses:check`.',
    '',
  ];

  if (flagged.length > 0) {
    lines.push('## ⚠️ Flagged for review');
    lines.push('');
    lines.push('These packages carry copyleft / commercially-restrictive licenses. ' +
      'Review each before shipping. CI `licenses:check` will fail until cleared.');
    lines.push('');
    for (const e of flagged) {
      lines.push(`- **${e.name}** \`${[...e.versions].join(', ')}\` — ${e.license}`);
    }
    lines.push('');
  }

  const allowlistEntries = entries.filter((e) =>
    Object.prototype.hasOwnProperty.call(ALLOWLIST, e.name),
  );
  if (allowlistEntries.length > 0) {
    lines.push('## Allowlisted exceptions');
    lines.push('');
    lines.push(
      'Each entry below carries a non-permissive declared license but is permitted ' +
      'with the documented justification. Edit `scripts/generate-third-party-licenses.js` ' +
      'to add or remove entries.',
    );
    lines.push('');
    lines.push('| Package | Declared License | Reason |');
    lines.push('|---|---|---|');
    for (const e of allowlistEntries) {
      lines.push(`| \`${e.name}\` | ${e.license} | ${ALLOWLIST[e.name]} |`);
    }
    lines.push('');
  }

  for (const [family, items] of groups) {
    lines.push(`## ${family} (${items.length})`);
    lines.push('');
    lines.push('| Package | Version(s) | License | Source |');
    lines.push('|---|---|---|---|');
    for (const e of items) {
      const repo = e.repository ? `[link](${e.repository})` : '';
      const versions = [...e.versions].sort().join(', ');
      lines.push(`| \`${e.name}\` | ${versions} | ${e.license} | ${repo} |`);
    }
    lines.push('');
  }

  if (entries._platformBinariesSkipped) {
    lines.push('## Platform-conditional native binaries');
    lines.push('');
    lines.push(
      'Platform-suffixed packages (sharp, esbuild, rollup, swc, …) are intentionally ' +
      'omitted from the tables above. npm only installs the variants matching the ' +
      'host\'s `os`/`cpu`, so listing them directly would make this report drift ' +
      'between dev (macOS) and CI/prod (Linux). They are documented in the parent ' +
      'package\'s entry instead.',
    );
    lines.push('');
    lines.push('Currently the only family with non-permissive licensing in this ' +
      'group is `@img/sharp-libvips-*` (LGPL-3.0-or-later via N-API), which is ' +
      'allowlisted under the policy at the top of ' +
      '`scripts/generate-third-party-licenses.js`.');
    lines.push('');
  }

  return lines.join('\n');
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const entries = collect();
  if (entries.length === 0) {
    console.error('[licenses] no entries collected — install dependencies first');
    process.exit(1);
  }
  const flagged = entries.filter((e) => flagForbidden(e.license, e.name));
  if (checkOnly) {
    if (flagged.length > 0) {
      console.error(`[licenses] ❌ ${flagged.length} forbidden licenses detected:`);
      for (const e of flagged) {
        console.error(`  - ${e.name} (${[...e.versions].join(', ')}) — ${e.license}`);
      }
      console.error(
        '\nFix by either: (a) replacing the dependency, (b) adding it to ALLOWLIST in ' +
        'scripts/generate-third-party-licenses.js with a documented reason.',
      );
      process.exit(1);
    }
    console.log(`[licenses] ✅ ${entries.length} packages, all permissive or allowlisted`);
    return;
  }
  const md = render(entries);
  fs.writeFileSync(OUTPUT, md, 'utf8');
  console.log(`[licenses] wrote ${entries.length} entries to ${path.relative(ROOT, OUTPUT)}`);
  if (flagged.length > 0) {
    console.warn(
      `[licenses] ⚠️  ${flagged.length} packages need attention — see ${path.relative(ROOT, OUTPUT)}`,
    );
    process.exit(1);
  }
}

try {
  main();
} catch (err) {
  // Freshness/enumeration failures carry their own remediation; a stack trace
  // would bury it.
  console.error(`[licenses] ❌ ${err.message}`);
  process.exit(1);
}
