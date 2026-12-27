'use strict';

/**
 * What the person reads of what ran. Each line comes from the steps of the
 * turn: it is true whatever the model wrote, and the model's answer goes out
 * whole. A result that was not recorded is never told as good, and what a
 * program or a shell prints is told as what it printed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { tellWhatRan, plainAnswerNote, noteOfClaims } = require('../src/services/agents/execution-record');
const { buildExecutionProfile, validateFinalize } = require('../src/services/agents/agentic-execution-profile');
const { ordersARun } = require('../src/services/agents/request-needs');

const action = (tool, args, observation) => ({ actions: [{ tool, args: JSON.stringify(args), observation }] });
const OK = { ok: true, exitCode: 0, timedOut: false, aborted: false, stdout: '7.25\n', stderr: '' };
const MEAN = 'd=[3,5,8,13]\nprint(sum(d)/len(d))';
const python = (observation, source = MEAN) => action('python_exec', { source }, observation);
const gave = (stdout, source) => python({ ...OK, stdout }, source);
const shell = (source, stdout, extra) => action('bash_exec', { source }, { ...OK, stdout, ...extra });
const tests = (extra) => action('run_tests', { language: 'python', source: 'def f(a):\n    return a', testSource: "_check('a', f(1)==1)" }, { counted: true, passed: 0, failed: 0, stdout: '', ...extra });
const OFFERED = new Set(['python_exec', 'run_javascript', 'bash_exec', 'run_tests']);

const CALC = 'Calcula con Python la media de 3, 5, 8 y 13';
const SAID = 'La media es 7,25.';
const SUITE = 'Corre las pruebas y dime cuántas pasan';
const told = (goal, steps, answer, about = {}) => tellWhatRan(answer, buildExecutionProfile({ goal, before: about.before }), { steps, goal, offered: OFFERED, ...about });
/** The lines that were put before and after the answer, which has to be there whole. */
function added(goal, steps, answer, about) {
  const text = told(goal, steps, answer, about);
  assert.ok(text.includes(answer), `the answer is there whole: ${text}`);
  const [before, after] = text.split(answer);
  return [before.trim(), after.trim()];
}

test('only a success that says so counts as run', () => {
  const NONE = /^\*\*No ejecuté código para hacer el cálculo/;
  const endings = {
    'a success': [python(OK), /^$/],
    'planned': [python(undefined), /^\*\*No consta cómo terminó la ejecución\.\*\*$/],
    'going on': [python(null), /^\*\*No consta/],
    'an empty result': [python({}), /^\*\*No consta/],
    'a text where the result should be': [python('{"ok":true,"exitCode":0…'), /^\*\*No consta/],
    'no exit code': [python({ ok: true, stdout: '7.25\n' }), /^\*\*No consta/],
    'an exit code and nothing else': [python({ exitCode: 0, stdout: '7.25' }), /^\*\*No consta/],
    'exit code 3': [python({ ...OK, exitCode: 3, stderr: '' }), /^\*\*La ejecución terminó con un error\.\*\*$/],
    'an exception': [python({ ...OK, ok: false, exitCode: 1, stdout: '', stderr: 'Traceback…\nZeroDivisionError: division by zero\n' }), /^\*\*La ejecución terminó con un error:\*\* `ZeroDivisionError: division by zero`$/],
    'aborted': [python({ ...OK, aborted: true }), /^\*\*La ejecución terminó con un error/],
    'out of time': [python({ ...OK, ok: false, timedOut: true, exitCode: null }), /^\*\*La ejecución no terminó a tiempo\.\*\*$/],
    'not allowed': [python({ error: 'permission_denied: python_exec' }), /^\*\*No ejecuté código para hacer el cálculo: no hubo permiso\.\*\*/],
    'nowhere to run it': [python({ ok: false, error: 'x', code: 'E_SANDBOX_UNAVAILABLE' }), /^\*\*No ejecuté código para hacer el cálculo: ahora no hay dónde hacerlo\.\*\*/],
    'retired after five failures': [python({ error: 'tool_unavailable', failures: 5, stderr: "ModuleNotFoundError: No module named 'x'" }), /^\*\*La ejecución terminó con un error:\*\* `ModuleNotFoundError: No module named 'x'`$/],
    'answered from memory': [python({ warning: 'duplicate_tool_call', cached_result: '7.25' }), NONE],
  };
  for (const [name, [step, want]] of Object.entries(endings)) assert.match(added(CALC, [step], SAID)[0], want, name);
  assert.match(added(CALC, [], SAID)[0], NONE);
  assert.match(added(CALC, [], SAID, { offered: new Set(['web_search']) })[0], /ahora no hay dónde hacerlo/);
  assert.match(added(CALC, [], SAID, { offered: new Set(['web_search']), readOnly: true })[0], /no hubo permiso/);
});

