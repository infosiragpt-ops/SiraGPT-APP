'use strict';

/**
 * project-workspace-tools — project_read / project_write / project_exec.
 *
 * Chat-agent access to the web project linked to the current /agentes chat
 * (Etapa 2 binding: `brief.chatId`). The tools resolve the binding on every
 * call from `ctx.userId` + `ctx.chatId` and operate ONLY inside that
 * project's Codex workspace through the runner sidecar — the backend never
 * touches workspace files directly.
 *
 * Bounds (mirror the /api/codex project-files routes, no new env):
 * - paths are project-relative, traversal/absolute/NUL rejected locally
 *   (the runner re-validates with resolveProjectRelPath)
 * - secret basenames (.env*, private keys) are blocked for read AND write
 * - write: single file per call, content <= 500KB
 * - exec: argv array (no shell), <= 64 args, <= 4000 chars/arg,
 *   <= 32000 chars total, timeout 1s..120s (default 30s)
 *
 * Contract: never throw for expected tool failures — return
 * `{ ok: false, code, message }` so the loop can self-correct.
 * Codes: no_chat_context | codex_forbidden | no_project | bad_path | blocked_secret |
 * content_too_large | invalid_command | command_rejected | runner_unreachable | internal.
 */

const { RunnerError } = require('../codex/runner-client');

const {
  MAX_PATH_CHARS, EDITOR_MAX_BYTES: WRITE_MAX_CONTENT_BYTES, sanitizeRelPath,
  protectedEditorPath: isBlockedSecretPath, listEditorFiles,
} = require('../codex/editor-file-contract');
const READ_DEFAULT_LINES = 200;
const READ_MAX_LINES = 2000;
const READ_MAX_CHARS = 80000;
const EXEC_MAX_ARGS = 64;
const EXEC_MAX_ARG_CHARS = 4000;
const EXEC_MAX_TOTAL_CHARS = 32000;
const EXEC_DEFAULT_TIMEOUT_MS = 30000;
const EXEC_MIN_TIMEOUT_MS = 1000;
const EXEC_MAX_TIMEOUT_MS = 120000;
const OUTPUT_MAX_CHARS = 20000;
/** The engine waits up to 10 minutes for an installation or a test suite. */
const ENGINE_COMMAND_MS = 11 * 60_000;

function truncateText(value, maxChars = OUTPUT_MAX_CHARS) {
  const s = String(value || '');
  if (s.length <= maxChars) return { text: s, truncated: false };
  return { text: s.slice(0, maxChars), truncated: true };
}

function depsFromCtx(ctx) {
  const override = (ctx && ctx.projectTools) || {};
  let binding = override.binding || null;
  let runner = override.runner || null;
  if (!binding) {
    // eslint-disable-next-line global-require
    binding = require('../codex/project-chat-binding');
  }
  if (!runner) {
    try {
      // eslint-disable-next-line global-require
      const sandboxProvider = require('../codex/sandbox-provider');
      runner = sandboxProvider.createSandboxClient();
    } catch (_) {
      runner = null;
    }
  }
  return { binding: require('../codex/project-tool-scope').toolBinding(ctx, binding), runner };
}

/**
 * Resolve the Codex project bound to this chat. Ownership is enforced by
 * the binding lookup itself (userId-first filter).
 */
async function resolveBoundProject(ctx) {
  const userId = ctx && ctx.userId != null ? String(ctx.userId) : '';
  const chatId = ctx && ctx.chatId != null ? String(ctx.chatId) : '';
  if (!userId || !chatId) {
    return {
      error: {
        ok: false,
        code: 'no_chat_context',
        message: 'No hay chat vinculado en este turno; las herramientas de proyecto necesitan el chat de /agentes.',
      },
    };
  }
  const { binding } = depsFromCtx(ctx);
  const db = (ctx && ctx.prisma) || null;
  // Owning a project is not the permission to program in it, so the account
  // is checked before every use. Neither the project of the turn nor an
  // approval stands in for it: the permission can be taken away while the turn
  // works or while the person decides.
  const access = await require('../codex/chat-preview.service')
    .assertCodexAccess({ userId, db, env: ctx.env || process.env });
  if (!access.ok) return { error: access };
  let project = null;
  try {
    project = await binding.findProjectForChat({ userId, chatId, db });
  } catch (_) {
    project = null;
  }
  if (!project || !project.id) {
    if (ctx?.codingWorkspace?.projectId) return { error: {
      ok: false, code: 'project_changed', message: 'No se pudo confirmar el proyecto de este turno. Detente y pide que se revise el vínculo del chat.',
    } };
    return {
      error: {
        ok: false,
        code: 'no_project',
        message: 'Este chat aún no tiene proyecto web vinculado. Si el usuario nombró un repositorio de GitHub, llama project_clone_repo con su URL; si no, pídele el repo o que pulse "Nuevo proyecto" en el panel IDE de /agentes.',
      },
    };
  }
  return { project };
}

