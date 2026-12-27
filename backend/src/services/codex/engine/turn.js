'use strict';

/**
 * codex/engine/turn — one message of the chat in Coding, done by the engine.
 *
 * It takes what `reactAgent.run` takes and answers what that answers, so the
 * chat shows, saves and charges both in the same way. `null` means that the
 * engine could not be used and nothing was done yet.
 */

const { buildAgentHistoryBlock, conversationOnly } = require('../../agents/conversation-history');
const { getCompletionLimit, getContextLimit } = require('../../context-window');
const { describeModelError } = require('../../react-agent');
const { createActions } = require('./actions');
const { createFinishCheck } = require('./finish-check');
const { engineHost } = require('./host');
const { instructionsFor } = require('./instructions');
const { createModelGateway } = require('./model-gateway');
const { projectStore, saidSince, textOf } = require('./store');

const PROJECTS = '/workspace/projects';
/** The engine alone takes some 15.000 tokens; with less room than this it would summarize all the time. */
const MIN_CONTEXT = 60_000;
/** A session goes on from one message to the next. Past this it is summarized, whatever the model could take. */
const MAX_CONTEXT = 200_000;
const MAX_OUTPUT = 32_768;
const MAX_STEPS = 60;
/** Of work: the time a person takes to approve something does not count. */
const WORK_MS = 25 * 60_000;
/** A closing remark, such as «Listo.», is not the answer that came before it. */
const REMARK_CHARS = 200;

/** The engine was not to blame, and going without it would not help. */
const NOT_ITS_FAULT = new Set(['engine_busy', 'codex_forbidden', 'project_changed', 'project_not_found']);
const SAVED = 'Lo hecho hasta aquí está guardado en el proyecto.';
const CANCELLED = 'La tarea se canceló antes de completarse.';
const REASONS = {
  time: `Este pedido necesita más tiempo del que dura un turno. ${SAVED} Escribe «continúa» y sigo desde aquí.`,
  engine_busy: 'Este proyecto todavía está con otro pedido. Espera a que termine, o detenlo, y vuelve a enviar este mensaje.',
  project_changed: 'El proyecto de este chat cambió mientras trabajaba y me detuve. Revisa cuál está vinculado y vuelve a pedirlo.',
  codex_forbidden: `Tu cuenta ya no tiene permiso para programar y me detuve. ${SAVED} Pide el acceso a un administrador.`,
  project_not_found: 'No encontré los archivos de este proyecto en su entorno. Ábrelo de nuevo desde el panel Código y vuelve a pedirlo.',
  runner_unreachable: `El entorno del proyecto dejó de responder. ${SAVED} Vuelve a intentarlo en un momento.`,
  runner_refused: `El entorno del proyecto dejó de responder. ${SAVED} Vuelve a intentarlo en un momento.`,
  runner_busy: `El entorno de los proyectos está lleno en este momento. ${SAVED} Vuelve a intentarlo en unos minutos.`,
  no_answer: `Terminé sin poder escribirte el resultado. ${SAVED} Pídeme un resumen y te cuento qué cambió.`,
  other: `El trabajo se interrumpió antes de terminar. ${SAVED} Escribe «continúa» y sigo desde aquí.`,
};

function createClock(onOver, total = WORK_MS) {
  let left = total;
  let since = null;
  let timer = null;
  let stopped = false;
  const clock = {
    pause() {
      if (since === null) return;
      clearTimeout(timer);
      left -= Date.now() - since;
      since = null;
    },
    resume() {
      if (stopped || since !== null) return;
      since = Date.now();
      timer = setTimeout(onOver, Math.max(left, 0));
      timer.unref?.();
    },
    stop() {
      clock.pause();
      stopped = true;
    },
  };
  clock.resume();
  return clock;
}

function modelFor({ model, provider }) {
  return {
    // For a name with `gpt-` the engine swaps its edit and write for a patch tool that nobody here can review.
    id: model.replace(/gpt-/gi, 'gpt'),
    name: 'SiraGPT',
    context: Math.min(getContextLimit(model), MAX_CONTEXT),
    output: Math.min(getCompletionLimit(model), MAX_OUTPUT),
    images: require('../../ai/vision-runtime').modelSupportsVision(provider, model),
  };
}

