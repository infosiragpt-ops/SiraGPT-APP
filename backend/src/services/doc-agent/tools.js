'use strict';

/**
 * Document-agent tools — the five Cowork-style primitives exposed to the
 * model via OpenAI/OpenRouter function calling, bound to ONE sandbox session:
 *
 *   bash         run a shell command inside /workspace (120s cap)
 *   read_file    read a file (text, with offset/limit lines)
 *   write_file   create/overwrite a file (parent dirs auto-created)
 *   str_replace  surgical edit — old_str must match EXACTLY ONCE
 *   list_files   recursive listing with sizes
 *
 * Every result is a plain string (JSON for structured cases) capped in size;
 * errors come back as `ERROR: …` strings so the loop NEVER throws on a tool —
 * the model sees the failure and adapts, mirroring the agent-harness
 * convention used elsewhere in this repo.
 */

const { isUtf8 } = require('node:buffer');
const { posix } = require('node:path');

const MAX_TOOL_RESULT_CHARS = 30_000;

const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'bash',
      description:
        'Run a bash command inside the isolated /workspace sandbox. Uploaded files are in /workspace/uploads; write every deliverable to /workspace/outputs. Available: python3 (python-docx, openpyxl, python-pptx, pypdf, mammoth, lxml when the container image is used), zip/unzip, sed/grep/awk, libreoffice --headless. 120s timeout per command; no network.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The bash command to execute.' },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file from the workspace. Paths are relative to /workspace (e.g. "uploads/doc.docx" or "/workspace/tmp/word/document.xml"). Binary files: use bash + python instead.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to /workspace.' },
          offset: { type: 'integer', description: '1-based first line to read (optional).' },
          limit: { type: 'integer', description: 'Max number of lines to return (optional, default 400).' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file in the workspace with the given UTF-8 content. Parent directories are created automatically.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to /workspace.' },
          content: { type: 'string', description: 'Full file content to write.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'str_replace',
      description: 'Surgical text edit: replace old_str with new_str in a file. old_str MUST occur exactly once (include enough surrounding context to make it unique). Use this for precise XML/document edits instead of rewriting whole files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to /workspace.' },
          old_str: { type: 'string', description: 'Exact existing text to replace (must be unique in the file).' },
          new_str: { type: 'string', description: 'Replacement text.' },
        },
        required: ['path', 'old_str', 'new_str'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List files (recursively) under a workspace directory with their sizes in bytes.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory relative to /workspace (default ".").' },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
];

function cap(s) {
  const str = String(s == null ? '' : s);
  return str.length > MAX_TOOL_RESULT_CHARS
    ? `${str.slice(0, MAX_TOOL_RESULT_CHARS)}\n…[result truncated]`
    : str;
}

function loadEngine3h61() {
  try { return require('../agent-runner/engine-3h61'); } catch (_) { return null; }
}

function loadEngine3h62() {
  try { return require('../agent-runner/engine-3h62'); } catch (_) { return null; }
}

function loadEngineAdapter() {
  try { return require('../agent-runner/engine-adapter'); } catch (_) { return null; }
}

// A document tool and its runner aliases can hold separate executor objects
// for one sandbox. Exclude overlapping changes through readback and repair.
// This is process-local, not an atomic operation on a remote filesystem.
const writing = new WeakMap();
async function runMutatingSandboxWrite(sandbox, request) {
  const key = posix.normalize(request.path);
  const paths = writing.get(sandbox) || new Set();
  if (paths.has(key)) return 'ERROR: Another edit is pending. Read the file again before editing.';
  writing.set(sandbox, paths);
  paths.add(key);
  try {
    return await verifySandboxWrite(sandbox, request);
  } finally {
    paths.delete(key);
    if (paths.size === 0) writing.delete(sandbox);
  }
}

