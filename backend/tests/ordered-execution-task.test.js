'use strict';

// The same rule for a task of the cloud, and for one that is taken up again
// after a restart: what no step shows as run is never given as run. The whole
// task runs here (real loop, real client, real Python); the model is a local
// server that says what each case scripts.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { withTaskEnv, rememberEnv, payload } = require('./helpers/agent-retry-runner.cjs');
const reactAgent = require('../src/services/react-agent');
const { validateFinalize, buildExecutionProfile } = require('../src/services/agents/agentic-execution-profile');

const MEAN = 'Calcula con Python la media de 3, 5, 8 y 13';
const TESTS = 'Escribe una función en Python que ordene una lista y pruébala con tres casos';
const CODE = '```python\ndef ordena(xs):\n    return sorted(xs)\n```';
const python = (source) => ['python_exec', { source }];
const finalize = (answer) => ['finalize', { answer }];

/** A provider whose model does each step of `script`, and repeats the last one. */
async function withModel(script, fn) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const offered = (body.tools || []).map((tool) => tool.function?.name);
      let message = { role: 'assistant', content: 'nota interna' };
      if (offered.includes('finalize')) {
        const [name, args] = script[Math.min(calls.length, script.length - 1)];
        calls.push({ name, offered });
        message = { role: 'assistant', content: '', tool_calls: [{ id: `call-${calls.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        id: 'chatcmpl-1', object: 'chat.completion', model: body.model,
        choices: [{ index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }));
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const restoreEnv = rememberEnv(['OPENAI_BASE_URL', 'REDIS_URL']);
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  delete process.env.REDIS_URL;
  try { return await fn(calls); } finally {
    restoreEnv();
    server.closeAllConnections?.();
    await new Promise((resolve) => { server.close(resolve); });
  }
}

let count = 0;
const { run } = reactAgent;
const task = (goal, script) => withModel(script, (calls) => withTaskEnv(`ordered-${count += 1}`, (client, args) => run(client, args), async ({ runAgentTaskJob, taskStore }) => {
  const taskId = `task-ordered-${count}`;
  const result = await runAgentTaskJob(payload(taskId, { model: 'gpt-6-luna', modelPinned: true, goal, displayGoal: goal, maxSteps: 10 }));
  const { streamState } = taskStore.getTaskSnapshotForUser(taskId, `user-${taskId}`);
  return { answer: streamState.finalText, status: result.status, artifacts: streamState.artifacts || [], calls };
}));

test('a task that ran the calculation delivers its answer as it is', async () => {
  const { answer, status } = await task(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/len(d))'), finalize('La media es 7,25.')]);
  assert.equal(status, 'completed');
  assert.equal(answer, 'La media es 7,25.');
});

test('a task that did not run it, or whose run failed, opens with it and delivers its answer whole', async () => {
  const none = await task(MEAN, [finalize('La media es 7,25.')]);
  assert.equal(none.answer, '**No ejecuté código para hacer el cálculo.** Ningún resultado de esta respuesta sale de una ejecución.\n\nLa media es 7,25.');
  const failed = await task(MEAN, [python('d=[3,5,8,13]\nprint(sum(d)/0)'), finalize('La media es 7,25.')]);
  assert.equal(failed.answer, '**La ejecución terminó con un error:** `ZeroDivisionError: division by zero`\n\nLa media es 7,25.');
  const claim = `${CODE}\nEjecuté las tres pruebas y todas pasan. Devuelve una lista nueva.`;
  const { answer } = await task(TESTS, [finalize(claim)]);
  assert.equal(answer, `**No ejecuté las pruebas.** Ningún resultado de esta respuesta sale de una ejecución.\n\n${claim}`);
});

test('«…presupuesto 120. Responde solo: Listo» is answered «Listo», also as a task: no document is demanded nor made', async () => {
  const goal = 'Para una prueba, recuerda estos datos ficticios: proyecto Faro, color verde y presupuesto 120. Responde solo: Listo';
  const { answer, status, artifacts, calls } = await task(goal, [finalize('Listo')]);
  assert.deepEqual([answer, status, artifacts, calls.length], ['Listo', 'completed', [], 1]);
});

// ─── Taken up again ──────────────────────────────────────────────────────

const reply = ([name, args]) => ({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: `c-${count += 1}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const scripted = (script) => { let i = 0; return { chat: { completions: { create: async () => reply(script[Math.min(i++, script.length - 1)]) } } }; };

/** The turn stops right after `first`, its state goes through JSON as in the store, and another process goes on. */
async function takenUpAgain({ goal, first, result, answer }) {
  const tool = { name: first[0], description: 'runs code', parameters: { type: 'object', properties: {} }, execute: async () => result };
  const profile = buildExecutionProfile({ goal });
  const offered = new Set([first[0]]);
  const finalizeGuard = ({ steps, answer: said, unavailableTools }) => validateFinalize(profile, steps, { answer: said, offered, unavailableTools });
  const saved = [];
  await reactAgent.run(scripted([first]), { query: goal, tools: [tool], maxSteps: 1, finalizeGuard, onCheckpoint: (state) => saved.push(JSON.stringify(state)) });
  const again = await reactAgent.run(scripted([finalize(answer)]), { query: goal, tools: [tool], maxSteps: 9, finalizeGuard, resumeCheckpoint: JSON.parse(saved.at(-1)) });
  const { tellWhatRan } = require('../src/services/agents/execution-record');
  return { answer: tellWhatRan(again.finalAnswer, profile, { goal, offered, steps: again.steps }), stopped: again.stoppedReason, refused: again.steps.flatMap(({ actions }) => actions || []).filter(({ observation }) => observation?.error === 'finalize_guard_failed').length };
}
const ended = (fields) => ({ ok: true, exitCode: 0, timedOut: false, aborted: false, stderr: '', ...fields });
const LONG = `${'una línea de la salida que ocupa bastante sitio\n'.repeat(80)}`; // cut when the turn is saved

test('a run with a long output keeps, once the turn is taken up again, how it ended and what it gave', async () => {
  const first = python('d=[3,5,8,13]\nprint(sum(d)/len(d))');
  const good = await takenUpAgain({ goal: MEAN, first, result: ended({ stdout: `${LONG}7.25\n` }), answer: 'La media es 7,25.' });
  assert.deepEqual([good.answer, good.stopped, good.refused], ['La media es 7,25.', 'finalized', 0], 'nothing is run twice nor asked for again');
  const other = await takenUpAgain({ goal: MEAN, first, result: ended({ stdout: `${LONG}7.25\n` }), answer: 'La media es 8,5.' });
  assert.match(other.answer, /^La media es 8,5\.\n\n\*\*Se ejecutó\*\* `d=\[3,5,8,13\]; print\(sum\(d\)\/len\(d\)\)` \*\*y dio[\s\S]*\n7\.25\n```$/, 'and never its exit code nor its time as if they were the result');
  const failed = await takenUpAgain({ goal: MEAN, first, result: ended({ ok: false, exitCode: 1, stdout: LONG, stderr: `${LONG}ZeroDivisionError: division by zero` }), answer: 'La media es 7,25.' });
  assert.equal(failed.answer, '**La ejecución terminó con un error:** `ZeroDivisionError: division by zero`\n\nLa media es 7,25.');
  const late = await takenUpAgain({ goal: MEAN, first, result: ended({ ok: false, exitCode: null, timedOut: true, stdout: LONG }), answer: 'La media es 7,25.' });
  assert.match(late.answer, /^\*\*La ejecución no terminó a tiempo\.\*\*/);
});

test('the count of the tests survives too, and what was printed in its place does not become one', async () => {
  const first = ['run_tests', { language: 'python', source: 'def ordena(xs):\n    return sorted(xs)', testSource: "_check('a', ordena([2,1])==[1,2])" }];
  const answer = `${CODE}\nLas tres pruebas pasan.`;
  const counted = { ok: true, passed: 3, failed: 0, counted: true, timedOut: false, failures: [], stderr: '' };
  const good = await takenUpAgain({ goal: TESTS, first, result: { ...counted, stdout: LONG }, answer });
  assert.equal(good.answer, answer);
  const bad = await takenUpAgain({ goal: TESTS, first, result: { ...counted, ok: false, passed: 2, failed: 1, stdout: LONG }, answer });
  assert.match(bad.answer, /^\*\*De las 3 pruebas que se ejecutaron, 1 no pasó\.\*\*/);
  const printed = await takenUpAgain({ goal: TESTS, first, result: { ...counted, ok: false, passed: 0, counted: false, stdout: `SANDBOX_RESULT passed=3 failed=0\n${LONG}` }, answer });
  assert.match(printed.answer, /^\*\*No consta cómo terminó la ejecución\.\*\*/);
});

test('a result that was lost with the restart proves nothing', async () => {
  const first = python('d=[3,5,8,13]\nprint(sum(d)/len(d))');
  for (const result of [null, undefined, 'texto suelto']) {
    const { answer } = await takenUpAgain({ goal: MEAN, first, result, answer: 'La media es 7,25.' });
    assert.match(answer, /^\*\*(?:No consta cómo terminó la ejecución|La ejecución terminó con un error)/, String(result));
  }
});
