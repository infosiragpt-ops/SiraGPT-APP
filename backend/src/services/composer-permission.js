'use strict';

/**
 * Composer permission levels from /agentes (#513 / #519).
 *
 * Stable ids: default | read | protected | workspace | full
 * Payload field: `permission` (aliases: toolPermission, composerPermission).
 * Unknown / missing values fall back to `default` (agent policy) — never
 * silently remap `full` to a more restrictive level.
 */

const COMPOSER_PERMISSIONS = Object.freeze([
  'default',
  'read',
  'protected',
  'workspace',
  'full',
]);

const { isProjectCommand } = require('./codex/project-action-review');

const WRITE_TOOLS = new Set([
  'write',
  'project_write', 'project_edit',
  'project_clone_repo',
  // Persistent changes made by the actual chat, workspace and Office
  // tools. The UI labels apply to the executor's names, not just aliases.
  'memory_write', 'memory_forget',
  'ws_write', 'ws_edit', 'ws_move', 'ws_delete', 'schedule_task',
  'sandbox_write', 'sandbox_patch', 'document_edit', 'create_document', 'create_artifact',
  'save_skill', 'install_skill', 'retranscribe_range', 'rename_speaker',
  'github_create_issue', 'github_publish_project', 'github_open_repo',
  'github_repo_write', 'github_open_pull_request', 'construir_scaffold',
  'linkedin_publish_post', 'x_publish_post', 'git_commit_push', 'git_workflow',
  'apply_deployment_fix',
  'browser_click', 'browser_type', 'computer_click', 'computer_type', 'computer_keypress',
  'project_open_pull_request',
  'edit',
  'write_file',
  'edit_file',
  'str_replace',
  'host_file',
  'computer_write_file',
  'computer_edit_file',
  'clone_project',
  'apply_patch',
  'multiedit',
  'multi_edit',
  'batch_edit',
  'task',
  'spawn_task',
  'subagent',
]);

const COMMAND_TOOLS = new Set([
  'bash',
  'project_exec',
  'python_exec', 'bash_exec', 'run_javascript', 'sandbox_bash', 'github_repo_exec',
  'run_tests', 'sandbox_install',
  'project_preview_start',
  'project_preview_stop',
  'execute_bash',
  'shell',
  'execute_shell',
  'host_bash',
]);

const HOST_ESCAPE_TOOLS = new Set([
  'host_bash',
  'host_file',
  'clone_project',
]);

const TOOL_ALIASES = Object.freeze({
  read_file: 'read',
  read: 'read',
  write_file: 'write',
  write: 'write',
  edit_file: 'edit',
  edit: 'edit',
  str_replace: 'edit',
  execute_bash: 'bash',
  bash: 'bash',
  shell: 'bash',
  execute_shell: 'bash',
  host_bash: 'host_bash',
  host_file: 'host_file',
  computer_write_file: 'computer_write_file',
  computer_edit_file: 'computer_edit_file',
  clone_project: 'clone_project',
  ls: 'ls',
  list_dir: 'ls',
  apply_patch: 'apply_patch',
  webfetch: 'webfetch',
  web_fetch: 'webfetch',
  todo: 'todo',
  todowrite: 'todo',
  diagnostics: 'diagnostics',
  lsp_diagnostics: 'diagnostics',
  diagnostic: 'diagnostics',
  question: 'question',
  user_ask: 'question',
  ask_user: 'question',
  multiedit: 'multiedit',
  multi_edit: 'multiedit',
  batch_edit: 'multiedit',
  task: 'task',
  spawn_task: 'task',
  subagent: 'task',
});

function canonicalTool(name) {
  const raw = String(name || '').trim();
  return Object.hasOwn(TOOL_ALIASES, raw) ? TOOL_ALIASES[raw] : raw;
}

function isComposerPermissionId(value) {
  return COMPOSER_PERMISSIONS.includes(String(value || '').trim());
}

function normalizeComposerPermission(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (isComposerPermissionId(raw)) return raw;
  return 'default';
}

function resolveComposerPermission(source = {}) {
  if (source == null || typeof source !== 'object') return 'default';
  const raw = source.permission != null
    ? source.permission
    : (source.toolPermission != null ? source.toolPermission : source.composerPermission);
  return normalizeComposerPermission(raw);
}

// Reject conflicts instead of letting the sender choose a weaker alias.
function declaredPermission(body = {}) {
  const values = [body.permission, body.toolPermission, body.composerPermission].filter(v => v !== undefined);
  if (values.some(v => typeof v !== 'string' || !COMPOSER_PERMISSIONS.includes(v)) || new Set(values).size > 1) return null;
  return values[0] || 'default';
}

