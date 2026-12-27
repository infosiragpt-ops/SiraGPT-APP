'use strict';

/**
 * chat-preview.service — clone a GitHub repo into the Codex project bound to
 * an /agentes chat and run it in the runner sidecar with a tokenized preview
 * URL. Same contract as POST /api/codex/projects/clone and
 * POST /api/codex/projects/:id/preview/start, exposed as plain functions so
 * the chat agent tools (project_clone_repo / project_preview_*) can drive the
 * flow the user asked for in prose ("dame la web en local").
 *
 * Every function is fail-open for expected problems: it returns
 * `{ ok:false, code, message }` instead of throwing, so the agent loop can
 * self-correct. Codes: codex_forbidden | invalid_repository_url |
 * repository_not_found | chat_already_bound | project_not_found |
 * dev_pool_exhausted | runner_unreachable | preview_not_ready.
 */

const { canUseCodexAgent } = require('./access-control');
const projectChatBinding = require('./project-chat-binding');
const opencodeHarness = require('./opencode-harness');
const { previewTokenFor, verifyPreviewToken } = require('../code/preview-proxy');
const { throwIfAborted, isAbortError } = require('../../utils/abort-signal');

const PUBLIC_URL_KEYS = ['PUBLIC_FRONTEND_URL', 'NEXT_PUBLIC_URL', 'FRONTEND_URL'];

function fail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

function publicOrigin(env = process.env) {
  for (const key of PUBLIC_URL_KEYS) {
    const raw = String((env && env[key]) || '').trim();
    if (!raw) continue;
    try {
      const u = new URL(raw.split(',')[0].trim());
      return u.origin;
    } catch { /* next key */ }
  }
  return '';
}

function previewBasePath(projectId, token) {
  return `/api/codex/projects/${encodeURIComponent(projectId)}/preview/${encodeURIComponent(token)}/app/`;
}

function absolutePreviewUrl(basePath, env = process.env, framework = null) {
  const origin = publicOrigin(env);
  // Next serves a basePath app at the base without a trailing slash; with
  // skipTrailingSlashRedirect the slashed URL is an empty 200 (SiraGPT-APP).
  const path = framework === 'next' ? String(basePath || '').replace(/\/+$/, '') : basePath;
  return origin ? `${origin}${path}` : path;
}

function defaultDeps() {
  // Lazy: keep the module cheap to require from the chat loop.
  // eslint-disable-next-line global-require
  const db = require('../../config/database');
  // eslint-disable-next-line global-require
  const projectService = require('./project-service');
  // eslint-disable-next-line global-require
  const { createSandboxClient } = require('./sandbox-provider');
  let githubApi = null;
  try {
    // eslint-disable-next-line global-require
    githubApi = require('../github/github-api.service');
  } catch { githubApi = null; }
  return { db, projectService, runner: createSandboxClient(), githubApi };
}

function resolveDeps(deps = {}) {
  const base = deps?.db && deps?.runner && deps?.projectService ? {} : defaultDeps();
  return {
    db: deps.db || base.db,
    projectService: deps.projectService || base.projectService,
    runner: deps.runner || base.runner,
    githubApi: deps.githubApi !== undefined ? deps.githubApi : base.githubApi,
    env: deps.env || process.env,
    binding: deps.binding || projectChatBinding,
    harness: deps.harness || opencodeHarness,
    now: deps.now || Date.now,
  };
}

/**
 * The gate the codex routes apply (`requireCodexAgentAccess`), evaluated for
 * a userId instead of req.user. Missing user → forbidden.
 */
async function assertCodexAccess({ userId, db, env }) {
  if (!userId) return fail('codex_forbidden', 'Sesión sin usuario.');
  let user = null;
  try {
    user = await db.user.findUnique({
      where: { id: String(userId) },
      select: { id: true, isAdmin: true, isSuperAdmin: true, deletedAt: true },
    });
  } catch {
    // Without an answer nothing runs. The reason of the database stays out of the chat.
    return fail('runner_unreachable', 'No se pudo comprobar el acceso de la cuenta. Vuelve a intentarlo en unos segundos.');
  }
  if (!canUseCodexAgent(user, env)) {
    return fail('codex_forbidden', 'La programación no está habilitada para esta cuenta: aquí no puedo abrir ni ejecutar un repositorio. Pide el acceso a un administrador.');
  }
  return { ok: true, user };
}