async function verifySandboxWrite(sandbox, { tool, path, previous, content, success }) {
  const adapter = loadEngineAdapter();
  if (adapter && typeof adapter.checkpointHookBeforeMutatingTool === 'function') {
    adapter.checkpointHookBeforeMutatingTool({ tool, path, name: tool });
  }
  const readBytes = async () => {
    try { return Buffer.from(await sandbox.readFile(path)); } catch (_) { return null; }
  };
  const beforeBytes = await readBytes();
  if (previous && !beforeBytes?.equals(previous)) {
    return 'ERROR: File changed or became unreadable before writing. Read it again before editing.';
  }
  const expectedBytes = Buffer.from(content, 'utf8');
  let afterBytes;
  const execute = async () => {
    try {
      await sandbox.writeFile(path, content);
      return success;
    } catch (err) {
      return `ERROR: ${err.message}`;
    } finally {
      afterBytes = await readBytes();
    }
  };

  // Both guards may request a restore more than once. Keep a single awaited
  // restore here, and verify its bytes before claiming the original is safe.
  const w61 = loadEngine3h61();
  const guarded = w61?.guardMutatingWriteClosed
    ? await w61.guardMutatingWriteClosed({
      tool, path, name: tool, execute,
      readBytes: () => afterBytes === undefined ? beforeBytes : afterBytes,
    })
    : { result: await execute() };
  let failure = guarded.result === success ? null : guarded.result;
  if (failure && guarded.timedOut) failure = 'ERROR: Sandbox write timed out.';
  if (!failure && !afterBytes?.equals(expectedBytes)) {
    failure = 'ERROR: Could not verify the exact bytes written to the file.';
  }
  if (!failure && beforeBytes) {
    try {
      const w62 = loadEngine3h62();
      const validated = await w62?.validateWriteThenRevertClosed?.({
        path, beforeBytes, afterBytes, expectedBytes, tool, result: guarded.result,
      });
      if (validated?.ok === false) {
        failure = validated.code === 'write_syntax_revert'
          ? 'ERROR: The edit failed syntax validation.'
          : 'ERROR: The edit failed write validation.';
      }
    } catch (_) { failure = 'ERROR: Could not validate the write.'; }
  }
  if (!failure) return success;
  if (!beforeBytes || afterBytes?.equals(beforeBytes)) return failure;
  try {
    const current = await readBytes();
    if (current?.equals(beforeBytes)) return failure;
    if (current && !current.equals(afterBytes || expectedBytes)) {
      return `${failure} The file changed after writing. Inspect it before restoring.`;
    }
    await sandbox.writeFile(path, beforeBytes);
    if ((await readBytes())?.equals(beforeBytes)) return `${failure} Restored the original.`;
  } catch (_) { /* do not claim an unverified restore */ }
  return `${failure} Could not verify restoration of the original. Inspect the file before continuing.`;
}

function replaceText(text, start, oldStr, newStr) {
  const end = start + oldStr.length;
  if ((text[start - 1] === '\r' && text[start] === '\n') || (text[end - 1] === '\r' && text[end] === '\n')) {
    throw new Error('Cannot split a CRLF line ending. Include the full line ending in old_str.');
  }
  // Only adapt inserted lines. Untouched spans, including the final newline,
  // must never be normalized or reassembled by splitting the entire file.
  if (/[\r\n]/.test(newStr)) {
    const endings = /\r\n?|\n/g;
    const first = endings.exec(text)?.[0];
    if (first) {
      let next;
      while ((next = endings.exec(text))) {
        if (next[0] !== first) throw new Error('File has mixed line endings. Edit one line at a time.');
      }
      newStr = newStr.replace(/\r\n?|\n/g, first);
    }
  }
  const updated = text.slice(0, start) + newStr + text.slice(end);
  if (text.match(/^\ufeff*/)[0] !== updated.match(/^\ufeff*/)[0]) {
    throw new Error('Preserve the UTF-8 BOM. Exclude it from the replacement.');
  }
  // An ASCII-only XML part may still declare a different byte encoding.
  for (const value of [text, updated]) {
    const encoding = /^\ufeff?<\?xml\s+[^?]*?\bencoding\s*=\s*["']([^"']+)["']/i.exec(value)?.[1];
    if (encoding && !/^utf-?8$/i.test(encoding)) {
      throw new Error('XML declares a non-UTF-8 encoding. Use an editor that preserves that encoding.');
    }
  }
  return updated;
}

