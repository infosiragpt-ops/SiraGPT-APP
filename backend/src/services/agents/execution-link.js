'use strict';

/**
 * Whether what ran is what was asked: the data of the request in the program,
 * the code or the suite the person named, and the figures of the answer in
 * what the program worked out.
 *
 * It shows where a result comes from, not that it is right: a program can take
 * the data and the wrong formula. What it rules out is giving as calculated,
 * run or passed what the run does not show: a figure written by hand in the
 * code, another program, another suite, another number.
 *
 * It reads programs and never runs them. Pure and linear.
 */

const { readProgram, shapeOf, statementTexts } = require('./program-reading');

const MOST_CHARS = 60_000;
const plain = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// ─── Numbers ─────────────────────────────────────────────────────────────

const FRACTIONS = { '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅕': '1/5', '⅛': '1/8' };
const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const NUMBER_RE = /\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?(?![\d.,]*\d)|\d[\d_]*(?:[.,]\d+)*(?:e[+-]?\d+)?/gi;

/**
 * The ways to read one number as it is written: «1.234» is 1.234 or 1234, and
 * «1,2» is 1.2 or a pair. Each way is the values that must all be there.
 */
function waysToRead(raw, { code = false } = {}) {
  const token = raw.replace(/[_ \u00a0\u202f]/g, '');
  if (/e/i.test(token)) return [[Number(token.replace(',', '.'))]];
  const marks = token.match(/[.,]/g) || [];
  if (!marks.length) return [[Number(token)]];
  const parts = token.split(/[.,]/);
  if (code) return token.includes(',') ? [token.split(',').map(Number)] : [[Number(parts.length > 2 ? parts[0] : token)]];
  const thousands = parts[0].length <= 3 && parts.slice(1).every((part) => part.length === 3);
  if (marks.length === 1) {
    const ways = [[Number(token.replace(',', '.'))]];
    if (thousands) ways.push([Number(parts.join(''))]);
    if (marks[0] === ',') ways.push(parts.map(Number));
    return ways;
  }
  if (new Set(marks).size === 1 && thousands) return [[Number(parts.join(''))]];
  if (marks.at(-1) !== marks[0] && marks.slice(0, -1).every((mark) => mark === marks[0]) && parts.slice(1, -1).every((part) => part.length === 3)) {
    return [[Number(`${parts.slice(0, -1).join('')}.${parts.at(-1)}`)]];
  }
  const list = token.includes(',') ? token.split(',') : parts; // «1,2,3,4», «1.5,2.5»
  return [list.map(Number)];
}

/** Every number of a text: how it can be read, its decimals, and what follows it. */
function numbersIn(text, { code = false } = {}) {
  let clean = String(text || '').slice(0, MOST_CHARS).replace(/\{,\}/g, ',').replace(/[−–]/g, '-').replace(/[½⅓⅔¼¾⅕⅛]/g, (sign) => ` ${FRACTIONS[sign]} `)
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (digits) => ` ^${[...digits].map((digit) => RAISED.indexOf(digit)).join('')} `);
  if (code) clean = clean.replace(/(\d+)\s*\*\*\s*(\d+)/g, (all, base, power) => (Number(power) < 40 ? `${all} ${Number(base) ** Number(power)}` : all));
  const found = [];
  for (const match of clean.matchAll(NUMBER_RE)) {
    if (/[\p{L}_$]/u.test(clean[match.index - 1] || '')) continue; // «Q1», «v2», «x1»
    const raw = match[0];
    const after = clean.slice(match.index + raw.length, match.index + raw.length + 24);
    const ways = waysToRead(raw, { code });
    if (/^\s*(?:%|por ?ciento|percent|pp\b|\\%)/i.test(after)) ways.push([ways[0][0] / 100]);
    const fraction = /^\s*\/\s*(\d+)(?![\d.,]*\d)/.exec(after);
    found.push({ raw, ways, after, at: match.index, decimals: /[.,](\d+)$/.exec(raw)?.[1].length || 0, ...(fraction && Number(fraction[1]) ? { over: ways[0][0] / Number(fraction[1]) } : {}) });
  }
  return found;
}