/** The project of this chat, for an account that may program: checked before every use. */
async function projectOfChat({ userId, chatId }, d) {
  const access = await assertCodexAccess({ userId, db: d.db, env: d.env });
  if (!access.ok) return { error: access };
  const project = await d.binding.findProjectForChat({ userId, chatId, db: d.db, projects: d.projectService }).catch(() => null);
  return project?.id ? { project }
    : { error: fail('no_project', 'Este chat aún no tiene proyecto vinculado. Clona primero el repositorio con project_clone_repo.') };
}

async function storedGithubToken(githubApi, userId) {
  if (!githubApi || typeof githubApi.resolveUserToken !== 'function') return null;
  try {
    const { accessToken } = await githubApi.resolveUserToken(userId);
    const token = String(accessToken || '').trim();
    return token ? { accessToken: token } : null;
  } catch {
    return null;
  }
}

/**
 * Clone `repoUrl` into a Codex project bound to `chatId` (one project per
 * chat). If the chat already has a project, nothing is cloned and the bound
 * project is returned with `reused: true`.
 */
async function cloneRepoForChat(args = {}, deps = {}) {
  const { userId, chatId, signal } = args;
  throwIfAborted(signal);
  const d = resolveDeps(deps);
  const access = await assertCodexAccess({ userId, db: d.db, env: d.env });
  throwIfAborted(signal);
  if (!access.ok) return access;
  if (!d.binding.cleanChatId(chatId)) return fail('no_chat_context', 'No hay chat de /agentes en este turno.');
  try {
    const result = await projectChatBinding.withChatProjectLock({ userId, chatId, db: d.db, signal }, (lockedDb) => (
      cloneRepoForChatLocked(args, { ...d, db: lockedDb })
    ));
    throwIfAborted(signal);
    return result;
  } catch (err) {
    throwIfAborted(signal);
    if (isAbortError(err)) throw err;
    const code = err?.code === 'coding_chat_not_found' ? 'coding_chat_not_found' : 'coding_unavailable';
    return fail(code, code === 'coding_chat_not_found' ? 'No se encontró el chat.' : 'No se pudo preparar el proyecto. Reintenta en unos segundos.');
  }
}

