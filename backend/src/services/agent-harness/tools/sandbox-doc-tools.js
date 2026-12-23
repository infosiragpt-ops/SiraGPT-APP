'use strict';

/**
 * sandbox-doc-tools — 4 harness tools for document editing in isolated sessions.
 *
 * Tools exposed to the model:
 *   sandbox_bash   — run bash/python in the session workdir
 *   sandbox_read   — read a file from the session workdir
 *   sandbox_write  — write a file to the session workdir
 *   sandbox_patch  — exact-string replacement inside a file
 *
 * All operations are confined to the session's temp directory. Path escape
 * attempts are rejected with an error fed back to the model.
 *
 * These tools are only registered when a sandbox sessionId is present in
 * the agent turn context. The buildSandboxDocTools() factory accepts the
 * sessionId at registration time so the model never needs to pass it as
 * an argument (reduces hallucination surface).
 */

const { z }    = require('zod');
const sandbox  = require('../../sandbox/session-manager');
const { executeCode } = require('../../sandbox/router');

const EXEC_TIMEOUT_MS   = parseInt(process.env.SANDBOX_EXEC_TIMEOUT_MS || '60000', 10);
const MAX_OUTPUT_CHARS  = 8_000;

function truncate(str, max = MAX_OUTPUT_CHARS) {
  if (typeof str !== 'string') str = String(str || '');
  if (str.length <= max) return str;
  return str.slice(0, max) + `\n... [truncated ${str.length - max} chars]`;
}

/**
 * Build the 4 sandbox document tools bound to a specific sessionId.
 *
 * @param {string} sessionId
 * @param {string} userId authenticated owner, supplied by the turn
 * @returns {Array<ToolDef>} — array of tool definition objects ready for
 *   registry.register() in run-agent-turn.js
 */