function runnerUnavailable() {
  return {
    ok: false,
    code: 'runner_unreachable',
    message: 'El ejecutor del proyecto no responde; reintenta en unos segundos.',
  };
}

async function projectRead(args, ctx) {
  const rel = sanitizeRelPath(args && args.path);
  if (!rel) {
    return { ok: false, code: 'bad_path', message: 'path debe ser relativo al proyecto (sin .., absolutos ni \\0).' };
  }
  if (isBlockedSecretPath(rel)) {
    return { ok: false, code: 'blocked_secret', message: 'Leer secretos (.env, claves) está bloqueado.' };
  }
  const bound = await resolveBoundProject(ctx);
  if (bound.error) return bound.error;
  const { runner } = depsFromCtx(ctx);
  if (!runner) return runnerUnavailable();
  const turn = ctx.projectFileTurn ??= require('../codex/project-file-turn').createProjectFileTurn();
  return turn.read({
    runner, userId: ctx.userId, chatId: ctx.chatId, projectId: bound.project.id, signal: ctx.signal,
    path: rel, offset: args.offset ?? 0, column: args.column ?? 0,
    limit: Math.min(READ_MAX_LINES, Math.max(1, args.limit ?? READ_DEFAULT_LINES)), maxChars: READ_MAX_CHARS,
  });
}

async function projectWrite(args, ctx, editing = false) {
  const rel = sanitizeRelPath(args && args.path);
  if (!rel) {
    return { ok: false, code: 'bad_path', message: 'path debe ser relativo al proyecto (sin .., absolutos ni \\0).' };
  }
  if (isBlockedSecretPath(rel)) {
    return { ok: false, code: 'blocked_secret', message: 'Escribir secretos (.env, claves) está bloqueado.' };
  }
  const content = typeof (args && args.content) === 'string' ? args.content : null;
  if (!editing && content == null) {
    return { ok: false, code: 'bad_path', message: 'content debe ser string.' };
  }
  if (editing && (Object.hasOwn(args, 'content') || !Array.isArray(args.edits))) {
    return { ok: false, code: 'invalid_edits', message: 'Usa edits para cambiar fragmentos del archivo.' };
  }
  if (!editing && Buffer.byteLength(content, 'utf8') > WRITE_MAX_CONTENT_BYTES) {
    return { ok: false, code: 'content_too_large', message: `content supera ${WRITE_MAX_CONTENT_BYTES} bytes.` };
  }
  const bound = await resolveBoundProject(ctx);
  if (bound.error) return bound.error;
  const { runner } = depsFromCtx(ctx);
  if (!runner) return runnerUnavailable();
  const turn = ctx.projectFileTurn ??= require('../codex/project-file-turn').createProjectFileTurn();
  const projectId = bound.project.id;
  const input = { runner, userId: ctx.userId, chatId: ctx.chatId, projectId,
    path: rel, signal: ctx.signal, approved: ctx.reviewedProjectEdit };
  if (editing) return turn.edit({ ...input, edits: args.edits },
    async () => (await resolveBoundProject(ctx)).project?.id === projectId);
  return turn.write({ ...input, content });
}

async function prepareProjectReview(args, ctx, signal, name = 'project_write') {
  if (!['project_write', 'project_edit'].includes(name)) {
    const bound = await resolveBoundProject(ctx);
    if (bound.error) return bound.error;
    const projectId = bound.project.id;
    return require('../codex/project-action-review').prepareProjectAction({
      action: name, args, projectId, chatId: ctx.chatId, signal,
      stillBound: async () => (await resolveBoundProject(ctx)).project?.id === projectId,
    });
  }
  const path = sanitizeRelPath(args?.path);
  if (!path || isBlockedSecretPath(path) || !ctx?.projectFileTurn || !ctx.userId || !ctx.chatId) {
    return { ok: false, code: 'review_unavailable', message: 'No se pudo preparar la revisión del archivo.' };
  }
  const bound = await resolveBoundProject(ctx);
  if (bound.error) return bound.error;
  const projectId = bound.project.id;
  const { runner } = depsFromCtx(ctx);
  const input = { runner, projectId, userId: ctx.userId, chatId: ctx.chatId, path, signal };
  const stillBound = async () => (await resolveBoundProject(ctx)).project?.id === projectId;
  if (name === 'project_edit') return ctx.projectFileTurn.prepareEditReview({ ...input, edits: args.edits }, stillBound);
  return ctx.projectFileTurn.prepareReview({ ...input, content: args.content }, stillBound);
}

