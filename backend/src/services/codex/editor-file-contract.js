'use strict';

const EDITOR_MAX_BYTES = 500 * 1024;
const MAX_PATH_CHARS = 500;

// Shared by the persistent chat tools and the project editor. Never rewrite
// an untrusted listed filename to the identity of another file.
function sanitizeRelPath(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_PATH_CHARS || raw !== raw.trim()) return null;
  if (/^[A-Za-z]:|[\\\x00-\x1f\x7f\uFFFD\u202a-\u202e\u2066-\u2069]/.test(raw)) return null;
  if (raw.split('/').some((part) => !part || part === '.' || part === '..')) return null;
  return raw;
}

function editorPath(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_PATH_CHARS || /[\x00-\x1f\x7f]/.test(raw)) return null;
  const value = raw.trim().replaceAll('\\', '/');
  if (!value || value.startsWith('/') || /^[A-Za-z]:/.test(value) || value.split('/').includes('..')) return null;
  const normalized = value.split('/').filter((part) => part && part !== '.').join('/');
  return sanitizeRelPath(normalized);
}

function protectedEditorPath(path) {
  const parts = path.split('/');
  const base = parts.at(-1);
  return parts.some((part) => /^(?:\.git$|\.ssh$|\.sira-editor-)/i.test(part))
    || (/^\.env(?:\.|$)/i.test(base) && base !== '.env.example')
    || /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i.test(base)
    || /\.(?:pem|key)$/i.test(base);
}

// Git's default quoted lines turn accented filenames into octal sequences.
// -z returns raw, NUL-terminated paths. scripts/code-runner.js collectOutput
// can stop at 30,000 UTF-16 units, even in the middle of the last record.
async function listEditorFiles(runner, id, options) {
  const out = await runner.exec(id, ['git', 'ls-files', '-co', '--exclude-standard', '-z'], options);
  if (out?.ok !== true || out.timedOut || (out.exitCode != null && out.exitCode !== 0)
      || typeof out.stdout !== 'string') return null;
  const records = out.stdout.split('\0');
  const unfinished = records.pop();
  const files = [...new Set(records.filter(path => sanitizeRelPath(path) && !protectedEditorPath(path)))].sort();
  const truncated = Boolean(unfinished || out.truncated || out.stdout.length >= 30_000);
  return { files, truncated };
}

function editorErrorStatus(error) {
  const code = error?.body?.error || error?.code;
  if (['file_conflict', 'file_busy', 'file_read_only', 'run_in_progress', 'workspace_unavailable'].includes(code)) return 409;
  if (code === 'protected_path') return 403;
  if (code === 'binary_file') return 415;
  if (code === 'file_too_large') return 413;
  if (['file_not_found', 'project_not_found', 'worktree_not_found'].includes(code)) return 404;
  if (['invalid_request', 'unsafe_path'].includes(code)) return 400;
  return 502;
}

module.exports = { MAX_PATH_CHARS, EDITOR_MAX_BYTES, listEditorFiles, sanitizeRelPath, editorPath, protectedEditorPath, editorErrorStatus };