function effortFor(loop, provider) {
  const { model, thinkingLevel, thinkingLevelExplicit } = loop;
  return require('../../ai-product-os/litellm-gateway').resolveProviderEffortFields({ provider, model, thinkingLevel, thinkingLevelExplicit }) || {};
}

const picturesOf = (images = []) => images.flatMap(({ image_url: picture }) => (picture?.url?.startsWith('data:') ? [{ uri: picture.url }] : []));

/** What the user reads when the engine needs an answer. The options are also buttons when there is one question. */
function clarificationOf({ fields }) {
  const [only] = fields;
  const lines = (field) => (field.options ?? []).map(({ label, description }) => `- **${label}**${description ? `: ${description}` : ''}`);
  const written = fields.map((field, index) => [`${fields.length > 1 ? `${index + 1}. ` : ''}${field.description || field.title}`, ...lines(field)].join('\n'));
  return {
    finalAnswer: written.join('\n\n'),
    clarification: fields.length === 1 ? { question: only.description || only.title, options: (only.options ?? []).map(({ label }) => ({ label })) } : null,
  };
}

/**
 * @param {object} client   of the chosen model
 * @param {object} loop     the options of `reactAgent.run`
 * @param {object} more
 * @param {{ role: string, content: any }[]} more.history  the chat before this message
 * @param {string} more.context      attached documents and sources found for this message
 * @param {string[]} more.guidance   the skills the user chose, their preferences
 * @param {object} [deps]            tests
 */