const near = (a, b) => Math.abs(Math.abs(a) - Math.abs(b)) <= 1e-9 * Math.max(1, Math.abs(a));
/** The same figure, once the longer one is rounded to the decimals of the shorter one. */
function sameFigure(one, other) {
  const reads = (number) => [...number.ways.filter((way) => way.length === 1).map(([value]) => value), ...(number.over ? [number.over] : [])];
  return reads(one).some((a, i) => reads(other).some((b, j) => {
    if (near(a, b)) return true;
    const places = Math.min(one.decimals + (i === one.ways.length - 1 && /^\s*(?:%|por|pp|\\%)/i.test(one.after) ? 2 : 0), other.decimals + (j === other.ways.length - 1 && /^\s*(?:%|por|pp|\\%)/i.test(other.after) ? 2 : 0));
    return places > 0 || Math.abs(a) >= 10 ? Math.abs(Math.abs(a) - Math.abs(b)) <= 0.5 * 10 ** -places * 1.000001 : false;
  }));
}

// ─── The data of the request ─────────────────────────────────────────────

// «máximo 120 palabras», «con 2 decimales»: how the answer must be, not its data.
const A_LIMIT_RE = /^\s*(?:palabras?|words?|lineas?|lines?|parrafos?|paragraphs?|paginas?|pages?|decimales|decimals|cifras|digits|caracteres|characters|frases?|sentences?|oraciones|diapositivas?|slides?|ejemplos?|examples?|casos?|cases?|pasos?|steps?|puntos clave)\b/;
const NUMBER_WORDS = {
  dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, quince: 15, veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90, cien: 100, mil: 1000,
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, hundred: 100, thousand: 1000,
};

function dataOf(goal) {
  const text = plain(goal).replace(/^\s*\d{1,2}[.)]\s/gm, ' ');
  const data = new Map();
  let divides = false;
  for (const number of numbersIn(text)) {
    const ofAFraction = divides;
    divides = Boolean(number.over);
    if (ofAFraction || A_LIMIT_RE.test(number.after)) continue;
    const under = number.over && number.ways[0][0] / number.over;
    const ways = number.over ? [[number.ways[0][0], under], [number.over]] : number.ways; // «1/4» is one piece of data
    data.set(ways[0].join(), { ...number, ways });
  }
  if (data.size) return [...data.values()];
  return [...new Set(text.match(/\p{L}+/gu) || [])].filter((word) => NUMBER_WORDS[word]).map((word) => ({ raw: word, ways: [[NUMBER_WORDS[word]]], decimals: 0, after: '' }));
}

const READS_A_FILE_RE = /\bread_(?:csv|excel|json|parquet|spss|stata|sas|table)\b|\bopen\s*\(|\bload_workbook\b|\buploads\/|\bARTIFACT_FILES\b|\b(?:loadtxt|genfromtxt|readFileSync|readFile)\b/;

/**
 * Whether the programs take the data of the request (or `some` of it): true,
 * false, or null when there is nothing to tell it by.
 */
function takesTheData(goal, programs, { hasFiles = false, some = false } = {}) {
  const data = dataOf(goal);
  if (programs.some((code) => READS_A_FILE_RE.test(code)) && (hasFiles || !data.length)) return true;
  if (!data.length) return null;
  const values = [];
  for (const code of programs) {
    for (const { ways, over } of numbersIn(code, { code: true })) values.push(...ways.flat(), ...(over ? [over] : []));
    for (const [, inside] of code.matchAll(/\ba?range\s*\(([^()]{1,60})\)/g)) {
      const [first, second] = inside.split(',').map(Number);
      const [start, end] = Number.isFinite(second) ? [first, second] : [0, first];
      for (let n = Math.max(start, end - 50); n < end; n += 1) values.push(n); // range(1, 11) goes up to 10
    }
  }
  const has = (value) => values.some((other) => near(value, other));
  const there = data.filter(({ ways }) => ways.some((way) => way.every(has))).length;
  if (some) return there > 0;
  return there >= (data.length <= 8 ? Math.ceil(data.length * 0.6) : Math.max(5, Math.ceil(data.length * 0.35)));
}

// ─── What a run worked out, and from what ────────────────────────────────

const unescaped = (text) => text.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\(.)/g, '$1');

