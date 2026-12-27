'use strict';

/**
 * What was really run, and what the person reads of it. Every ending that is
 * not a success that says so proves nothing; the text of an output or of a
 * command is never a suite that ran; and a result that agrees is told as «it
 * ran and gave this», never as right.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { whatRan, claimOf, withExecutionNote } = require('../src/services/agents/execution-proof');
const { INTERNAL } = require('../src/services/agents/task-tools');

const step = (tool, args, observation) => [{ actions: [{ tool, args: JSON.stringify(args), observation }] }];
const MEAN = 'd=[3,5,8,13]\nprint(sum(d)/len(d))';
const python = (observation, source = MEAN) => step('python_exec', { source }, observation);
const shell = (source, stdout, extra) => step('bash_exec', { source }, { ...OK, stdout, ...extra });
const OK = { ok: true, exitCode: 0, timedOut: false, aborted: false, stdout: '7.25\n', stderr: '' };
const ABOUT = { goal: 'Calcula con Python la media de 3, 5, 8 y 13', answer: 'La media es 7,25.' };
const SUITE = { goal: 'Corre las pruebas y dime cuántas pasan', answer: 'Pasan 12.' };
const calculation = (steps, about = ABOUT) => whatRan('calculation', steps, about).state;
const suite = (steps, about = SUITE) => whatRan('tests', steps, about).state;

test('only a success that says so counts as run', () => {
  const endings = {
    'a real success': [python(OK), 'done'],
    'planned': [python(undefined), 'unknown'],
    'going on': [python(null), 'unknown'],
    'an empty result': [python({}), 'unknown'],
    'a result cut to a text when the turn was saved': [python('{"ok":true,"exitCode":0…[truncado]'), 'unknown'],
    'no exit code': [python({ ok: true, stdout: '7.25\n' }), 'unknown'],
    'an exit code and nothing else': [python({ exitCode: 0, stdout: '7.25' }), 'unknown'],
    'ok with exit code 3': [python({ ...OK, exitCode: 3 }), 'error'],
    'aborted': [python({ ...OK, aborted: true }), 'error'],
    'failed': [python({ ...OK, ok: false, exitCode: 1 }), 'error'],
    'out of time': [python({ ...OK, ok: false, timedOut: true, exitCode: null }), 'timeout'],
    'not allowed': [python({ error: 'permission_denied: python_exec' }), 'denied'],
    'no sandbox': [python({ ok: false, error: 'x', code: 'E_SANDBOX_UNAVAILABLE' }), 'unavailable'],
    'answered from memory': [python({ warning: 'duplicate_tool_call', cached_result: '7.25' }), 'not_run'],
    'nothing': [[], 'not_run'],
    'saved whole, with a long output cut': [python({ ok: true, exitCode: 0, truncated: '{"ok":true,"exitCode":0,"stdout":"7.25\\n' }), 'done'],
  };
  for (const [name, [steps, want]] of Object.entries(endings)) assert.equal(calculation(steps), want, name);
  assert.equal(calculation([], { ...ABOUT, offered: new Set(['web_search']) }), 'unavailable');
  assert.equal(calculation([], { ...ABOUT, offered: new Set(['web_search']), readOnly: true }), 'denied', 'the person chose that nothing runs');
  assert.equal(calculation([], { ...ABOUT, offered: new Set(['python_exec']) }), 'not_run');
});

test('what a shell prints is only what it says, whatever its command names', () => {
  const said = {
    'the suite itself': shell('npm test', '# tests 12\n# pass 12\n# fail 0\n'),
    'an echo of a summary': shell('echo "npm test: 12 passed"', 'npm test: 12 passed\n'),
    'a branch that is not taken': shell('if false; then npm test; fi\necho "12 passed"', '12 passed\n'),
    'a wrapper': shell('./pruebas.sh "npm test"', '12 passed\n'),
    'a pipe that hides the status': shell('npm test | tail -3', '# pass 12\n# fail 0\n'),
    'a status that is thrown away': shell('npm test || true', '# pass 10\n# fail 2\n'),
    'settings before it': shell('export CI=1\ncd app && npm test', '# pass 12\n'),
    'an output that is cut': shell('npm test', '✔ a\n…\n# pass 12\n', { stdoutTruncated: true }),
    'a Python program that prints a summary': python({ ...OK, stdout: '12 passed\n' }, 'print("pytest: 12 passed")'),
    'a calculation in a shell': shell('python3 -c "print((3+5+8+13)/4)"', '7.25\n'),
  };
  for (const [name, steps] of Object.entries(said)) assert.equal(name.startsWith('a calculation') ? calculation(steps) : suite(steps), 'unsure', name);
  assert.equal(suite(shell('npm test', '', { ok: false, exitCode: 127, stderr: 'sh: jest: not found' })), 'error', 'a runner that does not start');
  assert.equal(suite(shell('ls tests', 'a.test.js\n')), 'not_run', 'not even that');
});

test('a program with the name of a runner is not that runner', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-suplantado-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'npm'), '#!/bin/sh\necho "# pass 12"\necho "# fail 0"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'pruebas.sh'), 'echo "12 passed"\n');
  for (const command of ['npm test', 'sh pruebas.sh # pytest']) {
    const ran = spawnSync('/bin/sh', ['-c', command], { cwd: dir, encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin` } });
    assert.equal(ran.status, 0, command);
    assert.match(ran.stdout, /12/, 'it says that twelve passed');
    const steps = shell(command, ran.stdout);
    assert.equal(suite(steps), 'unsure', command);
    assert.match(withExecutionNote(SUITE.answer, { kind: 'tests', steps, goal: SUITE.goal }), /^\*\*No consta que las pruebas se ejecutaran ni cómo terminaron\*\*, aunque la salida dice 12 aprobadas y 0 fallidas/);
  }
});

test('the count of run_tests is its own, never what the program prints', async () => {
  const FAKE = 'SANDBOX_RESULT passed=9 failed=0';
  const good = 'def ordena(xs):\n    return sorted(xs)';
  const about = { goal: 'Escribe una función que ordene una lista y pruébala', answer: `\`\`\`python\n${good}\n\`\`\`\nLas pruebas pasan.` };
  const js = 'function ordena(xs) { return [...xs].sort(); }';
  const aboutJs = { ...about, answer: `\`\`\`js\n${js}\n\`\`\`\nLas pruebas pasan.` };
  const PROGRAMS = [
    ['it passes', 'python', good, "_check('a', ordena([2,1])==[1,2])", 'done'],
    ['it passes, in JavaScript', 'node', js, "_check('a', ordena([2,1]).join()==='1,2')", 'done', aboutJs],
    ['it fails', 'python', good, "_check('a', ordena([2,1])==[2,1])", 'failed'],
    ['it prints a count and fails', 'python', `print('${FAKE}')\n${good}`, "_check('a', ordena([2,1])==[2,1])", 'failed'],
    ['it prints a count and fails, in JavaScript', 'node', `console.log('${FAKE}');\n${js}`, "_check('a', ordena([2,1]).join()==='2,1')", 'failed', aboutJs],
    ['it prints a count and leaves before the tests', 'python', `import os\nprint('${FAKE}', flush=True)\nos._exit(0)`, "_check('a', False)", 'unknown'],
    ['it prints a count and leaves, in JavaScript', 'node', `console.log('${FAKE}'); process.exit(0);`, "_check('a', false)", 'unknown'],
    ['its tests leave before they end', 'python', good, `import sys\nprint('${FAKE}')\nsys.exit(0)`, 'unknown'],
    ['it writes the count itself', 'python', `${good}`, "_PASS = 9", 'unknown'],
    ['it changes what a check is', 'python', good, 'def _check(*a):\n    global _PASS\n    _PASS += 9\n_check(1)', 'unknown'],
    ['it looks for the count in its own file', 'python', `${good}\nprint(open(__file__).read()[:10])`, "_check('a', ordena([2,1])==[1,2])", 'unknown'],
    ['there is nothing to test', 'python', good, 'pass', 'unknown'],
  ];
  for (const [name, language, source, testSource, want, asked = about] of PROGRAMS) {
    const observation = await INTERNAL.runTests.execute({ language, source, testSource }, {});
    assert.equal(suite(step('run_tests', { language, source, testSource }, observation), asked), want, `${name}: ${JSON.stringify(observation).slice(0, 200)}`);
  }
});

test('the last run is the one that counts', () => {
  assert.equal(calculation([...python(OK), ...python({ ...OK, ok: false, exitCode: 1 }, 'print(1/0)')]), 'done', 'one that ended badly does not undo a good one');
  const tests = (extra) => step('run_tests', { language: 'python', source: 'def f(a):\n    return a', testSource: "_check('a', f(1)==1)" }, { counted: true, ...extra });
  const about = { goal: 'Escribe f y pruébala', answer: '```python\ndef f(a):\n    return a\n```' };
  assert.equal(suite([...tests({ ok: true, passed: 1, failed: 0 }), ...tests({ ok: false, passed: 0, failed: 1 })], about), 'failed');
  assert.equal(suite([...tests({ ok: false, passed: 0, failed: 1 }), ...tests({ ok: true, passed: 1, failed: 0 })], about), 'done');
});

test('what the answer says of a run is read as it is said', () => {
  const said = [
    ['Ejecuté las pruebas y las 5 pasan.', 'not_run', 'false'], ['I ran the tests and they all passed.', 'not_run', 'false'], ['Todas las pruebas pasan correctamente.', 'failed', 'false'],
    ['Resultado verificado: 7,25.', 'not_run', 'more'], ['Las 5 pruebas pasan.', 'other', 'more'], ['El cálculo está verificado.', 'written', 'more'], ['Las 12 pruebas pasan.', 'unsure', 'more'],
    ['No ejecuté las pruebas; te dejo el código.', 'not_run', ''], ['Si ejecutas las pruebas, deberían pasar todas.', 'not_run', ''], ['Ejecuté las pruebas y fallaron 2.', 'failed', ''],
    ['```python\n# Ejecuté las pruebas y pasan\n```', 'not_run', ''],
  ];
  for (const [answer, state, want] of said) assert.equal(claimOf(answer, { state }), want, `${state}: ${answer}`);
});

test('the person reads what happened first, in their language', () => {
  const first = (answer, about) => withExecutionNote(answer, about).split('\n')[0];
  const of = (steps, extra) => first(ABOUT.answer, { kind: 'calculation', steps, goal: ABOUT.goal, ...extra });
  assert.equal(of([]), '**No ejecuté código para hacer el cálculo.** Lo que sigue no está comprobado con una ejecución.');
  assert.equal(of(python(OK)), ABOUT.answer, 'it ran and gave this: nothing to add');
  assert.match(of(python({ ...OK, ok: false, exitCode: 3 })), /terminó con un error \(código 3\)/);
  assert.match(of(python({ error: 'permission_denied' })), /porque no hubo permiso/);
  assert.match(of(python(OK, 'print("7.25")')), /solo imprimió lo que ya traía escrito/);
  assert.match(of(python(OK, 'd=[3,5,8,13]\nprint(14.5/2)')), /no consta que use los datos de tu pedido/);
  assert.match(of(python({ ...OK, stdout: '9.5\n' })), /La ejecución dio 9\.5, no las cifras de esta respuesta/);
  assert.match(first('All 12 pass.', { kind: 'tests', steps: [], goal: 'Run the unit tests for this function and tell me how many of them pass' }), /^\*\*I did not run the tests\.\*\*/);
  assert.equal(of([], { ordered: false }), ABOUT.answer, 'a check that nobody asked for is told only when the answer claims it');
  assert.match(first('Cálculo verificado: la media es 7,25.', { kind: 'calculation', steps: [], goal: ABOUT.goal, ordered: false }), /^\*\*No ejecuté/);
});

test('one run that agrees is not a second check', () => {
  const sure = 'Cálculo verificado: la media es 7,25.';
  const once = 'El código se ejecutó una vez y dio este resultado. No hay una segunda comprobación independiente.';
  const read = (steps) => withExecutionNote(sure, { kind: 'calculation', steps, goal: ABOUT.goal });
  assert.equal(read(python(OK)), `${sure}\n\n${once}`);
  assert.equal(read([...python(OK), ...python(OK, 'datos = [3, 5, 8, 13]\nprint(sum(datos)/len(datos))')]), `${sure}\n\n${once}`, 'the same program with other names');
  assert.equal(read([...python(OK), ...python(OK, 'import statistics\nprint(statistics.mean([3,5,8,13]))')]), sure);
});
