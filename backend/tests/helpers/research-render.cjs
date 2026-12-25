'use strict';

// Isolated process only. Keep production parsing, renderer, validators and
// SSE frames. No model, previous chat, object storage or network is needed.
const path = require('node:path');
const { documentApp } = require('./document-chat-http.cjs');
const src = path.join(__dirname, '../../src/services');

function replace(rel, exports) {
  const file = require.resolve(path.join(src, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

function renderApp(directory, report = () => {}) {
  const saved = new Map();
  const meta = [];
  replace('agents/task-tools', {
    saveArtifact: file => {
      const id = (saved.size + 1).toString(16).padStart(16, '0');
      saved.set(id, file);
      return { id, downloadUrl: '/api/agent/artifact/' + id };
    },
    INTERNAL: {}, // read when the task routes are loaded
  });
  replace('document-pipeline/content/parse-document-request', { parseDocumentRequest: async () => null });
  replace('document-pipeline/content', {
    ...require('../../src/services/document-pipeline/content'),
    generateSpreadsheetContent: async () => { meta.push('asked-for-sheet'); return app.control.sheet || null; },
    generateSectionContent: async () => { meta.push('asked-for-sections'); return []; },
  });
  const { streamAdvancedDocumentPipeline } = require('../../src/services/document-pipeline/advanced-document-pipeline');
  const app = documentApp(report);
  app.control.decline = true;
  app.control.render = async function* (args) {
    for await (const event of streamAdvancedDocumentPipeline({ ...args, outputDir: directory, telemetryDir: directory })) {
      if (event.type === 'error') meta.push(event.error);
      yield event;
    }
  };
  return { ...app, saved, meta };
}

module.exports = { renderApp };
