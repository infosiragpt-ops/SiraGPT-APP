#!/usr/bin/env node
'use strict';

/**
 * Image check: the bundled coding engine starts through the backend's own host
 * and finishes one turn, with a scripted model and an empty project. It needs
 * no provider, no network and no runner.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEngineHost } = require('../src/services/codex/engine/host');

const DEADLINE_MS = 90_000;

const PROJECT = '/workspace/projects/check';

/** A project without files, in the protocol of the runner's workspace agent. */
function answerOf({ op, path: target }) {
  if (op === 'hello') return { ok: true, result: { protocol: 1, root: PROJECT, home: '/workspace/engine', shell: '/bin/sh', rg: null, maxFileBytes: 1024 } };
  if (op === 'stat' && target === PROJECT) return { ok: true, result: { type: 'directory', size: 0, mtimeMs: 0 } };
  if (op === 'list' && target === PROJECT) return { ok: true, result: [] };
  return { ok: false, error: { code: 'not_found', message: 'not found', path: target } };
}

async function openEmptyProject({ onData }) {
  let pending = '';
  return {
    send(data) {
      const lines = (pending + data).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const request = JSON.parse(line);
        onData(Buffer.from(`${JSON.stringify({ id: request.id, ...answerOf(request) })}\n`));
      }
    },
    close() {},
  };
}

async function main() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-engine-check-'));
  const host = createEngineHost({ openLink: openEmptyProject });
  const asked = [];
  const said = [];
  try {
    const answer = await host.run({
      key: 'check',
      signal: AbortSignal.timeout(DEADLINE_MS),
      options: {
        project: 'check', directory: PROJECT, database: path.join(data, 'chat.sqlite'), steps: 5, tools: [],
        model: { id: 'check', name: 'SiraGPT', context: 128_000, output: 8_000, images: false },
        instructions: { system: 'SIRAGPT-RULES', plan: { selected: 'PLAN-ON', unselected: 'PLAN-OFF' } },
      },
      turn: { title: 'check', text: 'Di listo.', agent: 'build', files: [] },
      handlers: {
        project: { id: 'check', authorize: async () => {} },
        gate: async () => ({ allow: false, message: 'nothing to do here' }),
        tool: async () => ({ text: '' }),
        onEvent: (event) => { if (event.type === 'session.text.ended') said.push(event.data.text); },
        async model({ body }, { progress }) {
          asked.push(body);
          const chunk = (delta, finish = null) => ({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'check', choices: [{ index: 0, delta, finish_reason: finish }] });
          progress(chunk({ role: 'assistant', content: 'Listo.' }));
          progress(chunk({}, 'stop'));
          return {};
        },
      },
    });
    assert.equal(answer.outcome, 'succeeded');
    assert.deepEqual(said, ['Listo.']);
    assert.match(JSON.stringify(asked[0].messages), /SIRAGPT-RULES/);
    assert.ok(fs.statSync(path.join(data, 'chat.sqlite')).size > 0, 'the conversation is saved');
  } finally {
    host.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
  console.log(`[coding-engine] verified on Node ${process.version}`);
}

main().catch((error) => {
  console.error(`[coding-engine] ${error.stack || error}`);
  process.exitCode = 1;
});
