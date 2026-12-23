'use strict';

// The LLM, tool effects and files in this suite are synthetic. Count the
// executor calls to distinguish an error label from a prevented write.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAgentLoop } = require('../src/services/agent-runner/loop');

const { parseReact } = require('../src/services/agent-runner/react');
const { createScriptedClient } = require('../src/services/agent-runner/evals/scripted-llm');

const schema = {
  type: 'object', additionalProperties: false, required: ['path', 'content'],
  properties: {
    path: { type: 'string', pattern: '^[a-z]+[.]txt$' },
    content: { type: 'string', minLength: 2, maxLength: 16 },
    count: { type: 'integer', minimum: 1, maximum: 10 },
    columns: { type: 'array', minItems: 1, maxItems: 2, items: {
      type: 'object', additionalProperties: false, required: ['label', 'value'],
      properties: { label: { type: 'string', minLength: 1 }, value: { type: 'number', minimum: 0 } },
    } },
    note: { type: ['string', 'null'] },
  },
};
const valid = { path: 'ejemplo.txt', content: 'Ensayo' };
const row = { label: 'Enero', value: 22 };
const fn = (name, parameters) => ({ type: 'function', function: { name, parameters } });
const plan = (name, args, raw = false) => ({ type: 'function',
  function: { name, arguments: raw ? args : JSON.stringify(args) } });

async function run(batch, overrides = {}) {
  const events = [];
  const effects = [];
  const modelCalls = [];
  const client = { chat: { completions: { create: async body => {
    modelCalls.push(structuredClone(body));
    const first = { role: 'assistant', content: '', tool_calls: batch.map((item, i) => ({ id: 'test_' + i, ...item })) };
    const final = { role: 'assistant', content: 'Respuesta final.' };
    return { choices: [{ message: modelCalls.length === 1 ? first : final }] };
  } } } };
  const save = async args => { effects.push(structuredClone(args)); return 'OK'; };
  const result = await runAgentLoop({
    model: 'local-test', client, maxIterations: 3,
    messages: [{ role: 'user', content: 'Comprueba los datos.' }],
    tools: [fn('write_file', schema)],
    executors: { write_file: save, read_file: save },
    onEvent: event => events.push(event), ...overrides,
  });
  return { result, effects, modelCalls, events };
}

test('positive control sends exactly the reviewed argument values to an executor', async () => {
  const input = { ...valid, note: null, columns: [row], count: 2 };
  const { effects } = await run([plan('write_file', input)]);
  assert.deepEqual(effects, [input]);
});

for (const [name, invalid] of [
  ['overlong content', { ...valid, content: 'X'.repeat(17) }],
  ['short content', { ...valid, content: 'Q' }],
  ['wrong filename pattern', { ...valid, path: 'ejemplo.csv' }],
  ['integer overflow', { ...valid, count: 11 }],
  ['integer underflow', { ...valid, count: -1 }],
  ['invalid nullable type', { ...valid, note: {} }],
  ['nested missing value', { ...valid, columns: [{ label: 'Enero' }] }],
  ['nested extra property', { ...valid, columns: [{ ...row, extra: 'omit' }] }],
  ['nested negative value', { ...valid, columns: [{ ...row, value: -1 }] }],
  ['array size', { ...valid, columns: [row, row, row] }],
  ['empty array', { ...valid, columns: [] }],
]) {
  test('declared schema prevents any effect for ' + name, async () => {
    const { effects, result } = await run([plan('write_file', invalid)]);
    assert.equal(effects.length, 0);
    assert.equal(result.steps[0].ok, false);
    assert.match(result.steps[0].resultPreview, /schema_invalid|coercion_rejected/);
    assert.equal(result.stoppedReason, 'final');
  });
}

test('a malformed schema does not admit a write', async () => {
  const { effects, result } = await run([plan('write_file', valid)], {
    tools: [fn('write_file', { ...schema, required: 'path' })],
  });
  assert.deepEqual(effects, []);
  assert.equal(result.steps[0].ok, false);
});

