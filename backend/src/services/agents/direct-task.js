'use strict';

// A voice, a web page, a chart, a search… belongs to its chat, not to the page
// that asked for it. The question and a running card are saved first, the
// request is answered at once and the work goes on here, so closing the page
// changes nothing. It is an ordinary task (same store, events, Stop, per-person limit
// and saved messages) with a single step and no agent loop.
const crypto = require('node:crypto');
const taskStore = require('./task-store');
const { adoptQuestion, ensureTaskMessages, saveTaskAnswer } = require('./task-message-store');
const { waitTimes } = require('../wait-times');
const styles = require('../style-notes');
const { within } = require('../../utils/within');

const STEP = 'direct';
const PULSE_MS = 15_000; // the watchdog closes a task after two minutes of silence
const ANSWER_MS = 60_000;
const KEEP_MS = 1500; // to save what was ready when a restart cuts it, which does not wait longer
const SAVE_MS = 6000; // and when the person stops it or its time is over: a picture in 4K or for print takes up to four seconds to be written
const answers = new Map(); // taskId -> what its request was told, for the same request sent again
const running = new Map(); // taskId -> { ended, interrupt(code) }

// Why the server itself cuts a task short. Any other abort is the person's Stop.
const CUTS = new Set(['E_TIMEOUT', 'E_SERVER_RESTART']);
const interruption = (code) => Object.assign(new Error(code), { code });
const database = () => require('../../config/database');

/**
 * Save the question and its running card, answer 202 with the task and keep
 * working. A refusal (another plan, another person's chat, too many tasks at
 * once) answers its own status and leaves nothing in the chat.
 *
 * @param {object} spec
 * @param {string} spec.kind         one of the kinds of task-launch.js
 * @param {string} spec.chatId
 * @param {string} spec.goal         the question, saved as it was written
 * @param {string} [spec.questionId] an edited question that is already in the chat
 * @param {string} spec.tool
 * @param {[string, string]} spec.labels  while it works, and once it is done
 * @param {string} [spec.model]
 * @param {number} spec.maxRuntimeMs
 * @param {{ names?: string[], units?: number }|false} [spec.wait]  what makes this one slower or faster, from wide to narrow, and how many
 *        times the work of one it is: the page says how long it takes (wait-times.js). `false` for what is ready at once
 * @param {object} [spec.metadata]   saved with the card and with the reply
 * @param {string[]} [spec.asked]    what the request says besides the question, saved for the same to be made again
 * @param {boolean|Promise<boolean>} [spec.goesOn]  it changes something that is there, instead of making another one; `prepare` may say it
 * @param {() => Promise<{ refusal?: { status: number, body: object }, files?: object[], fileIds?: string[] }>} [spec.prepare]
 * @param {(signal: AbortSignal, report: (event: object) => void, questionId: string) => Promise<{ artifact?: object, reply?: string, files?: object[], tokens?: number, metadata?: object }>} spec.work
 *        artifact is shown in the card; files are drawn by the page with the reply;
 *        report tells how it goes, for a card that draws more than its single step. `{ type: 'wait', names, units }`: now it is known what it
 *        takes. `{ type: 'doing', label }`: what it does now
 * @param {(ms: number) => object|null|Promise<object|null>} [spec.kept]  what is ready when it is stopped or runs out of time, as `work` would
 *        return it. It has `ms` to say it: what is not saved by then is lost, and not the rest
 * @param {(error: Error) => { code: string, reply?: string }} spec.explain
 * @param {(made: object, content: string) => Promise<void>} [spec.settle]  usage and chat title: once, only after a saved success
 */