async function cloneRepoForChatLocked({ userId, chatId, repoUrl, branch = '', name = '', signal }, d) {
  throwIfAborted(signal);
  const cleanChat = d.binding.cleanChatId(chatId);
  if (!cleanChat) return fail('no_chat_context', 'No hay chat de /agentes en este turno.');
  const access = await assertCodexAccess({ userId, db: d.db, env: d.env });
  throwIfAborted(signal);
  if (!access.ok) return access;

  let repository;
  try {
    repository = d.harness.parsePublicGithubRepo(repoUrl);
  } catch (err) {
    return fail(String(err?.code || 'invalid_repository_url'), String(err?.message || 'URL de repositorio inválida.'));
  }

  let bound = null;
  try {
    bound = await d.binding.findProjectForChat({ userId, chatId: cleanChat, db: d.db, projects: d.projectService });
  } catch (err) {
    return fail('runner_unreachable', String(err?.message || err));
  }
  throwIfAborted(signal);
  if (bound && bound.id) {
    if (bound.status !== 'ready') return fail('coding_project_not_ready', 'El proyecto de este chat no está listo. Abre un chat nuevo y repite la solicitud después de resolver el error de preparación.');
    let source = null;
    try { source = d.harness.parsePublicGithubRepo(bound.sourceControl?.repository || bound.sourceControl?.webUrl); } catch { /* not a repository workspace */ }
    if (!source || source.slug !== repository.slug) {
      return fail('chat_already_bound', 'Este chat ya tiene otro proyecto. Abre un chat nuevo para trabajar con ese repositorio.');
    }
    return {
      ok: true,
      reused: true,
      project: { id: bound.id, name: bound.name || null, status: bound.status },
      repository: { fullName: `${source.owner}/${source.repo}`, webUrl: source.webUrl },
      message: 'Este chat ya tiene este repositorio vinculado; no se clona de nuevo.',
    };
  }

  const stored = await storedGithubToken(d.githubApi, userId);
  throwIfAborted(signal);
  let meta = null;
  if (stored && d.githubApi && typeof d.githubApi.getRepository === 'function') {
    try {
      meta = await d.githubApi.getRepository(userId, repository.owner, repository.repo);
    } catch (err) {
      throwIfAborted(signal);
      if (isAbortError(err)) throw err;
      if (Number(err?.status) === 404) {
        return fail('repository_not_found', 'El repositorio no existe o tu cuenta de GitHub no tiene acceso a él.');
      }
      meta = null;
    }
  }
  throwIfAborted(signal);
  const sourceBranch = String(branch || '').trim() || (meta && meta.defaultBranch) || 'main';
  const isPrivate = Boolean(meta && meta.private);
  const label = String(name || '').trim().slice(0, 80) || repository.repo;

  let row;
  try {
    row = await d.db.codexProject.create({
      data: {
        userId: String(userId),
        organizationId: null,
        name: label,
        brief: {
          kind: isPrivate ? 'repo-private' : 'repo-public',
          repository: {
            url: repository.cloneUrl,
            webUrl: repository.webUrl,
            fullName: `${repository.owner}/${repository.repo}`,
            private: isPrivate,
            defaultBranch: (meta && meta.defaultBranch) || null,
          },
          sourceBranch,
          authenticated: Boolean(stored),
          chatId: cleanChat,
          source: 'agentes-chat-tool',
        },
        status: 'provisioning',
      },
    });
  } catch (err) {
    return fail('runner_unreachable', `No se pudo crear el proyecto: ${String(err?.message || err)}`);
  }

  try {
    throwIfAborted(signal);
    const cloned = await d.harness.clonePublicRepo({
      runner: d.runner,
      projectId: row.id,
      repoUrl: repository.cloneUrl,
      branch: sourceBranch,
      accessToken: stored ? stored.accessToken : null,
      signal,
    });
    throwIfAborted(signal);
    await d.db.codexProject.update({
      where: { id: row.id },
      data: { status: 'ready', workspacePath: cloned.workspacePath, previewUrl: null, error: null },
    });
    return {
      ok: true,
      reused: false,
      project: { id: row.id, name: label, status: 'ready' },
      repository: { fullName: `${repository.owner}/${repository.repo}`, webUrl: repository.webUrl, private: isPrivate },
      branch: cloned.sourceBranch || sourceBranch,
      commitSha: cloned.commitSha || null,
      authenticated: Boolean(stored),
    };
  } catch (err) {
    const cancelled = signal?.aborted || isAbortError(err);
    const message = cancelled ? 'La preparación del repositorio fue cancelada.' : String(err?.message || err);
    try {
      await d.db.codexProject.update({ where: { id: row.id }, data: { status: 'error', error: message.slice(0, 2000) } });
    } catch { /* best effort */ }
    if (cancelled) return fail('coding_cancelled', message);
    const needsAuth = /could not read Username|Authentication failed|permission denied|403|401|repository not found/i.test(message)
      || (String(err?.code || '') === 'repository_bootstrap_failed' && !stored);
    if (needsAuth) {
      return fail('github_auth_required', `GitHub no dejó leer ${repository.owner}/${repository.repo}. Revisa el acceso en Apps → GitHub y repite la solicitud en un chat nuevo.`, { projectId: row.id, authenticated: Boolean(stored) });
    }
    return fail('clone_failed', `No se pudo clonar ${repository.owner}/${repository.repo}@${sourceBranch}: ${message}. Resuelve el error y repite la solicitud en un chat nuevo.`, { projectId: row.id });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPreviewReady(runner, projectId, env = process.env, sleeper = sleep, waitMs = null) {
  const timeoutMs = Math.max(1000, Number(waitMs) || Number(env.CODEX_PREVIEW_START_TIMEOUT_MS) || 90_000);
  const intervalMs = Math.max(250, Number(env.CODEX_PREVIEW_START_POLL_MS) || 1000);
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await runner.devStatus(projectId);
    const sameProject = !last?.project || last.project === projectId;
    if (last?.ready && sameProject) return { ready: true, status: last };
    if (last?.error && last.running === false) return { ready: false, status: last, error: String(last.error) };
    await sleeper(intervalMs);
  }
  const tail = Array.isArray(last?.tail) ? last.tail.slice(-3).join(' | ') : '';
  // Still installing/building/starting when the wait budget ran out: that is
  // not a failure — the caller reports `preview_pending` and polls later.
  const pending = Boolean(last && last.running !== false && !last.error && /^(installing|building|starting)$/.test(String(last.state || '')));
  return { ready: false, pending, status: last, error: last?.error || tail || 'El preview no quedó listo a tiempo.' };
}

const DEV_ENV_KEY_RE = /^(NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_)[A-Z0-9_]{1,60}$/;
function sanitizeDevEnv(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [key, value] of Object.entries(input)) {
    if (Object.keys(out).length >= 20) break;
    if (!DEV_ENV_KEY_RE.test(key) || value == null) continue;
    const str = String(value);
    if (str.length > 2000 || /[\r\n\0]/.test(str)) continue;
    out[key] = str;
  }
  return out;
}

