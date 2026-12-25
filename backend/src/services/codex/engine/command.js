'use strict';

/**
 * codex/engine/command — what a shell line of the engine does, as far as a turn
 * needs to know: whether it checks the project, installs, or would never end.
 * It decides waiting times and what counts as proof, never what is safe.
 */

const { commandKind } = require('../coding-finalize-guard');
const { protectedEditorPath } = require('../editor-file-contract');

const OPERATORS = ['&&', '||', ';;', '|&', ';', '|', '&', '\n'];
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** Skips a `<<EOF` body: its lines are data, not commands. */
function afterHeredocs(command, index, tags) {
  let at = index;
  for (const tag of tags.splice(0)) {
    for (;;) {
      if (at >= command.length) return at;
      const end = command.indexOf('\n', at);
      const line = command.slice(at, end === -1 ? command.length : end);
      at = end === -1 ? command.length : end + 1;
      if (line.replace(/^\t+/, '') === tag) break;
    }
  }
  return at;
}

/** Where the command inside this one ends: `$(…)` or a pair of backticks. */
function endOfSubstitution(command, index) {
  if (command[index] === '`') {
    const end = command.indexOf('`', index + 1);
    return end === -1 ? command.length : end;
  }
  let depth = 0;
  for (let at = index; at < command.length; at++) {
    if (command[at] === '\\') at++;
    else if (command[at] === "'") at = command.indexOf("'", at + 1) === -1 ? command.length : command.indexOf("'", at + 1);
    else if (command[at] === '(') depth++;
    else if (command[at] === ')' && --depth === 0) return at;
  }
  return command.length;
}

/**
 * The commands of a line and the operator after each one. `files`: the ones it redirects from or to.
 * `inner`: the commands whose output it takes.
 * @returns {{ words: string[], files: string[], inner: string[], writes: boolean, then: string|null }[]}
 */
function partsOf(command) {
  const parts = [];
  const heredocs = [];
  const nothing = () => ({ words: [], files: [], inner: [], writes: false, then: null });
  let part = nothing();
  let word = null;
  let redirect = null;
  const endWord = () => {
    if (word === null) return;
    if (redirect === 'heredoc') heredocs.push(word);
    else {
      if (redirect === 'write') part.writes ||= !/^(?:&\d|\/dev\/\w+)$/.test(word);
      (redirect ? part.files : part.words).push(word);
    }
    word = null;
    redirect = null;
  };
  const endPart = (then) => {
    endWord();
    if (part.words.length || part.files.length) parts.push({ ...part, then });
    part = nothing();
  };
  const opensSubstitution = (at) => command[at] === '`' || command.startsWith('$(', at);
  const takeSubstitution = (at) => {
    const end = endOfSubstitution(command, at);
    word = (word ?? '') + command.slice(at, end + 1);
    part.inner.push(command.slice(at + (command[at] === '`' ? 1 : 2), end));
    return end;
  };
  for (let at = 0; at < command.length; at++) {
    const char = command[at];
    const rest = command.slice(at, at + 3);
    if (char === '\\') {
      if (command[at + 1] !== '\n') word = (word ?? '') + (command[at + 1] ?? '');
      at++;
    } else if (char === "'" || char === '"') {
      word ??= '';
      for (at++; at < command.length && command[at] !== char; at++) {
        if (char === '"' && opensSubstitution(at)) {
          at = takeSubstitution(at);
          continue;
        }
        if (char === '"' && command[at] === '\\') at++;
        word += command[at] ?? '';
      }
    } else if (opensSubstitution(at)) {
      at = takeSubstitution(at);
    } else if (char === '#' && word === null) {
      while (at + 1 < command.length && command[at + 1] !== '\n') at++;
    } else if (rest.startsWith('<<') && rest !== '<<<') {
      endWord();
      redirect = 'heredoc';
      at += command[at + 2] === '-' ? 2 : 1;
    } else if (char === '>' || char === '<') {
      if (/^\d$/.test(word ?? '')) word = null;
      endWord();
      redirect = char === '>' ? 'write' : 'read';
      if (command[at + 1] === '>') at++;
      if (command[at + 1] === '&') { word = '&'; at++; }
    } else if (char === '&' && command[at + 1] === '>') {
      endWord();
      redirect = 'write';
      at++;
    } else if (/[ \t(){}]/.test(char) && !(char === '{' || char === '}' ? word !== null : false)) {
      endWord();
    } else {
      const operator = OPERATORS.find((sign) => command.startsWith(sign, at));
      if (!operator) word = (word ?? '') + char;
      else {
        endPart(operator);
        at += operator.length - 1;
        if (operator === '\n' && heredocs.length) at = afterHeredocs(command, at + 1, heredocs) - 1;
      }
    }
  }
  endPart(null);
  return parts;
}

/** `CI=1 timeout 60 npx tsc` → `tsc`. */
function programOf(words) {
  let rest = words;
  for (;;) {
    const [first, second] = rest;
    if (ASSIGNMENT.test(first ?? '') || ['env', 'time', 'command', 'exec', 'nohup'].includes(first)) rest = rest.slice(1);
    else if (first === 'timeout') rest = rest.slice(rest.findIndex((word, i) => i > 0 && !word.startsWith('-')) + 1 || rest.length);
    else if (['npx', 'bunx'].includes(first)) rest = rest.slice(1).filter((word, i, all) => !(word.startsWith('-') && all.slice(0, i).every((before) => before.startsWith('-'))));
    else if (['pnpm', 'yarn', 'npm', 'bun'].includes(first) && ['exec', 'dlx', 'x'].includes(second)) rest = rest.slice(2).filter((word) => word !== '--');
    else return rest.length ? [rest[0].split('/').pop(), ...rest.slice(1)] : [];
  }
}

