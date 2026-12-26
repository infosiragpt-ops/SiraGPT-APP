'use strict';

// Two people ask Spotify for something at the same time: each one gets the
// answer of their own account, also when a session has to be renewed meanwhile.

process.env.ENCRYPTION_KEY ||= '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.SPOTIFY_REDIRECT_URI ||= 'https://api.example.test/oauth/spotify/callback';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const SpotifyWebApi = require('spotify-web-api-node');
const prisma = require('../src/config/database');
const { decrypt } = require('../src/utils/encryption');
const spotify = require('../src/services/spotify-mcp');

const saved = [];
const swap = (owner, name, value) => { saved.push([owner, name, owner[name]]); owner[name] = value; };
const soon = () => new Promise((resolve) => { setTimeout(resolve, 5); });
let expired;
let updates;

before(() => {
  swap(prisma.user, 'findUnique', async ({ where: { id } }) => (
    { id, spotifyTokens: JSON.stringify({ access_token: `${id}-access`, refresh_token: `${id}-refresh` }) }));
  swap(prisma.user, 'update', async ({ where, data }) => { updates[where.id] = JSON.parse(decrypt(data.spotifyTokens)); });
  swap(globalThis, 'fetch', async () => {
    await soon();
    return Response.json({ choices: [{ message: { content: '{"type":"get_history","query":"","limit":20}' } }] });
  });
  swap(SpotifyWebApi.prototype, 'getMyRecentlyPlayedTracks', async function recent() {
    if (expired.includes(this.getAccessToken())) throw Object.assign(new Error('expired'), { statusCode: 401 });
    return { body: { items: [{ track: { name: `heard by ${this.getAccessToken()}` } }] } };
  });
  swap(SpotifyWebApi.prototype, 'refreshAccessToken', async function refresh() {
    await soon();
    return { body: { access_token: `renewed with ${this.getRefreshToken()}` } };
  });
});
beforeEach(() => { expired = []; updates = {}; });
after(() => { for (const [owner, name, value] of saved) owner[name] = value; });

const bothAsk = async () => (await Promise.all(['ana', 'beto'].map((id) => spotify.processCommand('mi historial', id))))
  .map(({ tracks }) => tracks[0].name);

test('each person gets the answer of their own account', async () => {
  assert.deepEqual(await bothAsk(), ['heard by ana-access', 'heard by beto-access']);
});

test('a renewed session is used and saved for its own person', async () => {
  expired = ['ana-access'];
  assert.deepEqual(await bothAsk(), ['heard by renewed with ana-refresh', 'heard by beto-access']);
  assert.deepEqual(updates, { ana: { access_token: 'renewed with ana-refresh', refresh_token: 'ana-refresh' } });
});
