'use strict';
require('./helpers/no-network'); // what has no double here never reaches a real service
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { INTERNAL, runAdvancedDocumentPipeline } = require('../src/services/document-pipeline/advanced-document-pipeline');

async function fixtures(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'report-diagnostics-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('ordinary reports retain the user text in the file, never in diagnostics', async t => {
  const dir = await fixtures(t);
  const prompt = 'Crea un documento Word sobre el programa ficticio EstrellaVioleta5892';
  const result = await runAdvancedDocumentPipeline({
    prompt, format: 'docx', outputDir: dir, telemetryDir: dir, storeByCaller: true,
    outline: ['Objetivos de EquipoRosa842', 'Actividades de ProyectoLirio884'],
  });
  const document = new (require('pizzip'))(result.buffer).file('word/document.xml').asText();
  assert.match(document, /EstrellaVioleta5892/);
  const diagnostic = await fs.readFile(result.telemetryPath, 'utf8');
  assert.doesNotMatch(diagnostic, /EstrellaVioleta5892|EquipoRosa842|ProyectoLirio884|document\.xml/);
  const record = JSON.parse(diagnostic);
  assert.equal(record.promptLength, prompt.length);
  assert.equal(record.validation.passed, result.validation.passed);
  assert.equal(record.validation.checks.zipOpen, true);
  assert.ok(record.plan.sectionCount >= 2);
  assert.ok(record.events.length);
  assert.deepEqual(Object.keys(record.artifact).sort(), ['mime', 'size']);
  assert.ok(record.events.every(e => Object.keys(e).sort().join() === 'at,role,status'));
  assert.equal((await fs.stat(result.telemetryPath)).mode & 0o077, 0);
});

test('input, references, audit failures, event payloads and retry plans cannot leak through new fields', async t => {
  const dir = await fixtures(t);
  const marker = 'SINTETICO_ZAFIRO_40273';
  const at = '2026-01-01T01:02:03.004Z';
  const record = {
    taskId: 'task-qa-diagnostics', version: marker, prompt: marker, extra: marker,
    plan: {
      userRequest: marker, title: marker, template: marker, format: 'docx', complexity: marker,
      referenceFiles: [{ name: marker, localPath: marker, userId: marker, extractedChars: 403, isImage: true }],
      blocks: [marker], researchSourceLabels: ['S1', marker], sections: [marker], draft: marker,
      sourceContent: marker, repairedFrom: marker,
    },
    artifact: { size: 1234, filename: marker, path: marker, mime: marker, sha256: marker },
    validation: { details: marker, checks: { table: false, [marker]: true, header: marker }, technicalScore: marker },
    attempts: [{ expected: { requiredBody: marker }, details: marker }],
    events: [
      { role: 'qa', status: 'warning', at, message: marker, trace: marker, payload: marker },
      { role: marker, status: marker, at: marker },
    ],
  };
  const filename = await INTERNAL.writeTelemetry(record, dir);
  const raw = await fs.readFile(filename, 'utf8');
  assert.ok(!raw.includes(marker));
  const data = JSON.parse(raw);
  assert.deepEqual(data.plan.referenceFiles, [{ isImage: true, extractedChars: 403 }]);
  assert.deepEqual(data.plan.researchSourceLabels, ['S1']);
  assert.deepEqual(data.events, [{ role: 'qa', status: 'warning', at }]);
  assert.equal(data.attempts, 1);
  assert.deepEqual(data.validation.checks, { table: false });
  assert.equal(record.plan.userRequest, marker);
  await assert.rejects(INTERNAL.writeTelemetry({ taskId: 'unrelated/local' }, dir), /task ID/);
  assert.deepEqual(await fs.readdir(dir), [path.basename(filename)]);
});
