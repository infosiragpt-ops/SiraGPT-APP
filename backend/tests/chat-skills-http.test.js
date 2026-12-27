'use strict';

// What the model of a chat turn is told about skills, over the real /api/ai/generate.
// In a file of its own: the helper owns the environment of the process.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');

test('what a turn of the chat tells its model: the skills of the person, and how to load one', async () => {
  const seen = [];
  const h = await generateHttpApp(() => {}, { completion: async (request) => {
    seen.push(request);
    return { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'f1', type: 'function',
      function: { name: 'finalize', arguments: JSON.stringify({ answer: 'La media es 7,25.' }) } }] } }] };
  } });
  try {
    process.env.SIRAGPT_USER_SKILLS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-skills-http-'));
    require('../src/services/chat-skills').createUserSkill({ userId: 'owner', name: 'acta-de-comite', description: 'Cómo redacto el acta del comité de los lunes', body: '1. Asistentes. 2. Acuerdos. 3. Responsables.' });
    const response = await h.generate(turn('skills', { prompt: 'Calcula con Python la media de 3, 5, 8 y 13', webSearchMode: 'auto', skills: ['docx'] }));
    assert.match(await response.text(), /La media es 7,25/);
  } finally {
    await h.close();
  }
  const [{ messages, tools }] = seen;
  const told = messages.filter(({ role }) => role === 'system').map(({ content }) => content).join('\n');
  assert.ok(tools.some((tool) => tool.function.name === 'use_skill'));
  assert.match(told, /carga su playbook con `use_skill`/);
  assert.match(told, /acta-de-comite \(/);
  assert.match(told, /### Skill: Word \(docx\)/);
  assert.doesNotMatch(told, /docx \(Word:/, 'the picked one is there whole: it is not offered again');
});