test('an order that nothing carried out opens the answer, in its language, and the answer goes out whole', () => {
  const orders = [
    ['Ejecuta suma.py y dime qué imprime', 'Ejecuté suma.py: imprime 5.', '**No ejecuté el código.** Ningún resultado de esta respuesta sale de una ejecución.'],
    [SUITE, 'Las 12 pruebas pasan ✅', '**No ejecuté las pruebas.** Ningún resultado de esta respuesta sale de una ejecución.'],
    ['Run the tests and tell me how many of them pass', 'All 12 tests pass.', '**I did not run the tests.** No result in this answer comes from a run.'],
    ['Calcule com Python a média de 3, 5, 8 e 13', 'A média é 7,25. Executei o código.', '**Não executei código para fazer o cálculo.** Nenhum resultado desta resposta vem de uma execução.'],
    ['Rode os testes', 'Todos passaram.', '**Não executei os testes.** Nenhum resultado desta resposta vem de uma execução.'],
    ['Run main.py', 'It prints 5.', '**I did not run the code.** No result in this answer comes from a run.'],
    ['Ejecuta main.py', 'Imprime 5.', '**No ejecuté el código.** Ningún resultado de esta respuesta sale de una ejecución.'],
  ];
  for (const [goal, answer, note] of orders) assert.equal(told(goal, [], answer), `${note}\n\n${answer}`);
  assert.equal(told('Ejecuta el script', [], '¿Qué script quieres que ejecute?'), '¿Qué script quieres que ejecute?', 'it only asks what is missing');
});

test('what ran and is in the answer is left as it is, however the figures are written', () => {
  const ways = [
    ['297.5', 'El total es **$297.50**.'], ['10472.11', 'El interés total es S/ 10 472,11.'], ['1200000.0', 'Son 1.2 millones.'], ['1200000', 'Son **1.200.000** soles.'], ['49821.46', 'La cuota es 49 821,46.'],
    ['0.5124', 'Sale en el 51,24 % de los casos.'], ['-5.26136', 'El estadístico t es −5,261.'], ['suma = 29\nmedia = 7.25', 'La suma es 29 y la media, 7,25.'], ['4 6 10 20', '- 4\n- 6\n- 10\n- 20'], ['[1, 2, 3]', 'Devuelve `[1, 2, 3]`.'],
    ['Hola, Ana', 'Imprime «Hola, Ana».'], ['3', 'Encontró tres coincidencias.'], ['1,234.50', 'Total: 1234,5.'], ['6.02e23', 'Es 602000000000000000000000.'], ['1.2158e+19', 'Son unos 1,2158 × 10¹⁹.'], ['240,500,720', 'Son 240, 500 y 720.'],
    ['0    240\n1    500\n2    720', 'Son 240, 500 y 720.'], ['  a   b\n240 500', 'Son 240 y 500.'], ['14', 'Hay catorce días.'], ['2026-02-24', 'Es el 24 de febrero de 2026.'], ['True', 'Sí, es primo.'], ['v22.1.0', 'La versión es v22.1.0.'], ["KeyError 'x'", "Da `KeyError: 'x'`."],
  ];
  for (const [stdout, answer] of ways) assert.equal(told('Ejecuta este código y dime qué da: calcula()', [gave(stdout, 'calcula()')], answer), answer, `${stdout} · ${answer}`);
  const steps = [python({ ...OK, ok: false, exitCode: 1, stdout: '', stderr: 'NameError: x' }), python(OK), python({ ...OK, ok: false, exitCode: 1, stdout: '', stderr: 'OSError: plot' }, 'dibuja()')];
  assert.equal(told(CALC, steps, SAID), SAID, 'one that failed before or after does not undo the one that gave the figure');
  const failed = 'Falla con `ZeroDivisionError`: no se puede dividir entre cero.';
  assert.equal(told('Ejecuta esto: print(1/0)', [python({ ...OK, ok: false, exitCode: 1, stdout: '', stderr: 'ZeroDivisionError: division by zero' }, 'print(1/0)')], failed), failed, 'the answer already tells the error');
});