// The durable task worker does not host the interactive permission gate.
// Legacy clients may omit the chip. Never downgrade an explicit restriction
// or an unknown value to the background worker's default behavior.
function requireBackgroundPermission(req, res, next) {
  const permission = declaredPermission(req.body || {});
  if (!permission) {
    return res.status(400).json({ error: 'invalid_composer_permission' });
  }
  if (!['default', 'full'].includes(permission)) {
    return res.status(403).json({ error: 'interactive_review_required',
      message: 'El permiso elegido requiere continuar en el chat.' });
  }
  return next();
}

function classifiesAsWrite(toolName, args) {
  const tool = canonicalTool(toolName);
  // Only the documented read operation may pass without a review. A
  // missing, invalid or unknown operation is never assumed to be a read.
  if (tool === 'workspace_memory') return args?.action !== 'recall';
  if (tool === 'automations') return args?.action !== 'list';
  if (tool === 'my_style') return Boolean(args?.add?.length || args?.remove?.length || args?.forget);
  if (tool.startsWith('mcp__')) return true;
  // Project commands and dev servers can rewrite the same files that
  // project_write protects. An approval never carries to the next command.
  return WRITE_TOOLS.has(tool) || isProjectCommand(tool);
}

function classifiesAsCommand(toolName) {
  const tool = canonicalTool(toolName);
  return COMMAND_TOOLS.has(tool);
}

function classifiesAsHostEscape(toolName) {
  const tool = canonicalTool(toolName);
  return HOST_ESCAPE_TOOLS.has(tool);
}

/**
 * True when `toolName` is a write-side tool that Protegido must route to the
 * interactive reviewer instead of running directly. This includes commands
 * in the persistent project. Transient shell tools follow their own policy.
 */
function isProtectedWriteTool(toolName, args) {
  return classifiesAsWrite(toolName, args);
}

/**
 * Composer-layer verdict. Agent policy still applies when this returns allow
 * on `default`. `full` never adds a reviewer and never remaps to read.
 *
 * @returns {{
 *   permission: string,
 *   tool: string,
 *   verdict: 'allow'|'ask'|'deny',
 *   allowed: boolean,
 *   needsPermission: boolean,
 *   denied: boolean,
 *   reason: string|null,
 *   writable: boolean,
 *   command: boolean,
 * }}
 */
function authorizeComposerTool(permission, toolName, opts = {}) {
  const level = normalizeComposerPermission(permission);
  const tool = canonicalTool(toolName);
  const writable = classifiesAsWrite(toolName, opts.toolArgs);
  const command = classifiesAsCommand(toolName);
  const approved = opts.approved === true || opts.approvalGranted === true;

  const base = {
    permission: level,
    tool,
    writable,
    command,
  };

  if (level === 'full') {
    return {
      ...base,
      verdict: 'allow',
      allowed: true,
      needsPermission: false,
      denied: false,
      reason: null,
    };
  }

  if (level === 'read' && (writable || command)) {
    return {
      ...base,
      verdict: 'deny',
      allowed: false,
      needsPermission: false,
      denied: true,
      reason: 'composer_read_only',
    };
  }

  if (level === 'protected' && writable && !approved) {
    return {
      ...base,
      verdict: 'ask',
      allowed: false,
      needsPermission: true,
      denied: false,
      reason: 'composer_approval_required',
    };
  }

  if (level === 'workspace' && classifiesAsHostEscape(toolName)) {
    return {
      ...base,
      verdict: 'deny',
      allowed: false,
      needsPermission: false,
      denied: true,
      reason: 'composer_workspace_scope',
    };
  }

  return {
    ...base,
    verdict: 'allow',
    allowed: true,
    needsPermission: false,
    denied: false,
    reason: null,
  };
}

function composerDeniedResult(auth, extra = {}) {
  return {
    ok: false,
    error: auth.reason || 'composer_permission_denied',
    code: auth.reason || 'composer_permission_denied',
    message: auth.permission === 'read'
      ? 'Solo lectura: se bloquean las escrituras y los comandos.'
      : auth.permission === 'protected'
        ? 'Protegido: las escrituras requieren un revisor de aprobación.'
        : auth.permission === 'workspace'
          ? 'Workspace: la computadora sigue acotada a /workspace de esta conversación.'
          : 'Permiso denegado.',
    permission: auth.permission,
    tool: auth.tool,
    ...extra,
  };
}

module.exports = {
  COMPOSER_PERMISSIONS,
  WRITE_TOOLS,
  COMMAND_TOOLS,
  canonicalTool,
  isComposerPermissionId,
  normalizeComposerPermission,
  resolveComposerPermission,
  declaredPermission,
  requireBackgroundPermission,
  classifiesAsWrite,
  classifiesAsCommand,
  isProtectedWriteTool,
  authorizeComposerTool,
  composerDeniedResult,
};