test('protected payload text with commas, string escapes and apostrophes survives JSON punctuation recovery', async () => {
  const input = { ...valid, content: "a,} l'art" };
  const body = JSON.stringify(input).slice(0, -1) + ',}';
  const { effects } = await run([plan('write_file', body, true)]);
  assert.deepEqual(effects, [input]);
});

test('a missing argument cannot be silently copied from an unrelated previous write', async () => {
  const { effects } = await run([plan('write_file', valid), plan('write_file', { path: 'otro.txt' })]);
  assert.deepEqual(effects, [valid]);
});

test('multi-line JSON text, escaped quotes, brackets and nested trailing commas round-trip exactly', async () => {
  const input = { ...valid, content: 'a",]\n\\,}ñ', columns: [row] };
  const body = JSON.stringify(input).replace('22}]', '22,},]');
  const { effects } = await run([plan('write_file', '\x60\x60\x60json\n' + body + '\n\x60\x60\x60', true)]);
  assert.deepEqual(effects, [input]);
});

for (const raw of [
  '{"path":"ejemplo.txt","content":"Hola"',
  '{"path":"ejemplo.txt","content":"Hol',
  'true', 'null', '42', '[]', '""', '{"__parse_error":true,"raw":"{}"}',
  '{"__proto__":{},"path":"ejemplo.txt","content":"Ensayo"}',
]) {
  test('incomplete or non-object raw arguments cannot become an empty mutation ' + raw, async () => {
    const { effects, result } = await run([plan('write_file', raw, true)], {
      tools: [fn('write_file', { type: 'object' })],
    });
    assert.deepEqual(effects, []);
    assert.equal(result.steps[0].ok, false);
  });
}

test('a nested rejection carries a safe hint without leaking the rejected value to events or steps', async () => {
  const input = { ...valid, content: 'synthetic-canary-that-is-too-long' };
  const { effects, result, events } = await run([plan('write_file', input)]);
  assert.equal(effects.length, 0);
  assert.match(result.steps[0].resultPreview, /content.*maxLength/);
  assert.doesNotMatch(JSON.stringify([events, result.steps]), /synthetic-canary/);
});

test('duplicate or invalid parameter definitions cannot override a stricter contract', async () => {
  for (const tools of [
    [fn('write_file', {}), fn('write_file', schema)],
    [fn('write_file', null)],
    [fn('write_file', { $async: true, type: 'object' })],
    [fn('write_file', { type: 'object', unknownRule: 'do not ignore' })],
  ]) {
    const { effects } = await run([plan('write_file', valid)], { tools });
    assert.deepEqual(effects, []);
  }
});

test('compiled validators notice revisions of a mutable catalogue entry and do not coerce or fill values', () => {
  const { validateArguments } = require('../src/services/agent-runner/tool-contract');
  const contract = structuredClone(schema);
  const tools = [fn('write_file', contract)];
  const input = { ...valid, count: 2 };
  assert.equal(validateArguments(tools, 'write_file', input), null);
  contract.properties.count.minimum = 3;
  assert.match(validateArguments(tools, 'write_file', input), /minimum/);
  assert.match(validateArguments(tools, 'write_file', { ...input, count: '4' }), /type/);
  contract.properties.count.default = 4;
  assert.equal(validateArguments(tools, 'write_file', valid), null);
  assert.equal(Object.hasOwn(valid, 'count'), false);
});

async function useOfficeTool(tool, input) {
  const { BASE_TOOL_DEFINITIONS, OFFICE_TOOL_DEFINITIONS } = require('../src/services/agent-runner/tools');
  const fnDef = [...OFFICE_TOOL_DEFINITIONS, ...BASE_TOOL_DEFINITIONS].find(t => t.function.name === tool);
  assert.ok(fnDef);
  const calls = [];
  const { result } = await run([plan(tool, input)], {
    tools: [fnDef], executors: { [tool]: async args => { calls.push(args); return 'OK'; } },
  });
  return { calls, result };
}

