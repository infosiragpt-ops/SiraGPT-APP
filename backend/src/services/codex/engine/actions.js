'use strict';

/**
 * codex/engine/actions — each thing the engine does, as an action of the chat.
 *
 * The engine asks before every tool. Its question becomes a call to the chat's
 * own tool (`project_read`, `project_exec`…), which asks the user when it has
 * to and leaves its row in the timeline; inside it the engine is told to go
 * ahead, and the call ends with what came of it. One action at a time, so an
 * approval is always about the project the user is looking at.
 */

const path = require('node:path').posix;
const { authorizeComposerTool } = require('../../composer-permission');
const { protectedEditorPath } = require('../editor-file-contract');
const { dispatchTool, formatObservation } = require('../../react-agent');
const { unconfirmedMessage } = require('../../agents/unconfirmed-action');
const { readCommand } = require('./command');
const { createProjectFiles } = require('./files');

/** They start or end work of the engine itself: whatever that work does asks on its own. */
const FREE = new Set(['subagent', 'cancel', 'question']);
/** The tools of the chat that the engine offers its model as they are. */
const OWN_TOOLS = new Set([
  'project_preview_start', 'project_preview_status', 'project_preview_stop',
  'project_changes', 'project_open_pull_request', 'project_pull_request_checks', 'web_search', 'read_url',
]);
/** The engine keeps longer answers in a file, and the model would have to read it back. */
const OWN_TOOL_CHARS = 40_000;
const OUTPUT_CHARS = 20_000;
const WAIT_MS = 120_000;
const LONG_WAIT_MS = 600_000;

const quoted = (word) => `'${word.replaceAll("'", "'\\''")}'`;
const failed = (observation) => Boolean(observation.error || observation.ok === false || observation.isError);

function whyNot({ message, error }) {
  if (message) return message;
  const text = String(error || '');
  if (text.includes('composer_read_only')) return 'El usuario eligió «Solo lectura»: en este turno no se cambian archivos ni se ejecutan comandos.';
  if (text.includes('permission_denied')) return 'El usuario no autorizó esta acción. No la repitas.';
  return text || 'No se pudo hacer.';
}

/**
 * @param {object} turn
 * @param {object} turn.loop       the options `reactAgent.run` takes: tools, ctx, hooks
 * @param {object} turn.project
 * @param {string} turn.directory  of the project, inside the runner
 * @param {(ending: { finalAnswer: string, stoppedReason: string }) => void} turn.onEnding  an action that ends the turn
 * @param {{ pause: () => void, resume: () => void }} turn.clock  stopped while a person decides
 */
