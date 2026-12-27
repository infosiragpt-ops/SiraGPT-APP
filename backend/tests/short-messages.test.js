'use strict';

// «sí», «los dos», «en PDF mejor», «quiero descargarlo», «hazme otro igual»: a
// short message says little by itself and everything with the last answer. The
// reader of a turn gets each of them in its conversation, with a model that
// does not answer: what is decided here is decided by the words.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readDocumentTurn } = require('../src/services/document-judge');
const { fileTaken, repliesToAnOpenAnswer } = require('../src/services/open-answer');
const { asksForAFile } = require('../src/services/file-request');
const said = require('./fixtures/short-messages.json');

const LETTER = [['USER', 'escribe una carta para mi vecina'], ['ASSISTANT', 'Querida vecina: gracias por cuidar las plantas durante las vacaciones. Le dejo unas galletas y un abrazo grande.']];
const BUDGET = [['USER', 'hazme un excel con el presupuesto de mi boda'], ['ASSISTANT', 'Listo, aquí tienes el presupuesto de tu boda.', { type: 'doc', format: 'xlsx', filename: 'presupuesto_boda.xlsx', artifactId: 'abc123abc123', url: '/api/agent/artifact/abc123abc123' }]];

/** What the turn is, in a chat that holds `talk` (oldest first), when the model says nothing. */
function read(prompt, talk) {
  const rows = talk.map(([role, content, file], at) => ({ id: `m${at}`, role, content, files: file ? JSON.stringify([file]) : null, metadata: {}, timestamp: new Date(1e12 + at * 1000) })).reverse();
  const prisma = {
    message: { findMany: async ({ take }) => rows.slice(0, take) }, file: { findMany: async () => [] }, generatedArtifact: { findMany: async () => [] },
  };
  return readDocumentTurn({ prisma, userId: 'owner', chatId: 'c1', prompt, ask: async () => null });
}
const wrong = async (messages, isRight) => (await Promise.all(messages.map(async (message) => [message, await isRight(message)]))).filter(([, right]) => right !== true).map(([message, why]) => `${message} → ${JSON.stringify(why)}`);

test('what was offered is made when the message takes it, in the format it says', async () => {
  for (const { asked, answer, takes, leaves } of said.offers) {
    const talk = [['USER', asked], ['ASSISTANT', answer]];
    for (const [formats, messages] of Object.entries(takes)) {
      assert.deepEqual(await wrong(messages, async (message) => {
        const taken = fileTaken(message, { answer });
        const turn = await read(message, talk);
        return (taken?.formats.join(',') === formats && turn?.kind === 'new' && turn.source === 'words' && asksForAFile(turn.request)) || { taken, turn };
      }), [], formats);
    }
    assert.deepEqual(await wrong(leaves, async (message) => fileTaken(message, { answer }) === null || 'taken'), []);
  }
  assert.deepEqual(said.offersNoFile.filter(([message, answer]) => fileTaken(message, { answer })), []);
});

test('a document that was only offered is made of what the person had asked for; one that was answered, of the answer', async () => {
  const [letter, minutes] = said.offers;
  const ofTheAnswer = await read('sí', [['USER', letter.asked], ['ASSISTANT', letter.answer]]);
  assert.deepEqual([ofTheAnswer.from, ofTheAnswer.answerId], [true, 'm1']);
  const ofTheRequest = await read('los dos', [['USER', minutes.asked], ['ASSISTANT', minutes.answer]]);
  assert.deepEqual([ofTheRequest.from, ofTheRequest.request], [undefined, 'necesito un acta de reunion de mi junta de vecinos. Entrégalo en un documento de Word y un PDF. los dos']);
});

test('«quiero descargarlo» after an answer is that answer, as a file', async () => {
  const { none, ...formats } = said.asAFile;
  for (const [format, messages] of Object.entries(formats)) {
    assert.deepEqual(await wrong(messages, async (message) => {
      const turn = await read(message, LETTER);
      return (turn?.kind === 'new' && turn.from === true && turn.answerId === 'm1' && asksForAFile(turn.request)) || turn;
    }), [], format);
  }
  assert.deepEqual(await wrong(none, async (message) => { const turn = await read(message, LETTER); return turn === null || turn; }), []);
  // The document is there already: it is that one, and not another made of its answer.
  assert.equal((await read('¿dónde lo descargo?', BUDGET)).kind, 'same');
});

test('after a document, a change is of it and «otro igual» is one more like it', async () => {
  const kind = (want, holds = () => true) => async (message) => { const turn = await read(message, BUDGET); return (turn?.kind === want && turn.documents[0]?.name === 'presupuesto_boda.xlsx' && holds(turn)) || turn; };
  assert.deepEqual(await wrong(said.afterADocument.change, kind('change')), []);
  assert.deepEqual(await wrong(said.afterADocument.another, kind('new', ({ source, from }) => source === 'words' && !from)), []);
  assert.deepEqual(await wrong(said.afterADocument.notAnother, async (message) => { const turn = await read(message, BUDGET); return turn?.kind !== 'new' || turn; }), []);
  assert.deepEqual(await wrong(said.afterADocument.neither, async (message) => { const turn = await read(message, BUDGET); return !['new', 'change'].includes(turn?.kind) || turn; }), []);
});

test('a comment about the program makes no file, whatever was answered before', async () => {
  for (const talk of [LETTER, BUDGET]) assert.deepEqual(await wrong(said.aboutThePrograms, async (message) => { const turn = await read(message, talk); return !['new', 'change'].includes(turn?.kind) || turn; }), []);
});

test('an answer to what was offered keeps the tools that make it, and a courtesy does not', () => {
  const { answer } = said.offers[1];
  for (const message of ['los dos', '1', 'dale', 'en word']) assert.ok(repliesToAnOpenAnswer(message, answer), message);
  for (const message of ['gracias', 'no, gracias', 'adiós']) assert.ok(!repliesToAnOpenAnswer(message, answer), message);
  assert.ok(!repliesToAnOpenAnswer('dale', 'La fotosíntesis ocurre en las hojas.'));
});