async function startDirectTask(req, res, { asked, ...spec }, { db = database() } = {}) {
  const tasks = require('../../routes/agent-task').INTERNAL;
  spec.wait = spec.wait === false ? null : { names: [spec.model], units: 1, ...spec.wait };
  spec.metadata = {
    ...spec.metadata, kind: spec.kind,
    ...(asked ? { request: Object.fromEntries(asked.filter((key) => req.body[key] != null).map((key) => [key, req.body[key]])) } : {}),
  };
  const userId = String(req.user.id);
  const send = ({ status, body }) => res.status(status).json(body);
  const receipt = (task) => ({ status: 202, body: {
    ok: true, taskId: task.taskId, chatId: spec.chatId,
    userMessageId: task.userMessageId || null, assistantMessageId: task.assistantMessageId || null,
    content: tasks.serializeAgentState(task.streamState || tasks.initialAgentState()),
    metadata: spec.metadata,
  } });
  // The same request again (a double click, a lost connection) gets the same answer.
  req.replayDirectTask = async (taskId) => send(await answers.get(taskId)
    || receipt(taskStore.getTaskSnapshotForUser(taskId, userId) || { taskId }));
  if (!tasks.prepareLaunch(req, res, spec.kind) || !tasks.admitLaunch(req, res)) return;

  const taskId = req.launchTaskId || req.taskCapacity?.taskId || crypto.randomUUID();
  const answer = launch().catch((err) => {
    tasks.releaseCapacity(req);
    if (err?.code === 'E_TASK_CONTEXT_CHANGED') {
      return { status: 404, body: { ok: false, code: err.code, error: 'Esta conversación ya no está disponible.' } };
    }
    console.warn(`[direct-task] ${spec.kind} could not start:`, err?.message || err);
    return { status: 503, body: { ok: false, code: 'task_unavailable', error: 'No pude guardar tu pedido. Inténtalo de nuevo.' } };
  });
  answers.set(taskId, answer);
  setTimeout(() => answers.delete(taskId), ANSWER_MS).unref();
  send(await answer);

  async function launch() {
    const prepared = await spec.prepare?.() || {};
    if (prepared.refusal) {
      tasks.releaseCapacity(req);
      return prepared.refusal;
    }
    if (req.taskCapacity && !req.taskCapacity.activate()) throw new Error('task_capacity_unavailable');
    const turn = { taskId, userId, chatId: spec.chatId, displayGoal: spec.goal, fileIds: prepared.fileIds || [] };
    if (spec.questionId) {
      turn.fileIds = [];
      turn.displayGoal = await adoptQuestion(db, turn, spec.questionId);
    }
    const startedAt = Date.now();
    const state = [
      { type: 'meta', taskId, goal: spec.goal.slice(0, 200), tools: [spec.tool] },
      { type: 'step_start', id: STEP, label: spec.labels[0], icon: 'thought' },
      ...(spec.wait ? [waitEvent(spec, startedAt)] : []),
    ].reduce(tasks.reduceAgentState, tasks.initialAgentState());
    const pair = await ensureTaskMessages(db, turn, {
      files: prepared.files, content: tasks.serializeAgentState(state), assistantMetadata: spec.metadata,
    });
    Object.assign(turn, { userMessageId: pair.user.id, assistantMessageId: pair.assistant.id });
    const controller = new AbortController();
    const task = tasks.createTaskRecord({
      ...turn, controller, model: spec.model, modelPinned: true,
      maxSteps: 1, maxRuntimeMs: spec.maxRuntimeMs, streamState: state,
    });
    // What it says of how they like these is read while it is made.
    const noted = spec.wait && styles.learn({ prisma: db, userId, kind: styles.KIND_OF[spec.kind], asked: turn.displayGoal, goesOn: prepared.goesOn ?? spec.goesOn, disableMemory: req.body.disableMemory === true });
    const ended = work({ db, tasks, spec, turn, pair, task, controller, startedAt, noted })
      .catch((err) => console.error(`[direct-task] ${spec.kind} could not close its task:`, err?.message || err))
      .finally(() => running.delete(taskId));
    running.set(taskId, { ended, interrupt: (code) => controller.abort(interruption(code)) });
    return receipt(task);
  }
}

/** When it began and what the last ones like it took, or what the units that are `done` took: the page counts from there. */
const waitEvent = ({ kind, wait: { names, units } }, startedAt, done) => ({ type: 'wait', wait: {
  startedAt, expectedMs: done ? Math.round((Date.now() - startedAt) * units / done) : waitTimes.expected([kind, ...names], units),
} });

