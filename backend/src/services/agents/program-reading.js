'use strict';

/**
 * What a program prints and where it comes from, read from its text: what each
 * print shows as it was written, whether it works something out, and the code
 * that feeds it. A comment, a function that nobody calls and a variable that
 * no print uses feed nothing.
 *
 * It follows names, not values, and knows nothing of what a function does: it
 * can tell that a figure comes from the data, never that it is right.
 *
 * Python and JavaScript, by their pieces. Pure and linear.
 */

const MOST_CHARS = 60_000;
const PIECES_RE = /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)|([\p{L}_$][\p{L}\p{N}_$]*)|(\n|\*\*|\/\/|=>|[=!<>+*/%-]=|[^\s])/giu;

function piecesOf(code, javascript) {
  const text = String(code || '').slice(0, MOST_CHARS);
  const pieces = [];
  let comment = false;
  let indent = /^[ \t]*/.exec(text)[0].length;
  for (const match of text.matchAll(PIECES_RE)) {
    const [whole, string, number, name] = match;
    if (whole === '\n') {
      comment = false;
      const rest = /^[ \t]*/.exec(text.slice(match.index + 1, match.index + 200))[0];
      pieces.push({ kind: 'mark', text: '\n', indent });
      indent = rest.length;
      continue;
    }
    if (comment) continue;
    if (javascript ? whole === '//' : whole === '#') { comment = true; continue; }
    if (string) {
      const before = pieces.at(-1);
      const glued = before?.kind === 'name' && /^[rbuf]{1,2}$/i.test(before.text) ? pieces.pop().text : '';
      pieces.push({
        kind: 'string', text: string.replace(/^("""|'''|["'`])([\s\S]*)\1$/, '$2'), indent,
        holds: /f/i.test(glued) ? /\{([^{}]*)\}/g : string[0] === '`' ? /\$\{([^{}]*)\}/g : null,
      });
    } else pieces.push({ kind: number ? 'number' : name ? 'name' : 'mark', text: whole, indent });
  }
  return pieces;
}

const is = (piece, pattern) => Boolean(piece) && piece.kind === 'mark' && pattern.test(piece.text);
const AN_OBJECT_FOLLOWS_RE = /^(?:=|\(|,|:|\[|\?|return|in|of|&|\||\+)$/;

/** Lines and `;` outside brackets, each with how deep it is: by its indent, or by its braces in JavaScript. */
function statementsOf(pieces, javascript) {
  const statements = [];
  let now = [];
  let open = 0;
  let block = 0;
  const end = () => {
    if (now.length) statements.push({ pieces: now, depth: javascript ? block : now[0].indent });
    now = [];
  };
  for (const piece of pieces) {
    const aBlock = javascript && ((is(piece, /^\{$/) && !AN_OBJECT_FOLLOWS_RE.test(now.at(-1)?.text || '')) || (is(piece, /^\}$/) && open === 0));
    if (aBlock) {
      end();
      block = Math.max(0, block + (piece.text === '{' ? 1 : -1));
      continue;
    }
    if (is(piece, /^[([{]$/)) open += 1;
    else if (is(piece, /^[)\]}]$/)) open = Math.max(0, open - 1);
    if (open === 0 && is(piece, /^[\n;]$/)) end();
    else if (piece.text !== '\n' || piece.kind !== 'mark') now.push(piece);
  }
  end();
  return statements;
}

const BRINGS_IN_RE = /^(?:append|extend|add|insert|update|push|unshift|set|setdefault)$/;
const ENDS_IT_RE = /^(?:return|raise|throw|exit|quit)$/;
const names = (pieces) => pieces.flatMap((piece) => (piece.kind === 'name' ? [piece.text]
  : piece.holds ? [...piece.text.matchAll(piece.holds)].flatMap(([, inside]) => inside.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) || []) : []));

/** The names that a statement gives a value, and the function that it defines. */
function readStatement(statement) {
  const { pieces } = statement;
  const text = (i) => pieces[i]?.text;
  const given = new Set();
  let depth = 0;
  let made = null;
  const inside = (from) => { // the names of the brackets that open at `from`
    const found = [];
    for (let j = from + 1, level = 1; j < pieces.length && level > 0; j += 1) {
      if (is(pieces[j], /^[([{]$/)) level += 1;
      else if (is(pieces[j], /^[)\]}]$/)) level -= 1;
      else if (pieces[j].kind === 'name') found.push(text(j));
    }
    return found;
  };
  if (!/^(?:import|from)$/.test(text(0))) {
    if (pieces[0].kind === 'name' && text(1) === '.' && text(3) === '(') given.add(text(0)); // `data.sort()`
    pieces.forEach((piece, i) => {
      if (is(piece, /^[([{]$/)) depth += 1;
      else if (is(piece, /^[)\]}]$/)) depth -= 1;
      else if (depth === 0 && is(piece, /^(?:=|[+*/%-]=)$/)) {
        let level = 0;
        for (let j = i - 1; j >= 0 && !(level === 0 && is(pieces[j], /^[:=]$/)); j -= 1) {
          if (is(pieces[j], /^[)\]}]$/)) level += 1;
          else if (is(pieces[j], /^[([{]$/)) level -= 1;
          else if (pieces[j].kind === 'name' && (level === 0 || is(pieces[level === 1 && /^(?:const|let|var)$/.test(text(0)) ? 1 : -1], /^[[{]$/))) given.add(text(j));
        }
      } else if (piece.kind !== 'name') return;
      else if (piece.text === 'for') {
        for (let j = i + 1; j < pieces.length && !/^(?:in|of|=)$/.test(text(j)); j += 1) if (pieces[j].kind === 'name') given.add(text(j));
      } else if (piece.text === 'as' && pieces[i + 1]?.kind === 'name') given.add(text(i + 1));
      else if (BRINGS_IN_RE.test(piece.text) && text(i - 1) === '.' && text(i + 1) === '(' && pieces[i - 2]?.kind === 'name') given.add(text(i - 2));
      else if (/^(?:def|function|class)$/.test(piece.text) && pieces[i + 1]?.kind === 'name') {
        made = text(i + 1);
        const from = pieces.findIndex((other, j) => j > i && other.text === '(');
        if (from > 0 && piece.text !== 'class') inside(from).forEach((name) => given.add(name));
      }
    });
    const arrow = pieces.findIndex((piece) => piece.text === '=>');
    if (arrow > 0 && text(2) === '=' ) {
      made = text(1);
      const from = pieces.findIndex((other, j) => j > 2 && other.text === '(');
      if (from > 0 && from < arrow) inside(from).forEach((name) => given.add(name));
      else if (pieces[arrow - 1]?.kind === 'name') given.add(text(arrow - 1));
    }
  }
  for (const word of ['const', 'let', 'var', 'export', 'global']) given.delete(word);
  return Object.assign(statement, { given, made, names: names(pieces) });
}

/** The statements under one, by how deep they are. */
function under(statements, at) {
  let end = at + 1;
  while (end < statements.length && statements[end].depth > statements[at].depth) end += 1;
  return statements.slice(at + 1, end);
}

/** Without what never runs: `if False:`, what follows a `return`, and functions that nobody calls. */
function onlyLive(statements) {
  const dead = new Set();
  statements.forEach((statement, i) => {
    const said = statement.pieces.slice(0, 6).map(({ text }) => text).join(' ');
    if (/^(?:if|while) (?:\( )?(?:False|false|0)(?: \))?(?: :)?$/.test(said)) under(statements, i).forEach((other) => dead.add(other));
    if (!dead.has(statement) && (ENDS_IT_RE.test(statement.pieces[0].text) || /^(?:sys|process) \. exit \(/.test(said))) {
      for (let j = i + 1; j < statements.length && statements[j].depth >= statement.depth; j += 1) dead.add(statements[j]);
    }
  });
  const mentioned = new Map();
  for (const statement of statements) if (!dead.has(statement)) for (const name of statement.names) mentioned.set(name, (mentioned.get(name) || 0) + 1);
  const callsTests = ['unittest', 'pytest', 'doctest'].some((name) => mentioned.has(name));
  statements.forEach((statement, i) => {
    if (callsTests && /^test/i.test(statement.made || '')) return;
    if (statement.made && !statement.pieces.some(({ text }) => text === 'class') && (mentioned.get(statement.made) || 0) < 2) [statement, ...under(statements, i)].forEach((other) => dead.add(other));
  });
  return statements.filter((statement) => !dead.has(statement));
}

const AS_IT_IS = new Set(['str', 'int', 'float', 'round', 'format', 'String', 'Number', 'toFixed', 'toString', 'repr', 'sep', 'end', 'flush', 'True', 'False', 'None', 'true', 'false', 'null', 'file', 'sys', 'stdout', 'stderr', 'const', 'let', 'var', 'return']);
const WORKS_IT_OUT_RE = /^(?:[*/%@^&|<>]|\/\/|\*\*|[=!<>]=)$/;

/** One thing printed: the texts and constants it shows as they were written, and whether it works something out. */
function readShown(pieces, constants, javascript) {
  const written = [];
  let worked = false;
  pieces.forEach((piece, i) => {
    const sides = [pieces[i - 1], pieces[i + 1]];
    if (piece.kind === 'string') {
      if (!piece.holds) return void written.push(piece.text);
      written.push(...piece.text.split(new RegExp(piece.holds.source.replace(/[()](?!\{)/g, ''))));
      for (const [, held] of piece.text.matchAll(piece.holds)) {
        const read = readShown(piecesOf(held.replace(/[:!][^:\])}]*$/, ''), javascript), constants, javascript);
        written.push(...read.written);
        worked ||= read.worked;
      }
    } else if (piece.kind === 'number') written.push(piece.text);
    else if (piece.kind === 'name') {
      if (constants.has(piece.text)) written.push(...constants.get(piece.text));
      else if (!AS_IT_IS.has(piece.text)) worked = true; // a variable or a function that brings something
    } else if (WORKS_IT_OUT_RE.test(piece.text)) worked ||= sides[0]?.kind !== 'string'; // «"%d" % 5» only writes it
    else if (/^[+-]$/.test(piece.text)) worked ||= sides.every((side) => side && (side.kind === 'number' || constants.has(side.text)));
  });
  return { written, worked };
}

/** Names that only hold what was written: `r = 5`, `data = [3, 5, 8]`. */
function constantsOf(statements, javascript) {
  const values = new Map();
  for (const { pieces, given, made } of statements) {
    const at = pieces.findIndex((piece) => is(piece, /^=$/));
    for (const name of given) values.set(name, values.has(name) || made || at < 1 || given.size > 1 ? null : pieces.slice(at + 1));
  }
  const constants = new Map();
  for (let round = 0; round < 3; round += 1) {
    for (const [name, value] of values) {
      if (constants.has(name) || !value?.length) continue;
      const read = readShown(value, constants, javascript);
      if (!read.worked) constants.set(name, read.written);
    }
  }
  return constants;
}

/** What each `print(…)`, `console.log(…)`, `_check(…)` or `assert …` of a statement is given. */
function printsIn({ pieces }) {
  const prints = [];
  const text = (i) => pieces[i]?.text;
  if (text(0) === 'assert' && text(1) !== '(') return [Object.assign(pieces.slice(1), { checks: true })];
  for (let i = 0; i < pieces.length; i += 1) {
    if (pieces[i].kind !== 'name') continue;
    const checks = /^(?:_check|expect|assert\w*|(?:strict|deep|not)\w*[eE]qual)$/.test(text(i));
    const isPrint = checks || /^(?:print|pprint|display)$/.test(text(i)) || (text(i) === 'write' && text(i - 1) === '.') || (text(i - 1) === '.' && text(i - 2) === 'console');
    if (!isPrint || text(i + 1) !== '(') continue;
    const shown = Object.assign([], { checks });
    let level = 1;
    for (i += 2; i < pieces.length; i += 1) {
      if (is(pieces[i], /^[([{]$/)) level += 1;
      else if (is(pieces[i], /^[)\]}]$/)) level -= 1;
      if (level === 0) break;
      shown.push(pieces[i]);
    }
    prints.push(shown);
  }
  return prints;
}

/**
 * @param {string} code
 * @param {{ javascript?: boolean, lastValue?: boolean }} [how] `lastValue`: what the last line gives is shown too
 * @returns {{ prints: Array<Print>, checks: Array<Print>, inOrder: boolean, works: boolean }}
 *   Print: `{ written: string[], worked: boolean, feed: string }`, with the code
 *   that it depends on. `checks`: the assertions. `inOrder`: each print runs
 *   once, in the order that they are read.
 */
function readProgram(code, { javascript = false, lastValue = false } = {}) {
  const pieces = piecesOf(code, javascript);
  const statements = onlyLive(statementsOf(pieces, javascript).map(readStatement));
  const constants = constantsOf(statements, javascript);

  const comesFrom = new Map();
  const callers = new Map();
  const note = (map, name, statement) => { if (map.has(name)) map.get(name).push(statement); else map.set(name, [statement]); };
  const bring = (name, statement) => note(comesFrom, name, statement);
  for (const statement of statements) for (const name of new Set(statement.names)) note(callers, name, statement);
  statements.forEach((statement, i) => {
    for (const name of statement.given) bring(name, statement);
    if (!statement.made) return;
    for (const inBody of [statement, ...under(statements, i)]) bring(statement.made, inBody);
    for (const name of statement.given) for (const caller of callers.get(statement.made) || []) bring(name, caller); // what it is called with
  });
  const feedOf = (shown) => {
    const used = new Set();
    const seen = new Set();
    const next = [...names(shown)];
    while (next.length) {
      const name = next.pop();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const statement of comesFrom.get(name) || []) if (!used.has(statement)) { used.add(statement); next.push(...statement.names); }
    }
    return [shown, ...[...used].map((statement) => statement.pieces)].map((some) => some.map(({ text }) => text).join(' ')).join('\n');
  };

  const prints = [];
  const checks = [];
  const around = []; // the statements that hold this one
  let inOrder = true;
  const places = new Set();
  statements.forEach((statement, i) => {
    while (around.length && around.at(-1).depth >= statement.depth) around.pop();
    const shown = printsIn(statement);
    if (lastValue && i === statements.length - 1 && !shown.length) shown.push(statement.pieces);
    if (shown.some((pieces) => !pieces.checks)) {
      const within = around.findLast(({ made }) => made)?.made;
      if ([...around, statement].some(({ pieces: some }) => some.some(({ kind, text }) => kind === 'name' && /^(?:for|while|forEach|map)$/.test(text)))) inOrder = false;
      if (within && callers.get(within).length > 2) inOrder = false;
      places.add(within);
    }
    around.push(statement);
    for (const some of shown) (some.checks ? checks : prints).push({ ...readShown(some, constants, javascript), feed: feedOf(some) });
  });
  return {
    prints,
    checks,
    inOrder: inOrder && places.size <= 1,
    works: prints.length ? prints.some(({ worked }) => worked) : pieces.some((piece) => piece.kind === 'mark' && WORKS_IT_OUT_RE.test(piece.text)),
  };
}

/** The same for two programs that do the same with other names, texts or comments. */
function shapeOf(code, { javascript = false } = {}) {
  const pieces = piecesOf(code, javascript);
  return pieces.map(({ kind, text }, i) => (kind === 'string' ? '"' : kind === 'name' && pieces[i + 1]?.text !== '(' && pieces[i - 1]?.text !== '.' ? 'n' : text)).join(' ').replace(/\s+/g, ' ').trim();
}

/** The statements of a code, or only those that can run: not a comment, a text or a function that nobody calls. */
function statementTexts(code, { javascript = false, live = false } = {}) {
  const statements = statementsOf(piecesOf(code, javascript), javascript).map(readStatement);
  return (live ? onlyLive(statements) : statements).map(({ pieces }) => pieces.map(({ text }) => text).join(' '));
}

module.exports = { readProgram, shapeOf, statementTexts };
