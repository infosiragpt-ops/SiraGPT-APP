'use strict';

// A chart drawn by a Python script: the picture the person receives is the one
// the script drew. The published version answered with an empty white image.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Stands for Python on machines without matplotlib: draws unless the script is wrong.
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-figure-'));
const python = path.join(folder, 'python');
fs.writeFileSync(python, `#!/usr/bin/env node
const fs = require('fs');
if (fs.readFileSync(process.argv[2], 'utf8').includes('ax.barra(')) {
  console.error("AttributeError: 'Axes' object has no attribute 'barra'");
  process.exit(1);
}
fs.writeFileSync('viz-out.png', 'the figure');
`, { mode: 0o755 });
process.env.SANDBOX_PYTHON = python;
after(() => fs.rmSync(folder, { recursive: true, force: true }));

const { generateViz } = require('../src/services/viz-generator');
const { publicGenerationError } = require('../src/services/ai/structured-generation');

const script = `import matplotlib.pyplot as plt
fig, ax = plt.subplots(figsize=(8, 5))
ax.bar(["Ene", "Feb", "Mar"], [10, 25, 18])
plt.savefig("/tmp/viz-out.png", dpi=150, bbox_inches="tight"); plt.close()`;
const good = { format: 'matplotlib', title: 'Ventas', explanation: 'Ventas por mes.', payload: { python: script } };
const bad = { ...good, payload: { python: script.replace('ax.bar(', 'ax.barra(') } };
const other = { format: 'chartjs', title: 'Ventas', explanation: 'Ventas por mes.', payload: { config: { type: 'bar', data: { datasets: [{ data: [10] }] } } } };

function model(...answers) {
  const requests = [];
  return { requests, options: { prompt: 'barras de ventas por mes', model: 'gpt-6-sol', clientOptions: {
    env: { OPENAI_API_KEY: 'test' },
    fetchImpl: async (_url, { body }) => {
      requests.push(JSON.parse(body));
      const answer = answers[Math.min(requests.length, answers.length) - 1];
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    },
  } } };
}
// What the person is told when it fails.
const toldFailure = (options) => generateViz(options).then(() => assert.fail('it did not fail'), (error) => publicGenerationError(error));

test('the picture is the one the script saved', async () => {
  const { requests, options } = model(good);
  const { file, content } = await generateViz(options);
  assert.equal(file.imageUrl, `data:image/png;base64,${Buffer.from('the figure').toString('base64')}`);
  assert.match(content, /\*\*Ventas\*\*/);
  assert.equal(requests.length, 1);
});

test('a script that fails goes back to the same model with its error, once', async () => {
  const { requests, options } = model(bad, good);
  const { file } = await generateViz(options);
  assert.ok(file.imageUrl);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].model, requests[0].model);
  const retry = requests[1].messages[1].content;
  assert.match(retry, /^barras de ventas por mes/);
  assert.match(retry, /ax\.barra\([\s\S]*AttributeError/);
});

test('the corrected answer may use another kind of chart', async () => {
  const { requests, options } = model(bad, other);
  const { file } = await generateViz(options);
  assert.equal(file.format, 'chartjs');
  assert.equal(requests.length, 2);
});

test('a chart that could not be drawn is a clear failure, never a card without its picture', async () => {
  const { requests, options } = model(bad);
  const said = await toldFailure(options);
  assert.equal(requests.length, 2);
  assert.equal(said.code, 'E_RENDER');
  assert.match(said.error, /^No pude dibujar el gráfico/);
  assert.doesNotMatch(JSON.stringify(said), /AttributeError|barra\(/);
});

test('without the isolated computer the person is told, and the model is not blamed', async () => {
  const { NODE_ENV, SIRAGPT_CODE_SANDBOX, SIRAGPT_CODE_SANDBOX_DRIVER } = process.env;
  const saved = { NODE_ENV, SIRAGPT_CODE_SANDBOX, SIRAGPT_CODE_SANDBOX_DRIVER };
  Object.assign(process.env, { NODE_ENV: 'production', SIRAGPT_CODE_SANDBOX: 'isolated', SIRAGPT_CODE_SANDBOX_DRIVER: 'local' });
  try {
    const { requests, options } = model(good);
    const said = await toldFailure(options);
    assert.equal(requests.length, 1);
    assert.deepEqual(said, { code: 'E_RENDER', error: 'Ahora mismo no puedo dibujar gráficos. Inténtalo de nuevo en unos minutos.' });
  } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

const hasMatplotlib = spawnSync('python3', ['-c', 'import matplotlib']).status === 0;
test('with the real matplotlib the figure is not empty', { skip: !hasMatplotlib && 'matplotlib is not installed here' }, async () => {
  Object.assign(process.env, { SIRAGPT_CODE_SANDBOX: 'isolated', SIRAGPT_CODE_SANDBOX_DRIVER: 'local' });
  try {
    const { file } = await generateViz(model(good).options);
    const png = Buffer.from(file.imageUrl.split(',')[1], 'base64');
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.ok(png.length > 8000, `an empty canvas of this size weighs under 5 KB, this one ${png.length} bytes`);
  } finally {
    delete process.env.SIRAGPT_CODE_SANDBOX;
    delete process.env.SIRAGPT_CODE_SANDBOX_DRIVER;
  }
});