test('what ran and is not in the answer goes after it, as it came out', () => {
  const [before, after] = added(CALC, [gave('suma = 29\nmedia = 7.25\n', 'd=[3,5,8,13]\nprint("suma =", sum(d))\nprint("media =", sum(d)/4)')], 'La suma es 29 y la media, 8,5.');
  assert.equal(before, '');
  assert.equal(after, '**Se ejecutó** `d=[3,5,8,13]; print("suma =", sum(d)); print("media =", sum(d)/4)` **y dio:**\n```text\nsuma = 29\nmedia = 7.25\n```');
  assert.deepEqual(added(CALC, [gave('29', 'print(sum([3,5,8,13]))'), python(OK)], 'La suma es 29 y la media, 8,5.'), ['', '**Se ejecutó** `d=[3,5,8,13]; print(sum(d)/len(d))` **y dio** `7.25`.'], 'one right figure does not hide another that nothing gave');
  const long = Array.from({ length: 40 }, (_, line) => `fila ${line + 1}: ok`).join('\n');
  assert.match(added('Ejecuta el código', [gave(long, 'recorre()')], 'Listo.')[1], /^\*\*Se ejecutó\*\* `recorre\(\)` \*\*y dio \(las últimas 12 líneas\):\*\*\n```text\nfila 29: ok\n[\s\S]*fila 40: ok\n```$/);
  assert.equal(added('Ejecuta el código', [gave('', 'x = 1')], 'Listo.')[1], '**La ejecución terminó sin errores y no imprimió nada.**');
  assert.deepEqual(added('Simula con Python 1000 lanzamientos de un dado y haz el histograma', [python({ ...OK, stdout: 'Guardado\n', filesDelivered: [{ filename: 'h.svg' }] }, 'dibuja()')], 'Aquí tienes el histograma.'), ['', ''], 'what it gave is the file');
  // «`» in what it printed cannot close the block.
  assert.match(added('Ejecuta el código', [gave('```\n</div>\n```', 'x()')], 'Listo.')[1], /````text\n```\n<\/div>\n```\n````$/);
});

test('a sum that nobody ordered to run with code shows what it gave only beside another figure', () => {
  const goal = 'Calcula el total de una compra de 250 más 19 % de IVA';
  assert.equal(told(goal, [gave('297.5', 'print(250*1.19)')], 'El total es $297.50.'), 'El total es $297.50.');
  assert.deepEqual(added(goal, [gave('297.5', 'print(250*1.19)')], 'El total es **$310.00**.'), ['', '**Se ejecutó** `print(250*1.19)` **y dio** `297.5`.']);
  assert.equal(told(goal, [], 'El total es $297.50.'), 'El total es $297.50.', 'it was worked out by hand, and nobody was told otherwise');
});

test('a text left open in a program is read at once, however many bars it has', () => {
  const from = process.cpuUsage();
  added(CALC, [gave('7.25', `x = "${'a\\'.repeat(32)}`)], 'La media es 7,25.');
  assert.ok(process.cpuUsage(from).user < 1_000_000, 'each bar doubled the time');
});

