'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSandbox } = require('../src/services/doc-agent/sandbox');
const office = require('../src/services/agent-runner/tools.office');
const { runAgentLoop } = require('../src/services/agent-runner/loop');
const tools = require('../src/services/agent-runner/tools');
const { dropIntermediateOutputs, assessDelivery } = require('../src/services/agent-runner');

const options = { skip: process.env.SIRA_TEST_LIBREOFFICE !== '1', timeout: 150_000 };

async function setup(t) {
  const sandbox = await createSandbox({ driver: 'local' });
  t.after(() => sandbox.destroy());
  const result = await sandbox.exec('mkdir -p /workspace/uploads /workspace/outputs /workspace/previews /workspace/tmp');
  assert.equal(result.exitCode, 0);
  return sandbox;
}

test('an equal-size edit with a restored modification time still invalidates the old snapshot', options, async t => {
  const sandbox = await setup(t);
  async function version(value) {
    const cmd = 'cd /workspace && python3 -c "import os; p=\'outputs/Mediciones.csv\'; open(p,\'w\').write(\'' +
      value + '\'); os.utime(p, (1700000000,1700000000))"';
    const result = await sandbox.exec(cmd);
    assert.equal(result.exitCode, 0, result.stderr);
    const state = await office.outputsSnapshot(sandbox);
    assert.ok(state?.['outputs/Mediciones.csv']);
    return state;
  }
  const a = await version('15');
  const b = await version('25');
  assert.deepEqual(office.changedOutputs(a, b), ['outputs/Mediciones.csv']);
  assert.deepEqual(office.changedOutputs(b, await office.outputsSnapshot(sandbox)), []);
});


function scriptedModel(calls) {
  let index = 0;
  return { chat: { completions: { async create() {
    assert.ok(index <= calls.length, 'El bucle solicitó otra respuesta después de la revisión final');
    const request = calls[index++];
    const message = request ? { content: null, tool_calls: [{
      id: 'call_' + index, type: 'function',
      function: { name: request[0], arguments: JSON.stringify(request[1]) },
    }] } : { content: 'Revisé el segundo párrafo.' };
    return { choices: [{ message }] };
  } } } };
}

test('a rejected DOCX draft can be corrected, re-rendered and delivered without touching the original', options, async t => {
  const sandbox = await setup(t);
  await office.installOfficeEngine(sandbox);
  const source = 'uploads/informe.docx';
  const draft = 'outputs/borrador.docx';
  const final = 'outputs/informe-revisado.docx';
  const create = await sandbox.exec('cd /workspace && python3 -c "from docx import Document; doc=Document(); ' +
    "doc.add_paragraph('Informe 2024'); doc.add_paragraph('Informe 2024'); doc.save('uploads/informe.docx')" + '"');
  assert.equal(create.exitCode, 0, create.stderr);
  const original = await sandbox.readFile(source);
  function revision(src, dst, find, replace) {
    return ['office_edit', { src, dst, ops: [{ op: 'replace_text', paragraph: 1, find, replace }] }];
  }
  function verify(before, after) {
    return ['verify_visual', { before, after, checklist: ['Segundo año 2026'],
      expect: { contains: [{ text: '2026', page: 1 }, { text: '2024', page: 1 }] } }];
  }
  const client = scriptedModel([
    revision(source, draft, '2024', '2025'), verify(source, draft),
    revision(draft, final, '2025', '2026'), ['inspect_document', { path: final }], verify(draft, final),
  ]);
  const result = await runAgentLoop({
    client, model: 'test', messages: [{ role: 'user', content: 'Cambia solo el segundo año a 2026.' }],
    tools: tools.buildToolDefinitions({ NODE_ENV: 'test' }),
    executors: office.makeOfficeToolExecutors(sandbox), maxIterations: 8,
  });
  assert.equal(result.stoppedReason, 'final', JSON.stringify(result.steps));
  assert.deepEqual(result.steps.map(s => [s.tool, s.ok]), [
    ['office_edit', true], ['verify_visual', false], ['office_edit', true],
    ['inspect_document', true], ['verify_visual', true],
  ], JSON.stringify(result.steps));
  assert.match(result.steps[1].resultPreview, /verificación fallida/);
  assert.equal(assessDelivery(result).blocked, false);
  const outputs = (await sandbox.listFiles('outputs')).map(file => ({ name: file.path.split('/').pop() }));
  assert.equal(outputs.length, 2);
  assert.deepEqual(dropIntermediateOutputs(outputs, result.steps), [{ name: 'informe-revisado.docx' }]);
  assert.deepEqual(await sandbox.readFile(source), original);
  const read = await sandbox.exec('cd /workspace && python3 -c "from docx import Document; import json; ' +
    "print(json.dumps([[p.text for p in Document(f).paragraphs] for f in ['uploads/informe.docx'," +
    "'outputs/borrador.docx','outputs/informe-revisado.docx']]))" + '"');
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), [
    ['Informe 2024', 'Informe 2024'], ['Informe 2024', 'Informe 2025'], ['Informe 2024', 'Informe 2026'],
  ]);
});


