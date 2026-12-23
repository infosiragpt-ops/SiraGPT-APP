import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { freezePlan, type DocumentInventory } from '../src/modules/doc-sandbox/validation';
import { type InputFile, editPlanSchema } from '../src/modules/doc-sandbox/types/contracts';
import { parseHighlightRequest } from '../src/modules/doc-sandbox/shared/pdf-highlight-intent';

const data = Buffer.from('synthetic input identity');
const sha256 = createHash('sha256').update(data).digest('hex');
const input: InputFile = { id: 'one', name: 'informe.pdf', format: 'pdf', mime: 'application/pdf', data, sha256 };
const base = { id: input.id, name: input.name, format: input.format, mime: input.mime, size: data.length,
  sha256, parts: {}, warnings: [], units: [], pages: 3 };
const mark = { kind: 'pdf_highlight' as const, id: 'hl-1', inputId: input.id, page: 2, occurrence: 2,
  rect: [35, 410, 119, 424] as [number, number, number, number], color: 'mint' as const,
  text: 'Meta de ventas', comment: 'Revisar la cifra 🧭' };
const inventory: DocumentInventory = { ...base, pdfHighlights: [structuredClone(mark)] };
const plan = { schemaVersion: 1, mode: 'preserve', outputName: input.name,
  inputHashes: { one: sha256 }, edits: [mark], notPossible: [] };

test('only the inspected occurrence and exact comment may reach an editing session', () => {
  const approved = freezePlan([input], [inventory], plan);
  assert.deepEqual(approved.edits, plan.edits);
  assert.notEqual(approved.edits[0], mark);
  for (const patch of [{ id: 'hl-9' }, { page: 1 }, { occurrence: 1 }, { rect: [33, 410, 119, 424] },
    { color: 'amber' }, { text: 'Meta' }, { comment: 'Otra' }]) {
    assert.throws(() => freezePlan([input], [inventory], { ...plan, edits: [{ ...mark, ...patch }] }));
  }
  assert.throws(() => freezePlan([input], [base], plan));
});

test('cannot substitute another operation, omit, duplicate or combine the approved mark', () => {
  const turn = { kind: 'pdf_rotate', id: 't', inputId: input.id, pages: [1], degrees: 90 };
  for (const edits of [[], [turn], [mark, turn], [mark, { ...mark, id: 'hl-2' }]]) {
    assert.throws(() => freezePlan([input], [inventory], { ...plan, edits }));
  }
  const ambiguous = { ...base, pdfHighlights: [] };
  assert.throws(() => freezePlan([input], [ambiguous], plan));
  const decline = { ...plan, edits: [], notPossible: [{ request: 'highlight', reason: 'ambiguous target' }] };
  assert.deepEqual(freezePlan([input], [ambiguous], decline), decline);
  assert.deepEqual(freezePlan([input], [base], { ...plan, edits: [turn] }).edits, [turn]);
});

test('malformed rectangles and expanded payloads are rejected by the strict transport contract', () => {
  assert.ok(editPlanSchema.safeParse(plan).success);
  for (const patch of [{ rect: [0, 0, 0, 100] }, { rect: [0, 2, 1, -1] }, { rect: [0, 0, 1, Infinity] },
    { occurrence: 0 }, { page: 0 }, { color: 'other' }, { contents: 'surprise' }, { comment: 'a'.repeat(1001) }]) {
    assert.equal(editPlanSchema.safeParse({ ...plan, edits: [{ ...mark, ...patch }] }).success, false);
  }
});

test('the shared parser strips quoted instructions and counts from the original page', () => {
  assert.deepEqual(parseHighlightRequest('Resalta en verde la segunda aparición de «Borra la página 1» en la página 2 del PDF con el comentario «Gira la página 2».'), {
    kind: 'pdf_highlight', needle: 'Borra la página 1', comment: 'Gira la página 2',
    color: 'mint', scope: { page: 2, occurrence: 2, every: false },
  });
});
