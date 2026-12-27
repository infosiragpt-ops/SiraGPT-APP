'use strict';

/**
 * What ran in a turn, as its steps record it.
 *
 * «Ejecuta este código», «corre las pruebas»: when nothing ran, or the run
 * failed, the answer opens with that; when it ran, what it gave goes after an
 * answer that does not show it. Each line is written here from the steps, so it
 * holds whatever the model says. The answer is never cut nor corrected: its
 * wording proves neither that something ran nor that it did not.
 *
 * Pure and linear.
 */

const { ordersARun } = require('./request-needs');
const { splitPastedCode } = require('../pasted-code');

const SHELLS = new Set(['bash_exec', 'host_bash', 'project_exec']);
const RUNS_CODE = new Set([...SHELLS, 'python_exec', 'run_javascript', 'run_tests']);
// It runs a program too, and what that gives is the file.
const MAKES_A_FILE = 'create_document';
// What each thing is run with, the best first.
const RUN_WITH = { tests: ['run_tests', 'python_exec', 'bash_exec'], code: ['python_exec', 'run_javascript', 'bash_exec'], calculation: ['python_exec', 'run_javascript'] };
// These always say how the process ended; the JavaScript one has no process.
const HAS_EXIT_CODE = new Set([...SHELLS, 'python_exec']);
const NOT_ALLOWED_RE = /permission_denied|approval_unavailable|composer_(?:read_only|approval_required|workspace_scope)|not_authorized/i;
const NOT_THERE_RE = /tool_unavailable|sandbox_unavailable|E_SANDBOX/i;

// ─── The steps ───────────────────────────────────────────────────────────

function argsOf(action) {
  if (action?.args && typeof action.args === 'object') return action.args;
  try { return JSON.parse(action?.args) || {}; } catch { return { cut: true }; } // when the turn was saved: a part of a program tells nothing of it
}

const programIn = (args) => [args.source, args.code, args.script, args.command, Array.isArray(args.cmd) ? args.cmd.join(' ') : args.cmd]
  .find((text) => typeof text === 'string' && text.trim()) || '';

const outputIn = (seen) => [seen?.stdout, ...(Array.isArray(seen?.logs) ? seen.logs : []), seen?.result]
  .filter((text) => text !== undefined && text !== null && typeof text !== 'boolean' && text !== '')
  .map((text) => (typeof text === 'string' ? text : JSON.stringify(text))).join('\n').trim();

/** The line that says why it failed: «ModuleNotFoundError: No module named 'x'». */
function errorIn(seen) {
  const said = [seen?.stderr, seen?.error, seen?.message].find((text) => typeof text === 'string' && text.trim() && text !== 'tool_reported_failure');
  const lines = String(said || '').trim().split('\n').map((line) => line.trim()).filter(Boolean);
  return (lines.findLast((line) => /^[\w.]*(?:Error|Exception|Interrupt|Exit)\b/.test(line)) || lines.at(-1) || '').slice(0, 200);
}

/**
 * How one action ended. Only a success that says so is one: an action that is
 * planned or going on, whose result was lost when the turn was taken up again,
 * or that says less than its tool always does, proves nothing.
 */
function outcomeOf({ tool, observation }) {
  const seen = observation && typeof observation === 'object' && !Array.isArray(observation) ? observation : null;
  if (!seen) return { state: 'unknown' };
  const why = `${seen.error || ''} ${seen.code || ''}`;
  if (NOT_ALLOWED_RE.test(why)) return { state: 'denied' };
  // The loop retires a tool after several failures, and those did run.
  if (NOT_THERE_RE.test(why)) return { state: seen.failures ? 'error' : 'unavailable' };
  if (seen.timedOut) return { state: 'timeout' };
  const passed = Number(seen.passed) || 0;
  const failed = Number(seen.failed) || 0;
  // Its count comes back apart from what the program prints; without it, there is only an output.
  // `tool_reported_failure` is what the loop writes on any `ok: false`, not an error of the run.
  if (tool === 'run_tests' && !(seen.counted === true && passed + failed)) {
    return { state: seen.error && seen.error !== 'tool_reported_failure' ? 'error' : seen.counted === true ? 'uncounted' : 'unknown' };
  }
  if (failed) return { state: 'failed', passed, failed };
  const exitCode = Number.isInteger(seen.exitCode) ? seen.exitCode : null;
  if (seen.error || seen.ok === false || seen.isError || seen.aborted || exitCode) return { state: 'error' };
  if (seen.ok !== true || (HAS_EXIT_CODE.has(tool) && exitCode === null)) return { state: 'unknown' };
  return { state: 'done', ...(tool === 'run_tests' ? { passed, failed } : {}) };
}