test('PowerPoint schema permits a supported slide and blocks a non-text bullet before the synthetic tool', async () => {
  const slide = { title: 'Ensayo', bullets: ['Inicio'] };
  const valid = { topic: 'Piloto', outline: [slide] };
  assert.deepEqual((await useOfficeTool('create_presentation', valid)).calls, [valid]);
  const bad = { ...valid, outline: [{ ...slide, bullets: [42] }] };
  assert.deepEqual((await useOfficeTool('create_presentation', bad)).calls, []);
});

test('visual verifier schema checks chart indices, series colour and checklist before the synthetic tool', async () => {
  const chart = { chart: 1, slide: 1, series: [{ color: '#345ABC', values: [3, null, 2] }] };
  const input = { after: 'outputs/ensayo.pptx', checklist: ['Revisa el gráfico'], expect: { charts: [chart] } };
  assert.deepEqual((await useOfficeTool('verify_visual', input)).calls, [input]);
  for (const bad of [
    { ...input, checklist: [] },
    { ...input, expect: { charts: [{ ...chart, chart: 21 }] } },
    { ...input, expect: { charts: [{ ...chart, series: [{ color: 'no-color' }] }] } },
  ]) {
    const { calls } = await useOfficeTool('verify_visual', bad);
    assert.deepEqual(calls, []);
  }
});

test('the turn cannot invoke a pre-bound effect absent from a non-empty tool catalogue', async () => {
  const { effects } = await run([plan('write_file', valid)], { tools: [fn('read_file', {})] });
  assert.deepEqual(effects, []);
});

test('an identifier alone is not an explicit request to mutate a document', async () => {
  const { effects } = await run([{ id: 'write_file_03', ...plan('', valid) }]);
  assert.deepEqual(effects, []);
});

test('non-finite numeric input cannot become a nullable value after reserialization', async () => {
  const raw = '{"path":"ejemplo.txt","content":"Ensayo","note":1e999}';
  const { effects } = await run([plan('write_file', raw, true)]);
  assert.deepEqual(effects, []);
});

test('duplicate member names in a payload do not silently overwrite a value', async () => {
  for (const raw of [
    '{"path":"primero.txt","path":"otro.txt","content":"Hola"}',
    '{"path":"primero.txt","p\\u0061th":"otro.txt","content":"Hola"}',
    '{"path":"primero.txt","content":"Hola","columns":[{"label":"A","value":1,"value":2}]}',
  ]) {
    const { effects } = await run([plan('write_file', raw, true)]);
    assert.deepEqual(effects, []);
  }
});

test('legacy parsers preserve punctuation verbatim when repairing a trailing comma', () => {
  const { repairToolArgs: native } = require('../src/services/agent-runner/native-llm');
  const { repairToolArgs: legacy } = require('../src/services/agent-runner/engine-reliability');
  const { jsonRepairTrailingComma } = require('../src/services/agent-runner/engine-adapter');
  const input = { content: 'a,} l\'art "] ,] \n\\",}', path: 'datos.txt' };
  const source = JSON.stringify(input).slice(0, -1) + ',}';
  for (const parse of [native, legacy, jsonRepairTrailingComma]) assert.deepEqual(parse(source).value, input);
});

test('no property, value or array element can be manufactured by comma repair', async () => {
  for (const raw of ['{,}', '{"key":,}', '{"key":[,]}', '{"a":"b",,}']) {
    const { effects } = await run([plan('write_file', raw, true)], { tools: [fn('write_file', {})] });
    assert.deepEqual(effects, []);
  }
});