function clampWaitMs(value, env = process.env) {
  const n = Number(value);
  const fallback = Number(env.CODEX_PREVIEW_START_TIMEOUT_MS) || 90_000;
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(5_000, Math.min(150_000, Math.floor(n)));
}

function compactStatus(status) {
  if (!status || typeof status !== 'object') return null;
  return {
    state: status.state || null,
    running: Boolean(status.running),
    ready: Boolean(status.ready),
    port: Number.isInteger(status.port) ? status.port : null,
    framework: status.framework || null,
    error: status.error || null,
    tail: Array.isArray(status.tail) ? status.tail.slice(-8) : [],
  };
}

/**
 * Start (or reuse) the dev server of the chat's bound project and return the
 * tokenized preview URL. Waits for readiness up to CODEX_PREVIEW_START_TIMEOUT_MS.
 */
async function startPreviewForChat({ userId, chatId, preferredPort, env: devEnv, waitMs } = {}, deps = {}) {
  const d = resolveDeps(deps);
  const { project, error } = await projectOfChat({ userId, chatId }, d);
  if (error) return error;
  const runner = d.runner;
  try {
    const live = await runner.devStatus(project.id).catch(() => null);
    const liveBase = String(live?.basePath || '');
    const liveToken = /\/preview\/([^/]+)\/app\/$/.exec(liveBase)?.[1];
    const livePayload = liveToken ? verifyPreviewToken(decodeURIComponent(liveToken), d.env) : null;
    const fresh = Number(livePayload?.exp || 0) - d.now() > 10 * 60 * 1000;
    const wantedPort = Number(preferredPort);
    const hasWantedPort = Number.isInteger(wantedPort) && wantedPort > 0 && wantedPort <= 65535;
    const extraEnv = sanitizeDevEnv(devEnv);
    const budgetMs = clampWaitMs(waitMs, d.env);
    const portMatches = !hasWantedPort || live?.port === wantedPort;
    if (live?.running && livePayload && livePayload.projectId === project.id && fresh && portMatches && Object.keys(extraEnv).length === 0) {
      const wait = live.ready ? { ready: true, status: live } : await waitForPreviewReady(runner, project.id, d.env, deps.sleep, budgetMs);
      if (wait.ready) {
        return {
          ok: true,
          reused: true,
          project: { id: project.id, name: project.name || null },
          previewUrl: absolutePreviewUrl(liveBase, d.env, wait.status && wait.status.framework),
          basePath: liveBase,
          port: Number.isInteger(live.port) ? live.port : null,
          status: compactStatus(wait.status),
        };
      }
    }
    const token = previewTokenFor({ projectId: project.id, userId: String(userId) }, d.env);
    const basePath = previewBasePath(project.id, token);
    const startOpts = { basePath };
    if (hasWantedPort) startOpts.preferredPort = wantedPort;
    if (Object.keys(extraEnv).length) startOpts.env = extraEnv;
    const out = await runner.startDev(project.id, startOpts);
    const wait = await waitForPreviewReady(runner, project.id, d.env, deps.sleep, budgetMs);
    if (!wait.ready && wait.pending) {
      return fail('preview_pending', `El proyecto sigue en fase «${wait.status?.state || 'installing'}» (instalar dependencias de un repo grande puede tardar varios minutos). No es un error: consulta project_preview_status más tarde o dile al usuario que vuelva en unos minutos.`, {
        pending: true,
        project: { id: project.id, name: project.name || null },
        previewUrl: absolutePreviewUrl(basePath, d.env, wait.status && wait.status.framework),
        basePath,
        port: Number.isInteger(out?.port) ? out.port : null,
        status: compactStatus(wait.status),
      });
    }
    if (!wait.ready) {
      return fail('preview_not_ready', `El servidor de desarrollo no quedó listo: ${wait.error}`, {
        project: { id: project.id, name: project.name || null },
        status: compactStatus(wait.status),
      });
    }
    return {
      ok: true,
      reused: Boolean(out?.reused),
      project: { id: project.id, name: project.name || null },
      previewUrl: absolutePreviewUrl(basePath, d.env, wait.status && wait.status.framework),
      basePath,
      port: Number.isInteger(out?.port) ? out.port : null,
      status: compactStatus(wait.status),
    };
  } catch (err) {
    if (err && (err.status === 429 || err.body?.error === 'dev_pool_exhausted' || err.code === 'dev_pool_exhausted')) {
      return fail('dev_pool_exhausted', 'Todos los slots de preview están ocupados. Reintenta en unos segundos.');
    }
    return fail('runner_unreachable', String(err?.message || err));
  }
}

