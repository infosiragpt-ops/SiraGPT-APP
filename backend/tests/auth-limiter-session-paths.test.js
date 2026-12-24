'use strict';

/**
 * The anti-bruteforce bucket on /api/auth must only count credential
 * attempts. Routine session traffic (/me, /csrf-token, /refresh, /logout,
 * /sessions) rides the general API limiter — otherwise one office IP with a
 * couple of tabs locks everybody out («Too many auth attempts»).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./helpers/limiter-app');

const { isAuthSessionMaintenancePath } = require('../src/middleware/rate-limit-policy');

test('session-maintenance paths are recognised with or without the /api/auth prefix and query strings', () => {
  for (const p of ['/me', '/api/auth/me', '/api/auth/me?x=1', '/csrf-token', '/api/auth/refresh', '/logout', '/sessions', '/api/auth/sessions/revoke-all']) {
    assert.equal(isAuthSessionMaintenancePath(p), true, p);
  }
});

test('credential endpoints stay under the strict bucket', () => {
  for (const p of ['/login', '/api/auth/login', '/register', '/forgot-password', '/reset-password', '/oauth/google/callback', '/verify-email', '/me-not', '/mesa', '', null]) {
    assert.equal(isAuthSessionMaintenancePath(p), false, String(p));
  }
});

test('the auth limiter skips maintenance and the mounted API limiter picks it up', async () => {
  const client = createApp({ api: 2, auth: 1 });
  assert.equal((await client.get('/api/auth/me?view=short')).headers['ratelimit-remaining'], '1');
  assert.equal((await client.post('/api/auth/refresh')).headers['ratelimit-remaining'], '0');
  assert.equal((await client.get('/api/auth/sessions')).status, 429);
  assert.equal((await client.post('/api/auth/login')).status, 200);
  const response = await client.post('/api/auth/register');
  assert.equal(response.status, 429);
  assert.equal(response.text, 'Too many auth attempts, please try again later.');
});

test('ordinary maintenance stays available when the stricter auth bucket is full', async () => {
  const client = createApp({ api: 1, auth: 1 });
  assert.equal((await client.post('/api/auth/login')).status, 200);
  assert.equal((await client.post('/api/auth/login')).status, 429);
  assert.equal((await client.get('/api/auth/csrf-token')).status, 200);
  assert.equal((await client.get('/api/chats')).status, 429);
});