async function runCodingTurn(client, loop, { history = [], context = '', guidance = [] }, { host = engineHost(), memoryOf = projectStore, projects = PROJECTS, workMs = WORK_MS } = {}) {
  const { ctx, query } = loop;
  const { provider } = ctx;
  const { projectId } = ctx.codingWorkspace;
  const model = modelFor({ model: loop.model, provider });
  if (loop.toolCallMode !== 'native' || model.context < MIN_CONTEXT) return null;

  const stop = new AbortController();
  /** How the turn ends when it is not with the engine's answer. The first reason is the one that counts. */
  let ending = null;
  const endWith = (how) => {
    ending ??= how;
    stop.abort();
  };
  const interrupted = (reason) => ({ finalAnswer: REASONS[reason] ?? REASONS.other, stoppedReason: 'coding_interrupted' });
  const clock = createClock(() => endWith(interrupted('time')), workMs);
  const directory = `${projects}/${projectId}`;
  const actions = createActions({ loop, project: { id: projectId }, directory, onEnding: endWith, clock });
  const gateway = createModelGateway({
    client, provider, model: loop.model, maxOutput: model.output,
    effort: effortFor(loop, provider), parallel: loop.parallelToolCalls === true,
    async beforeCall() {
      const control = await loop.onBeforeStep?.({ step: gateway.steps() });
      if (!control?.stop) return control;
      endWith({ finalAnswer: '', stoppedReason: control.reason });
      throw stop.signal.reason;
    },
    onCall: (info) => loop.onModelCall?.({ ...info, maxSteps: MAX_STEPS }),
    onResponse: (info) => loop.onModelResponse?.(info),
    onAnswered: actions.onAnswer,
    onUsage: actions.addUsage,
  });

  const memory = memoryOf(projectId);
  const { resolveBoundProject } = require('../../agents/project-workspace-tools')._internal;
  const handlers = {
    project: {
      id: projectId,
      async authorize() {
        // Without the signal of the turn: stopping a command needs the connection too.
        const { error } = await resolveBoundProject({ ...ctx, signal: undefined });
        if (error) throw Object.assign(new Error(error.message), { code: Object.hasOwn(REASONS, error.code) ? error.code : 'project_changed' });
      },
    },
    model: gateway.respond,
    gate: actions.gate,
    tool: actions.tool,
    onEvent,
  };

  let session = null;
  let remembered = Promise.resolve();
  /** What the main agent wrote in the steps where it asked for nothing else. */
  const answers = [];
  let step = { text: [], asks: false };

  function onEvent(event) {
    const { type, data, child } = event;
    if (type === 'sira.session') {
      if (!session) remembered = memory.write({ sessionID: data.sessionID, history, text: query }).catch((error) => console.warn(`[coding-engine] ${error.message}`));
      session = data;
    } else if (!child) {
      if (type === 'session.step.started') step = { text: [], asks: false };
      // Ticking off its list next to the final text asks for nothing.
      else if (type === 'session.tool.input.started') step.asks ||= data.name !== 'todowrite';
      else if (type === 'session.text.ended') step.text.push(data.text);
      else if (type === 'session.step.ended' && !step.asks) answers.push(step.text.join('\n\n').trim());
    }
    actions.onEvent(event);
  }

  function answer() {
    const said = answers.filter(Boolean);
    const [before, last = ''] = [said.at(-2), said.at(-1)];
    return before && last.length < REMARK_CHARS && before.length > last.length ? `${before}\n\n${last}` : last;
  }

  const result = ({ finalAnswer, stoppedReason, ...more }) => ({
    finalAnswer, stoppedReason, steps: actions.steps, exhaustedTools: [], unverifiedDraft: false, modelError: null, ...more,
  });

  async function work() {
    const state = await memory.read();
    const missed = saidSince(state, history);
    const readOnly = ctx.toolAuthCtx?.permission === 'read';
    const check = createFinishCheck({
      query, actions: actions.done, readOnly,
      resumed: history.some(({ role }) => role === 'assistant'),
      known: [context, ...history.map(textOf)].join('\n'),
    });
    const options = {
      project: projectId, directory, database: memory.database, model, steps: MAX_STEPS,
      instructions: instructionsFor(guidance), tools: actions.offered,
    };
    let message = {
      sessionID: missed ? state.sessionID : undefined,
      title: query.slice(0, 80),
      text: [context, query].filter(Boolean).join('\n\n'),
      preamble: buildAgentHistoryBlock(conversationOnly(history)),
      missed: missed?.length ? buildAgentHistoryBlock(missed) : '',
      files: model.images ? picturesOf(loop.images) : [],
    };
    for (;;) {
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, stop.signal]) : stop.signal;
      const told = await host.run({ key: projectId, options, turn: { ...message, agent: readOnly ? 'plan' : 'build' }, handlers, signal });
      await actions.settled();
      if (told.outcome === 'question') return { ...clarificationOf(told.question), stoppedReason: 'clarification' };
      if (told.outcome !== 'succeeded') {
        const cause = gateway.lastError();
        if (cause) return { finalAnswer: '', stoppedReason: `model_error: ${cause.message}`, modelError: describeModelError(cause) };
        console.warn(`[coding-engine] the turn ended ${told.outcome}: ${told.error?.message ?? 'without a reason'}`);
        return interrupted('other');
      }
      const at = { step: actions.steps.length };
      loop.onGuard?.({ phase: 'start', ...at });
      const verdict = check(answer());
      loop.onGuard?.({ phase: verdict.ok ? 'pass' : 'repair', category: verdict.category, ...at });
      if (verdict.ok) return verdict.answer ? { finalAnswer: verdict.answer, stoppedReason: 'finalized' } : interrupted('no_answer');
      answers.length = 0;
      message = { sessionID: told.sessionID, text: verdict.message };
    }
  }

  try {
    return result(await work());
  } catch (error) {
    if (ctx.signal?.aborted) return result({ finalAnswer: CANCELLED, stoppedReason: 'aborted' });
    if (ending) return result(ending);
    console.warn(`[coding-engine] ${gateway.steps() ? 'the turn was interrupted' : 'not used in this turn'}: ${error.code ?? ''} ${error.message}`);
    if (gateway.steps() || NOT_ITS_FAULT.has(error.code)) return result(interrupted(error.code));
    // A database it cannot open would keep the engine out of this project for good.
    if (error.code === 'E_ENGINE_RPC') await memory.remove().catch(() => {});
    return null;
  } finally {
    clock.stop();
    await actions.finish();
    await remembered;
  }
}

module.exports = { runCodingTurn };
