'use strict';

// Gmail, Calendar with Drive, and Spotify answer with the model the person
// picked, over their own account, and read the conversation: «¿y qué me pidió
// en el último?» and «más de la segunda» name something said before.

process.env.ENCRYPTION_KEY ||= '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.SPOTIFY_REDIRECT_URI ||= 'https://api.example.test/oauth/spotify/callback';
process.env.DEEPSEEK_API_KEY ||= 'for-tests';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const SpotifyWebApi = require('spotify-web-api-node');
const prisma = require('../src/config/database');
const google = require('../src/services/google-mcp');
const { GmailService } = require('../src/services/gmail');
const { encrypt } = require('../src/utils/encryption');
const { installAuthSessionMock } = require('./http-test-utils');

const saved = [];
const swap = (owner, name, value) => { saved.push([owner, name, owner[name]]); owner[name] = value; };
const user = (tokens) => ({ id: 'owner', plan: 'ENTERPRISE', apiUsage: 0, ...tokens });
const said = (role, content, metadata = null) => ({ id: `m-${content.length}`, role, content, metadata, files: null, timestamp: new Date() });
const finalize = (answer) => ['finalize', { answer }];

let session, app, person, chat, script, asked, written, done;

before(() => {
  session = installAuthSessionMock({ id: 'owner', plan: 'ENTERPRISE' });
  app = express();
  app.use(express.json());
  app.use('/api/spotify', require('../src/routes/spotify'));
  app.use('/api/ai', require('../src/routes/ai'));
  swap(prisma.chat, 'findFirst', async () => ({ id: 'mine', userId: 'owner', title: 'Mi chat' }));
  swap(prisma.chat, 'update', async ({ data }) => data);
  swap(prisma.message, 'findMany', async () => [...chat].reverse());
  swap(prisma.message, 'create', async ({ data }) => { written.push(data); return data; });
  swap(prisma.user, 'findUnique', async () => person);
  swap(prisma.user, 'update', async ({ data }) => data);
  swap(prisma.adminConnection, 'findMany', async () => []);
  swap(require('../src/services/usage-service'), 'recordUsage', async () => {});
  // The provider of the picked model: it does what the script says, one step per request.
  swap(globalThis, 'fetch', async (url, { body } = {}) => {
    assert.match(String(url), /^https:\/\/api\.deepseek\.com\//);
    asked.push(JSON.parse(body));
    const [name, args] = script.shift();
    return Response.json({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
      tool_calls: [{ id: `call-${asked.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
  });
  // Everything that writes in a mailbox fails the test.
  for (const name of ['sendEmail', 'replyToEmail', 'deleteEmail', 'markEmail', 'starEmail', 'archiveEmail', 'createDraft', 'createReplyDraft', 'sendDraft']) {
    swap(GmailService.prototype, name, async () => { throw new Error(`${name} was called`); });
  }
  swap(GmailService.prototype, 'getEmails', async function search({ query }) {
    done.push([this.oauth2Client.credentials.access_token, 'search', query]);
    const contract = { id: 'e1', threadId: 't1', subject: 'Contrato', from: 'Rosa <rosa@example.test>', date: 'Fri, 1 Jan 2027', body: 'Fírmalo antes del viernes.', isUnread: true };
    return /Luis/.test(query) ? [{ ...contract, id: 'e2', threadId: 't2', subject: 'Almuerzo', from: 'Luis <luis@example.test>' }, contract] : [contract];
  });
  swap(google, '_getGoogleAPIClient', ({ accessToken }) => ({
    calendar: { events: {
      list: async ({ timeMin, timeMax }) => {
        done.push([accessToken, 'list', timeMin.slice(0, 10), timeMax.slice(0, 10)]);
        return { data: { items: [{ id: 'ev-1', summary: 'Dentista' }, { id: 'ev-2', summary: 'Reunión con Ana' }] } };
      },
      delete: async ({ eventId }) => { done.push([accessToken, 'delete', eventId]); },
    } },
  }));
  swap(SpotifyWebApi.prototype, 'searchTracks', async function search(query, { limit }) {
    done.push([this.getAccessToken(), 'tracks', query, limit]);
    const song = (name, artist) => ({ uri: `spotify:track:${name}`, name, artists: [{ name: artist }], album: { name } });
    return { body: { tracks: { items: [/Rosalía/.test(query) ? song('Despechá', 'Rosalía') : song('Monotonía', 'Shakira'), song('TKN', 'Rosalía')] } } };
  });
});
beforeEach(() => { chat = []; script = []; asked = []; written = []; done = []; });
after(() => {
  for (const [owner, name, value] of saved.reverse()) owner[name] = value;
  session.restore();
});

const send = (path, prompt, more) => request(app).post(path).set('Authorization', session.authHeader)
  .send({ prompt, chatId: 'mine', model: 'deepseek-v4-flash', provider: 'DeepSeek', timeZone: 'America/Lima', ...more });
const readByModel = () => asked[0].messages.map(({ role, content }) => `${role}: ${content}`).join('\n');

test('Gmail reads the conversation, answers with the picked model and only reads the mailbox', async () => {
  person = user({ gmailTokens: encrypt(JSON.stringify({ accessToken: 'gmail-of-owner', refreshToken: 'r', scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify' })) });
  chat = [said('USER', 'redáctame un correo para Rosa Medina'), said('ASSISTANT', 'Hola Rosa: te envío el contrato.')];
  script = [['search_emails', { query: 'from:"Rosa Medina"' }], finalize('Te pidió firmar el contrato antes del viernes.')];
  const reply = await send('/api/ai/generate-gmail', '¿y qué me pidió en el último?');
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(asked[0].model, 'deepseek-v4-flash');
  assert.match(readByModel(), /user: redáctame un correo para Rosa Medina\nassistant: Hola Rosa: te envío el contrato\.\nuser: ¿y qué me pidió en el último\?/);
  assert.deepEqual(asked[0].tools.map((tool) => tool.function.name), ['search_emails', 'read_thread', 'finalize']);
  assert.deepEqual(done, [['gmail-of-owner', 'search', 'from:"Rosa Medina"']]);
  assert.deepEqual(written.map(({ role, content }) => [role, content]), [['USER', '¿y qué me pidió en el último?'], ['ASSISTANT', 'Te pidió firmar el contrato antes del viernes.']]);
  const [{ type, emails }] = JSON.parse(written[1].files);
  assert.deepEqual([type, emails[0].subject, emails[0].link], ['gmail_emails', 'Contrato', 'https://mail.google.com/mail/#all/e1']);
});

test('the emails of every search are shown, and the next message knows which one is «el segundo»', async () => {
  person = user({ gmailTokens: encrypt(JSON.stringify({ accessToken: 'gmail-of-owner', scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify' })) });
  script = [['search_emails', { query: 'from:Rosa' }], ['search_emails', { query: 'from:Luis is:unread' }], finalize('Hay dos correos.')];
  const { body } = await send('/api/ai/generate-gmail', 'los correos de Rosa y de Luis');
  assert.deepEqual(body.gmailResult.emails.map(({ subject }) => subject), ['Contrato', 'Almuerzo']);
  const [{ files }] = written.slice(-1);
  assert.deepEqual(JSON.parse(files)[0].filters, { unreadOnly: false, readOnly: false });
  chat = [said('USER', 'los correos de Rosa y de Luis'), { ...said('ASSISTANT', 'Hay dos correos.'), files }];
  asked = [];
  script = [finalize('El segundo es de Luis.')];
  await send('/api/ai/generate-gmail', 'resume el segundo');
  assert.match(readByModel(), /Correos de Gmail\. Sus datos: 1\. «Contrato», de Rosa .*; 2\. «Almuerzo», de Luis <luis@example\.test>, Fri, 1 Jan 2027 \(threadId t2\)/);
});

test('an email that is asked for is a draft, and it says so', async () => {
  person = user({ gmailTokens: encrypt(JSON.stringify({ accessToken: 'gmail-of-owner', scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify' })) });
  script = [finalize('Para: Rosa. Asunto: Contrato.')];
  await send('/api/ai/generate-gmail', 'mándale a Rosa lo del contrato');
  assert.match(written[1].content, /^Para: Rosa\. Asunto: Contrato\.\n\n⚠️ .*No se envió ningún correo\.$/s);
});

test('Calendar finds the event and deletes that one in the same message', async () => {
  person = user({ googleServicesTokens: encrypt(JSON.stringify({ accessToken: 'google-of-owner' })) });
  chat = [said('USER', '¿qué tengo mañana?'), said('ASSISTANT', 'El dentista y la reunión con Ana.')];
  script = [['list_calendar_events', { from: '2027-01-04T00:00:00-05:00', to: '2027-01-05T00:00:00-05:00' }], ['delete_calendar_event', { eventId: 'ev-2' }], finalize('Eliminé la reunión con Ana.')];
  const reply = await send('/api/ai/generate-google-services', 'elimina la segunda');
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.match(readByModel(), /assistant: El dentista y la reunión con Ana\./);
  assert.match(asked[0].messages[0].content, /America\/Lima/);
  assert.deepEqual(done, [['google-of-owner', 'list', '2027-01-04', '2027-01-05'], ['google-of-owner', 'delete', 'ev-2']]);
  assert.equal(written[1].content, 'Eliminé la reunión con Ana.');
});

test('Spotify knows what it found before, and its answer keeps the new songs', async () => {
  person = user({ spotifyTokens: JSON.stringify({ access_token: 'spotify-of-owner', refresh_token: 'r' }) });
  chat = [said('USER', 'canciones tristes'), said('ASSISTANT', 'Aquí tienes dos.', { type: 'spotify_results', data: { tracks: [
    { name: 'Someone Like You', artists: [{ name: 'Adele' }] }, { name: 'Acróstico', artists: [{ name: 'Shakira' }] }] } })];
  script = [['search_tracks', { query: 'Shakira', limit: 3 }], finalize('Más canciones de Shakira.')];
  const reply = await send('/api/spotify/command', 'más de la segunda');
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.match(readByModel(), /Canciones de Spotify\. Sus datos: 1\. Someone Like You, de Adele; 2\. Acróstico, de Shakira/);
  assert.deepEqual(done, [['spotify-of-owner', 'tracks', 'Shakira', 3]]);
  assert.equal(written[1].content, 'Más canciones de Shakira.');
  assert.equal(written[1].metadata.data.tracks[0].name, 'Monotonía');
  script = [['search_tracks', { query: 'Shakira' }], ['search_tracks', { query: 'Rosalía' }], finalize('Aquí tienes de las dos.')];
  const both = await send('/api/spotify/command', 'canciones de Shakira y de Rosalía');
  assert.deepEqual(both.body.tracks.map(({ name }) => name), ['Monotonía', 'TKN', 'Despechá']);
});

test('a model that cannot be used is said in words, and an app without permission asks for it first', async () => {
  const cases = [
    ['/api/ai/generate-gmail', { gmailTokens: encrypt(JSON.stringify({ accessToken: 'a', scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify' })) }],
    ['/api/ai/generate-google-services', { googleServicesTokens: encrypt(JSON.stringify({ accessToken: 'a' })) }],
    ['/api/spotify/command', { spotifyTokens: JSON.stringify({ access_token: 'a' }) }],
  ];
  for (const [path, tokens] of cases) {
    person = user(tokens);
    const refused = await send(path, 'hola', { model: 'sira-mini', provider: 'Custom' });
    assert.deepEqual([refused.status, refused.body.error], [503, 'El modelo elegido no puede usar esta app ahora. Elige otro y vuelve a enviar el mensaje.'], path);
    assert.deepEqual([asked, written], [[], []], path);
    person = user({});
    const missing = await send(path, 'hola', { model: 'sira-mini', provider: 'Custom' });
    assert.deepEqual([missing.status, missing.body.requiresConnection], [200, true], path);
    written = [];
  }
});

test('the text of an email is found inside its attachments, or in its HTML without the tags', async () => {
  const words = (text) => ({ data: Buffer.from(text).toString('base64url') });
  const mail = new GmailService({ oauth2Client: {} });
  const thread = [
    { mimeType: 'multipart/mixed', headers: [], parts: [
      { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: words('Adjunto el informe.') }, { mimeType: 'text/html', body: words('<b>no</b>') }] },
      { mimeType: 'text/plain', filename: 'notas.txt', body: words('un adjunto') }] },
    { mimeType: 'text/html', headers: [], body: words('<style>p{}</style><p>Hola&nbsp;Ana</p><p>Nos vemos &amp; hablamos</p>') },
    { mimeType: 'text/plain', headers: [], body: words('Corto') },
  ];
  mail.getGmailClient = () => ({ users: { threads: { get: async () => ({ data: { messages: thread.map((payload, index) => ({ id: `m${index}`, payload, snippet: '' })) } }) } } });
  assert.deepEqual((await mail.getThread({ threadId: 't' })).messages.map(({ body }) => body), ['Adjunto el informe.', 'Hola Ana Nos vemos & hablamos', 'Corto']);
});
