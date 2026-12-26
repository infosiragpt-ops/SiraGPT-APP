'use strict';

// A whole conversation with the real engine of documents (local sandbox):
// «dame una PPT…», «cámbialo a color rosado», «vuelve a la versión anterior».
// The files are opened: the same slides, in pink. Only the model is a script.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

process.env.AGENT_ARTIFACT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'thread-engine-'));
const runner = require('../src/services/agent-runner');
const { loadArtifactBuffer } = require('../src/services/agent-runner/artifacts');
const { readDocumentTurn } = require('../src/services/document-judge');
const { themeFromColor } = require('../src/services/agent-runner/design-theme');
const { listPptxSlides } = require('../src/services/document-editing/pptx-adapter');
const PizZip = require('pizzip');

const has = (bin) => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0;
const ready = spawnSync('python3', ['-c', 'import pptx, lxml, PIL'], { stdio: 'ignore' }).status === 0 && has('soffice') && has('pdftoppm');

const ME = { userId: 'owner', chatId: 'chat-1' };
const TOPICS = ['Planificación', 'Organización', 'Dirección', 'Control'];

function conversation() {
  const rows = [];
  const saved = [];
  let clock = Date.now() - 1e6;
  const prisma = {
    generatedArtifact: {
      upsert: async ({ where, create, update }) => {
        const known = saved.find(({ id }) => id === where.id);
        if (known) return Object.assign(known, update);
        saved.push({ createdAt: new Date(clock += 1000), ...create });
        return saved.at(-1);
      },
      findMany: async ({ take = 50 }) => [...saved].reverse().slice(0, take),
      findFirst: async ({ where }) => saved.find(({ id }) => id === where.id) || null,
    },
    message: { findMany: async ({ take, where }) => rows.filter(({ role }) => !where.role || role === where.role).reverse().slice(0, take) },
    file: { findMany: async () => [], findFirst: async () => null },
    chat: { findFirst: async () => null }, mcpServer: { findMany: async () => [] },
  };
  const add = (role, content, files) => rows.push({ id: `m${rows.length}`, role, content, files: files ? JSON.stringify(files) : null, metadata: {}, timestamp: new Date(clock += 1000) });
  const asked = [];
  let script = [];
  const client = { chat: { completions: { create: async (request) => {
    asked.push(request);
    return script.shift() || { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Listo.' } }] };
  } } } };
  return {
    asked,
    add,
    /** What the chat does with a message: reads it with the conversation and gives it to the engine. */
    async say(prompt, steps = []) {
      script = steps;
      asked.length = 0;
      const documentTurn = await readDocumentTurn({ prisma, ...ME, prompt });
      add('USER', prompt);
      const turn = await runner.executeAgentRunnerTurn({
        prisma, ...ME, fileIds: [], instruction: prompt, documentTurn, routingPrompt: documentTurn.request,
        model: 'deepseek-v4-flash', pickedModel: 'DeepSeek:deepseek-v4-flash', client, driver: 'local',
      });
      assert.equal(turn.ok, true, `«${prompt}»: ${turn.stoppedReason} ${turn.errorMessage || ''}`);
      add('ASSISTANT', turn.summary, turn.artifacts.map(({ id, filename, format, downloadUrl }) => ({ type: 'doc', artifactId: id, filename, format, url: downloadUrl })));
      const [{ id, filename }] = turn.artifacts;
      const buffer = await loadArtifactBuffer(saved.find((row) => row.id === id));
      const zip = new PizZip(buffer);
      const slides = listPptxSlides(buffer).map(({ partName }) => zip.file(partName).asText());
      return { kind: documentTurn.kind, id, filename, slides, titles: TOPICS.filter((topic) => slides.some((xml) => xml.includes(topic))) };
    },
  };
}

const call = (name, args) => ({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: `call-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
const FILE = 'outputs/Gestion_administrativa.pptx';
const MAKE = [
  call('create_presentation', {
    filename: 'Gestion_administrativa.pptx', topic: 'gestión administrativa', title: 'Gestión administrativa',
    outline: TOPICS.map((title) => ({ title: `${title} en la empresa`, bullets: ['Define objetivos claros', 'Asigna responsables', 'Mide los resultados cada mes'], notes: `Notas de ${title}` })),
  }),
  call('inspect_document', { path: FILE }),
  call('verify_visual', { after: FILE, checklist: ['PPT de la gestión administrativa'] }),
];

test('hola → una PPT → «cámbialo a color rosado»: the same slides in pink, and back', { skip: !ready && 'LibreOffice, poppler and python-pptx are needed', timeout: 600_000 }, async () => {
  const chat = conversation();
  chat.add('USER', 'hola');
  chat.add('ASSISTANT', '¡Hola! ¿En qué trabajamos?');
  const first = await chat.say('dame una PPT de la gestión administrativa', MAKE);
  assert.deepEqual([first.kind, first.filename, first.titles], ['new', 'Gestion_administrativa.pptx', TOPICS]);

  const pink = await chat.say('cámbialo a color rosado');
  assert.deepEqual([pink.kind, pink.titles, pink.slides.length], ['change', TOPICS, first.slides.length]);
  assert.notEqual(pink.id, first.id);
  assert.equal(chat.asked.length, 0);
  const [colour] = /SiraDeco\[user-color:([0-9A-F]{6})\]/.exec(pink.slides.join('')).slice(1);
  const [red, green, blue] = colour.match(/../g).map((part) => parseInt(part, 16));
  assert.ok(red > green && blue > green, `pink: ${colour}`);
  assert.ok(pink.slides.every((xml) => xml.includes(colour)));
  // The accent is a stronger pink, not a red.
  const { palette: { accent } } = themeFromColor(colour);
  assert.ok(pink.slides.every((xml) => xml.includes(accent)));
  assert.ok(parseInt(accent.slice(4), 16) > 2 * parseInt(accent.slice(2, 4), 16), accent);
  assert.ok(!pink.slides.join('').toLowerCase().includes('rosado'));

  const before = await chat.say('vuelve a la versión anterior');
  assert.deepEqual([before.kind, before.id], ['same', first.id]);

  const blueOne = await chat.say('ahora en azul');
  assert.deepEqual([blueOne.kind, blueOne.titles, blueOne.slides.length], ['change', TOPICS, first.slides.length]);
  const again = await chat.say('dame la ppt otra vez');
  assert.deepEqual([again.kind, again.id], ['same', blueOne.id]);
});
