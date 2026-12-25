'use strict';

// The Playwright app uses the real generate path and SSE over loopback.
// Browser sign-in, model, provider I/O, Redis and persistence remain local doubles.
const { createServer } = require('node:http');
const { generateHttpApp, fixtureUrl, fixtureAnswer } = require('./generate-http-app');
const report = value => { if (process.connected) process.send(value); };

// Return a superset even when asked for one site. The real gateway and the
// agent's web_search tool must each apply their own restrictions.
function scopedSearch(contrast, recover) {
  const results = ['other.example.org', 'old.docs.example.org', 'notdocs.example.org',
    'docs.example.org', 'guides.docs.example.org'].map(host => ({
    title: 'Panel solar ' + host, url: 'https://' + host + '/guia', snippet: 'Panel solar de prueba.',
  }));
  let step = 0;
  return {
    install() {
      require('../../src/services/agents/web-search').setProviders([{
        id: 'fixture', async search(query) {
          report({ scopedLookup: query });
          return recover && query !== 'Panel solar referencia' ? [] : results;
        },
      }]);
    },
    async completion(request) {
      const context = JSON.stringify(request.messages);
      const observation = request.messages.filter(m => m.role === 'tool').at(-1);
      const rows = observation && JSON.parse(observation.content).results;
      report({
        scopedModel: ++step,
        prepared: context.includes('[Fresh Web Context'),
        priorAtlas: context.includes(fixtureAnswer),
        urls: results.filter(row => context.includes(row.url)).map(row => row.url),
        observation: rows?.map(row => row.url),
        ...(recover && rows ? { citations: rows.map(row => row.citationIndex) } : {}),
      });
      const [name, args] = recover && step === 1
        ? ['web_search', { query: 'Panel solar referencia' }]
        : contrast && step === 1
        ? ['web_search', { query: 'Panel solar referencia', domains: ['example.org'], excludeDomains: ['guides.docs.example.org'] }]
        : ['finalize', { answer: 'El panel solar aparece en la ficha [1] y la guía [2]. '
          + 'Según [la documentación](https://docs.example.org/guia), la ficha pertenece al proyecto ficticio. '
          + 'La segunda [guía](https://guides.docs.example.org/guia) contiene la misma descripción. '
          + 'Esta comparación se limita al texto citado.' }];
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{
        id: 'fixture-' + step, type: 'function', function: { name, arguments: JSON.stringify(args) },
      }] } }] };
    },
  };
}