function createActions({ loop, project, directory, onEnding, clock }) {
  const { tools, ctx, searchSources } = loop;
  const { runner } = require('../../agents/project-workspace-tools')._internal.depsFromCtx(ctx);
  const files = createProjectFiles({ runner, projectId: project.id });
  /** What the turn did, in order. A command that goes on completes its own entry later. */
  const done = [];
  const steps = [];
  /** Call of the engine → who waits for its result. */
  const running = new Map();
  /** The ones that ended before they were allowed: the agent that asked was stopped. */
  const gone = new Set();
  /** Command of the engine → what is known of it so far. */
  const background = new Map();
  /** Search results the model has not been sent yet. */
  let unread = [];
  let usage = null;
  let queue = Promise.resolve();
  /** The end of the turn: also for an approval nobody has answered yet. */
  const over = new AbortController();

  const inOrder = (work) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };

  const relative = (file) => {
    const whole = path.resolve(directory, String(file ?? '.'));
    return whole === directory ? '.' : whole.startsWith(`${directory}/`) ? whole.slice(directory.length + 1) : null;
  };

  /** One call to a tool of the chat, with its row, its permission and its record. */
  async function call(tool, args, { engine, reading } = {}) {
    if (over.signal.aborted) return { error: 'aborted' };
    const step = steps.length;
    await loop.onStepStart?.({ step, thought: '', actions: [{ tool, args }] });
    clock.pause();
    let outcome;
    try {
      outcome = await dispatchTool(tools, tool, args, engine ? { ...ctx, ...engine } : ctx, over.signal);
    } finally {
      clock.resume();
    }
    const observation = outcome.result ?? { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) };
    // Without the text of the files: this stays in memory until the turn is saved.
    const { content: _content, edits: _edits, ...shown } = args;
    done.push({ tool, args: shown, observation, ...(reading ? { reading } : {}) });
    const record = { step, thought: '', usage: takeUsage() };
    steps.push({ ...record, actions: [{ tool, args: shown, observation }] });
    await loop.onStepDone?.({ ...record, actions: [{ tool, args, observation }] });
    if (outcome.uncertain) onEnding({ finalAnswer: unconfirmedMessage(outcome.uncertain), stoppedReason: outcome.uncertain });
    else if (failed(observation)) {
      const ending = await loop.resolveToolInterruption?.({ toolName: tool, result: observation });
      if (ending) onEnding(ending);
    }
    return observation;
  }

  // ── What the engine calls each thing, and what the chat calls it ──

  const failure = ({ error }) => ({ ok: false, code: 'tool_failed', message: String(error?.message || 'No se completó.').slice(0, 500) });
  const reads = (tool, args, observe = () => ({})) => ({ tool, args, observe: (event) => ({ ok: true, ...observe(event) }) });

  function change(kind, input) {
    const file = relative(input.path);
    if (!file || file === '.') return { refuse: 'Solo puedes cambiar archivos de este proyecto.' };
    const { refuses, written, reviewer } = files[kind](file, input);
    return {
      tool: kind === 'write' ? 'project_write' : 'project_edit',
      args: { path: file, ...(kind === 'write' ? { content: input.content } : { edits: [{ oldText: input.oldString, newText: input.newString }] }) },
      reviewer,
      refuses: (_args, { reviewedProjectEdit }) => refuses(reviewedProjectEdit),
      observe: async (_event, { reviewedProjectEdit }) => await written(reviewedProjectEdit) ?? { ok: true, path: file },
    };
  }

  function shell({ command, workdir, timeout }) {
    const reading = readCommand(command);
    if (reading.endless) {
      return { refuse: 'Ese comando no termina solo. Para ver la web usa project_preview_start. Para probar un servidor, arráncalo con «&» dentro de un mismo comando, haz la petición y ciérralo con kill al terminar.' };
    }
    const where = workdir === undefined ? '.' : relative(workdir) ?? workdir;
    const wait = reading.long ? LONG_WAIT_MS : Math.min(timeout || WAIT_MS, LONG_WAIT_MS);
    return {
      tool: 'project_exec',
      reading,
      args: { cmd: ['bash', '-c', where === '.' ? command : `cd ${quoted(where)} || exit\n${command}`] },
      // What runs is what the user read, to the letter.
      verdict: ({ cmd }) => ({ input: { command: cmd[2], timeout: wait }, finishes: wait > WAIT_MS }),
      observe({ content = [], metadata = {} }) {
        const goesOn = metadata.status === 'running';
        const exitCode = goesOn ? null : metadata.exit ?? null;
        const observation = { ok: exitCode === 0, exitCode, output: String(content[0]?.text || '').slice(-OUTPUT_CHARS), ...(goesOn ? { running: true } : {}) };
        if (goesOn) background.set(metadata.shellID, observation);
        return observation;
      },
    };
  }

  const TOOLS = {
    read({ path: file, offset }) {
      const known = relative(file);
      return reads('project_read', { path: known ?? String(file) }, ({ content = [], metadata }) => {
        const whole = (offset ?? 1) <= 1 && metadata?.truncated === false && /^Read file .*, (?:lines 1-\d+|0 lines)\b/.test(content[0]?.text ?? '');
        if (whole && known) files.know(known);
        return { path: known ?? String(file), complete: whole };
      });
    },
    write: (input) => change('write', input),
    edit: (input) => change('edit', input),
    glob: () => reads('project_list', {}),
    grep: () => reads('project_list', {}),
    shell,
  };

  // ── Questions of the engine ──

  async function act({ call: id, name, input }, answer) {
    if (gone.has(id)) return answer({ allow: false, message: 'Ya no hace falta.' });
    const wanted = Object.hasOwn(TOOLS, name) ? TOOLS[name](input) : { refuse: `Aquí no existe la herramienta ${name}.` };
    const file = wanted.args?.path;
    if (file ? protectedEditorPath(file) : wanted.reading?.keys) wanted.refuse = 'Ese archivo guarda secretos o es interno: no se lee ni se cambia desde el chat. Trabaja solo con los nombres de las variables.';
    if (wanted.refuse) return answer({ allow: false, message: wanted.refuse });

    async function perform(_tool, args, runCtx) {
      const refusal = await wanted.refuses?.(args, runCtx);
      if (refusal) return refusal;
      if (over.signal.aborted || gone.has(id)) return { error: 'aborted' };
      const { promise, resolve } = Promise.withResolvers();
      running.set(id, resolve);
      clock.resume();
      answer({ allow: true, ...wanted.verdict?.(args) });
      const event = await promise;
      if (!event) return { error: 'aborted' };
      return event.error ? failure(event) : wanted.observe(event, runCtx);
    }
    const engine = { codingEngine: { perform }, ...(wanted.reviewer ? { projectFileTurn: wanted.reviewer } : {}) };
    const observation = await call(wanted.tool, wanted.args, { engine, reading: wanted.reading });
    // Nobody hears this when the engine was already told to go ahead.
    return answer({ allow: false, message: whyNot(observation) });
  }

  /** @returns {Promise<{ allow: boolean, message?: string, input?: object, finishes?: boolean }>} */
  function gate(question) {
    if (FREE.has(question.name)) return { allow: true };
    if (question.name === 'todowrite') return plan(question.input);
    return new Promise((answer, reject) => {
      inOrder(() => act(question, answer)).catch(reject);
    });
  }

  /** The engine's list of tasks is the plan pinned in the timeline. */
  async function plan({ todos = [] }) {
    const words = { completed: 'done', in_progress: 'in_progress' };
    const list = todos.filter(({ status }) => status !== 'cancelled').map(({ content, status }) => ({ title: String(content), status: words[status] ?? 'pending' }));
    if (list.length) await tools.find(({ name }) => name === 'update_plan')?.execute({ steps: list });
    return { allow: true };
  }

  /** A tool of the chat, asked for by the model itself. */
  function own({ name, input }) {
    return inOrder(async () => {
      const observation = await call(name, input);
      const message = { role: 'tool', content: formatObservation(observation, OWN_TOOL_CHARS) };
      if (name === 'web_search' && !failed(observation)) {
        searchSources?.prepare(observation, message, OWN_TOOL_CHARS);
        unread.push(message);
      }
      return { text: message.content };
    });
  }

  // ── What the engine tells ──

  function onEvent({ type, data }) {
    if (type === 'session.tool.success' || type === 'session.tool.failed') {
      if (running.has(data.id)) running.get(data.id)(data);
      else gone.add(data.id);
      running.delete(data.id);
    } else if (type === 'shell.exited' && background.has(data.id)) {
      const observation = background.get(data.id);
      background.delete(data.id);
      delete observation.running;
      observation.exitCode = data.exit ?? null;
      observation.ok = data.exit === 0;
    }
  }

  /** A source is cited only when the model really had it in front. */
  function onAnswer(messages) {
    if (!unread.length) return;
    const sent = new Set(messages.filter(({ role }) => role === 'tool').map(({ content }) => (typeof content === 'string' ? content : content?.map(({ text }) => text ?? '').join(''))));
    searchSources?.delivered(unread.filter(({ content }) => sent.has(content)));
    unread = [];
  }

  function addUsage(more) {
    usage = usage ? { ...more, ...Object.fromEntries(['inputTokens', 'outputTokens', 'tokensEstimate', 'costUsd'].map((key) => [key, usage[key] + more[key]])) } : more;
  }
  function takeUsage() {
    const spent = usage;
    usage = null;
    return spent;
  }

  /** Nothing else starts. Resolves when the chat has the last row of every action. */
  async function finish() {
    over.abort();
    for (const resolve of running.values()) resolve(null);
    running.clear();
    await queue;
    if (usage) {
      const record = { step: steps.length, thought: '', actions: [], usage: takeUsage() };
      steps.push(record);
      await loop.onStepDone?.(record);
    }
  }

  return {
    gate, tool: own, onEvent, onAnswer, addUsage, finish, done, steps,
    /** Everything the engine has done so far is in `done`. */
    settled: () => queue,
    offered: tools.filter(({ name }) => OWN_TOOLS.has(name) && !authorizeComposerTool(ctx.toolAuthCtx?.permission, name, { toolArgs: {} }).denied).map(({ name, description, parameters }) => ({ name, description, input: parameters })),
  };
}

module.exports = { createActions };
