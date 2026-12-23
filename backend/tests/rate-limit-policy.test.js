/**
 * rate-limit-policy — verifies the env-var → config mapping for the
 * tiered rate limiter. Pins defaults (so a missing var doesn't drop
 * us back to the old `max: 10000` permissive cap) and pins the
 * "ignore garbage" behavior (so a typo doesn't accidentally widen
 * a bucket).
 */

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require('node:fs');

const {
  resolveRateLimitConfig,
  FIFTEEN_MINUTES_MS,
} = require("../src/middleware/rate-limit-policy");

describe("resolveRateLimitConfig", () => {
  test("uses the documented defaults when no env vars are set", () => {
    const cfg = resolveRateLimitConfig({});
    assert.equal(cfg.windowMs, FIFTEEN_MINUTES_MS);
    assert.equal(cfg.auth, 30);
    assert.equal(cfg.expensive, 180);
    assert.equal(cfg.api, 3000);
  });

  test("honors valid integer env vars across all four knobs", () => {
    const cfg = resolveRateLimitConfig({
      RATE_LIMIT_WINDOW_MS: "60000",
      RATE_LIMIT_AUTH_MAX: "10",
      RATE_LIMIT_EXPENSIVE_MAX: "20",
      RATE_LIMIT_API_MAX: "500",
    });
    assert.deepEqual(cfg, {
      windowMs: 60000,
      auth: 10,
      expensive: 20,
      api: 500,
    });
  });

  test("falls back to defaults for non-numeric values (typo protection)", () => {
    const cfg = resolveRateLimitConfig({
      RATE_LIMIT_WINDOW_MS: "not-a-number",
      RATE_LIMIT_AUTH_MAX: "abc",
      RATE_LIMIT_EXPENSIVE_MAX: "",
      RATE_LIMIT_API_MAX: undefined,
    });
    assert.equal(cfg.windowMs, FIFTEEN_MINUTES_MS);
    assert.equal(cfg.auth, 30);
    assert.equal(cfg.expensive, 180);
    assert.equal(cfg.api, 3000);
  });

  test("rejects zero and negative values (a 0-cap would block all traffic, presumed unintended)", () => {
    const cfg = resolveRateLimitConfig({
      RATE_LIMIT_AUTH_MAX: "0",
      RATE_LIMIT_API_MAX: "-5",
    });
    assert.equal(cfg.auth, 30);
    assert.equal(cfg.api, 3000);
  });

  test("each tier resolves independently — partial config does not collapse other defaults", () => {
    const cfg = resolveRateLimitConfig({ RATE_LIMIT_AUTH_MAX: "5" });
    assert.equal(cfg.auth, 5);
    assert.equal(cfg.expensive, 180);
    assert.equal(cfg.api, 3000);
    assert.equal(cfg.windowMs, FIFTEEN_MINUTES_MS);
  });
});

describe('document generation admission controls', () => {
  test('/api/doc and /api/doc-agent use the expensive tier without also consuming the general tier', async () => {
    const indexSource = fs.readFileSync(require.resolve('../index.js'), 'utf8');
    assert.match(indexSource, /app\.use\('\/api\/doc', expensiveLimiter\)/);
    assert.match(indexSource, /app\.use\('\/api\/doc-agent', expensiveLimiter\)/);
    const { createApp } = require('./helpers/limiter-app');
    const client = createApp({ api: 1, expensive: 2 });
    assert.equal((await client.post('/api/doc/generate')).headers['ratelimit-remaining'], '1');
    assert.equal((await client.post('/api/doc-agent/run')).headers['ratelimit-remaining'], '0');
    assert.equal((await client.post('/api/doc/generate')).status, 429);
    assert.equal((await client.get('/api/chats')).status, 200);
    assert.equal((await client.get('/api/chats')).status, 429);
  });

  test('/api/doc/generate replays completed operations before charging plan quota', () => {
    const routeSource = fs.readFileSync(require.resolve('../src/routes/doc'), 'utf8');
    assert.match(routeSource, /const documentPlanQuota = enforcePlanQuota\(\{ surface: 'doc\.generate' \}\)/);
    assert.match(routeSource, /prepareDocumentReplay,\s*documentPlanQuota,\s*async \(req, res\)/);
  });
});