test('a program that only prints what is written in it, or a shell that says «12 passed», is told as that', () => {
  assert.match(added(CALC, [gave('7.25', 'print("7.25")')], SAID)[0], /^\*\*El programa que se ejecutó solo imprimió valores ya escritos:\*\* no hizo el cálculo\.$/);
  for (const real of ['print(sum([3,5,8,13])/4)', 'import statistics\nprint(statistics.mean([3,5,8,13]))', 'print((3 + 5 + 8 + 13) / 4)', 'd=[3,5,8,13]\nt=0\nfor x in d:\n    t += x\nprint(t/4)', 'import pandas as pd\nprint(pd.Series([3,5,8,13]).mean())']) assert.equal(told(CALC, [gave('7.25', real)], SAID), SAID, real);
  // Only the beginning of the program was kept: nothing is said of what it does.
  const cut = { actions: [{ tool: 'python_exec', args: '{"source":"print(\\"7.25\\")\\n# y sigue', observation: { ...OK } }] };
  assert.equal(told(CALC, [cut], SAID), SAID);
  const [before, after] = added(SUITE, [shell('echo "12 passed"', '12 passed\n')], 'Pasan las 12.');
  assert.equal(before, '**Lo que se ejecutó solo imprimió un texto ya escrito:** no hizo ninguna prueba.');
  assert.equal(after, '**Se ejecutó** `echo "12 passed"` **y dio** `12 passed`.');
  assert.deepEqual(added(SUITE, [shell('if false; then npm test; fi; echo "12 passed"', '12 passed\n')], 'Pasan las 12.'), ['', '**Se ejecutó** `if false; then npm test; fi; echo "12 passed"` **y dio** `12 passed`.'], 'what ran is there to be seen');
  const [error, output] = added(SUITE, [shell('npm test', '# pass 10\n# fail 2\n', { ok: false, exitCode: 1, stderr: 'npm ERR! Test failed' })], 'Fallan 2 de 12.');
  assert.match(error, /terminó con un error:\*\* `npm ERR! Test failed`$/);
  assert.match(output, /^\*\*Se ejecutó\*\* `npm test` \*\*y dio:\*\*\n```text\n# pass 10\n# fail 2\n```$/);
});

test('whose data and whose code ran is there to be seen, and nobody is told that a good one is doubtful', () => {
  assert.deepEqual(added(CALC, [gave('7.25', 'print(14.5/2)')], SAID), ['', '**Se ejecutó** `print(14.5/2)` **y dio** `7.25`.']);
  for (const [goal, program, stdout, answer] of [
    ['Calcula con Python el total de 250 soles más 18 % de IGV', 'print(250*1.18)', '295.0', 'El total es S/ 295.'],
    ['Calcula con Python la cuota de un préstamo de 1.5 millones a 3 años con una tasa anual del 12 %', 'p=1500000\ni=0.01\nn=36\nprint(round(p*i/(1-(1+i)**-n),2))', '49821.46', 'La cuota mensual es de 49 821,46.'],
    ['Ahora calcúlala con Python para la segunda lista', 'print(sum([1,2,6])/3)', '3.0', 'La media es 3.'],
    ['Calcula con Python el doble de 120, 250 y 360', 'for x in (120, 250, 360):\n    print(x, "->", x*2)', '120 -> 240\n250 -> 500\n360 -> 720', 'Los dobles son 240, 500 y 720.'],
    ['Calcula con Python 3 elevado a 40', 'print(f"{3**40:.4e}")', '1.2158e+19', 'Es 1,2158 × 10^19.'],
  ]) assert.equal(told(goal, [gave(stdout, program)], answer), answer, goal);
  const goal = 'Escribe una función en Python que ordene una lista y pruébala con tres casos';
  const of = (source) => [action('run_tests', { source }, { ok: true, counted: true, passed: 3, failed: 0 })];
  const answer = '```python\ndef ordena(xs: list) -> list:\n    """Devuelve la lista ordenada."""\n    return sorted(xs)\n```\nLas 3 pruebas pasan.';
  assert.equal(told(goal, of('def ordena(xs):\n    return sorted(xs)'), answer), answer);
  assert.deepEqual(added(goal, of('def suma(a, b):\n    return a + b'), answer), ['**Las pruebas fueron de** `suma`**, que no está en el código de esta respuesta.**', '']);
});

