'use strict';

// A second Node reporter complements the full CI log. Only emit the path of
// the test and its declaration line. Test names, snapshots, messages, stdout
// and error objects may contain fixture contents or arbitrary workflow text.
const path = require('node:path');

module.exports = async function* annotateFailures(events) {
  const seen = new Set();
  for await (const { type, data } of events) {
    if (type !== 'test:fail' || !data || data.todo || data.skip || !data.file) continue;
    const file = path.relative(process.cwd(), data.file);
    if (!/^tests\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.test\.js$/.test(file)) continue;
    const line = Number.isSafeInteger(data.line) && data.line > 0 ? data.line : 1;
    const location = file + ':' + line;
    if (seen.has(location)) continue;
    seen.add(location);
    yield `::error file=backend/${file},line=${line},title=Backend test failed::${location}\n`;
  }
};