async function previewStatusForChat({ userId, chatId, waitMs } = {}, deps = {}) {
  const d = resolveDeps(deps);
  const { project, error } = await projectOfChat({ userId, chatId }, d);
  if (error) return error;
  try {
    let status = await d.runner.devStatus(project.id);
    const n = Number(waitMs);
    if (Number.isFinite(n) && n > 0 && status && !status.ready && status.running !== false && !status.error) {
      const wait = await waitForPreviewReady(d.runner, project.id, d.env, deps.sleep, Math.max(5_000, Math.min(150_000, n)));
      status = wait.status || status;
    }
    const basePath = String(status?.basePath || '');
    return {
      ok: true,
      project: { id: project.id, name: project.name || null },
      previewUrl: basePath ? absolutePreviewUrl(basePath, d.env, status && status.framework) : null,
      status: compactStatus(status),
    };
  } catch (err) {
    return fail('runner_unreachable', String(err?.message || err));
  }
}

async function stopPreviewForChat({ userId, chatId } = {}, deps = {}) {
  const d = resolveDeps(deps);
  const { project, error } = await projectOfChat({ userId, chatId }, d);
  if (error) return error;
  try {
    await d.runner.stopDev(project.id);
    return { ok: true, project: { id: project.id, name: project.name || null }, stopped: true };
  } catch (err) {
    return fail('runner_unreachable', String(err?.message || err));
  }
}

module.exports = {
  cloneRepoForChat,
  startPreviewForChat,
  previewStatusForChat,
  stopPreviewForChat,
  assertCodexAccess,
  projectOfChat,
  storedGithubToken,
  resolveDeps,
  _internal: { publicOrigin, absolutePreviewUrl, previewBasePath, waitForPreviewReady, compactStatus, resolveDeps, sanitizeDevEnv, clampWaitMs },
};