const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const OTHER_CHECKS = { 'vue-tsc': 'types', 'svelte-check': 'types', mocha: 'tests', ava: 'tests', tap: 'tests', biome: 'lint', oxlint: 'lint' };

function checkOf(argv) {
  const [program, ...args] = argv;
  if (MANAGERS.has(program) && args[0] === 't') return 'tests';
  return commandKind(argv) ?? (args.some((arg) => /^(?:--help|-h|--version|-v)$/.test(arg)) ? null : OTHER_CHECKS[program] ?? null);
}

const DEV_SCRIPT = /^(?:dev|start|serve|preview|watch)(?::|$)/;

/** Programs that go on until somebody stops them. */
function neverEnds([program, ...args]) {
  if (args.some((arg) => /^--?(?:watch|hot|watchAll)$/.test(arg)) || (program === 'tsc' && args.includes('-w'))) return true;
  if (MANAGERS.has(program)) return DEV_SCRIPT.test(args[0] === 'run' ? args[1] ?? '' : args[0] ?? '');
  if (['vite', 'next', 'astro', 'nuxt', 'remix', 'webpack', 'gatsby'].includes(program)) {
    const [action] = args.filter((arg) => !arg.startsWith('-'));
    return program === 'vite' ? !action || ['dev', 'serve', 'preview'].includes(action) : ['dev', 'start', 'serve', 'preview', 'develop'].includes(action);
  }
  return ['serve', 'http-server', 'live-server', 'nodemon', 'webpack-dev-server', 'json-server'].includes(program);
}

const installs = ([program, action]) => (MANAGERS.has(program)
  && (action === undefined ? program === 'yarn' : /^(?:install|i|ci|add|remove|rm|uninstall|update|up|upgrade|dedupe|create|init)$/.test(action)))
  || /^create-/.test(program ?? '');

const READ_ONLY = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'echo', 'printf', 'grep', 'rg', 'awk', 'sort', 'uniq', 'cut',
  'tree', 'stat', 'file', 'which', 'type', 'test', '[', 'du', 'df', 'date', 'sleep', 'cd', 'true', 'false', 'ps', 'kill', 'wait', 'export', 'set', 'diff', 'jq', 'basename', 'dirname', 'realpath']);

function mayChangeFiles({ words, writes }) {
  if (writes) return true;
  const argv = programOf(words);
  const [program, ...args] = argv;
  if (!program) return false;
  if (checkOf(argv) && checkOf(argv) !== 'build') return args.some((arg) => /^--(?:fix|write|apply)/.test(arg));
  if (program === 'git') return !['status', 'diff', 'log', 'show', 'ls-files', 'rev-parse', 'blame', 'branch', 'remote'].includes(args[0]);
  if (program === 'sed') return args.some((arg) => /^-[a-z]*i/.test(arg));
  if (program === 'find') return args.some((arg) => /^-(?:delete|exec|execdir)$/.test(arg));
  if (MANAGERS.has(program)) return !['ls', 'list', 'view', 'outdated', 'why', 'audit', 'pkg'].includes(args[0]);
  return !READ_ONLY.has(program);
}

/** They name a file without showing what is in it. */
const NAME_ONLY = new Set(['echo', 'printf', 'ls', 'test', '[', 'stat', 'find']);

function holdsKeys(word) {
  const name = word.split('/').at(-1).replace(/[*?]+$/, '');
  return /^[\w.-]+$/.test(name) && name !== '.git' && protectedEditorPath(name);
}

/**
 * The line reads or writes a file of keys (`cat .env`). Giving it to the app (`--env-file=.env`) does not.
 * It stops what is plain to see, like the same rule for reading a file: a program can still open anything.
 */
function touchesKeys({ words, files, inner }) {
  return files.some(holdsKeys) || (!NAME_ONLY.has(programOf(words)[0]) && words.some(holdsKeys))
    || inner.some((line) => partsOf(line).some(touchesKeys));
}

/**
 * @returns {{ checks: { kind: string, masked: boolean }[], endless: boolean, long: boolean, mayChange: boolean, keys: boolean }}
 *   `masked`: the exit code of the line says nothing about that check. `long`: worth waiting for, however long it takes.
 *   `keys`: it reads or writes a file that holds secrets.
 */
function readCommand(command) {
  const parts = partsOf(String(command ?? ''));
  const programs = parts.map(({ words }) => programOf(words));
  const checks = programs.flatMap((argv, index) => {
    const kind = checkOf(argv);
    return kind ? [{ kind, masked: parts.slice(index).some(({ then }) => then !== '&&' && then !== null) }] : [];
  });
  return {
    checks,
    // Started in the background and followed by more commands, a server is part of a test that ends by itself.
    endless: programs.some((argv, index) => neverEnds(argv) && (parts[index].then !== '&' || index === parts.length - 1)),
    long: checks.length > 0 || programs.some(installs),
    mayChange: parts.some(mayChangeFiles),
    keys: parts.some(touchesKeys),
  };
}

module.exports = { partsOf, readCommand };