function buildSandboxDocTools(sessionId, userId) {
  const sess = sandbox.getSession(sessionId);
  if (!sess || !userId || sess.userId !== userId) throw new Error('sandbox_session_unavailable');
  const { workdir } = sess;
  // Per-turn, server-owned receipts. An explicit occurrence is meaningful
  // only on the same revision the caller inspected.
  const known = new Map();
  const unavailable = () => ({ ok: false, error: 'session_not_found' });
  const active = () => sandbox.getSession(sessionId) === sess && sess.userId === userId;
  function remember(file, result) {
    if (!result.ok) {
      if (result.error === 'changed_since_read') known.delete(file);
      return result;
    }
    const { sha256, ...visible } = result;
    if (sha256) known.set(file, { sha256, truncated: Boolean(visible.truncated) });
    return visible;
  }

  return [
    // ── sandbox_bash ────────────────────────────────────────────────────────
    {
      name: 'sandbox_bash',
      cacheable: false,
      readOnly: false,
      description: [
        'Run a bash or Python command inside the document editing sandbox.',
        'The working directory is already set to the session workdir containing the uploaded file.',
        'Use this to manipulate documents with python-docx, openpyxl, pypdf, pandas, csv, or any shell tool.',
        '',
        'WHEN TO USE: executing python scripts, inspecting file contents, installing nothing (deps are pre-installed).',
        'WHEN NOT TO USE: reading/writing plain text files — use sandbox_read / sandbox_write instead (faster).',
        '',
        'Available Python libs: python-docx, openpyxl, pypdf, reportlab, pandas, csv (stdlib).',
        'Available shell: bash, python3, ls, cat, head, file, wc.',
        'Network: BLOCKED. No pip install during session.',
      ].join('\n'),
      permissionTier: 'auto',
      inputSchema: z.object({
        language: z.enum(['bash', 'python']).default('python')
          .describe("'python' or 'bash'. Default: 'python'."),
        code: z.string().min(1).max(20_000)
          .describe('The code to execute. Working dir is already the session workdir.'),
        timeoutMs: z.number().int().min(1000).max(EXEC_TIMEOUT_MS).optional()
          .describe(`Execution timeout in ms (max ${EXEC_TIMEOUT_MS})`),
      }),
      humanDescription: (args) => `Ejecutando ${args.language || 'python'} en sandbox`,
      timeoutMs: EXEC_TIMEOUT_MS + 5_000,
      execute: async ({ language, code, timeoutMs }) => {
        if (!active()) return unavailable();
        sandbox.touchSession(sessionId);
        known.clear();

        // No chdir preamble: the local backend already runs with cwd=workdir,
        // and the remote backend syncs workdir files into the container's
        // /workspace (an absolute local path would not exist there anyway).
        // e2b is excluded for THIS call path: it has no file sync, so doc
        // commands would run against an empty VM and "succeed" misleadingly.
        const result = await executeCode({
          language: language === 'python' ? 'python' : 'bash',
          code,
          timeoutMs: timeoutMs || EXEC_TIMEOUT_MS,
          workdir,
        }, { ...process.env, SANDBOX_PREFERENCE: process.env.SANDBOX_DOC_TOOLS_PREFERENCE || 'remote,local' });

        if (!active()) return unavailable();
        sandbox.touchSession(sessionId);

        return {
          ok:       result.ok,
          stdout:   truncate(result.stdout || ''),
          stderr:   truncate(result.stderr || ''),
          exitCode: result.exitCode ?? (result.ok ? 0 : 1),
          backend:  result.backend || 'local',
          files:    sandbox.listFiles(sessionId),
        };
      },
    },

    // ── sandbox_read ────────────────────────────────────────────────────────
    {
      name: 'sandbox_read',
      cacheable: false,
      readOnly: true,
      description: [
        'Read a text file from the sandbox workdir.',
        'Returns the file contents (UTF-8). Binary files (docx, xlsx, pdf) should be',
        'read and manipulated via sandbox_bash with python libraries, not this tool.',
        'WHEN TO USE: reading .txt, .md, .csv, .py, .json or any text file.',
        'WHEN NOT TO USE: binary formats — use sandbox_bash + python-docx/openpyxl/pypdf.',
      ].join('\n'),
      permissionTier: 'auto',
      inputSchema: z.object({
        path: z.string().min(1).max(500)
          .describe('File path relative to the sandbox workdir'),
        maxBytes: z.number().int().min(100).max(512_000).optional()
          .describe('Max bytes to return (default 512000)'),
      }),
      humanDescription: (args) => `Leyendo ${args.path} del sandbox`,
      execute: async ({ path: filePath, maxBytes }) => {
        if (!active()) return unavailable();
        known.delete(filePath);
        return remember(filePath, sandbox.readFile(sessionId, filePath, { maxBytes: maxBytes || 512_000 }));
      },
    },

    // ── sandbox_write ───────────────────────────────────────────────────────
    {
      name: 'sandbox_write',
      cacheable: false,
      readOnly: false,
      description: [
        'Create a text file in the sandbox workdir. To overwrite, first read the full file with sandbox_read in this turn.',
        'Use this to create helper scripts (.py), config files, or plain-text output.',
        'For binary documents, write via sandbox_bash instead.',
        'WHEN TO USE: creating Python scripts to run with sandbox_bash, writing text output.',
      ].join('\n'),
      permissionTier: 'auto',
      inputSchema: z.object({
        path: z.string().min(1).max(500)
          .describe('File path relative to the sandbox workdir'),
        content: z.string().max(200_000)
          .describe('UTF-8 content to write'),
      }),
      humanDescription: (args) => `Escribiendo ${args.path} en sandbox`,
      execute: async ({ path: filePath, content }) => {
        if (!active()) return unavailable();
        const receipt = known.get(filePath);
        if (receipt?.truncated) return { ok: false, error: 'read_full_file_first' };
        return remember(filePath, sandbox.writeFile(sessionId, filePath, content, {
          expectedSha256: receipt?.sha256, createOnly: !receipt,
        }));
      },
    },

    // ── sandbox_patch ───────────────────────────────────────────────────────
    {
      name: 'sandbox_patch',
      cacheable: false,
      readOnly: false,
      description: [
        'Surgical exact-string replacement inside a TEXT file in the sandbox workdir.',
        'Use sandbox_read first in this turn. The default requires a unique literal match.',
        'When a phrase repeats, provide occurrence (1-based) or more context.',
        'Set replace_all=true only to intentionally replace every non-overlapping occurrence.',
        'Read again after changed_since_read. Retain exact whitespace and line endings.',
        'WHEN TO USE: small targeted edits to .py scripts, .csv, .txt, .md files.',
        'WHEN NOT TO USE: binary formats (docx/xlsx/pdf) — use sandbox_bash for those.',
      ].join('\n'),
      permissionTier: 'auto',
      inputSchema: z.object({
        path: z.string().min(1).max(500)
          .describe('File path relative to the sandbox workdir'),
        old_text: z.string().min(1).max(10_000)
          .describe('Exact string to find (including whitespace/newlines)'),
        new_text: z.string().max(10_000)
          .describe('Replacement string'),
        occurrence: z.number().int().min(1).max(100_000).optional()
          .describe('Literal occurrence, starting at 1, counting overlaps. Omit when replacing all.'),
        replace_all: z.boolean().optional()
          .describe('Replace all non-overlapping matches. Do not combine with occurrence.'),
      }),
      humanDescription: (args) => `Parcheando ${args.path} en sandbox`,
      execute: async ({ path: filePath, old_text, new_text, occurrence, replace_all }) => {
        if (!active()) return unavailable();
        const receipt = known.get(filePath);
        if (!receipt) return { ok: false, error: 'read_before_edit' };
        if (receipt.truncated) return { ok: false, error: 'read_full_file_first' };
        return remember(filePath, sandbox.patchFile(sessionId, filePath, old_text, new_text, {
          occurrence, replaceAll: replace_all, expectedSha256: receipt.sha256,
        }));
      },
    },
  ];
}

module.exports = { buildSandboxDocTools };