test('object-form calls use the same rules and unserializable input is rejected without crashing', async () => {
  const cyclic = { ...valid };
  cyclic.self = cyclic;
  for (const raw of [cyclic, { ...valid, note: Number.POSITIVE_INFINITY }, { ...valid, count: 2n }]) {
    const { effects } = await run([plan('write_file', raw, true)]);
    assert.deepEqual(effects, []);
  }
  assert.deepEqual((await run([plan('write_file', valid, true)])).effects, [valid]);
});

test('only a read with one completely quoted path can recover a missing final brace', async () => {
  const tools = [fn('read_file', { type: 'object' })];
  const recover = await run([plan('read_file', '{"path":"carpeta/uno.txt"', true)], { tools });
  assert.deepEqual(recover.effects, [{ path: 'carpeta/uno.txt' }]);
  for (const raw of ['{"path":"carpeta/u', '{"path":"dato","otra":"texto"', '{"other":"a"']) {
    assert.deepEqual((await run([plan('read_file', raw, true)], { tools })).effects, []);
  }
  assert.deepEqual((await run([plan('write_file', '{"path":"dato"', true)],
    { tools: [fn('write_file', { type: 'object' })] })).effects, []);
});

const readTool = fn('read_file', {
  type: 'object', additionalProperties: false, required: ['path'],
  properties: { path: { type: 'string' }, offset: { type: 'integer' } },
});
const action = (input, name = 'read_file') => 'Action: ' + name + '\nAction Input: ' + input + '\n';
function runTextRead(input, tools = [readTool]) {
  const client = createScriptedClient([{ content: action(input) }, { content: 'Fin.' }]);
  return run([], { client, tools });
}

test('text read_file repairs one complete path and preserves literal, quoted and paged reads', async () => {
  const path = 'datos/a,} "cita" ñ.md';
  for (const [input, expected] of [
    ['{"path":"x.md",}', { path: 'x.md' }],
    [JSON.stringify({ path }).slice(0, -1) + ', \n}', { path }],
    ['{borradores}/un archivo.md', { path: '{borradores}/un archivo.md' }],
    ['{"path":"x.md","offset":2}', { path: 'x.md', offset: 2 }],
  ]) {
    assert.deepEqual(parseReact(action(input)), [{ name: 'read_file', args: expected }]);
    const { effects, result } = await runTextRead(input);
    assert.deepEqual(effects, [expected]);
    assert.equal(result.stoppedReason, 'final');
  }
});

test('an ambiguous or incomplete text read never becomes a filename at the executor', async () => {
  for (const input of [
    '{"path":"one.md","path":"two.md",}', '{"path":"one.md","path":"two.md"}',
    '{"path":"x.md","extra":"ignored",}', '{"__raw":"unexpected.md"}',
    '{"path":"x.md",', '{"path":" ",}', '{"path":42,}',
  ]) {
    const { effects, result } = await runTextRead(input);
    assert.deepEqual(effects, []);
    assert.equal(result.steps[0].ok, false);
    assert.match(result.steps[0].resultPreview, /schema_invalid/);
  }
});

test('text read repair cannot authorize an undeclared tool or reinterpret other tools', async () => {
  const input = '{"path":"x.md",}';
  const { effects, result } = await runTextRead(input, [fn('write_file', schema)]);
  assert.deepEqual(effects, []);
  assert.equal(result.steps[0].ok, false);
  for (const [name, key] of [['execute_bash', 'command'], ['execute_python', 'code'], ['write_file', 'input']]) {
    assert.deepEqual(parseReact(action(input, name)), [{ name, args: { [key]: input } }]);
  }
});

test('JSON null in text mode is rejected before even a pre-bound reader can run', async () => {
  assert.doesNotThrow(() => parseReact(action('null')));
  for (const tools of [[readTool], []]) {
    const { effects, result } = await runTextRead('null', tools);
    assert.deepEqual(effects, []);
    assert.equal(result.steps[0].ok, false);
    assert.match(result.steps[0].resultPreview, /schema_invalid/);
    assert.equal(result.stoppedReason, 'final');
  }
});
