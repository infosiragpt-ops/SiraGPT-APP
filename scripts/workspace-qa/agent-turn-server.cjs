'use strict';

// One HTTP server per process. The test account, project binding and
// inference are fixtures. Chats and receipts use the parent's private
// PostgreSQL and Redis sockets, never application environment settings.
const fs = require('node:fs');
const { load, agentClient } = require('./private-store.cjs');
const [socket, pgSocket] = process.argv.slice(2);
if (!process.send || process.env.NODE_ENV !== 'test' ||
    !/^\/tmp\/sira-redis-[A-Za-z0-9]{6}\/redis\.sock$/.test(socket) ||
    !fs.lstatSync(socket).isSocket() || fs.realpathSync(socket) !== socket) throw Error('Isolated fixture only');

async function start() {
  process.env.REDIS_URL = socket;
  const { turnStopRelay } = load('./src/services/ai/turn-stop-relay');
  const result = await turnStopRelay.requestStop('fixture-startup', 'absent');
  delete process.env.REDIS_URL;
  if (result !== 'missing') throw Error('Redis connection failed');
  const client = agentClient(pgSocket);
  await client.$connect();
  const { codingHttpApp, codingBody, initial, update, answer } = load('./tests/helpers/coding-http-app');
  const h = await codingHttpApp(() => {}, 'chat-1', client);
  for (const name of ['message', 'chat', 'agentStep']) h.prisma[name] = client[name];
  h.prisma.$transaction = client.$transaction.bind(client);
  let gate, pending;
  const stats = () => ({
    effects: h.effects.map(e => e.action), calls: h.calls.length,
    quota: h.counts.quota, usage: h.counts.usage, onDisk: fs.readFileSync(h.file, 'utf8'),
    unexpected: [...h.failures, ...h.unexpected],
  });
  const replyFor = target => target.readingExcerpts
    ? 'El pasaje indica un valor de 7 [C1].' : 'El valor exportado por el fragmento es 7.';
  async function read(response, expected = answer) {
    const text = await response.text();
    if (response.status !== 200) {
      const { code, error, retryable } = JSON.parse(text);
      return { status: response.status, code: code || error, retryable };
    }
    return {
      status: response.status, replay: text.includes('duplicate_turn_replay'),
      answered: text.includes(expected), done: text.split('[DONE]').length - 1,
    };
  }
  async function work({ op, target }) {
    if (op === 'reviewStats') return {
      ...stats(), generations: h.generations.length, reads: h.reads.length,
      textOnly: h.generations.every(g => g.tools === 'none'),
    };
    if (op === 'review') return read(await h.generate(codingBody('cluster', target)), replyFor(target));
    if (op === 'reviewHold') {
      if (pending) throw Error('already running');
      const binding = load('./src/services/codex/project-chat-binding');
      const actor = { db: h.prisma, userId: 'owner', chatId: 'chat-1' };
      await binding.requireOwnedChat(actor);
      const reviewAnswer = replyFor(target);
      if (!target.readingExcerpts) {
        const project = await binding.findProjectForChat(actor);
        if (!project || project.id !== target.codeReviewProjectId) throw Error('Invalid review fixture');
      }
      const entered = Promise.withResolvers();
      gate = Promise.withResolvers();
      h.control.reply = async ({ send, context, tools }) => {
        const [messages, blocks] = JSON.parse(context);
        if (tools !== 'none' || messages.length !== 2 || messages[1].content !== target.prompt ||
            blocks.length !== 1 || blocks[0].kind !== (target.readingExcerpts ? 'reading-excerpts' : 'code-review')) {
          throw Error('Unexpected excerpt context');
        }
        entered.resolve();
        await gate.promise;
        send(reviewAnswer);
        return reviewAnswer;
      };
      pending = read(await h.generate(codingBody('cluster', target)), reviewAnswer);
      await Promise.race([entered.promise, pending.then(r => { throw Error('review did not start ' + JSON.stringify(r)); })]);
      return stats();
    }
    if (op === 'hold') {
      if (pending) throw Error('already running');
      const entered = Promise.withResolvers();
      gate = Promise.withResolvers();
      h.script.index = 0;
      fs.writeFileSync(h.file, initial);
      h.script.beforeCall = async name => {
        if (name === 'project_exec') {
          if (fs.readFileSync(h.file, 'utf8') !== update) throw Error('missing edit');
          entered.resolve();
          await gate.promise;
        }
      };
      const response = await h.generate(codingBody('cluster', target));
      pending = read(response);
      await Promise.race([entered.promise, pending.then(result => { throw Error('edit did not start ' + JSON.stringify(result)); })]);
      return { ...stats(), file: h.file };
    }
    if (op === 'finish') {
      gate.resolve();
      const result = await pending;
      gate = pending = null;
      h.script.beforeCall = null;
      return result;
    }
    if (op === 'attempt') return read(await h.generate(codingBody('cluster', target)));
    if (op === 'stats') return stats();
    if (op === 'end') {
      gate?.resolve();
      await pending;
      await h.close();
      await client.$disconnect();
      return true;
    }
    throw Error('Unknown test operation');
  }
  process.on('message', async request => {
    try {
      const result = await work(request);
      process.send({ id: request.id, result }, () => {
        if (request.op === 'end') process.exit(0);
      });
    } catch (error) {
      process.send({ id: request.id, failure: error.message });
    }
  });
  process.send({ ready: true });
}

start().catch(error => { process.send({ failure: error.message }, () => process.exit(1)); });