function normalizeExecCmd(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  if (raw.length > EXEC_MAX_ARGS) return null;
  const cmd = [];
  let total = 0;
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const s = item;
    if (!s || s.length > EXEC_MAX_ARG_CHARS) return null;
    total += s.length;
    if (total > EXEC_MAX_TOTAL_CHARS) return null;
    cmd.push(s);
  }
  return cmd;
}

async function projectExec(args, ctx) {
  const cmd = normalizeExecCmd(args && args.cmd);
  if (!cmd) {
    return {
      ok: false,
      code: 'invalid_command',
      message: `cmd debe ser un array de 1-${EXEC_MAX_ARGS} strings (sin shell), <= ${EXEC_MAX_ARG_CHARS} chars/arg y <= ${EXEC_MAX_TOTAL_CHARS} en total.`,
    };
  }
  let timeoutMs = Math.floor(Number((args && args.timeoutMs) || EXEC_DEFAULT_TIMEOUT_MS));
  if (!Number.isFinite(timeoutMs)) timeoutMs = EXEC_DEFAULT_TIMEOUT_MS;
  timeoutMs = Math.min(EXEC_MAX_TIMEOUT_MS, Math.max(EXEC_MIN_TIMEOUT_MS, timeoutMs));
  const bound = await resolveBoundProject(ctx);
  if (bound.error) return bound.error;
  const { runner } = depsFromCtx(ctx);
  if (!runner) return runnerUnavailable();
  let out;
  try {
    out = await runner.exec(bound.project.id, cmd, { timeoutMs });
  } catch (err) {
    // This exact runner response is emitted before workspace resolution/spawn.
    // Unknown HTTP/network errors can have executed work; never infer otherwise.
    if (err instanceof RunnerError && err.status === 400 && err.body?.ok === false
      && err.body.error === 'invalid_command' && Object.keys(err.body).every(key => ['ok', 'error'].includes(key))) {
      return { ok: false, code: 'command_rejected', executionStarted: false,
        message: 'El comando fue rechazado antes de ejecutarse. Usa node o un script npm del proyecto para ejecutar el comprobador.' };
    }
    return { ok: false, code: 'runner_unreachable', message: String((err && err.message) || err) };
  }
  const stdout = truncateText(out && out.stdout);
  const stderr = truncateText(out && out.stderr);
  return {
    ok: Boolean(out && out.ok),
    exitCode: Number.isFinite(out && out.exitCode) ? out.exitCode : null,
    timedOut: Boolean(out && out.timedOut),
    stdout: stdout.text,
    stderr: stderr.text,
    truncated: stdout.truncated || stderr.truncated,
  };
}

const projectListTool = {
  name: 'project_list',
  description: 'List files in the persistent project linked to this chat. Start here before reading or changing code. Never lists another workspace.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async execute(_args, ctx = {}) {
    try {
      const bound = await resolveBoundProject(ctx);
      if (bound.error) return bound.error;
      const { runner } = depsFromCtx(ctx);
      if (!runner) return runnerUnavailable();
      const listing = await listEditorFiles(runner, bound.project.id, { timeoutMs: 15000 });
      if (!listing) return { ok: false, code: 'list_failed', message: 'No se pudieron listar los archivos del proyecto.' };
      const { files, truncated } = listing;
      return { ok: true, files: files.slice(0, 2000), truncated: truncated || files.length > 2000 };
    } catch (_) { return runnerUnavailable(); }
  },
};