async function main() {
  const scoped = process.argv.includes('--scoped-search') &&
    scopedSearch(process.argv.includes('--contrast'), process.argv.includes('--recover-search'));
  const h = await generateHttpApp(report, scoped ? { completion: scoped.completion } : {});
  if (scoped) scoped.install();
  const excerpts = process.argv.includes('--excerpts');
  if (excerpts) {
    h.control.reply = async ({ send, tools, context }) => {
      report({ evidence: JSON.parse(context)[0], tools });
      const content = process.argv.includes('--invalid-references')
        ? 'Dato sin respaldo [C88]. [Visitar](https://sitio.example.org) ![foto](https://sitio.example.org/i.png)\n\n' +
          '\x60\x60\x60js\nconst example = "[C1]"\n\x60\x60\x60\n\n<iframe src="https://sitio.example.org"></iframe>'
        : process.argv.includes('--missing-references') ? 'No hay suficiente información.'
        : 'El pasaje indica un aumento del 12 % [C1].';
      send(content);
      return content;
    };
  }
  h.db.chats.add('workspace-chat');
  const { authenticateToken } = require('../../src/middleware/auth');
  const { createReaderHandler } = require('../../src/services/web/browser-reader');
  h.app.use('/api/memory', require('../../src/routes/memory'));
  h.app.post('/api/search/reader', authenticateToken, createReaderHandler({
    async search(value, { userId }) {
      report({ lookup: value, user: userId });
      return { results: [{ url: fixtureUrl, title: 'Atlas solar del sur', snippet: 'Atlas de prueba.' }] };
    },
    async read(args) {
      report({ preview: args.url });
      const repeated = 'La energía aumentó un 12 %.';
      const text = excerpts ? [repeated, 'Sin enviar. Un informe distinto.', 'Población de muestra.', repeated].join('\n\n')
        : 'Lectura integrada del atlas.';
      return { finalUrl: fixtureUrl, status: 200, title: 'Atlas solar del sur', text };
    },
  }));

  let stream;
  let finishReply;
  let correctReply;
  const persistence = Promise.withResolvers();
  const pingProbe = process.argv.includes('--before-text') && process.argv.includes('--ping-probe');
  if (process.argv.includes('--before-text')) {
    // Hold the model after admission and before the first token. A reload
    // disconnects the HTTP response. The provider is still controlled here.
    const gate = Promise.withResolvers();
    finishReply = gate.resolve;
    h.control.reply = async ({ send }) => {
      report({ held: 'before-text' });
      await gate.promise;
      send(fixtureAnswer);
      if (pingProbe) {
        report({ held: 'before-persist', persistedAssistant: h.db.rows.some(row => row.role === 'ASSISTANT') });
        await persistence.promise;
      }
      return fixtureAnswer;
    };
  } else if (process.argv.includes('--interrupt')) {
    const gate = Promise.withResolvers();
    finishReply = gate.resolve;
    const first = 'Primera parte.';
    h.control.reply = async ({ send, replace }) => {
      if (process.argv.includes('--correct')) correctReply = () => replace('Versión corregida.');
      send(first);
      report({ painted: 'first' });
      await gate.promise;
      send(' ' + fixtureAnswer);
      if (correctReply) await persistence.promise;
      return (correctReply ? 'Versión corregida.' : first) + ' ' + fixtureAnswer;
    };
  }
  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.writeHead(403).end();
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'X-Stream-Cursor, X-Stream-Id, X-Stream-Replay');
    }
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    const url = req.url.split('?')[0];
    const allowed = req.method === 'POST' && ['/api/ai/generate', '/api/memory', '/api/search/reader'].includes(url) ||
      req.method === 'PUT' && url === '/api/chats/workspace-chat/queue' ||
      req.method === 'GET' && ['/api/ai/generate/replay', '/api/chats/workspace-chat', '/api/memory', '/api/memory/status'].includes(url);
    if (!allowed || req.headers['x-sira-fixture'] !== 'loopback') return res.writeHead(404).end();
    req.headers.authorization = h.auth.authHeader;
    delete req.headers.cookie;
    const cursor = req.headers['last-event-id'] || '';
    const isGenerate = url === '/api/ai/generate';
    const replay = url === '/api/ai/generate/replay';
    if (replay && (req.url !== url + '?chatId=workspace-chat' || !cursor ||
        req.headers['content-type'] || req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0))) {
      report({ failure: 'Replay must only carry the chat id and cursor' });
      return res.writeHead(400).end();
    }
    if (isGenerate || replay) stream = res;
    report({ method: req.method, request: url, resumed: !!cursor, position: Number(cursor.split(':').pop() || '0') });
    res.once('finish', () => report({
      finished: url, status: res.statusCode, rows: h.db.rows.map(row => row.role),
      counts: h.counts, readers: h.reads.length, models: h.generations.length,
    }));
    // Record the transport and withhold the request from Express altogether.
    // A lost connection does not prove to the client whether work started.
    if (isGenerate && process.argv.includes('--before-ack')) return;
    h.app(req, res);
  });
  server.listen(0, '127.0.0.1', () => report({ port: server.address().port }));
  process.on('message', message => {
    if (message === 'ping' && pingProbe) {
      if (!stream || stream.destroyed || stream.writableEnded) return report({ failure: 'No live stream for ping' });
      stream.write(': ping\n\n');
      report({ ping: 'written' });
    }
    if (message === 'interrupt') {
      stream?.destroy();
      if (!stream?.req?.headers['last-event-id']) {
        correctReply?.(); // One correction while the first reader is offline.
      }
    }
    if (message === 'inspect') report({ snapshot: h.db.rows.map(row => row.role), models: h.generations.length });
    if (message === 'finish') finishReply?.();
    if (message === 'persist') persistence.resolve();
  });
  process.once('disconnect', async () => {
    finishReply?.();
    persistence.resolve();
    server.closeAllConnections();
    server.close();
    await h.close();
    process.exit(0);
  });
}
main().catch(error => { console.error(error.message); process.exit(1); });
