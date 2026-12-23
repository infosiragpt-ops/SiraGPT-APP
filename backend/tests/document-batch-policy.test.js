'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const policy = require('../src/config/document-batch-policy');

function server(env) {
  const script = fs.readFileSync(require.resolve('../src/config/document-batch-limits'), 'utf8');
  const target = { exports: {} };
  vm.runInNewContext(script, {
    module: target, process: { env },
    require: name => { assert.equal(name, './document-batch-policy'); return policy; },
  });
  return target.exports;
}

test('the browser policy is standalone and agrees with the unconfigured server for complete selections', () => {
  const script = fs.readFileSync(require.resolve('../src/config/document-batch-policy'), 'utf8');
  const browser = { exports: {} };
  vm.runInNewContext(script, { module: browser });
  const backend = server({});
  for (const [name, type] of [['sample.PDF', ''], ['file', 'application/msword'], ['test.odp', ''], ['data', 'text/csv; charset=utf-8'], ['other.txt', '']]) {
    for (const count of [0, 250, 251, 1000, 1001]) {
      const local = Array(count).fill({ name, type });
      const uploaded = Array(count).fill({ originalname: name, mimetype: type });
      assert.deepEqual(JSON.parse(JSON.stringify(browser.exports.validateDocumentBatch(local))),
        JSON.parse(JSON.stringify(backend.validateDocumentBatch(uploaded))));
    }
  }
});

test('deployment overrides remain on the server and explicit overrides keep their old precedence', () => {
  const backend = server({
    SIRAGPT_MAX_SIMULTANEOUS_DOCUMENTS: '5',
    SIRAGPT_MAX_PDF_DOCUMENTS: '2',
    SIRAGPT_MAX_WORD_DOCUMENTS: '80',
    SIRAGPT_MAX_PRESENTATION_DOCUMENTS: '3',
    SIRAGPT_MAX_SPREADSHEET_DOCUMENTS: '-1',
  });
  assert.deepEqual({ ...backend.DOCUMENT_FAMILY_LIMITS }, { pdf: 2, word: 5, presentation: 3, spreadsheet: 5 });
  const files = Array(3).fill({ name: 'example.pdf' });
  assert.equal(policy.validateDocumentBatch(files).ok, true);
  assert.equal(backend.validateDocumentBatch(files).code, 'pdf_document_batch_too_large');
  assert.equal(backend.validateDocumentBatch(files, { familyLimits: { pdf: 3 } }).ok, true);
  assert.equal(backend.validateDocumentBatch(files, { maxDocuments: 1 }).code, 'document_batch_too_large');
  assert.equal(backend.validateDocumentBatch(Array(6).fill({ name: 'extra.txt' })).code, 'document_batch_too_large');
  assert.equal(server({ SIRAGPT_MAX_SIMULTANEOUS_DOCUMENTS: '2000' }).MAX_SIMULTANEOUS_DOCUMENTS, 1000);
});
