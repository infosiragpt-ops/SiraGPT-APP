'use strict';

// Keep the dispatch cache and the activity trace in sync. Object order is
// irrelevant, array order and repeated occurrences are significant.
function stableSchemaKey(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableSchemaKey).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableSchemaKey(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function toolCallSignature(name, argsRaw) {
  let args = argsRaw;
  if (typeof args === 'string') {
    try { args = JSON.parse(args || '{}'); } catch { return `${name}::${argsRaw}`; }
  }
  return `${name}::${stableSchemaKey(args || {})}`;
}

module.exports = { stableSchemaKey, toolCallSignature };