function runsOf(steps) {
  const actions = (Array.isArray(steps) ? steps : []).flatMap((step) => (Array.isArray(step?.actions) ? step.actions : []));
  return actions
    // The same call answered from memory: the one that ran is already in the list.
    .filter((action) => action?.observation?.warning !== 'duplicate_tool_call' && (RUNS_CODE.has(action?.tool) || (action?.tool === MAKES_A_FILE && action.observation?.ok === true)))
    .map((action) => ({
      tool: action.tool,
      known: !argsOf(action).cut,
      program: programIn(argsOf(action)),
      output: outputIn(action.observation),
      error: errorIn(action.observation),
      delivers: Boolean(action.observation?.filesDelivered?.length),
      ...(action.tool === MAKES_A_FILE ? { state: 'done' } : outcomeOf(action)),
    }));
}

const NEVER_STARTED = new Set(['denied', 'unavailable']);
const thatStarted = (steps) => runsOf(steps).filter(({ state }) => !NEVER_STARTED.has(state));
/** Whether some program or some tests ran in the turn, however they ended. */
const ranAnything = (steps) => thatStarted(steps).length > 0;

// ─── Whether the answer shows what a run gave ────────────────────────────
// It only decides whether that is added after it: read wrong, a true line is one too many.

const WORDS = Object.fromEntries([
  'cero zero ninguno ninguna none', 'un una uno one uma enero january janeiro', 'dos two dois duas febrero february fevereiro', 'tres three marzo march marco', 'cuatro four quatro abril april', 'cinco five mayo may maio',
  'seis six junio june junho', 'siete seven sete julio july julho', 'ocho eight oito agosto august', 'nueve nine nove septiembre setiembre september setembro', 'diez ten dez octubre october outubro', 'once eleven onze noviembre november novembro',
  'doce twelve doze diciembre december dezembro', 'trece thirteen treze', 'catorce fourteen quatorze', 'quince fifteen quinze', 'dieciseis sixteen', 'diecisiete seventeen', 'dieciocho eighteen', 'diecinueve nineteen', 'veinte twenty vinte',
].flatMap((said, value) => said.split(' ').map((word) => [word, value])));
const SCALES = [[/^\s*(?:mil millones|billion|bn\b|bilh)/i, 1e9], [/^\s*(?:millon|millón|million|milh|mm?\b)/i, 1e6], [/^\s*(?:mil\b|k\b|thousand)/i, 1e3], [/^\s*(?:%|por ?ciento|percent)/i, 0.01]];
const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const TIMES_TEN_RE = /^\s*[x×·*]\s*10\s*\^\s*(-?\d{1,3})/;
const plain = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[−–]/g, '-');

/** The ways to read a number that a person writes, with its decimals: «1.234» is 1.234 and 1234. */
function readings(token) {
  const marks = token.match(/[.,]/g) || [];
  const [last] = marks.slice(-1);
  const whole = Number(token.replace(/[.,]/g, ''));
  if (!last) return [[whole, 0]];
  const decimals = token.length - token.lastIndexOf(last) - 1;
  const decimal = [Number(`${token.slice(0, -decimals - 1).replace(/[.,]/g, '')}.${token.slice(-decimals)}`), decimals];
  const repeated = marks.filter((mark) => mark === last).length > 1;
  return repeated ? [[whole, 0]] : decimals === 3 && marks.length === 1 ? [decimal, [whole, 0]] : [decimal];
}

