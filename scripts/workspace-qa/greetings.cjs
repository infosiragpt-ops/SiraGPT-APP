'use strict';

// Local HTTP timing probe. Ten turns per process, including both surfaces,
// automatic and explicit search, and two reconnects to the same stream.
// These are application timings with an immediate, scripted model response.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const output = process.env.SIRA_QA_OUTPUT;
const { load } = require('./private-store.cjs');
const { codingHttpApp, codingBody, initial } = load('./tests/helpers/coding-http-app.js');
const prompts = ['hola', '¡Hola!', 'buenos días', 'Gracias', '¿Qué tal?', 'hey', 'hola!', 'Hola', 'hola', 'hola!'];
const answer = '¡Hola!';

function validate(raw) {
  const lines = raw.split('\n');
  const frames = lines.filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  assert.equal(lines.filter(line => line === 'data: [DONE]').length, 1);
  assert.deepEqual(frames.filter(frame => frame.content).map(frame => frame.content), [answer]);
  assert.equal(frames.some(frame => frame.stage === 'planning' ||
    /^(tool_|agent_start|coding_workspace|permission_request|web_sources)/.test(frame.type)), false);
  return lines.find(line => line.startsWith('id: '))?.slice(4);
}

async function measure() {
  const sample = process.argv[2];
  assert.match(sample, /^[1-5]$/);
  assert.equal(process.env.NODE_ENV, 'test');
  const h = await codingHttpApp();
  try {
    const warmAt = performance.now();
    assert.deepEqual(load('./src/services/chat-runtime-warmup').warmChatRuntime(load('./src/services/usage-service')), []);
    const warmupMs = Math.round(performance.now() - warmAt);
    let generatedAt;
    h.control.reply = async ({ send }) => {
      generatedAt = performance.now();
      send(answer);
      return answer;
    };
    const turns = [];
    for (const [i, prompt] of prompts.entries()) {
      const body = codingBody('greet' + sample + '-' + i, {
        prompt, workspaceMode: i % 2 ? 'chat' : 'coding', webSearchMode: i < 8 ? 'auto' : 'dedicated',
      });
      generatedAt = undefined;
      let firstText;
      let raw = '';
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const cpuStart = process.cpuUsage();
      const start = performance.now();
      const response = await h.generate(body);
      const headers = performance.now();
      assert.equal(response.status, 200);
      for await (const data of response.body) {
        raw += decoder.decode(data, { stream: true });
        if (firstText == null && raw.includes('"content":"' + answer + '"')) firstText = performance.now();
      }
      raw += decoder.decode();
      const end = performance.now();
      const cpu = process.cpuUsage(cpuStart);
      const ms = time => Math.round(time - start);
      assert.ok(generatedAt >= start && firstText >= generatedAt);
      turns.push({
        turn: i + 1, headersMs: ms(headers), modelMs: ms(generatedAt),
        textMs: ms(firstText), totalMs: ms(end), cpuMs: Math.round((cpu.user + cpu.system) / 1000),
      });
      const cursor = validate(raw);
      assert.ok(cursor);
      if (i < 2) {
        const replay = await h.generate(body, cursor);
        assert.equal(replay.status, 200);
        validate(await replay.text());
      }
      assert.equal(h.generations.length, i + 1);
      assert.equal(h.generations.at(-1).tools, 'none');
      assert.equal(h.db.rows.length, (i + 1) * 2);
      assert.equal(h.db.rows.at(-1).content, answer);
      assert.equal(h.counts.usage, i + 1);
      assert.equal(h.counts.quota, i + 1);
    }
    for (const list of [h.reads, h.calls, h.effects, h.unexpected, h.failures]) assert.deepEqual(list, []);
    assert.equal(fs.readFileSync(h.file, 'utf8'), initial);
    fs.writeFileSync(path.join(output, 'greetings-' + sample + '.json'),
      JSON.stringify({ sample, warmupMs, turns, replays: 2 }) + '\n', { flag: 'wx', mode: 0o600 });
  } finally {
    await h.close();
  }
}

measure().catch(error => { console.error(error); process.exitCode = 1; });