async function work({ db, tasks, spec, turn, pair, task, controller, startedAt, noted }) {
  const { taskId, userId } = turn;
  const { signal } = controller;
  let state = task.streamState;

  // Null when the chat does not take the reply: deleted, its question edited meanwhile, or no database.
  const save = (status, card, { reply, files, tokens, metadata } = {}) => {
    const content = reply || tasks.serializeAgentState(card);
    return saveTaskAnswer(db, turn, pair, {
      content, tokens: tokens ?? Math.ceil(content.length / 4),
      ...(files?.length ? { files: JSON.stringify(files) } : {}),
      metadata: { ...spec.metadata, ...metadata, source: 'agent-task', taskId, status, displayGoal: turn.displayGoal, updatedAt: new Date().toISOString() },
    }).then(() => content, (err) => {
      console.warn(`[direct-task] ${spec.kind} reply not saved:`, err?.message || err);
      return null;
    });
  };
  const finish = async (status, events, { stats, ...answer } = {}) => {
    // The end is decided: a Stop that arrives while it is being saved changes nothing.
    task.cancelClaimed = true;
    // Saved before it is announced. A page that reads the chat as soon as the
    // task ends must find the reply there.
    const content = await save(status, events.reduce(tasks.reduceAgentState, state), answer);
    // A reply is nowhere but in its chat. Not saved, the task did not end well.
    if (content === null && status === 'completed' && !answer.artifact) return null;
    for (const event of events) {
      state = tasks.reduceAgentState(state, event);
      tasks.appendTaskEvent(task, event, state);
    }
    task.status = status;
    taskStore.markTaskStatus(task, status, { streamState: state, stats: { durationMs: Date.now() - startedAt, ...stats } });
    return content;
  };

  // A Stop asked to another process reaches this one through the shared store.
  const pulse = setInterval(() => {
    if (taskStore.touchTaskHeartbeat(taskId, userId)?.status === 'cancelled') controller.abort();
  }, PULSE_MS);
  const limit = setTimeout(() => controller.abort(interruption('E_TIMEOUT')), spec.maxRuntimeMs);
  pulse.unref();
  limit.unref();
  const report = (event) => {
    if (signal.aborted) return;
    if (event.type === 'wait') {
      const { names, units, done } = event;
      spec.wait = { ...spec.wait, ...(names ? { names } : {}), ...(units ? { units } : {}) };
      event = waitEvent(spec, startedAt, done);
    }
    if (event.type === 'doing') event = { type: 'step.updated', id: STEP, label: event.label };
    state = tasks.reduceAgentState(state, event);
    tasks.appendTaskEvent(task, event, state);
  };
  let made = null;
  let failure = null;
  try {
    const doing = Promise.resolve().then(() => spec.work(signal, report, turn.userMessageId));
    doing.catch(() => {}); // it may settle after a Stop, when nobody waits for it
    made = await Promise.race([doing, new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    })]);
  } catch (err) {
    failure = err || new Error('failed');
  } finally {
    clearInterval(pulse);
    clearTimeout(limit);
  }

  const cut = failure && signal.aborted && CUTS.has(signal.reason?.code) ? signal.reason.code : null;
  const ms = cut === 'E_SERVER_RESTART' ? KEEP_MS : SAVE_MS;
  const kept = failure && signal.aborted ? await within(ms + 500, Promise.resolve(spec.kept?.(ms)).catch(() => null)) : null;
  if (cut && kept) {
    made = kept;
    failure = null;
  }
  if (!failure) {
    task.cancelClaimed = true;
    const styleNoted = await within(styles.WAIT_MS, noted);
    const content = await finish('completed', [
      { type: 'step.updated', id: STEP, label: spec.labels[1] },
      { type: 'step_done', id: STEP, ok: true },
      ...(made.artifact ? [{ type: 'file_artifact', artifact: made.artifact }] : []),
      { type: 'done', stoppedReason: 'finalized' },
    ], styleNoted ? { ...made, metadata: { ...made.metadata, styleNoted } } : made);
    // What was cut short, or came out in part, says nothing of what a whole one takes.
    if (spec.wait && made !== kept && !made.partial) waitTimes.measured([spec.kind, ...spec.wait.names], Date.now() - startedAt, spec.wait.units);
    if (content !== null) return spec.settle?.(made, content);
    if (made.artifact) return undefined;
    failure = interruption('E_MESSAGE_PERSISTENCE');
  }
  if (signal.aborted && !cut) {
    // Stop has already written the end of the task; its chat still says «working».
    task.status = 'cancelled';
    const content = await save('cancelled', taskStore.getTaskSnapshotForUser(taskId, userId)?.streamState || task.streamState, kept || {});
    return kept && content !== null ? spec.settle?.(kept, content) : undefined;
  }
  const { code, reply } = cut ? { code: cut } : failure.code === 'E_MESSAGE_PERSISTENCE' ? failure : spec.explain(failure);
  const cause = String(failure.message || failure).slice(0, 300);
  console.error(`[direct-task] ${spec.kind} failed (${code}):`, cause);
  // The card and the events show the text of the code; the cause stays in the log.
  return finish('error', [
    { type: 'step_done', id: STEP, ok: false },
    { type: 'error', code, message: cause },
  ], { reply, stats: { error: cause } });
}

/**
 * A restart lets what is almost ready finish, and closes the rest with a card
 * that says so instead of leaving it «working» for ever.
 */
async function closeDirectTasks({ graceMs = 3000 } = {}) {
  const ends = () => Promise.allSettled([...running.values()].map((task) => task.ended));
  await within(graceMs, ends());
  for (const task of running.values()) task.interrupt('E_SERVER_RESTART');
  await ends();
}

/** A chat still without a name takes it from its first request, and moves to the top of the list. */
async function nameChat({ userId, chatId, prompt, files = [] }) {
  const { chatTitleAfter } = require('../chat-title');
  const db = database();
  const chat = await db.chat.findFirst({ where: { id: chatId, userId, deletedAt: null }, select: { title: true } });
  if (!chat) return;
  await db.chat.update({ where: { id: chatId }, data: {
    updatedAt: new Date(),
    title: chatTitleAfter(chat.title, prompt, files),
  } });
}

/** What else a finished turn leaves behind, its messages being saved: the name and date of the chat, and the usage. */
async function recordGeneratedTurn({ userId, chatId, prompt, content, model, files = [] }) {
  const usageService = require('../usage-service');
  await nameChat({ userId, chatId, prompt, files });
  const tokens = usageService.calculateTextTokens(prompt, model) + usageService.calculateTextTokens(content, model);
  await usageService.recordUsage(userId, model, tokens, tokens * 0.001);
}

module.exports = { startDirectTask, closeDirectTasks, recordGeneratedTurn, nameChat };