const projectReadTool = {
  name: 'project_read',
  description: 'Read text from the linked project. Use before editing. If next is present, pass its zero-based offset and column to read the next page. For a full replacement read until complete is true. A shortened page never counts as reading the entire file.',
  cacheable: false,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Project-relative file path, e.g. "src/App.tsx".' },
      offset: { type: 'integer', minimum: 0, description: 'First line (0-based). Default 0.' },
      column: { type: 'integer', minimum: 0, description: 'Resume within a long line using next.column. Default 0.' },
      limit: { type: 'integer', minimum: 1, maximum: READ_MAX_LINES, description: 'Max lines. Default 200.' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  execute: async (args, ctx) => {
    try {
      return await projectRead(args || {}, ctx || {});
    } catch (err) {
      return { ok: false, code: 'internal', message: String((err && err.message) || err) };
    }
  },
};

const projectWriteTool = {
  name: 'project_write',
  description: 'Create a new UTF-8 file, or replace one file in the linked project after reading its complete current version in this turn. The executor checks that the version is still current. 500 KB limit. Never bypass a conflict with a command.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Project-relative file path, e.g. "src/App.tsx".' },
      content: { type: 'string', description: 'Full new file content.' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  execute: async (args, ctx) => {
    try {
      return await projectWrite(args || {}, ctx || {});
    } catch (err) {
      return { ok: false, code: 'internal', message: String((err && err.message) || err) };
    }
  },
};

const projectEditTool = {
  name: 'project_edit',
  description: 'Apply an atomic batch of literal replacements to a fully read project file. All targets refer to the same original. For duplicate text include more context or the exact zero-based offset and column. No regular expressions. Preserve whitespace, line endings and indent. Never retry a conflict with a command.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Project-relative path from project_read.' },
      edits: {
        type: 'array', minItems: 1, maxItems: require('../codex/project-edits').MAX_EDITS,
        items: { type: 'object', additionalProperties: false,
          properties: {
            oldText: { type: 'string', minLength: 1, description: 'Exact nonempty original text, including whitespace.' },
            newText: { type: 'string', description: 'Literal replacement. Use an empty string for a deletion.' },
            offset: { type: 'integer', minimum: 0, description: 'Zero-based line where oldText starts.' },
            column: { type: 'integer', minimum: 0, description: 'Zero-based UTF-16 column on offset. Requires offset.' },
          },
          required: ['oldText', 'newText'],
        },
      },
    },
    required: ['path', 'edits'],
    additionalProperties: false,
  },
  execute: async (args, ctx) => {
    try {
      return await projectWrite(args || {}, ctx || {}, true);
    } catch {
      return { ok: false, code: 'internal', message: 'No se pudo comprobar la edición del proyecto.' };
    }
  },
};

const projectExecTool = {
  name: 'project_exec',
  description: 'Run a one-shot command inside this chat\'s linked web project workspace. Pass argv as an array (no shell, no pipes). Use to install dependencies, type-check, test or build. Default timeout 30s, max 120s. Output capped per stream. Fails with no_project when the chat has no linked project yet.',
  parameters: {
    type: 'object',
    properties: {
      cmd: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: EXEC_MAX_ARGS, description: 'Argv, e.g. ["bun","x","tsc","--noEmit"].' },
      timeoutMs: { type: 'integer', minimum: EXEC_MIN_TIMEOUT_MS, maximum: EXEC_MAX_TIMEOUT_MS, description: 'Command budget in ms. Default 30000.' },
    },
    required: ['cmd'],
    additionalProperties: false,
  },
  execute: async (args, ctx) => {
    try {
      return await projectExec(args || {}, ctx || {});
    } catch (err) {
      return { ok: false, code: 'internal', message: String((err && err.message) || err) };
    }
  },
};

/**
 * A turn of the coding engine uses these same tools: they ask for the same
 * permissions and leave the same record, and the engine does the work inside.
 */
const forEngine = (tool) => ({
  ...tool,
  execute: (args, ctx) => (ctx?.codingEngine ? ctx.codingEngine.perform(tool.name, args || {}, ctx) : tool.execute(args, ctx)),
});

module.exports = {
  prepareProjectReview,
  projectListTool: forEngine(projectListTool),
  projectReadTool: forEngine(projectReadTool),
  projectWriteTool: forEngine(projectWriteTool),
  projectEditTool: forEngine(projectEditTool),
  projectExecTool: forEngine({ ...projectExecTool, timeoutMs: ENGINE_COMMAND_MS }),
  MAX_PATH_CHARS,
  READ_DEFAULT_LINES,
  READ_MAX_LINES,
  READ_MAX_CHARS,
  WRITE_MAX_CONTENT_BYTES,
  EXEC_MAX_ARGS,
  EXEC_MAX_ARG_CHARS,
  EXEC_MAX_TOTAL_CHARS,
  EXEC_DEFAULT_TIMEOUT_MS,
  EXEC_MIN_TIMEOUT_MS,
  EXEC_MAX_TIMEOUT_MS,
  OUTPUT_MAX_CHARS,
  _internal: {
    sanitizeRelPath,
    isBlockedSecretPath,
    truncateText,
    normalizeExecCmd,
    resolveBoundProject,
    depsFromCtx,
    projectRead,
    projectWrite,
    projectExec,
  },
};