function makeToolExecutors(sandbox) {
  return {
    async bash(args) {
      const command = String(args?.command || '').trim();
      if (!command) return 'ERROR: empty command';
      const r = await sandbox.exec(command);
      const parts = [];
      if (r.stdout) parts.push(r.stdout);
      if (r.stderr) parts.push(`[stderr] ${r.stderr}`);
      parts.push(r.timedOut ? `[exit ${r.exitCode} — TIMED OUT]` : `[exit ${r.exitCode}]`);
      const output = cap(parts.join('\n'));
      if (r.aborted || r.timedOut) {
        try {
          const adapter = loadEngineAdapter();
          const workdir = sandbox && (sandbox.workdir || sandbox.cwd || sandbox.sessionWorkdir);
          if (adapter && typeof adapter.sandboxTimeoutThenCleanup === 'function') {
            adapter.sandboxTimeoutThenCleanup({
              elapsedMs: Number(r.durationMs) || 120000,
              timeoutMs: Number(r.timeoutMs) || 120000,
              workdir,
            });
          }
          if (adapter && typeof adapter.sandboxReapOrphanWorkdirs === 'function' && workdir) {
            adapter.sandboxReapOrphanWorkdirs([{ path: workdir, orphan: true, mtimeMs: Date.now() }], { now: Date.now() });
          }
        } catch (_) { /* 3H59 fail-open */ }
      }
      if (r.aborted) return `ERROR: sandbox command aborted\n${output}`;
      if (r.timedOut) return `ERROR: sandbox command timed out\n${output}`;
      if (Number(r.exitCode) !== 0) return `ERROR: sandbox command failed\n${output}`;
      return output;
    },

    async read_file(args) {
      try {
        const buf = Buffer.from(await sandbox.readFile(String(args?.path || '')));
        if (buf.includes(0)) {
          return `ERROR: ${args.path} looks binary (${buf.length} bytes). Inspect it with bash + python3 instead.`;
        }
        if (!isUtf8(buf)) return 'ERROR: File is not valid UTF-8. Check its encoding before editing.';
        const text = buf.toString('utf8');
        const lines = text.split('\n');
        const offset = Math.max(1, Number(args?.offset) || 1);
        const limit = Math.max(1, Math.min(2000, Number(args?.limit) || 400));
        const slice = lines.slice(offset - 1, offset - 1 + limit);
        const numbered = slice.map((l, i) => `${offset + i}\t${l}`).join('\n');
        const more = offset - 1 + limit < lines.length ? `\n…[${lines.length - (offset - 1 + limit)} more lines]` : '';
        return cap(numbered + more);
      } catch (err) {
        return `ERROR: ${err.message}`;
      }
    },

    async write_file(args) {
      const p = String(args?.path || '');
      const content = String(args?.content ?? '');
      if (!content.isWellFormed()) return 'ERROR: Invalid Unicode in file content.';
      return runMutatingSandboxWrite(sandbox, {
        tool: 'write_file',
        path: p,
        content,
        success: `OK: wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${p}`,
      });
    },

    async str_replace(args) {
      const p = String(args?.path || '');
      const oldStr = args?.old_str;
      const newStr = args?.new_str;
      if (!oldStr) return 'ERROR: old_str must not be empty';
      if (typeof oldStr !== 'string' || typeof newStr !== 'string') return 'ERROR: old_str and new_str must be strings.';
      if (!oldStr.isWellFormed() || !newStr.isWellFormed()) return 'ERROR: Invalid Unicode in replacement arguments.';
      if (newStr.includes('\0')) return 'ERROR: Cannot insert a NUL byte into a text file.';
      try {
        const buf = Buffer.from(await sandbox.readFile(p));
        if (buf.includes(0)) {
          return `ERROR: ${p} is a BINARY file (a .docx/.xlsx/.pptx is a ZIP archive — you cannot text-edit it directly). ` +
            `First unpack it (e.g. "mkdir -p /workspace/tmp/x && cd /workspace/tmp/x && unzip -o /workspace/uploads/${p.split('/').pop()}"), ` +
            `then str_replace inside the extracted word/document.xml, then repack with "cd /workspace/tmp/x && zip -q -r /workspace/outputs/NAME.docx ." — or use python3 (python-docx).`;
        }
        if (!isUtf8(buf)) return 'ERROR: File is not valid UTF-8. Check its encoding before editing.';
        const text = buf.toString('utf8');
        const first = text.indexOf(oldStr);
        if (first === -1) return `ERROR: old_str not found in ${p}. Read the file and copy the exact text (including whitespace).`;
        if (text.indexOf(oldStr, first + 1) !== -1) {
          return `ERROR: old_str occurs more than once in ${p}. Add surrounding context to make it unique.`;
        }
        return await runMutatingSandboxWrite(sandbox, {
          tool: 'str_replace',
          path: p,
          previous: buf,
          content: replaceText(text, first, oldStr, newStr),
          success: `OK: replaced 1 occurrence in ${p}`,
        });
      } catch (err) {
        return `ERROR: ${err.message}`;
      }
    },

    async list_files(args) {
      try {
        const files = await sandbox.listFiles(String(args?.path || '.') || '.');
        if (!files.length) return '(no files)';
        return cap(files.map((f) => `${f.size}\t${f.path}`).join('\n'));
      } catch (err) {
        return `ERROR: ${err.message}`;
      }
    },
  };
}

module.exports = { TOOL_DEFINITIONS, makeToolExecutors, MAX_TOOL_RESULT_CHARS };
