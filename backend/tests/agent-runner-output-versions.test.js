'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { needsVerification } = require('../src/services/agent-runner/verify');
const { dropIntermediateOutputs, assessDelivery } = require('../src/services/agent-runner');

const gate = steps => needsVerification(steps, { strict: true });
const v1 = 'outputs/Informe.docx';
const v2 = 'outputs/Informe-v2.docx';
const other = 'outputs/Balance.xlsx';
const edit = (src, dst) => ({ tool: 'office_edit', ok: true, args: { src, dst } });
const generated = (...changedOutputs) => ({ tool: 'execute_python', mutated: true, ok: true, changedOutputs });
const visual = (after, ok = true) => ({ tool: 'verify_visual', args: { after }, ok });
const read = path => ({ tool: 'inspect_document', args: { path }, ok: true });
const preview = path => ({ tool: 'render_preview', ok: true, args: { path } });
const output = path => ({ name: path.slice('outputs/'.length) });

test('a partial script failure invalidates a previously checked file even when the tool reports an error', () => {
  const steps = [generated(v1, other), read(v1), visual(v1), read(other), visual(other)];
  assert.equal(gate(steps).needed, false);
  steps.push({ ...generated(other), ok: false, resultPreview: 'ERROR: validación interrumpida' });
  assert.equal(gate(steps).reason, 'missing_visual_verify');
  assert.equal(assessDelivery({ steps, stoppedReason: 'final' }).blocked, true);
  steps.push(visual(other));
  assert.equal(gate(steps).reason, 'missing_document_inspection');
  steps.push(read(other));
  assert.equal(gate(steps).needed, false);
});

test('a later revision replaces only the intermediate version and a separate output still needs proof', () => {
  const steps = [edit('uploads/Original.docx', v1), visual(v1, false), generated(other),
    edit('/workspace/' + v1, v2), visual('/workspace/' + v2)];
  assert.deepEqual(dropIntermediateOutputs([v1, v2, other].map(output), steps), [v2, other].map(output));
  assert.equal(gate(steps).reason, 'missing_visual_verify');
  steps.push(visual(other), read(other));
  assert.equal(gate(steps).needed, false);
  steps.push(generated(v1));
  assert.equal(gate(steps).reason, 'missing_visual_verify');
  assert.deepEqual(dropIntermediateOutputs([v1, v2, other].map(output), steps), [v1, v2, other].map(output));
});

test('add_slide requires a preview of the new slide deck even after checking the previous deck', () => {
  const initial = 'outputs/Datos.pptx', next = 'outputs/Datos-v2.pptx';
  const steps = [generated(initial), visual(initial), read(initial), {
    tool: 'add_slide', ok: true, args: { path: initial }, resultPreview: JSON.stringify({ ok: true, path: '/workspace/' + next }),
  }];
  assert.equal(gate(steps).reason, 'missing_preview');
  steps.push(preview(initial));
  assert.equal(gate(steps).reason, 'missing_preview');
  steps.push(preview(next));
  assert.equal(gate(steps).needed, false);
  assert.deepEqual(dropIntermediateOutputs([initial, next].map(output), steps), [output(next)]);
});


test('an identical copy is not delivered or substituted for the last real edit', () => {
  const first = edit('uploads/Original.docx', v1);
  const steps = [first, { ...edit(v1, v2), resultPreview: '{"unchanged":true,"ok":true}' }];
  assert.equal(gate(steps).reason, 'missing_visual_verify');
  assert.deepEqual(dropIntermediateOutputs([v1, v2].map(output), steps), [output(v1)]);
  steps.push(visual(v1));
  assert.equal(gate(steps).needed, false);
  steps.push(edit(v1, v2));
  assert.deepEqual(dropIntermediateOutputs([v1, v2].map(output), steps), [output(v2)]);
  assert.equal(gate(steps).reason, 'missing_visual_verify');
  steps.push(visual(v2));
  assert.equal(gate(steps).needed, false);
});

test('a failed or ambiguous copy cannot retire the saved file and evidence is path-specific', () => {
  const steps = [generated(v1), read(v1), visual(v1), { ...edit(v1, v2), ok: false }];
  assert.equal(gate(steps).needed, false);
  assert.deepEqual(dropIntermediateOutputs([output(v1)], steps), [output(v1)]);
  steps.push(edit('outputs/../outputs/Informe.docx', v2), visual(v2));
  assert.deepEqual(dropIntermediateOutputs([v1, v2].map(output), steps), [v1, v2].map(output));
  steps.push({ ...read(v1), ok: false });
  assert.equal(gate(steps).reason, 'missing_document_inspection');
  steps.push(read(v2));
  assert.equal(gate(steps).reason, 'missing_document_inspection');
  steps.push(read(v1));
  assert.equal(gate(steps).needed, false);
});

