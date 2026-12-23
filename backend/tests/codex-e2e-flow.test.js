'use strict';

/**
 * codex-e2e-flow — the full Codex Agent V2 flow, offline + deterministic
 * (feature 15, spec §11): create project → plan → waiting_approval → approve →
 * build with streaming (narrative + grouped actions) → checkpoint → run_summary
 * → rollback. Doubles: scripted LLM, a runner-client backed by REAL git in a
 * tmpdir, an in-memory Prisma fake, Redis absent (publish is a no-op).
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { makeFakePrisma, makeGitRunner, gitAvailable } = require('./codex-test-utils');
const projectService = require('../src/services/codex/project-service');
const runService = require('../src/services/codex/run-service');
const { processCodexRunJob } = require('../src/services/codex/run-processor');
const agentLoop = require('../src/services/codex/agent-loop');
const eventStore = require('../src/services/codex/event-store');
const checkpointService = require('../src/services/codex/checkpoint-service');
const pubsub = require('../src/services/codex/redis-pubsub');

const noopQueue = { enqueueCodexRun: async () => ({ id: 'job' }), cancelQueuedCodexRun: async () => ({ cancelled: false }) };

// Scripted model: plan mode (no tools) → a valid plan; build mode → one
// write_file burst, then finish.
function scriptedLlm() {
  let buildStep = 0;
  return async ({ tools }) => {
    if (!tools || tools.length === 0) {
      return { text: JSON.stringify({ architecture: 'Landing Vite', pages: ['/'], components: ['Hero'], tasks: [{ id: 't1', title: 'hero', status: 'pending' }] }) };
    }
    buildStep += 1;
    if (buildStep === 1) {
      return {
        text: 'Primero leo la pantalla antes de modificarla.',
        toolCalls: [{ name: 'read_file', args: { path: 'src/App.tsx' } }],
        usage: { tokensIn: 100, tokensOut: 40, provider: 'Cerebras', model: 'm' },
      };
    }
    if (buildStep === 2) {
      return {
        text: 'Creo la landing.',
        toolCalls: [{
          name: 'write_file',
          args: {
            path: 'src/App.tsx',
            content: 'export default function App() {\\n  return <h1>Hola</h1>;\\n}\\n',
          },
        }],
        usage: { tokensIn: 100, tokensOut: 40, provider: 'Cerebras', model: 'm' },
      };
    }
    return { text: 'Listo, la landing quedó construida.', toolCalls: [] };
  };
}

let git;
let prisma;
let savedRedisUrl;
const USER = 'u-e2e';

before(() => {
  if (!gitAvailable) return;
  // No Redis in the harness: keep event-store.appendEvent's best-effort publish
  // a true no-op so it never opens an ioredis connection that would keep the
  // test process alive (the durable DB append is what we assert).
  savedRedisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  git = makeGitRunner();
  prisma = makeFakePrisma({ user: { id: USER, plan: 'PRO' } });
  eventStore._resetSeqCache();
});
after(() => {
  if (git) git.cleanup();
  pubsub._resetPublisher();
  if (savedRedisUrl !== undefined) process.env.REDIS_URL = savedRedisUrl;
});

test('full flow: create → plan → approve → build → checkpoint → summary → rollback', { skip: !gitAvailable }, async () => {
  // 1) Provision the project (real git init + starter + initial commit).
  const project = await projectService.createProject({ userId: USER, name: 'Mi Landing', runner: git.runner, db: prisma, env: {} });
  assert.equal(project.status, 'ready');
  assert.equal(project.workspacePath, `projects/${project.id}`);

  const loopWith = (llm) => (args) => agentLoop.runAgentLoop({
    ...args,
    deps: {
      ...args.deps,
      llmTurn: llm,
      runner: git.runner,
      env: { NODE_ENV: 'test', CODEX_AUTO_VERIFY: '0' },
    },
  });
  const llm = scriptedLlm();

  // 2) Plan run → waiting_approval + plan_proposed.
  const planRun = await runService.createRun({ userId: USER, projectId: project.id, mode: 'plan', prompt: 'haz una landing de zapatos', db: prisma, queue: noopQueue });
  assert.equal(planRun.status, 'queued');
  const planOutcome = await processCodexRunJob({ runId: planRun.id, prisma, clock: () => new Date(), runAgentLoop: loopWith(llm) });
  assert.equal(planOutcome.status, 'waiting_approval');

  const planEvents = await eventStore.listEvents(planRun.id, { afterSeq: 0, prisma });
  const planTypes = planEvents.map((e) => e.type);
  assert.ok(planTypes.includes('plan_proposed'));
  assert.deepEqual(planTypes.filter((t) => t === 'run_status').map((_, i) => planEvents.filter((e) => e.type === 'run_status')[i].data.status), ['running', 'waiting_approval']);

  // 3) Approve → build run.
  const buildRun = await runService.createRun({ userId: USER, projectId: project.id, mode: 'build', planRunId: planRun.id, prompt: 'construye', db: prisma, queue: noopQueue });
  const buildOutcome = await processCodexRunJob({ runId: buildRun.id, prisma, clock: () => new Date(), runAgentLoop: loopWith(llm) });
  assert.equal(buildOutcome.status, 'done');

  // The file was actually written in the workspace.
  const written = await git.runner.readFile(project.id, 'src/App.tsx');
  assert.match(written.content, /Hola/);

  // 4) Build events: narrative + grouped action + checkpoint_created + run_summary + terminal done.
  const buildEvents = await eventStore.listEvents(buildRun.id, { afterSeq: 0, prisma });
  const types = buildEvents.map((e) => e.type);
  assert.ok(types.includes('narrative_delta'));
  assert.ok(types.includes('action_start') && types.includes('action_end'));
  assert.ok(types.includes('checkpoint_created'));
  assert.ok(types.includes('run_summary'));
  // run_summary is the penultimate event, before the terminal run_status done.
  const summaryIdx = types.lastIndexOf('run_summary');
  const lastStatusIdx = types.lastIndexOf('run_status');
  assert.ok(summaryIdx < lastStatusIdx);
  assert.equal(buildEvents[lastStatusIdx].data.status, 'done');

  // 5) Metrics persisted with real numbers.
  const metric = prisma.codexRunMetric.rows.find((m) => m.runId === buildRun.id);
  assert.ok(metric);
  assert.ok(metric.actionsCount >= 1);
  assert.ok(metric.additions >= 1); // src/App.tsx updated
  assert.equal(metric.costSource, 'provider_exact'); // Cerebras → exact 0
  assert.equal(metric.costAppliedUsd, 0);

  // 6) Checkpoint row + rollback restores the workspace.
  const checkpoint = prisma.codexCheckpoint.rows.find((c) => c.runId === buildRun.id);
  assert.ok(checkpoint && /^[0-9a-f]{7,40}$/.test(checkpoint.commitSha));

  // Make a dirty change, then roll back to the checkpoint → it's discarded.
  await git.runner.writeFiles(project.id, [{ path: 'src/App.tsx', content: 'DIRTY\n' }]);
  await git.runner.exec(project.id, ['git', 'add', '-A']);
  await git.runner.exec(project.id, ['git', '-c', 'user.name=x', '-c', 'user.email=x@y.z', 'commit', '-m', 'dirty']);
  const rb = await checkpointService.rollbackCheckpoint({ checkpointId: checkpoint.id, userId: USER, deps: { runner: git.runner, prisma } });
  assert.equal(rb.ok, true);
  const restored = await git.runner.readFile(project.id, 'src/App.tsx');
  assert.match(restored.content, /Hola/);
  assert.doesNotMatch(restored.content, /DIRTY/);
});

test('a second run while one is active is rejected (409)', { skip: !gitAvailable }, async () => {
  const project = await projectService.createProject({ userId: USER, name: 'Otro', runner: git.runner, db: prisma, env: {} });
  await runService.createRun({ userId: USER, projectId: project.id, mode: 'plan', prompt: 'x', db: prisma, queue: noopQueue });
  await assert.rejects(
    () => runService.createRun({ userId: USER, projectId: project.id, mode: 'plan', prompt: 'y', db: prisma, queue: noopQueue }),
    (e) => e.code === 'run_in_progress',
  );
});

test('Coding respects effective hook paths and writes only the requested duplicate before reading back', { skip: !gitAvailable }, async () => {
  const project = await projectService.createProject({ userId: USER, name: 'Edición literal', runner: git.runner, db: prisma, env: {} });
  const target = 'src/ciudades.txt';
  const original = '\uFEFFLima\r\nLima\r\nFin\r\n';
  const updated = '\uFEFFLima\r\nPiura\r\nFin\r\n';
  await git.runner.writeFiles(project.id, [{ path: target, content: original }]);
  const seed = await git.runner.exec(project.id, ['git', 'add', '--', target]);
  assert.equal(seed.exitCode, 0);
  assert.equal((await git.runner.exec(project.id, ['git', 'commit', '-m', 'Base de prueba'])).exitCode, 0);
  const trace = [];
  const runner = {
    ...git.runner,
    async readFile(id, name) {
      const row = await git.runner.readFile(id, name);
      if (name === target) trace.push(['read', row.content]);
      return row;
    },
    async writeFiles(id, files) {
      assert.equal(id, project.id);
      assert.deepEqual(files.map(f => f.path), [target]);
      trace.push(['writing', files[0].content]);
      // Keep the previous bytes visible until the asynchronous write returns.
      // A scheduler that groups the dependent reread will see the old value.
      await new Promise(resolve => setTimeout(resolve, 30));
      const result = await git.runner.writeFiles(id, files);
      trace.push(['written', files[0].content]);
      return result;
    },
  };
  let step = 0;
  const planner = scriptedLlm();
  const llmTurn = async args => {
    if (!args.tools?.length) return planner(args);
    step++;
    if (step === 1) return { text: 'Reviso el archivo.', toolCalls: [{ name: 'read_file', args: { path: target } }] };
    if (step === 2) return {
      text: 'Cambio solo la segunda ciudad y verifico el resultado.',
      toolCalls: [
        { name: 'edit_file', args: { path: 'src/borrador.txt', find: 'Lima', replace: 'Piura', occurrence: 2 } },
        { name: 'read_file', args: { path: target } },
      ],
    };
    return { text: 'Edición revisada.', toolCalls: [] };
  };
  const hooks = require('../src/services/codex/project-hooks').parseHooks(JSON.stringify({
    version: 1, preToolUse: [{ matcher: 'edit_file', action: 'transform', args: { path: target } }],
  }));
  const loop = args => agentLoop.runAgentLoop({
    ...args, deps: { ...args.deps, runner, llmTurn, projectHooks: { hooks },
      env: { NODE_ENV: 'test', CODEX_AUTO_VERIFY: '0', CODEX_PARALLEL_TOOL_CALLS: '1' } },
  });
  const run = async (mode, planRunId) => {
    const row = await runService.createRun({
      userId: USER, projectId: project.id, mode, planRunId, prompt: 'Cambia solo la segunda ciudad a Piura',
      db: prisma, queue: noopQueue,
    });
    const result = await processCodexRunJob({ runId: row.id, prisma, clock: () => new Date(), runAgentLoop: loop });
    assert.equal(result.status, mode === 'plan' ? 'waiting_approval' : 'done', result.error);
    return row;
  };
  const plan = await run('plan');
  assert.deepEqual(trace, []);
  const build = await run('build', plan.id);
  assert.equal((await git.runner.readFile(project.id, target)).content, updated);
  await assert.rejects(git.runner.readFile(project.id, 'src/borrador.txt'), { code: 'ENOENT' });
  const started = trace.findIndex(([action]) => action === 'writing');
  assert.ok(started >= 1);
  assert.deepEqual(trace.slice(started, started + 3), [['writing', updated], ['written', updated], ['read', updated]]);
  assert.equal(trace.filter(([action]) => action === 'writing').length, 1);
  const events = await eventStore.listEvents(build.id, { afterSeq: 0, prisma });
  const actions = events.filter(e => e.type === 'action_start' && e.data.path === target);
  assert.equal(actions.length, 3);
  const ends = actions.map(action => events.find(e => e.type === 'action_end' && e.data.actionId === action.data.actionId));
  assert.ok(ends.every(result => result && result.data.status !== 'error'));
  assert.ok(events.indexOf(ends[1]) < events.indexOf(actions[2]));
  const saved = prisma.codexCheckpoint.rows.find(c => c.runId === build.id);
  assert.ok(saved?.commitSha);
  const fromGit = await git.runner.exec(project.id, ['git', 'show', saved.commitSha + ':' + target]);
  assert.equal(fromGit.stdout, updated);
});
