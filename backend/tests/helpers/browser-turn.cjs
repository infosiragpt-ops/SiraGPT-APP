'use strict';

// Offline OpenAI protocol script. No provider, database, external website,
// credentials, real account or automatic permission decisions. The next model
// observation comes from the real tools operating on the disposable browser.
const assert = require('node:assert/strict');
const { createAgentHarnessRouter } = require('../../src/routes/agent-harness');
const { LIVE_BROWSER_TOOLS } = require('../../src/services/computer/browser-policy');
const { authenticateToken } = require('../../src/middleware/auth');

function browserTurn(app, { userId, conversationId, atlas }) {
  if (process.env.NODE_ENV !== 'test' || !process.send) throw new Error('local fixture only');
  const pending = Promise.withResolvers();
  const status = { requests: 0, decisions: 0, steps: [], events: [], failures: [], reason: null, receipt: null };
  const api = createAgentHarnessRouter({ authenticateToken, prisma: {} });
  app.use((req, res, next) => {
    if (!['/api/ai/generate', '/api/agent/permission'].includes(req.path)) return res.sendStatus(404);
    const origin = req.get('origin');
    if (origin) {
      if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.sendStatus(403);
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.set('Access-Control-Allow-Headers', req.get('access-control-request-headers') || 'content-type');
      res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    if (req.method !== 'POST' || req.get('fixture-viewer') !== userId) return res.sendStatus(403);
    next();
  });
  app.use('/api/agent', (req, _res, next) => { status.decisions++; next(); }, api);

  const answer = 'Verifiqué el resultado del formulario en el navegador.';
  const declined = 'Se denegó la escritura. El formulario sigue vacío.';
  const input = 'Arequipa';
  const script = ['computer_navigate', 'computer_screenshot', 'computer_click', 'computer_type',
    'computer_keypress', 'computer_screenshot', 'finalize'];
  const openai = { chat: { completions: { create: async body => {
    let name = script[status.steps.length];
    const previous = body.messages.filter(m => m.role === 'tool').at(-1)?.content || '';
    const offered = (body.tools || []).map(tool => tool.function.name);
    const denied = name === 'computer_keypress' && /permission_denied|denied permission/.test(previous);
    if (denied) name = 'finalize';
    if (!name || !offered.includes(name) || !LIVE_BROWSER_TOOLS.every(n => offered.includes(n))) {
      status.failures.push('controls_missing');
      throw new Error('unexpected tool set');
    }
    let args = {};
    if (name === 'computer_navigate') args = { url: atlas };
    // Synchronize one observation with the first frame of the simulated X11 display.
    if (status.steps.length === 1) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('display_timeout')), 30_000);
        pending.promise.then(() => { clearTimeout(timer); resolve(); });
      });
    }
    if (name === 'computer_click') {
      const point = previous.match(/input .{0,2}Ciudad.{0,2} @ (\d+),(\d+)/);
      if (!point) { status.failures.push('no_input'); throw new Error('missing control'); }
      args = { x: Number(point[1]), y: Number(point[2]) };
      status.point = args;
    }
    if (name === 'computer_type') args = { text: input };
    if (name === 'computer_keypress') {
      if (!/"typed":\s*8/.test(previous)) {
        status.failures.push('unconfirmed_type');
        throw new Error('input not confirmed');
      }
      args = { key: 'Enter' };
    }
    if (name === 'finalize') {
      if (!denied && !previous.includes('Informe de ' + input)) status.failures.push('no_result');
      args = { answer: denied ? declined : answer };
    }
    status.steps.push(name);
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
      { id: 'atlas_' + status.steps.length, type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ] } }] };
  } } } };

  app.post('/api/ai/generate', authenticateToken, async (req, res) => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(75_000)]);
    res.once('close', () => { pending.resolve(); controller.abort(); });
    try {
      status.requests++;
      assert.equal(status.requests, 1);
      assert.equal(req.user.id, userId);
      assert.equal(req.body.chatId, conversationId);
      assert.equal(req.body.permission, 'protected');
      assert.ok(req.body.prompt.startsWith('Usa el navegador integrado'));
      assert.ok(!req.body.disableAgentic);
      res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.flushHeaders();
      const write = res.write.bind(res);
      res.write = (chunk, ...rest) => {
        if (typeof chunk === 'string' && chunk.startsWith('data: {')) {
          const frame = JSON.parse(chunk.slice(5));
          if (frame.type) status.events.push({ type: frame.type, name: frame.name });
          if (frame.type !== 'permission_request' && chunk.includes(input)) status.failures.push('private_value');
        }
        return write(chunk, ...rest);
      };
      const { runAgenticChat } = require('../../src/services/agentic-chat-stream');
      const result = await runAgenticChat({
        openai, model: 'gpt-4o-mini', provider: 'openai', userQuery: req.body.prompt, res, signal,
        maxSteps: 9, maxRuntimeMs: 75_000, selection: { intent: 'web_search' },
        toolContext: { userId, chatId: conversationId, permission: req.body.permission },
      });
      const trace = result.agentRun;
      if (JSON.stringify(trace).includes(input)) status.failures.push('private_receipt');
      status.reason = result.stoppedReason;
      status.receipt = trace.steps.filter(s => s.type === 'tool_call').map(s => [s.toolName, s.status]);
      if (!signal.aborted) res.end('data: [DONE]\n\n');
    } catch (err) {
      status.failures.push(err.code || err.name);
      if (!res.headersSent) res.sendStatus(400);
      else res.end();
    }
  });
  return { status, ready: () => pending.resolve() };
}

module.exports = { browserTurn };
