'use strict';

/**
 * What was really run, read from the steps of the turn and never from what the
 * model says.
 *
 * «Ejecuta las pruebas», «calcúlalo con Python»: the most that is ever told is
 * that it ran and gave that, never that the result is right. When it was not
 * run, failed, was not allowed, or nothing ties it to what was asked
 * (execution-link), the answer may not say otherwise, and what happened goes
 * with it in a line written here.
 */

const { linkOf } = require('./execution-link');
const { ordersARun } = require('./request-needs');

const SHELLS = new Set(['bash_exec', 'host_bash', 'project_exec']);
const RUNS_CODE = new Set([...SHELLS, 'python_exec', 'run_javascript', 'run_tests']);
// What each thing is run with, the best first.
const RUN_WITH = { tests: ['run_tests'], code: ['python_exec', 'run_javascript', 'bash_exec'], calculation: ['python_exec', 'run_javascript'] };
// These always say how the process ended; the JavaScript one has no process.
const HAS_EXIT_CODE = new Set([...SHELLS, 'python_exec']);
const TESTS_RE = /\b(?:pytest|unittest|doctest|jest|vitest|mocha|phpunit|rspec|node --test|(?:npm|pnpm|yarn|bun) (?:run )?[\w:-]*test[\w:-]*|go test|cargo test|assert\w*|_check|expect)\b/;
const NOT_ALLOWED_RE = /permission_denied|approval_unavailable|composer_(?:read_only|approval_required|workspace_scope)|not_authorized/i;
const NOT_THERE_RE = /tool_unavailable|sandbox_unavailable|E_SANDBOX/i;

