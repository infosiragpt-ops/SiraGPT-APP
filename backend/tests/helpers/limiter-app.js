'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const express = require('express');
const request = require('supertest');
const { createApiAdmission } = require('../../src/middleware/api-admission');

const source = fs.readFileSync(require.resolve('../../index.js'), 'utf8');
const mounts = Array.from(source.matchAll(
  /^app\.use\('(\/api\/[^']*)', (expensiveLimiter|apiLimiter|controlLimiter|authLimiter)\);$/gm,
), ([, path, name]) => [path, name]);

// Use the actual admission middleware and its production mounts in their
// declared order. All traffic is synthetic and local. The terminal handler
// only confirms admission, with no accounts, providers, workers or charges.
function mountLimits(app, { auth = 30, expensive = 2, api = 3000, keyGenerator, storeFor, bypass = () => false } = {}) {
  assert.match(source, /createApiAdmission\(\{\s*config: rateLimitCfg,\s*common: makeLimiterCommon,\s*bypass: skipForSuperAdmin,/);
  const stores = [];
  const limits = createApiAdmission({
    config: { windowMs: 60_000, auth, expensive, api },
    common: bucket => {
      stores.push(bucket);
      return {
        standardHeaders: true, legacyHeaders: false,
        ...(keyGenerator && { keyGenerator }), ...(storeFor && { store: storeFor(bucket) }),
      };
    },
    bypass,
  });
  assert.deepEqual(stores.sort(), ['api', 'auth', 'expensive', 'run-control']);
  for (const name of Object.keys(limits)) assert.ok(mounts.some(([, key]) => key === name), name);
  assert.deepEqual(mounts.at(-1), ['/api/', 'apiLimiter']);
  for (const [path, name] of mounts) app.use(path, limits[name]);
}

function createApp(options) {
  const app = express();
  mountLimits(app, options);
  app.use((_req, res) => res.json({ ok: true }));
  return request(app);
}

module.exports = { createApp, mountLimits };