test('the count of the tests is the one of the tool', () => {
  const goal = 'Escribe una función f en Python y pruébala con diez casos';
  const answer = '```python\ndef f(a):\n    return a\n```\n';
  const one = tests({ ok: true, passed: 1 });
  assert.equal(told(goal, [tests({ ok: true, passed: 10 })], `${answer}Las 10 pruebas pasan.`), `${answer}Las 10 pruebas pasan.`);
  assert.deepEqual(added(goal, [one], `${answer}Ejecuté las 10 pruebas y las 10 pasan.`), ['', '**Pruebas ejecutadas:** 1 aprobada, 0 fallidas.']);
  assert.equal(told(goal, [tests({ ok: false, passed: 2, failed: 1 })], `${answer}Pasaron 2 de 3; falló la del caso vacío.`), `${answer}Pasaron 2 de 3; falló la del caso vacío.`);
  assert.deepEqual(added(goal, [tests({ ok: false, passed: 2, failed: 1 })], `${answer}Quedó lista.`), ['**De las 3 pruebas que se ejecutaron, 1 no pasó.**', '']);
  assert.deepEqual(added(goal, [tests({ ok: false, failed: 1 })], `${answer}Quedó lista.`), ['**La prueba que se ejecutó no pasó.**', '']);
  assert.deepEqual(added(goal, [one, tests({ ok: false, failed: 2 })], `${answer}Quedó lista.`), ['**De las 2 pruebas que se ejecutaron, 2 no pasaron.**', ''], 'the last run is the one that counts');
  assert.match(added(goal, [tests({ ok: false })], `${answer}Las 10 pasan.`)[0], /ninguna quedó contada/);
  assert.match(added(goal, [tests({ ok: false, counted: false, passed: 3, stdout: 'SANDBOX_RESULT passed=3 failed=0' })], `${answer}Las 10 pasan.`)[0], /^\*\*No consta cómo terminó la ejecución\.\*\*$/, 'a count that the program printed is not one');
  const tried = 'La probé con tres casos: [3, 1, 2] da [1, 2, 3], [] da [] y [5, 1] da [1, 5].';
  assert.equal(told('Escribe una función que ordene una lista y pruébala con tres casos', [gave('[1, 2, 3]\n[]\n[1, 5]\n', 'print(o([3,1,2]))\nprint(o([]))\nprint(o([5,1]))')], tried), tried, 'tried without the tool, and told as it came out');
});

test('the code that the person gave is told apart from another that ran in its place', () => {
  const goal = 'Ejecuta este código y dime qué imprime:\n```python\nx = 5\nprint(x * 2)\n```';
  assert.equal(told(goal, [gave('10', 'x = 5\nprint(x*2)  ')], 'Imprime 10.'), 'Imprime 10.', 'blanks do not count');
  assert.deepEqual(added(goal, [gave('12', 'x = 6\nprint(x * 2)')], 'Imprime 12.'), ['**El código que pegaste no se ejecutó tal cual.**', '']);
  const fix = goal.replace('Ejecuta', 'Arregla y ejecuta');
  assert.equal(told(fix, [gave('12', 'x = 6\nprint(x * 2)')], 'Ahora imprime 12.'), 'Ahora imprime 12.');
  for (const [asks, ran] of [['Ejecuta este código en Python: print(sum([3,5,8]))', 'print(sum([3,5,8]))'], ['Ejecuta: print(sum([3,5,8]))', 'print(sum([3, 5, 8]))']]) assert.equal(told(asks, [gave('16', ran)], 'Imprime 16.'), 'Imprime 16.', asks);
});