function argsOf(action) {
  if (action?.args && typeof action.args === 'object') return action.args;
  try { return JSON.parse(action?.args) || {}; } catch { /* cut when the turn was saved */ }
  return { source: String(action?.args || '').replace(/\\n/g, '\n').replace(/\\"/g, '"') };
}

const programIn = (args) => [args.source, args.code, args.script, args.command, Array.isArray(args.cmd) ? args.cmd.join(' ') : args.cmd]
  .find((text) => typeof text === 'string' && text.trim()) || '';

function outputIn(observation, { errors = false } = {}) {
  const seen = observation && typeof observation === 'object' ? observation : {};
  const own = [seen.stdout, ...(errors ? [seen.stderr] : []), ...(Array.isArray(seen.logs) ? seen.logs : []), seen.result].filter((text) => text !== undefined && text !== null && text !== '');
  return (own.length ? own : [seen.truncated]).filter((text) => text !== undefined && typeof text !== 'boolean')
    .map((text) => (typeof text === 'string' ? text : JSON.stringify(text))).join('\n');
}

const countIn = (output, pattern) => [...output.matchAll(pattern)].reduce((most, match) => Math.max(most, Number(match.slice(1).find(Boolean)) || 0), 0);

/**
 * Tests and calculations that were not run by a tool that knows what it runs:
 * the text of a command does not show what started (a branch, a wrapper, a
 * project script or another program of that name can print «12 passed»), and
 * its status is not of the tests. It is only what the output says.
 */
function onlySaid(run) {
  if (run.state !== 'done') return run;
  const failed = countIn(run.output, /^\W*fail (\d+)\s*$|\b(\d+) (?:failed|failing|failures?|fallidas?)\b|\bfail(?:ed|ures)?\s*[:=]\s*(\d+)/gim);
  const passed = countIn(run.output, /^\W*pass (\d+)\s*$|\b(\d+) (?:passed|passing)\b|\bpass(?:ed)?\s*[:=]\s*(\d+)|\bran (\d+) tests?\b[\s\S]{0,40}\bok\b/gim)
    || (run.output.match(/^ok\s+\S+\s+(?:[\d.]+m?s|\(cached\))/gm) || []).length;
  return { ...run, state: 'unsure', passed, failed };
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
  if (NOT_THERE_RE.test(why)) return { state: 'unavailable' };
  if (seen.timedOut) return { state: 'timeout' };
  const passed = Number(seen.passed) || 0;
  const failed = Number(seen.failed) || 0;
  // Its count comes back apart from what the program prints; without it, there is only an output.
  // `tool_reported_failure` is what the loop writes on any `ok: false`, not an error of the run.
  if (tool === 'run_tests' && !(seen.counted === true && passed + failed)) return { state: seen.error && seen.error !== 'tool_reported_failure' ? 'error' : 'unknown' };
  if (failed) return { state: 'failed', passed, failed };
  const exitCode = Number.isInteger(seen.exitCode) ? seen.exitCode : null;
  if (seen.error || seen.ok === false || seen.isError || seen.aborted || exitCode) return { state: 'error', exitCode };
  if (seen.ok !== true) return { state: 'unknown' };
  if (HAS_EXIT_CODE.has(tool) && exitCode === null) return { state: 'unknown' };
  return { state: 'done', passed };
}

function runsOf(kind, steps) {
  const runs = [];
  for (const step of Array.isArray(steps) ? steps : []) {
    for (const action of Array.isArray(step?.actions) ? step.actions : []) {
      const args = argsOf(action);
      if (!RUNS_CODE.has(action?.tool)) continue;
      const written = programIn(args);
      // The same call answered from memory: the one that ran is already in the list.
      if (action.observation?.warning === 'duplicate_tool_call') continue;
      if (kind === 'tests' && action.tool !== 'run_tests' && !TESTS_RE.test(written)) continue;
      const shell = SHELLS.has(action.tool);
      const known = kind === 'code' || (kind === 'tests' ? action.tool === 'run_tests' : !shell);
      const run = {
        program: written,
        tests: action.tool === 'run_tests' ? String(args.testSource || '') : '',
        output: outputIn(action.observation, { errors: !known }),
        shell,
        javascript: action.tool === 'run_javascript' || /^(?:javascript|node|js)$/i.test(args.language || ''),
        lastValue: action.tool === 'run_javascript',
        ...outcomeOf(action),
      };
      runs.push(known ? run : onlySaid(run));
    }
  }
  return runs;
}

/**
 * @param {'tests'|'code'|'calculation'} kind what was ordered
 * @param {object[]} steps
 * @param {{ goal?: string, answer?: string, before?: string, hasFiles?: boolean, fileNames?: string[], offered?: Set<string>, readOnly?: boolean }} [about]
 *   `before`: the answer that this one follows; `offered`: the tools of the turn; `readOnly`: the person chose that nothing runs.
 * @returns {{ state: string, passed?: number, failed?: number, exitCode?: number|null, gave?: string[], twice?: boolean }}
 *   `done`; how it ended if not (`failed`, `error`, `timeout`, `denied`,
 *   `unavailable`, `unknown`, `not_run`); or why it is no proof of what was
 *   asked: `unsure` (only what an output says), or `other`, `written` and
 *   `figures` (see execution-link).
 */
function whatRan(kind, steps, about = {}) {
  const runs = runsOf(kind, steps);
  const good = runs.filter(({ state }) => state === 'done');
  const last = runs.at(-1);
  if (!last) return { state: !about.offered || RUN_WITH[kind].some((tool) => about.offered.has(tool)) ? 'not_run' : about.readOnly ? 'denied' : 'unavailable' };
  // Of the tests and of the code, the last run says how they ended. A figure is given by any that gave it.
  if (!good.length || (kind !== 'calculation' && last.state !== 'done')) {
    const { state, passed, failed, exitCode } = last;
    return { state, passed, failed, exitCode };
  }
  const { state, ...link } = linkOf(kind, good, about);
  return state === 'linked' ? { state: 'done', passed: last.passed, twice: Boolean(link.twice) } : { state, ...link };
}

// ─── What the answer says of it ──────────────────────────────────────────

const plain = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const IT = '(?:codigo|script|programa|funcion|calculos?|comandos?|tests?|pruebas?|simulacion|python|javascript|code|function|command|calculation|simulation|suite)';
const RAN_RE = new RegExp(`\\b(?:(?:he|hemos|has been|have|was|were|fue|fueron|ha sido|han sido|quedo|quedaron) )?(?:ejecute|ejecutamos|ejecutad[oa]s?|ejecuto|ejecutaron|corri|corrimos|probe|probamos|probad[oa]s?|lance|verifique|comprobe|ran|executed|tested|verified)\\b[^.!?\\n]{0,60}\\b${IT}\\b|\\b${IT}\\b[^.!?\\n]{0,40}\\b(?:(?:fue|fueron|ha sido|han sido|was|were|has been|have been|se) (?:ejecut|prob|corri|verific|comprob|executed|tested|run|verified)\\w*)|\\b(?:(?:resultado|salida) (?:real )?de (?:la|su) ejecucion|(?:execution|program) output)\\b|\\bi (?:ran|tested|executed) (?:it|them|this)\\b|\\b(?:lo|la|los|las) (?:ejecute|probe|corri|verifique ejecutando)\\b`);
const PASSED_RE = /\b(?:pruebas?|tests?|casos)\b[^.!?\n]{0,60}\b(?:pas(?:an|aron|ado|o|a)|supera(?:n|ron|das)|aprobad[oa]s|exitos[oa]s|correctamente|en verde|sin (?:errores|fallos)|pass(?:ed|es|ing)?|succeed(?:ed)?|green)\b|\b(?:pas(?:an|aron)|superaron|passed)\b[^.!?\n]{0,40}\b(?:pruebas?|tests?)\b|\b(?:ejecut\w+|corri\w*|funciona\w*|ran|runs|works)\b[^.!?\n]{0,30}\b(?:correctamente|perfectamente|sin (?:errores|problemas|fallos)|con exito|exitosamente|successfully|without errors)\b|\b(\d+)\s*(?:\/|de|of)\s*\1\b[^.!?\n]{0,30}\b(?:pruebas?|tests?|ok|pas)/;
const SURE = '(?:verifi(?:que|cad[oa]s?)|comprob(?:e|ad[oa]s?)|valid(?:e|ad[oa]s?)|confirm(?:e|ad[oa]s?)|(?:double.?)?checked|verified|confirmed|validated)';
const FIGURE = '(?:calculos?|resultados?|cifras?|valor(?:es)?|cuentas?|respuesta|media|total|results?|calculations?|figures?|numbers?|answer|python|codigo|code|ejecutando|running)';
const SURE_RE = new RegExp(`\\b${FIGURE}\\b[^.!?\\n]{0,40}\\b${SURE}\\b|\\b${SURE}\\b[^.!?\\n]{0,40}\\b${FIGURE}\\b`);
const NOT_SAID_RE = /\b(?:no|ni|sin|nunca|tampoco|ningun[ao]?|not|never|without|cannot|falta\w*|pendientes?|fall(?:o|aron|an|a|ed|s)|if|si|cuando|al|deber\w*|podr\w*|pued\w*|should|would|could|can|once|para que|antes de)\b|n['’]t\b/;

const FENCES_RE = /(`{3}[\s\S]*?(?:`{3}|$))/;
// Up to a stop that is not inside a figure or a name («7.25», «suma.py»).
const SENTENCES_RE = /(?:[^.!?\n]|[.!?]+(?=[^\s.!?]))+[.!?]*[^\S\n]*|[.!?]+[^\S\n]*|\n/g;

/** «Ejecuté las pruebas», «5/5 pasan»: said of the turn, not of a plan, a doubt or what the person can do. */
function saysIt(sentence, pattern) {
  const text = plain(sentence);
  const found = pattern.exec(text);
  return Boolean(found) && !NOT_SAID_RE.test(text.slice(0, found.index + found[0].length).replace(/\bsin (?:errores|fallos|problemas)\b|\bwithout errors\b/g, ' '));
}
const sentencesIn = (prose) => prose.match(SENTENCES_RE) || [];
const says = (answer, pattern) => String(answer || '').slice(0, 20_000).split(FENCES_RE)
  .some((part, index) => index % 2 === 0 && sentencesIn(part).some((sentence) => saysIt(sentence, pattern)));

/** The answer without the sentences that give something as run, or passed. Its code is left as it is. */
function withoutClaims(answer, goal = '') {
  const cut = (line) => {
    const kept = sentencesIn(line).filter((sentence) => !saysIt(sentence, RAN_RE) && !saysIt(sentence, PASSED_RE)).join('');
    // Of a line that was only that, nothing stays: neither its bullet nor its row.
    return kept === line || /[\p{L}\p{N}]/u.test(kept.replace(/^\s*(?:[-*•>]|\d+[.)])/, '')) ? [kept] : [];
  };
  const left = String(answer || '').split(FENCES_RE)
    .map((part, index) => (index % 2 ? part : part.split('\n').flatMap(cut).join('\n').replace(/\n{3,}/g, '\n\n'))).join('').trim();
  return left || notesFor(goal).nothingLeft;
}

const NEVER_RAN = new Set(['not_run', 'denied', 'unavailable']);
const ENDED_BADLY = new Set(['failed', 'error', 'timeout']);

/**
 * What the answer gives and the steps do not: `false` when it is the opposite
 * of what happened, `more` when it goes further than what is known, or ''.
 */
function claimOf(answer, { state }) {
  if (state === 'done') return '';
  if (NEVER_RAN.has(state)) return says(answer, RAN_RE) || says(answer, PASSED_RE) ? 'false' : says(answer, SURE_RE) ? 'more' : '';
  if (says(answer, PASSED_RE)) return ENDED_BADLY.has(state) ? 'false' : 'more';
  return says(answer, SURE_RE) ? 'more' : '';
}

// ─── What the person reads ───────────────────────────────────────────────

const code = (exitCode, word) => (Number.isInteger(exitCode) ? ` (${word} ${exitCode})` : '');
const NOTES = {
  es: {
    names: { tests: 'las pruebas', code: 'el código', calculation: 'código para hacer el cálculo' },
    not_run: (it) => `**No ejecuté ${it}.** Lo que sigue no está comprobado con una ejecución.`,
    denied: (it) => `**No ejecuté ${it} porque no hubo permiso.** Lo que sigue no está comprobado con una ejecución.`,
    unavailable: (it) => `**No ejecuté ${it} porque el entorno para hacerlo no está disponible ahora.** Lo que sigue no está comprobado con una ejecución.`,
    failed: (_, { passed = 0, failed }) => `**Las pruebas se ejecutaron y fallaron ${failed} de ${passed + failed}.**`,
    error: (_, { exitCode }) => `**La ejecución terminó con un error${code(exitCode, 'código')}:** su resultado no está comprobado.`,
    timeout: () => '**La ejecución no terminó a tiempo:** su resultado no está comprobado.',
    unknown: () => '**No tengo constancia de que la ejecución terminara bien:** su resultado no está comprobado.',
    unsure: (_, { passed, failed }, kind) => (kind === 'tests'
      ? `**No consta que las pruebas se ejecutaran ni cómo terminaron**${passed || failed ? `, aunque la salida dice ${passed} aprobadas y ${failed} fallidas` : ''}: no están comprobadas.`
      : '**No consta qué se calculó:** solo hay lo que dice la salida de una orden, y el resultado no está comprobado.'),
    written: () => '**El código que se ejecutó solo imprimió lo que ya traía escrito:** no hizo el cálculo.',
    figures: (_, { gave = [] }) => `**La ejecución dio ${gave.join(', ')}, no las cifras de esta respuesta:** no están comprobadas.`,
    other: (_, __, kind) => ({
      tests: '**Se ejecutaron pruebas, pero no consta que sean de este código:** no comprueban lo que sigue.',
      code: '**Se ejecutó código, pero no consta que sea el que pediste.**',
      calculation: '**Se ejecutó código, pero no consta que use los datos de tu pedido:** el resultado no está comprobado.',
    })[kind],
    lost: () => '**Algo se ejecutó, pero no llegué a usar su resultado.** Lo que sigue no está comprobado con una ejecución.',
    nothingLeft: 'La respuesta solo decía lo contrario y no la muestro. Pídelo de nuevo.',
    once: 'El código se ejecutó una vez y dio este resultado. No hay una segunda comprobación independiente.',
  },
  en: {
    names: { tests: 'the tests', code: 'the code', calculation: 'code for the calculation' },
    not_run: (it) => `**I did not run ${it}.** What follows is not checked by a run.`,
    denied: (it) => `**I did not run ${it} because it was not allowed.** What follows is not checked by a run.`,
    unavailable: (it) => `**I did not run ${it} because the place to run it is not available now.** What follows is not checked by a run.`,
    failed: (_, { passed = 0, failed }) => `**The tests ran and ${failed} of ${passed + failed} failed.**`,
    error: (_, { exitCode }) => `**The run ended with an error${code(exitCode, 'exit code')}:** its result is not checked.`,
    timeout: () => '**The run did not finish in time:** its result is not checked.',
    unknown: () => '**I have no record that the run ended well:** its result is not checked.',
    unsure: (_, { passed, failed }, kind) => (kind === 'tests'
      ? `**Nothing shows that the tests ran or how they ended**${passed || failed ? `, though the output says ${passed} passed and ${failed} failed` : ''}: they are not checked.`
      : '**Nothing shows what was calculated:** there is only what the output of a command says, and the result is not checked.'),
    written: () => '**The code that ran only printed what was already written in it:** it did not do the calculation.',
    figures: (_, { gave = [] }) => `**The run gave ${gave.join(', ')}, not the figures of this answer:** they are not checked.`,
    other: (_, __, kind) => ({
      tests: '**Some tests ran, but nothing shows that they are of this code:** they do not check what follows.',
      code: '**Some code ran, but nothing shows that it is the one you asked for.**',
      calculation: '**Some code ran, but nothing shows that it uses the data of your request:** the result is not checked.',
    })[kind],
    lost: () => '**Something ran, but I could not use its result.** What follows is not checked by a run.',
    nothingLeft: 'The answer only said the opposite, so it is not shown. Please ask again.',
    once: 'The code ran once and gave this result. There is no second, independent check.',
  },
};

function notesFor(goal) {
  try { if (require('../language-policy').detectLanguage(String(goal || '')) === 'en') return NOTES.en; } catch { /* Spanish */ }
  return NOTES.es;
}

/**
 * The answer with what happened to what it was asked to run, and without the
 * sentences that say the opposite. An optional check is only told when the
 * answer says more than what happened.
 * @param {{ kind: string|null, ordered?: boolean, steps: object[], goal?: string }} about the rest, as in whatRan
 */
function withExecutionNote(answer, { kind, ordered = true, steps, ...about }) {
  const text = String(answer || '').trim();
  if (!kind || !text) return answer;
  const notes = notesFor(about.goal);
  const outcome = whatRan(kind, steps, { ...about, answer: text });
  if (outcome.state === 'done') return !outcome.twice && kind === 'calculation' && says(text, SURE_RE) ? `${text}\n\n${notes.once}` : answer;
  const claim = claimOf(text, outcome);
  if (!ordered && !claim) return answer;
  return `${notes[outcome.state](notes.names[kind], outcome, kind)}\n\n${claim === 'false' ? withoutClaims(text, about.goal) : text}`;
}

/** The same for a whole turn: what it was ordered to run, and what was only worth running (agentic-execution-profile). */
function tellWhatRan(answer, { ordersToRun = null, checks = {}, requiredTools = [] } = {}, about = {}) {
  const told = withExecutionNote(answer, { ...about, kind: ordersToRun });
  if (told !== answer) return told;
  return requiredTools.map((tool) => checks[tool]).filter((kind) => kind && kind !== ordersToRun)
    .reduce((text, kind) => (text === answer ? withExecutionNote(text, { ...about, kind, ordered: false }) : text), answer);
}

/** What goes before an answer that is written where nothing can run, when something was ordered to. */
function plainAnswerNote(goal, steps = [], { readOnly = false } = {}) {
  const kind = ordersARun(goal);
  if (!kind) return '';
  const notes = notesFor(goal);
  const { state } = whatRan(kind, steps, { goal, ...(readOnly ? { offered: new Set(), readOnly } : {}) });
  return `${(NEVER_RAN.has(state) ? notes[state] : notes.lost)(notes.names[kind])}\n\n`;
}
const NOTHING_RUNS_HERE = '\n\nEn este turno no hay dónde ejecutar código ni pruebas, y la persona ya lo ve escrito al principio de la respuesta. No digas que ejecutaste, probaste o verificaste algo: da el código o el procedimiento y, si calculas a mano, di que es a mano.';

module.exports = { whatRan, claimOf, withoutClaims, withExecutionNote, tellWhatRan, plainAnswerNote, NOTHING_RUNS_HERE, RUNS_CODE, RUN_WITH };