test('reads and directory listings refresh after a script changed the working files within one turn', options, async t => {
  const sandbox = await setup(t);
  await sandbox.writeFile('tmp/informe.txt', 'primero');
  const read = ['read_file', { path: 'tmp/informe.txt' }];
  const list = ['list_files', { path: 'tmp' }];
  const client = scriptedModel([read, list,
    ['execute_python', { code: "from pathlib import Path\nPath('tmp/informe.txt').write_text('segundo')\nPath('tmp/otro.txt').touch()" }],
    read, list,
  ]);
  const result = await runAgentLoop({
    client, model: 'test', messages: [{ role: 'user', content: 'Revisa dos veces el archivo de trabajo.' }],
    tools: tools.buildToolDefinitions({ NODE_ENV: 'test' }),
    executors: tools.makeToolExecutors(sandbox, { office: { enabled: true }, web: { enabled: false } }),
    maxIterations: 8,
  });
  assert.equal(result.stoppedReason, 'final', JSON.stringify(result.steps));
  assert.equal(result.steps.every(s => s.ok), true, JSON.stringify(result.steps));
  assert.match(result.steps[0].resultPreview, /primero/);
  assert.doesNotMatch(result.steps[1].resultPreview, /otro.txt/);
  assert.match(result.steps[3].resultPreview, /segundo/);
  assert.match(result.steps[4].resultPreview, /otro.txt/);
});


test('a Python process failing after a save invalidates the earlier DOCX proof in the real loop', options, async t => {
  const sandbox = await setup(t);
  await office.installOfficeEngine(sandbox);
  const path = 'outputs/estado.docx';
  const cmd = value => "from docx import Document\nd=Document()\nd.add_paragraph('" +
    value + "')\nd.save('outputs/estado.docx')";
  const verify = value => ['verify_visual', {
    after: path, checklist: ['Texto actualizado'], expect: { contains: [{ text: value, page: 1 }] },
  }];
  const inspect = ['inspect_document', { path }];
  const client = scriptedModel([
    ['execute_python', { code: cmd('Primera') }], inspect, verify('Primera'),
    ['execute_python', { code: cmd('Segunda') + '\nraise ValueError("Detenido después de escribir")' }],
    inspect, verify('Segunda'),
  ]);
  const result = await runAgentLoop({
    client, model: 'test', messages: [{ role: 'user', content: 'Revisa el contenido después de escribir.' }],
    tools: tools.buildToolDefinitions({ NODE_ENV: 'test' }),
    executors: tools.makeToolExecutors(sandbox, { office: { enabled: true }, web: { enabled: false } }),
    maxIterations: 10,
  });
  const { steps } = result;
  assert.equal(result.stoppedReason, 'final', JSON.stringify(steps));
  assert.deepEqual(steps.map(step => step.ok), [true, true, true, false, true, true], JSON.stringify(steps));
  assert.deepEqual(steps[3].changedOutputs, [path]);
  assert.equal(steps[3].mutated, true);
  assert.match(steps[3].resultPreview, /Detenido después/);
  assert.match(steps[4].resultPreview, /Segunda/);
  const blockedAfter = count => assessDelivery({ steps: steps.slice(0, count), stoppedReason: 'final' }).blocked;
  assert.equal(blockedAfter(3), false);
  assert.equal(blockedAfter(4), true);
  assert.equal(blockedAfter(5), true);
  assert.equal(blockedAfter(6), false);
});