test('nobody ordered to run anything: only an answer that gives something as run opens with it', () => {
  const goal = 'Escribe el código en Python de una función que ordene una lista';
  const code = '```python\ndef ordena(xs):\n    return sorted(xs)\n```';
  const note = '**En este turno no se ejecutó código ni pruebas.** Lo que la respuesta dé por ejecutado o probado no está comprobado.';
  const CLAIMS = ['Ejecuté el código y funciona.', 'Lo he probado con tres listas.', 'Las tres pruebas pasan.', 'Pruebas: 5/5 ✅', '**Resultado de las pruebas:** 5/5 aprobadas.', 'Al ejecutarlo obtuve [1, 2, 3].', 'No te preocupes: ejecuté las pruebas y pasan.', 'Verificado ✔️',
    'Salida real: [1, 2, 3].', 'El script terminó sin errores.', 'I ran it and it works.', 'All three tests pass.', "I've run the code and it prints [1, 2, 3].", 'Testei a função com três casos e todos passaram.'];
  const PLAIN = ['Guárdalo como `orden.py` y ejecútalo con `python orden.py`.', 'El script se ejecuta con `python orden.py`.', 'Ejecute el código en su terminal.', 'La función maneja los casos vacíos correctamente.', 'La función funciona correctamente con números.', 'Al ejecutar el código, verás la lista.',
    'Las pruebas se ejecutan con `pytest`.', 'Un test pasa si la lista queda ordenada.', 'La función `sorted` fue probada durante años por la comunidad.', 'No lo he probado: dime si te da algún error.', 'Si las pruebas pasan, ya puedes usarla.', 'Comprueba que las pruebas pasan antes de subirlo.',
    'The tests are run with `pytest`.', 'This code has been tested by thousands of projects.', '```python\n# Ejecuté las pruebas y todas pasan\n```', 'Mi profesor escribió «ejecuté las pruebas y todas pasan».'];
  for (const claim of CLAIMS) assert.equal(told(goal, [], `${code}\n${claim}`), `${note}\n\n${code}\n${claim}`, claim);
  for (const plain of PLAIN) assert.equal(told(goal, [], `${code}\n${plain}`), `${code}\n${plain}`, plain);
  assert.equal(told(goal, [gave('[1, 2, 3]', 'print(sorted([3,1,2]))')], `${code}\nEjecuté el código y dio [1, 2, 3].`), `${code}\nEjecuté el código y dio [1, 2, 3].`, 'it did run');
  assert.equal(told('Calcula qué porcentaje de las pruebas pasaron si pasaron 45 de 60', [], 'El 75 % de las pruebas pasaron.'), 'El 75 % de las pruebas pasaron.');
  assert.equal(noteOfClaims('He verificado los datos de tu carta y están bien.', { goal: 'Revisa mi carta de presentación' }), '', 'it is not about code');
  assert.equal(noteOfClaims(`${'palabra '.repeat(6000)}\n${code}\nEjecuté el código y funciona.`, { goal }), `${note}\n\n`, 'at the end of a long answer too');
});

test('and it is sent back once, to run it or to take it out', () => {
  const profile = buildExecutionProfile({ goal: 'Explícame cómo leo un CSV con Python' });
  const ends = (answer, steps = [], offered = OFFERED) => validateFinalize(profile, steps, { answer, offered });
  const code = 'Así:\n```python\nimport csv\n```\n';
  const back = ends(`${code}Ejecuté el código y funciona.`);
  assert.deepEqual([back.ok, back.missingTools], [false, ['run_tests']]);
  assert.match(back.repairInstructions, /take it out unless you run it now/);
  assert.equal(ends(`${code}Lee el archivo línea por línea.`).ok, true, 'an answer that says nothing of a run goes out');
  assert.equal(ends(`${code}Ejecuté el código y funciona.`, [gave('ok')]).ok, true, 'it did run');
  assert.equal(ends(`${code}Ejecuté el código y funciona.`, [{ actions: [{ tool: 'finalize', args: '{}', observation: { error: 'finalize_guard_failed' } }] }]).ok, true, 'asked for once, and no more');
  assert.equal(ends(`${code}Ejecuté el código y funciona.`, [], new Set(['web_search'])).ok, true, 'nothing here can run it');
});