/** The numbers of an output that its prints worked out: not the ones that were written to be printed. */
function withoutTheWritten(output, prints) {
  let rest = String(output || '');
  const constants = [];
  for (const { written } of prints) {
    for (const text of written) {
      if (/^[\d_.e+-]+$/i.test(text)) constants.push(numbersIn(text, { code: true })[0]);
      else if (/\d/.test(text)) rest = rest.split(unescaped(text)).join(' ');
    }
  }
  const left = numbersIn(rest);
  for (const constant of constants) {
    const at = constant ? left.findIndex((other) => sameFigure(constant, other)) : -1;
    if (at >= 0 && left.length > 1) left.splice(at, 1);
  }
  return left;
}

/**
 * The parts of a run: what each print worked out and the code that feeds it.
 * When it cannot be told which print gave what, all of them make one part, and
 * it only counts as traced if every one of them takes something of the request.
 */
function partsOf(goal, { program, tests = '', output, javascript, lastValue }, { hasFiles }) {
  const read = readProgram(tests ? `${program}\n${tests}` : program, { javascript, lastValue });
  const worked = read.prints.filter((print) => print.worked);
  const touches = ({ feed }) => takesTheData(goal, [feed], { hasFiles, some: true }) !== false;
  if (tests) return read.checks.filter((check) => check.worked).map((print) => ({ numbers: numbersIn(print.feed.split('\n')[0], { code: true }), feed: print.feed, traced: touches(print) }));
  const lines = String(output || '').split('\n').filter((line) => line.trim());
  if (read.inOrder && lines.length === read.prints.length) {
    return read.prints.flatMap((print, i) => (print.worked ? [{ numbers: withoutTheWritten(lines[i], [print]), feed: print.feed, traced: touches(print) }] : []));
  }
  if (!read.works) return [];
  return [{ numbers: withoutTheWritten(output, read.prints), feed: worked.map(({ feed }) => feed).join('\n'), traced: worked.length > 0 && worked.every(touches) }];
}

// ─── The figures of the answer ───────────────────────────────────────────