test('after removing a file only surviving versions need a new check and a recreated path is fresh', () => {
  const steps = [generated(v1, other), read(other), visual(other), {
    ...generated(v1), ok: false, removedOutputs: [v1],
  }];
  assert.equal(gate(steps).needed, false);
  assert.deepEqual(dropIntermediateOutputs([v1, other].map(output), steps), [output(other)]);
  steps.push(generated(v1), visual(v1));
  assert.equal(gate(steps).reason, 'missing_document_inspection');
  steps.push(read('/workspace/outputs/./Informe.docx'));
  assert.equal(gate(steps).needed, false);
  assert.deepEqual(dropIntermediateOutputs([v1, other].map(output), steps), [v1, other].map(output));
});


const { runAgentLoop } = require('../src/services/agent-runner/loop');
const tools = require('../src/services/agent-runner/tools');

async function eagerFinal(unavailable) {
  const messages = [{ role: 'user', content: 'Edita la versión actual del informe.' }];
  const events = [];
  let i = 0;
  const edit = ['office_edit', { src: 'uploads/fuente.docx', dst: v1, ops: [{ op: 'replace_text', find: 'a', replace: 'b' }] }];
  const review = ['verify_visual', { before: 'uploads/fuente.docx', after: v1, checklist: ['Texto revisado'] }];
  const client = { chat: { completions: { async create() {
    const step = (unavailable ? [edit, review] : [edit])[i++];
    const message = step ? { content: null, tool_calls: [{ type: 'function', id: 'c' + i,
      function: { name: step[0], arguments: JSON.stringify(step[1]) } }] } : { content: 'Listo, revisado y entregado.' };
    return { choices: [{ message }] };
  } } } };
  const result = await runAgentLoop({ client, model: 'test', messages, maxIterations: 8,
    tools: tools.buildToolDefinitions({ NODE_ENV: 'test' }), onEvent: event => events.push(event),
    executors: {
      async office_edit() { return JSON.stringify({ ok: true, dst: v1 }); },
      async verify_visual() { return 'ERROR: LibreOffice no está instalado'; },
    },
  });
  return { result, messages, events };
}

for (const unavailable of [false, true]) {
  test('an unconfirmed success message cannot reach the final event when ' +
    (unavailable ? 'rendering is unavailable' : 'all review attempts are exhausted'), async () => {
    const { result, events, messages } = await eagerFinal(unavailable);
    assert.equal(result.stoppedReason, unavailable ? 'verification_unavailable' : 'verification_failed');
    assert.equal(assessDelivery(result).blocked, true);
    const finals = events.filter(event => event.type === 'final');
    assert.equal(finals.length, 1);
    assert.equal(finals[0].text, result.finalText);
    assert.equal(finals[0].verified, false);
    assert.match(result.finalText, /No pude verificar/);
    assert.doesNotMatch(result.finalText, /Listo|revisado y entregado/i);
    assert.equal(messages.at(-1).content, result.finalText);
    if (!unavailable) {
      assert.equal(result.verificationAttempts, 3);
      const prompts = messages.filter(message => message.role === 'user' && message.content.includes('verify_visual NOW'));
      assert.equal(prompts.length, 3);
      assert.ok(prompts.every(prompt => prompt.content.includes(v1)));
    }
  });
}


test('pending checks identify only current files, even for tool aliases and unusual filenames', () => {
  const path = 'outputs/Datos "12".pptx';
  const deck = { tool: 'create_pptx', ok: true, args: { dst: path } };
  const steps = [deck, generated(v1, other), read(other), visual(other), read(v1), visual(v1),
    { tool: 'add_slides', ok: true, args: { src: path, dst: 'outputs/Nuevo.pptx' } },
    { ...generated(other), ok: false }];
  const status = needsVerification(steps, { strict: true, includeTargets: true });
  assert.deepEqual(status.targets, [
    { path: 'outputs/Nuevo.pptx', reason: 'missing_preview' },
    { path: other, reason: 'missing_visual_verify' },
    { path: other, reason: 'missing_document_inspection' },
  ]);
  steps.push(preview('outputs/Nuevo.pptx'), visual(other), read(other));
  assert.equal(gate(steps).needed, false);
  assert.deepEqual(dropIntermediateOutputs([path, 'outputs/Nuevo.pptx'].map(output), steps), [output('outputs/Nuevo.pptx')]);
});