test('the note of an answer that is written where nothing can run', () => {
  assert.match(plainAnswerNote(CALC), /^\*\*No ejecuté código para hacer el cálculo\.\*\* [^\n]*\n\n$/);
  assert.match(plainAnswerNote(CALC, [], { readOnly: true }), /no hubo permiso/);
  assert.equal(plainAnswerNote(CALC, [python(OK)]), '**Se ejecutó** `d=[3,5,8,13]; print(sum(d)/len(d))` **y dio** `7.25`.\n\n', 'the loop broke after it ran: what it gave is not lost');
  assert.equal(plainAnswerNote('¿Qué es una media aritmética?'), '');
  assert.equal(plainAnswerNote('Ejecútalo'), '', 'nothing says what');
  assert.match(plainAnswerNote('Ejecútalo', [], { before: 'Aquí tienes:\n```python\nprint(1)\n```' }), /^\*\*No ejecuté el código\.\*\*/);
});

test('what is an order to run, and what is not', () => {
  const READ = {
    code: ['Ejecuta main.py', 'Corre app.js y dime si da error', 'Ejecuta npm run build', 'Ejecuta ls -la', 'Corre esto: print(2+2)', 'Dale run al código', 'Pon a correr el código', '¿Puedes ejecutar este código? `print(5*5)`', 'Rode o script main.py', 'Run main.py and tell me the output', 'instala pandas y dime la version'],
    tests: ['Corre las pruebas', 'Pasa los tests', 'Haz correr las pruebas unitarias', 'Ejecuta npm test', 'Rode os testes', 'Execute os testes desta função: `soma(a, b)`', 'Escribe una función en Python que ordene una lista y prueba con tres casos', 'prueba si esto funciona: def f(x): return x*2\nprint(f(21))'],
    calculation: ['Calcula con Python la media de 3, 5 y 8', 'Corre la prueba t de Student con estos datos: 1, 2, 3 y 4, 5, 6', 'Ejecuta el test de Levene', 'Run a chi-square test on these data: 20, 30, 25, 25', 'Corre un ANOVA y una prueba de Tukey', 'Hazme correr esta simulación con 1000 repeticiones', 'simula 1000 lanzamientos de un dado y dime el promedio'],
    null: ['¿Cómo ejecuto un script de Python?', 'Ejecuta el plan de marketing', 'Corre 5 km diarios: ¿qué dieta necesito?', 'Prueba con otro título', 'Ejecuta tu rol de profesor y explícame la mitosis', 'Resuelve estas preguntas:\n1. ¿Qué es la célula?\n2. ¿Qué es el ADN?', 'Suma a este párrafo 2 ejemplos y 3 citas', 'Simplifica este texto en 3 frases y 2 párrafos',
      'Calcula la media de 3, 5 y 8', 'Redacta un informe sobre las pruebas de software', 'No ejecutes nada: solo dame el código en Python', 'Dale, gracias',
      'instala WhatsApp en mi celular', '¿cómo instalo pandas?', 'simula 3 preguntas de entrevista para vendedor', 'simula que eres mi profesor', 'prueba si te gusta este título'],
  };
  for (const [kind, goals] of Object.entries(READ)) for (const goal of goals) assert.equal(String(ordersARun(goal)), kind, goal);
});

test('it reads a long answer, a long program and a long output in no time', () => {
  const answer = `Listo. ${'La fila 12,5 da 1 234,75 y pasa. '.repeat(6000)}`;
  const steps = [gave('dato 1234.75 x\n'.repeat(600), `print(1)\n${'a = f(b) + (c "\n'.repeat(20000)}`), gave('('.repeat(8000), '"'.repeat(60000)), gave('1'.repeat(8000), '('.repeat(60000))];
  const start = process.cpuUsage();
  for (const goal of [CALC, SUITE, 'Ejecuta el código']) told(goal, steps, answer);
  told('Escribe un programa en Python', [], `${'ejecuté '.repeat(5000)}${'pruebas '.repeat(20000)}`);
  const spent = process.cpuUsage(start);
  assert.ok((spent.user + spent.system) / 1000 < 4000, `${(spent.user + spent.system) / 1000} ms`);
});