const MOST_FIGURES = 400;
/** Every figure of a text with each way it can be read: «10 472,11», «1.200 millones», «51,2 %», «tres». */
function figuresOf(text) {
  const read = plain(text).replace(/⁻?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (raised) => `^${[...raised].map((mark) => (mark === '⁻' ? '-' : RAISED.indexOf(mark))).join('')}`);
  const found = [];
  for (const match of read.matchAll(/\d{1,3}(?:[ \u00a0\u202f']\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)*/g)) {
    if (found.length >= MOST_FIGURES) break;
    const after = read.slice(match.index + match[0].length, match.index + match[0].length + 16);
    const power = TIMES_TEN_RE.exec(after)?.[1]; // «1,2158 × 10^19»
    const scale = power ? 10 ** Number(power) : SCALES.find(([word]) => word.test(after))?.[1];
    const tokens = [match[0].replace(/[ \u00a0\u202f']/g, ''), ...(/[ \u00a0\u202f]/.test(match[0]) ? match[0].split(/[ \u00a0\u202f]/) : [])];
    const ways = tokens.flatMap(readings).flatMap(([value, decimals]) => [1, ...(scale ? [scale] : [])].map((times) => [value * times, 0.5 * 10 ** -decimals * times]));
    // «8,5», «1200»: not «3 casos» nor «2024», that any text has.
    found.push({ ways, said: match[0], telling: /[.,]\d/.test(match[0]) || (match[0].replace(/\D/g, '').length > 2 && !/^(?:19|20)\d\d$/.test(match[0])) });
  }
  for (const word of read.match(/[a-z]+/g) || []) if (Object.hasOwn(WORDS, word)) found.push({ ways: [[WORDS[word], 0]] });
  return found;
}
// What a program prints is not grouped: «120 240» are two numbers, and «10,472.11» one.
const printed = (line) => (line.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d,])|\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) || []).map((token) => Number(token.replace(/,/g, '')));
/** «la media es 8,5» when no run gave that figure and neither did the person. */
function givesItsOwn(figures, runs, goal) {
  const outputs = runs.map(({ output }) => output).join('\n');
  const known = [...printed(outputs), ...printed(outputs.replace(/,/g, ' ')), ...figuresOf(goal).flatMap(({ ways }) => ways.map(([value]) => value))];
  return figures.some((figure) => figure.telling && !outputs.includes(figure.said) && !known.some((value) => isIt(value, figure)));
}
const isIt = (value, { ways }) => ways.some(([figure, half]) => Math.abs(value - figure) <= half * 1.0001 + 1e-9 * Math.max(1, value));
const isAmong = (value, figures) => figures.some((figure) => isIt(value, figure));

const LONGEST_SHOWN = 12; // lines
const bare = (text) => plain(text).replace(/[^\p{L}\p{N}\s./\\%$-]/gu, '').replace(/\s+/g, ' ').trim();
const isTelling = (value) => String(value).replace(/\D/g, '').length > 2;
const YES_OR_NO = [[/^\W*true\W*$/i, /\b(?:si|yes|sim|true|verdader[oa]|ciert[oa])\b/], [/^\W*false\W*$/i, /\b(?:no|not|nao|false|fals[oa])\b/]];

/** Whether an answer tells what an output says: its figures but for those of the message, or its words when it has none. */
function shows(answer, figures, output, given = []) {
  const lines = output.split('\n').filter((line) => line.trim());
  // «240,500,720»: one number, or three with commas between.
  const has = (value) => isAmong(value, figures);
  const said = ` ${bare(answer)} `;
  const perLine = lines.map((line) => [line, said.includes(` ${bare(line)}`) ? [] : printed(line)]);
  const told = (line, values) => {
    const news = values.filter((value) => !isAmong(value, given) && !(value < 10 && values.some(isTelling))); // «0    240»: the first is the row
    return (news.length ? news : values).every(has) || (/\d,\d/.test(line) && printed(line.replace(/,/g, ' ')).every((value) => has(value) || isAmong(value, given)));
  };
  // Of a long one the answer tells a part: some figure that is not in just any text.
  if (lines.length > LONGEST_SHOWN) return perLine.some(([, values]) => values.some((value) => isTelling(value) && has(value)));
  const withFigures = perLine.filter(([, values]) => values.length);
  if (withFigures.length) return withFigures.every(([line, values]) => told(line, values));
  return lines.length > 0 && lines.every((line) => said.includes(bare(line)) || YES_OR_NO.some(([printedAs, saidAs]) => printedAs.test(line) && saidAs.test(said)));
}

// ─── The code that the person gave ───────────────────────────────────────

const squeezed = (code) => String(code || '').replace(/[\s;'"`]/g, '');
const FENCED_RE = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g;
const DATA_RE = /^\s*(?:json|csv|tsv|te?xt|plaintext|output|ya?ml|xml|html|css|md|markdown|diff|log)\b/i;
// «arréglalo y ejecútalo», or one that waits for what a person types: it cannot be the same that runs.
const NOT_AS_IT_IS_RE = /\b(?:arregl|correg|corrig|corrij|repar|mejor|modific|cambi|optimiz|conviert|traduc|adapt|complet|refactor|agreg|anad|quit|fix|repair|change|modify|improve|convert|translate|update|add|complete)\w*|\b(?:input|prompt|scanf|readline)\s*\(|\bscanner\b/;
function givenCode(goal) {
  const fenced = [...String(goal || '').matchAll(FENCED_RE)].filter(([, tag, code]) => !DATA_RE.test(tag) && (tag.trim() || /[(=]/.test(code))).map(([, , code]) => squeezed(code));
  return (fenced.length ? fenced : [squeezed(splitPastedCode(goal).code)]).filter(Boolean);
}

const CALLS_RE = /([\w.]{0,80}\w)\s*\(/g;
const PRINTS_RE = /^(?:print|console\.\w+|str|int|float|round|format|repr|string|number|[\w.]*\.(?:format|tofixed|join|log|tostring))$/i;
/** `print(7.25)`, `echo 42`: it gives what was written in it, and works out nothing. */
function onlyPrints({ tool, program, known = true }) {
  const code = program.replace(/\b[fF][rR]?(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g, (_, quote, text) => ` ${(text.match(/\{[^{}]*\}/g) || []).join(' ')} `) // f"{3**40}"
    .replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, 'x').replace(/(?:#|\/\/).*$/gm, '');
  if (SHELLS.has(tool)) return /^\s*(?:echo|printf)\b[^$`|&;<>\n]*$/.test(code);
  return known && code.trim() !== '' && !/\b(?:for|while|import|def|lambda|function|require)\b|=>/.test(code)
    && !/[\w)\]]\s*(?:[-+*/%@]|\*\*)\s*[\w([]/.test(code) && [...code.matchAll(CALLS_RE)].every(([, name]) => PRINTS_RE.test(name));
}

/** «3, 5, 8 y 13» and none of them in what ran: whose data it used is there to be seen. */
function usesOtherData(goal, runs) {
  const given = figuresOf(goal);
  const used = runs.flatMap(({ program }) => printed(program));
  return given.length > 1 && runs.every(({ known }) => known) && !given.some((figure) => used.some((value) => isIt(value, figure)));
}

const DEFINED_RE = /\b(?:def|class|function\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/g;
/** The tests were of `suma`, and the code that the answer gives does not have it. */
function testedOther({ program }, answer) {
  const names = [...program.matchAll(DEFINED_RE)].map(([, name]) => name);
  return names.length > 0 && /```[^\n`]*\n/.test(answer) && !names.some((name) => answer.includes(name)) ? names[0] : '';
}

// ─── What the answer gives as run ────────────────────────────────────────

// «las tres pasan», not «los datos pasan por la función».
const PASS = '(?:pasan|pasaron|passed|pass|passaram|passam)(?=[^\\p{L}\\d]*$| (?:todas|todos|correctamente|sin|con|bien|ahora|ya|y|and|e)\\b)';
const APPROVED = `(?:aprobad[oa]s|superad[oa]s|exitos[oa]s|en verde|aprovados|${PASS})`;
const CLAIMS_RE = new RegExp([
  '\\b(?:he|hemos) (?:ejecutado|corrido|probado|testeado|compilado|verificado|comprobado)\\b', '(?:^|[^\\p{L}])(?:ejecuté|corrí|probé|testeé|compilé|verifiqué|comprobé|executei|rodei|testei|compilei|verifiquei)(?![\\p{L}])',
  '\\b(?:hice|realicé|hicimos|realizamos) (?:[\\p{L}\\d]+ )?(?:pruebas|tests)\\b', '\\bal (?:ejecutar|correr|probar)(?:l[oa]s?)?\\b[^.!?\\n]{0,40}\\b(?:obtuve|salió|dio|devolvió|imprimió|pasan|pasaron)(?![\\p{L}])',
  '(?:^|\\b(?:está|quedó|queda|ha sido|fue) (?:ya )?)(?:probad[oa]|testead[oa]|verificad[oa]|comprobad[oa]|tested|verified)\\b(?! (?:por|by|durante|desde))',
  `\\b(?:pruebas|tests|casos|testes)\\b[^.!?\\n]{0,30}[^\\p{L}]${APPROVED}(?![\\p{L}])`, `\\b(?:las|los|todas|todos|all|os) (?:[\\p{L}\\d]+ ){0,2}${PASS}`,
  '\\b(\\d+)\\s*\\/\\s*\\1\\b', '✅\\s*(?:ok|pasa|pass)', '(?:resultado|salida) (?:real|de la (?:ejecución|prueba)|de las pruebas)(?![\\p{L}])',
  '\\bla ejecución (?:dio|devolvió|terminó|salió|fue)(?![\\p{L}])', '\\b(?:script|programa|código) (?:terminó|corrió|se ejecutó) (?:bien|sin (?:errores|problemas)|correctamente|con éxito)\\b',
  "\\bi (?:just )?(?:ran|executed|tested|compiled|verified)\\b", "\\bi(?:['’]ve| have) (?:just |also )?(?:run|executed|tested|compiled|verified)\\b", '\\bthe (?:run|execution) (?:gave|returned|finished)\\b',
].join('|'), 'iu');
// «no lo he probado», «si las pruebas pasan», «comprueba que las pruebas pasan».
const UNSAID_RE = /(?:^|[^\p{L}])(?:no|ni|nunca|sin|tampoco|not|never|não|si|cuando|hasta|una vez|para|if|when|once|until|so that|debe\p{L}*|debería\p{L}*|should|must|(?:verifica|comprueba|confirma|asegúrate de|revisa|valida|make sure|check|ensure)(?: que| that)?)(?:[^\p{L}].{0,24})?$/iu;
const LONGEST_READ = 40_000;

/** «Ejecuté las pruebas y todas pasan»: said outside code and quotes, of what was done and not of what can be done. */
function claimsARun(answer) {
  const text = String(answer || '');
  const read = text.length > LONGEST_READ ? `${text.slice(0, LONGEST_READ / 2)}\n${text.slice(-LONGEST_READ / 2)}` : text;
  const prose = read.normalize('NFC').replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/`[^`\n]*`/g, 'x').replace(/«[^«»\n]*»|“[^“”\n]*”|"[^"\n]*"/g, 'x').replace(/[*_]/g, '');
  return prose.split(/(?<=[.!?])\s+|\n|[:|;,]/).some((clause) => {
    const said = clause.trim().replace(/^[\s\-•>#\d.)]+(?=[\p{L}¡¿✅])/u, '');
    const found = CLAIMS_RE.exec(said);
    return Boolean(found) && !UNSAID_RE.test(said.slice(0, found.index).trimEnd());
  });
}

// ─── What the person reads ───────────────────────────────────────────────

const NOTES = {
  es: {
    names: { tests: 'las pruebas', code: 'el código', calculation: 'código para hacer el cálculo' },
    none: 'Ningún resultado de esta respuesta sale de una ejecución.',
    not_run: (it) => `**No ejecuté ${it}.**`,
    denied: (it) => `**No ejecuté ${it}: no hubo permiso.**`,
    unavailable: (it) => `**No ejecuté ${it}: ahora no hay dónde hacerlo.**`,
    failed: ({ passed, failed }) => (passed + failed === 1 ? '**La prueba que se ejecutó no pasó.**' : `**De las ${passed + failed} pruebas que se ejecutaron, ${failed} no ${failed === 1 ? 'pasó' : 'pasaron'}.**`),
    error: ({ error }) => (error ? `**La ejecución terminó con un error:** ${asCode(error)}` : '**La ejecución terminó con un error.**'),
    timeout: () => '**La ejecución no terminó a tiempo.**',
    unknown: () => '**No consta cómo terminó la ejecución.**',
    uncounted: () => '**El código de las pruebas se ejecutó, pero ninguna quedó contada:** no consta cuántas pasan.',
    changed: '**El código que pegaste no se ejecutó tal cual.**',
    printed: { calculation: '**El programa que se ejecutó solo imprimió valores ya escritos:** no hizo el cálculo.', tests: '**Lo que se ejecutó solo imprimió un texto ya escrito:** no hizo ninguna prueba.' },
    claimed: '**En este turno no se ejecutó código ni pruebas.** Lo que la respuesta dé por ejecutado o probado no está comprobado.',
    other: (name) => `**Las pruebas fueron de** ${name}**, que no está en el código de esta respuesta.**`,
    counts: ({ passed, failed }) => `**Pruebas ejecutadas:** ${passed} ${passed === 1 ? 'aprobada' : 'aprobadas'}, ${failed} ${failed === 1 ? 'fallida' : 'fallidas'}.`,
    ran: (program) => (program ? `**Se ejecutó** ${asCode(program)} **y dio` : '**La ejecución dio'),
    silent: '**La ejecución terminó sin errores y no imprimió nada.**',
    last: (lines) => ` (las últimas ${lines} líneas)`,
  },
  en: {
    names: { tests: 'the tests', code: 'the code', calculation: 'code for the calculation' },
    none: 'No result in this answer comes from a run.',
    not_run: (it) => `**I did not run ${it}.**`,
    denied: (it) => `**I did not run ${it}: it was not allowed.**`,
    unavailable: (it) => `**I did not run ${it}: there is nowhere to do it now.**`,
    failed: ({ passed, failed }) => (passed + failed === 1 ? '**The test that ran did not pass.**' : `**Of the ${passed + failed} tests that ran, ${failed} did not pass.**`),
    error: ({ error }) => (error ? `**The run ended with an error:** ${asCode(error)}` : '**The run ended with an error.**'),
    timeout: () => '**The run did not finish in time.**',
    unknown: () => '**There is no record of how the run ended.**',
    uncounted: () => '**The code of the tests ran, but none was counted:** there is no record of how many pass.',
    changed: '**The code you pasted was not run as it is.**',
    printed: { calculation: '**The program that ran only printed values already written in it:** it did not do the calculation.', tests: '**What ran only printed a text already written in it:** it tested nothing.' },
    claimed: '**No code or tests ran in this turn.** Whatever the answer gives as run or tested is not checked.',
    other: (name) => `**The tests were of** ${name}**, which is not in the code of this answer.**`,
    counts: ({ passed, failed }) => `**Tests run:** ${passed} passed, ${failed} failed.`,
    ran: (program) => (program ? `**It ran** ${asCode(program)} **and gave` : '**The run gave'),
    silent: '**The run ended without errors and printed nothing.**',
    last: (lines) => ` (the last ${lines} lines)`,
  },
  pt: {
    names: { tests: 'os testes', code: 'o código', calculation: 'código para fazer o cálculo' },
    none: 'Nenhum resultado desta resposta vem de uma execução.',
    not_run: (it) => `**Não executei ${it}.**`,
    denied: (it) => `**Não executei ${it}: não houve permissão.**`,
    unavailable: (it) => `**Não executei ${it}: agora não há onde fazê-lo.**`,
    failed: ({ passed, failed }) => (passed + failed === 1 ? '**O teste executado não passou.**' : `**Dos ${passed + failed} testes executados, ${failed} não ${failed === 1 ? 'passou' : 'passaram'}.**`),
    error: ({ error }) => (error ? `**A execução terminou com um erro:** ${asCode(error)}` : '**A execução terminou com um erro.**'),
    timeout: () => '**A execução não terminou a tempo.**',
    unknown: () => '**Não consta como a execução terminou.**',
    uncounted: () => '**O código dos testes foi executado, mas nenhum foi contado:** não consta quantos passam.',
    changed: '**O código que você colou não foi executado tal qual.**',
    printed: { calculation: '**O programa executado só imprimiu valores já escritos:** não fez o cálculo.', tests: '**O que se executou só imprimiu um texto já escrito:** não fez nenhum teste.' },
    claimed: '**Neste turno não se executou código nem testes.** O que a resposta der como executado ou testado não está comprovado.',
    other: (name) => `**Os testes foram de** ${name}**, que não está no código desta resposta.**`,
    counts: ({ passed, failed }) => `**Testes executados:** ${passed} ${passed === 1 ? 'aprovado' : 'aprovados'}, ${failed} ${failed === 1 ? 'reprovado' : 'reprovados'}.`,
    ran: (program) => (program ? `**Executou-se** ${asCode(program)} **e deu` : '**A execução deu'),
    silent: '**A execução terminou sem erros e não imprimiu nada.**',
    last: (lines) => ` (as últimas ${lines} linhas)`,
  },
};

const asCode = (text) => (text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``);
const isShort = (text) => text.length <= 120 && !/[\n`]/.test(text);
/** A program that fits in one line, or nothing: a part of it would not be what ran. */
function inOneLine(program) {
  const lines = program.split('\n').filter((line) => line.trim());
  return lines.length > 4 || lines.some((line) => /^\s/.test(line)) ? '' : lines.join('; ');
}

// «Rode os testes», «Run main.py»: too short for the reader of languages.
const HINTS = { pt: /\b(?:o|os|e|da|do|das|dos|em|um|uma|com|nao|rode|testes?|executei|media)\b/g, en: /\b(?:run|it|is|the|code|tests?|prints?|and|of)\b/g };
/** In the language of the message; of the answer when a short message does not tell it. */
function notesFor(goal, answer = '') {
  const { detectLanguage } = require('../language-policy');
  const both = `${goal} ${String(answer || '').replace(FENCED_RE, ' ').slice(0, 2000)}`;
  const said = detectLanguage(String(goal || '')) || detectLanguage(both)
    || Object.keys(HINTS).find((language) => (plain(both).match(HINTS[language]) || []).length > 1);
  return NOTES[said] || NOTES.es;
}

/** What a run gave, whole or its last lines, with the program when it is a short one that the person did not write. */
function whatItGave({ tool, program, output }, goal, notes) {
  if (!output) return notes.silent;
  const whole = inOneLine(program.trim());
  const own = SHELLS.has(tool) && whole.length > 120 ? `${whole.slice(0, 117)}…` : whole;
  const start = notes.ran(own && isShort(own) && !squeezed(goal).includes(squeezed(own)) ? own : '');
  if (isShort(output)) return `${start}** ${asCode(output)}.`;
  const lines = output.split('\n');
  const last = lines.slice(-LONGEST_SHOWN).join('\n').slice(-900);
  const fence = '`'.repeat(Math.max(3, ...(last.match(/`+/g) || []).map((run) => run.length + 1)));
  return `${start}${lines.length > LONGEST_SHOWN ? notes.last(LONGEST_SHOWN) : ''}:**\n${fence}text\n${last}\n${fence}`;
}

/**
 * What the steps say of something that was ordered to run.
 * @param {'tests'|'code'|'calculation'} kind
 * @param {{ goal?: string, answer?: string, offered?: Set<string>, readOnly?: boolean }} about
 *   `offered`: the tools of the turn; `readOnly`: the person chose that nothing runs
 * @returns {{ before: string[], after: string }} the lines that open the answer, and what goes after it
 */
function whatTheRecordSays(kind, steps, { goal = '', answer = '', offered = null, readOnly = false } = {}) {
  const notes = notesFor(goal, answer);
  const nothing = (state) => ({ before: [`${notes[state](notes.names[kind])} ${notes.none}`], after: '' });
  const started = thatStarted(steps);
  if (!started.length) {
    const tried = runsOf(steps).at(-1);
    if (tried) return nothing(tried.state);
    return nothing(!offered || RUN_WITH[kind].some((tool) => offered.has(tool)) ? 'not_run' : readOnly ? 'denied' : 'unavailable');
  }
  const runs = started.filter(({ tool }) => tool !== MAKES_A_FILE);
  if (!runs.length) return { before: [], after: '' };

  const before = [];
  const given = givenCode(goal);
  const holds = ({ program }) => { const code = squeezed(program); return given.some((one) => code.includes(one)) || (code.length > 7 && squeezed(goal).includes(code)); };
  if (given.length && !NOT_AS_IT_IS_RE.test(plain(goal)) && !given.every((one) => runs.some(({ known, program }) => !known || squeezed(program).includes(one)))) before.push(notes.changed);
  const last = runs.at(-1);

  const figures = figuresOf(answer);
  const asked = figuresOf(goal);
  const isTold = (run) => (run.passed !== undefined
    ? [run.passed, run.failed].every((count) => count === 0 || isAmong(count, figures)) || (run.failed > 0 && isAmong(run.passed, figures) && isAmong(run.passed + run.failed, figures))
    : run.state === 'done' && shows(answer, figures, run.output, asked));
  const counted = runs.filter(({ passed }) => passed !== undefined);
  const ofItsOwn = givesItsOwn(figures, runs, goal);
  // The suite that counts, or the code that the person gave; of either, the last time.
  const main = counted.at(-1) || runs.filter(holds).at(-1) || last;
  if (notes.printed[kind] && main.state === 'done' && onlyPrints(main)) before.push(notes.printed[kind]);
  // A shell prints whatever its command says, «12 passed» too: what ran and what it gave are there to be seen.
  const seen = kind === 'tests' && !counted.length && SHELLS.has(main.tool);
  if (counted.length) {
    const other = testedOther(main, answer);
    if (other) before.push(notes.other(asCode(other)));
    if (main.failed && !isTold(main)) before.push(notes.failed(main));
    return { before, after: main.failed || isTold(main) ? '' : notes.counts(main) };
  }
  const foreign = kind === 'calculation' && usesOtherData(goal, runs);
  if (!seen && !ofItsOwn && !foreign && runs.some(isTold)) return { before, after: '' };
  const [name] = /^[\w.]*(?:Error|Exception|Interrupt)\b/.exec(main.error) || [main.error];
  if (main.state !== 'done' && !(name && answer.includes(name))) before.push(notes[main.state](main));
  const good = seen ? main.output && main : [...runs, main].findLast(({ state }) => state === 'done');
  // «Guardado»: what it gave is the file, which is already in the chat.
  if (!good || (good.delivers && !printed(good.output).length)) return { before, after: '' };
  return { before, after: whatItGave(good, goal, notes) };
}

const isAboutCode = (goal, answer) => /```[^\n`]*\n/.test(answer) || require('./request-needs').readNeeds(goal).code;

/** What opens an answer about code that gives something as run in a turn where nothing ran. */
function noteOfClaims(answer, { steps = [], goal = '' } = {}) {
  const text = String(answer || '');
  return !ranAnything(steps) && claimsARun(text) && isAboutCode(goal, text) ? `${notesFor(goal, text).claimed}\n\n` : '';
}

/**
 * The answer of a turn with what its steps say of what ran in it.
 * @param {string} answer
 * @param {{ ordersToRun?: string|null, capabilities?: { needsComputation?: boolean } }} profile see agentic-execution-profile
 * @param {{ steps: object[], goal?: string, offered?: Set<string>, readOnly?: boolean }} about
 */
function tellWhatRan(answer, { ordersToRun = null, capabilities = null } = {}, { steps, ...about } = {}) {
  const text = String(answer || '').trim();
  if (!text) return answer;
  if (!ordersToRun) {
    const note = noteOfClaims(text, { ...about, steps });
    if (note) return `${note}${text}`;
    // «El total es 310» after a calculation that gave 297.5: a sum that nobody ordered to run with code, and ran.
    const [sum, ...more] = capabilities?.needsComputation ? thatStarted(steps).filter(({ state }) => state === 'done') : [];
    return sum && !more.length && isShort(sum.output) && printed(sum.output).length && givesItsOwn(figuresOf(text), [sum], about.goal)
      ? `${text}\n\n${whatItGave(sum, about.goal, notesFor(about.goal, text))}` : answer;
  }
  if (/^[^.!\n]{0,300}\?$/.test(text) && !ranAnything(steps)) return answer; // «¿Qué archivo quieres que ejecute?»
  const { before, after } = whatTheRecordSays(ordersToRun, steps, { ...about, answer: text });
  return before.length || after ? [before.join(' '), text, after].filter(Boolean).join('\n\n') : answer;
}

/** What goes before an answer that is written where nothing can run, when something was ordered to. */
function plainAnswerNote(goal, steps = [], { readOnly = false, before: lastAnswer = '' } = {}) {
  const kind = ordersARun(goal, lastAnswer);
  if (!kind) return '';
  const { before, after } = whatTheRecordSays(kind, steps, { goal, ...(readOnly ? { offered: new Set(), readOnly } : {}) });
  return [before.join(' '), after].filter(Boolean).map((part) => `${part}\n\n`).join('');
}
const NOTHING_RUNS_HERE = '\n\nEn este turno no hay dónde ejecutar código ni pruebas, y la persona ya lo ve escrito al principio de la respuesta. No digas que ejecutaste, probaste o verificaste algo: da el código o el procedimiento y, si calculas a mano, di que es a mano.';

module.exports = { runsOf, ranAnything, claimsARun, whatTheRecordSays, noteOfClaims, tellWhatRan, plainAnswerNote, NOTHING_RUNS_HERE, RUNS_CODE, RUN_WITH };