const prose = (answer) => String(answer || '').replace(/`{3}[\s\S]*?(?:`{3}|$)/g, ' ').replace(/^\s*(?:#+\s*)?\d{1,2}[.)]\s/gm, ' ').replace(/\b(?:paso|step|fase|parte|caso)\s+\d+/gi, ' ');

/** The numbers the answer brings that the request did not have: its results. */
function figuresOf(answer, goal) {
  const given = numbersIn(goal);
  return numbersIn(prose(answer)).filter((figure) => !given.some((number) => sameFigure(figure, number)));
}

const RESULT_LINE_RE = /^\s*([\p{L}][^=:\n]{0,60}?)\s*(?:=|:|≈|->|→)\s*(-?\d[\d.,_]*)\s*%?\s*$/gmu;

/** Of what two runs printed under the same name, the last one counts: the answer may not keep an earlier figure. */
function keepsAnOldFigure(outputs, answer) {
  const last = new Map();
  const old = [];
  for (const output of outputs) {
    const alone = /^\s*(-?\d[\d.,_]*)\s*$/.exec(output);
    for (const [, name, number] of alone ? [[null, '', alone[1]]] : [...String(output).matchAll(RESULT_LINE_RE)]) {
      const value = numbersIn(number, { code: true })[0];
      const before = last.get(plain(name).trim());
      if (before && value && !sameFigure(before, value)) old.push([before, plain(name).trim()]);
      if (value) last.set(plain(name).trim(), value);
    }
  }
  const said = numbersIn(prose(answer));
  const has = (number) => said.some((other) => sameFigure(number, other));
  const kept = old.find(([number, name]) => has(number) && !has(last.get(name)));
  return kept ? last.get(kept[1]) : null;
}

// ─── The code and the suite ──────────────────────────────────────────────

const fencesOf = (text) => [...String(text || '').matchAll(/`{3}[^\n`]*\n?([\s\S]*?)(?:`{3}|$)/g)].map(([, code]) => code).filter((code) => code.trim());

/** Functions and classes, each with its body, to know if two codes have the same one. */
function definitionsOf(code) {
  const lines = String(code || '').slice(0, MOST_CHARS).split('\n');
  const definitions = new Map();
  lines.forEach((line, i) => {
    const [, indent, , name] = /^([ \t]*)(?:export\s+)?(?:default\s+)?(?:async\s+)?(def|class|function\*?|const|let|var)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u.exec(line) || [];
    if (!name) return;
    let end = i + 1; // what is further in, and the brace that closes it
    while (end < lines.length && end - i < 400 && (!lines[end].trim() || /^[ \t]*/.exec(lines[end])[0].length > indent.length || /^[ \t]*[)\]}]/.test(lines[end]))) end += 1;
    definitions.set(name, squeeze(lines.slice(i, end).map((some) => some.replace(/(?:#|\/\/).*$/, '')).join('\n')));
  });
  return definitions;
}

const CODE_FILE_RE = /[\w./-]*\b[\w-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|php|kt|sh|sql|ipynb)\b/gi;
const baseOf = (path) => path.split('/').at(-1).toLowerCase();
const squeeze = (text) => String(text || '').replace(/\s+/g, '').replace(/;$/, '');

/** The code that the person gave to run: between fences or backticks, or after «este comando:». */
function givenCode(goal) {
  const fenced = fencesOf(goal);
  if (fenced.length) return fenced;
  const inline = [...String(goal || '').matchAll(/`([^`\n]{2,})`/g)].map(([, code]) => code);
  if (inline.length) return inline;
  const after = /\b(?:comando|command|codigo|code|script|consulta|query)\s*:\s*(\S.*)$/im.exec(String(goal || '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  return after ? [after[1]] : [];
}

/** Whether one of these runs is that code: in a shell, it alone; in a program, most of its statements, where they can run. */
function runsThis(code, runs) {
  return runs.some(({ program, shell, javascript }) => {
    if (shell) return squeeze(program) === squeeze(code);
    const asked = statementTexts(code, { javascript });
    const live = new Set(statementTexts(program, { javascript, live: true }));
    return asked.length > 0 && asked.filter((statement) => live.has(statement)).length / asked.length >= 0.6;
  });
}

function linkOfCode(runs, { goal, answer, before, fileNames }) {
  const given = givenCode(goal);
  if (given.length) return given.some((code) => runsThis(code, runs));
  const named = [...(String(goal || '').match(CODE_FILE_RE) || []), ...fileNames].map(baseOf);
  if (named.some((name) => runs.some(({ program }) => program.toLowerCase().includes(name)))) return true;
  return [...fencesOf(answer), ...fencesOf(before)].some((code) => runsThis(code, runs)); // written for the person in this answer, or in the one before
}

/** Whether the tests that ran call the code that the person gave or gets, as it is. */
function linkOfTests({ program, tests, javascript }, { goal, answer, before }) {
  const tested = definitionsOf(program);
  // An assertion that is run and calls what is tested: not `1 == 1`, nor one in a function that nobody calls.
  const { checks } = readProgram(`${program}\n${tests}`, { javascript });
  const calls = ({ worked, feed }) => worked && (feed.split('\n')[0].match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) || []).some((name) => tested.has(name));
  if (!checks.some(calls)) return false;
  const known = [...fencesOf(answer), ...fencesOf(goal), ...fencesOf(before)].map(definitionsOf).filter((definitions) => definitions.size);
  if (!known.length) return [...tested.keys()].some((name) => `${goal} ${answer}`.includes(name));
  return known.some((definitions) => [...tested].some(([name, body]) => definitions.get(name) === body));
}

const EXPECTED_RE = /(?:=|\bes|\bda|\bsea|\bigual a|\bequals?|\bis)\s*$/;
const shorter = (text) => plain(text).replace(/[\s\\*$`{}]/g, '');

/**
 * @param {'tests'|'code'|'calculation'} kind what was ordered
 * @param {Array<{ program: string, tests?: string, output: string, javascript?: boolean, lastValue?: boolean, shell?: boolean }>} runs the ones that ended well
 * @returns {{ state: 'linked'|'written'|'other'|'figures', gave?: string[], twice?: boolean }}
 *   `written`: what it printed was already written in it. `other`: nothing
 *   shows that it is what was asked. `figures`: the answer gives other ones.
 *   `twice`: another program, or the person, had the same figure.
 */
function linkOf(kind, runs, { goal = '', answer = '', before = '', hasFiles = false, fileNames = [] } = {}) {
  if (kind === 'tests') return { state: linkOfTests(runs.at(-1), { goal, answer, before }) ? 'linked' : 'other' };

  const figures = figuresOf(answer, goal);
  const printed = runs.flatMap(({ output, tests }) => (tests ? [] : numbersIn(output)));
  const gives = (numbers) => figures.some((figure) => numbers.some((number) => sameFigure(figure, number)));
  const gave = (numbers) => [...new Set(numbers.map(({ raw }) => raw))].slice(0, 4);
  const old = keepsAnOldFigure(runs.map(({ output }) => output), answer);
  if (old) return { state: 'figures', gave: [old.raw] };

  if (kind === 'code') {
    if (!linkOfCode(runs, { goal, answer, before, fileNames })) return { state: 'other' };
    return figures.length && printed.length && !gives(printed) ? { state: 'figures', gave: gave(printed) } : { state: 'linked' };
  }

  const byRun = runs.map((run) => partsOf(goal, run, { hasFiles }));
  const parts = byRun.flat();
  if (!parts.length) return { state: 'written' };
  const worked = parts.flatMap(({ numbers }) => numbers);
  if (figures.length && worked.length && !gives(worked)) return gives(printed) ? { state: 'written' } : { state: 'figures', gave: gave(worked) };
  const behind = parts.filter(({ numbers, traced }) => traced && (!figures.length || !numbers.length || gives(numbers)));
  const takes = behind.length > 0 && takesTheData(goal, behind.map(({ feed }) => feed), { hasFiles });
  // Nothing to tell it by, as in «la derivada del seno»: at least the answer has what the run printed.
  const saysIt = () => runs.some(({ output }) => String(output).split('\n').some((line) => shorter(line).length > 2 && shorter(answer).includes(shorter(line))));
  if (takes === false || (takes === null && !saysIt())) return { state: 'other' };

  const expected = numbersIn(plain(goal)).filter(({ at }) => EXPECTED_RE.test(plain(goal).slice(Math.max(0, at - 12), at)));
  const twice = expected.some((number) => worked.some((other) => sameFigure(number, other)))
    || new Set(runs.filter((_, i) => byRun[i].some(({ numbers, traced }) => traced && gives(numbers))).map(({ program, javascript }) => shapeOf(program, { javascript }))).size > 1;
  return { state: 'linked', twice };
}

module.exports = { linkOf, numbersIn, sameFigure, takesTheData, figuresOf, keepsAnOldFigure, definitionsOf };
