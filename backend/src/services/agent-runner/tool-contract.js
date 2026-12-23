'use strict';

// Only server-owned schemas from the tool catalogue may be compiled. Never
// compile a schema supplied in a model response. Keep no global reference to
// a per-request schema and invalidate a cached check if its definition changes.
const compiled = new WeakMap();
let validator;

function getCheck(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || schema.$async) return null;
  const signature = JSON.stringify(schema);
  const known = compiled.get(schema);
  if (known?.signature === signature) return known.check;
  if (!validator) {
    const Ajv = require('ajv');
    const addFormats = require('ajv-formats');
    validator = addFormats(new Ajv({
      strict: false, strictSchema: true, strictNumbers: true, ownProperties: true, logger: false,
      addUsedSchema: false, coerceTypes: false, useDefaults: false, removeAdditional: false,
    }));
  }
  try {
    const check = validator.compile(schema);
    if (check.$async) return null;
    compiled.set(schema, { signature, check });
    return check;
  } finally {
    validator.removeSchema(schema);
  }
}

const invalid = 'ERROR: schema_invalid. Envía los argumentos como un objeto JSON completo que cumpla el esquema de la herramienta.';
const boundaries = new Set([
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'minLength', 'maxLength', 'pattern', 'format', 'minItems', 'maxItems', 'uniqueItems',
  'minProperties', 'maxProperties',
]);

// Only a keyword and a field name drawn from the definition can be reported.
// instancePath, data and AJV messages may contain private document values.
function rejection(error) {
  if (!error) return invalid;
  const field = error.schemaPath?.match(/^#\/properties\/([a-zA-Z_][a-zA-Z0-9_-]{0,63})\//)?.[1];
  const code = boundaries.has(error.keyword) ? 'coercion_rejected' : 'schema_invalid';
  return 'ERROR: ' + code + '. Revisa ' + (field ? 'el campo ' + field : 'los argumentos')
    + ' según la regla ' + error.keyword + ' del esquema.';
}

function isRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
    && !Object.hasOwn(value, '__parse_error') && !Object.hasOwn(value, '__proto__');
}

function validateArguments(tools = [], name, args) {
  try {
    if (!isRecord(args)) return invalid;
    const matches = tools.filter(t => t?.function?.name === name);
    if (tools.length && matches.length !== 1) return invalid;
    const fn = matches[0]?.function;
    // Older, pre-bound executors do not always supply parameter definitions.
    if (!fn || (!Object.hasOwn(fn, 'parameters') && !Object.hasOwn(fn, 'input_schema'))) return null;
    const schema = Object.hasOwn(fn, 'parameters') ? fn.parameters : fn.input_schema;
    const check = getCheck(schema);
    if (!check) return invalid;
    return check(args) === true ? null : rejection(check.errors?.[0]);
  } catch (_) {
    return invalid;
  }
}

// Ignore punctuation inside JSON strings, including escaped double quotes
// and runs of backslashes. Do not infer missing braces or invent payload text.
function stripTrailingCommas(source) {
  let start = 0;
  let result = '';
  const delimiter = source.includes('"') ? '"' : "'";
  let quoted = false;
  for (let i = 0; i < source.length; ++i) {
    if (quoted && source[i] === '\\') { i++; continue; }
    if (source[i] === delimiter) { quoted = !quoted; continue; }
    if (quoted || source[i] !== ',') continue;
    let j = i + 1;
    while (j < source.length && /[ \t\r\n]/.test(source[j])) j++;
    if (source[j] === '}' || source[j] === ']') {
      let left = i - 1;
      while (left >= 0 && /[ \t\r\n]/.test(source[left])) --left;
      if (left < 0 || '[{:,'.includes(source[left])) continue;
      result += source.slice(start, i);
      start = i + 1;
    }
  }
  return result + source.slice(start);
}

// JSON.parse accepts duplicate keys (last one wins) and numeric overflow
// (Infinity, later serialized to null). Validate the original token stream
// after parsing syntax. The stack is iterative and bounded, even for arrays.
function unambiguous(source) {
  const stack = [];
  for (let i = 0; i < source.length; ++i) {
    const char = source[i];
    if (char === '{' || char === '[') {
      if (stack.length >= 128) return false;
      stack.push(char === '{' ? new Set() : null);
    } else if (char === '}' || char === ']') {
      stack.pop();
    } else if (char === '"') {
      const start = i;
      while (++i < source.length && source[i] !== '"') {
        if (source[i] === '\\') ++i;
      }
      let j = i + 1;
      while (j < source.length && /[ \t\r\n]/.test(source[j])) ++j;
      if (source[j] === ':') {
        const keys = stack.at(-1);
        const name = JSON.parse(source.slice(start, i + 1));
        if (!keys || keys.has(name) || name === '__proto__') return false;
        keys.add(name);
      }
    } else if (char === '-' || (char >= '0' && char <= '9')) {
      const start = i;
      while (i + 1 < source.length && /[-+0-9eE.]/.test(source[i + 1])) i++;
      if (!Number.isFinite(Number(source.slice(start, i + 1)))) return false;
    }
  }
  return true;
}

function isSinglePath(args) {
  return isRecord(args) && Object.keys(args).length === 1
    && typeof args.path === 'string' && args.path.trim().length > 0;
}

function readArguments(raw, { singlePathRepair = false } = {}) {
  if (typeof raw !== 'string' && !isRecord(raw)) return null;
  let text = typeof raw === 'string' ? raw.trim() : JSON.stringify(raw, (_key, value) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('number');
    if (['function', 'undefined', 'symbol'].includes(typeof value)) throw new TypeError('value');
    return value;
  });
  let args;
  try {
    args = JSON.parse(text);
  } catch (_) {
    const fenced = /^\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}$/i.exec(text);
    text = stripTrailingCommas(fenced ? fenced[1] : text);
    try { args = JSON.parse(text); }
    catch (_) { return null; }
    if (singlePathRepair && !isSinglePath(args)) return null;
  }
  return isRecord(args) && unambiguous(text) ? args : null;
}

// Capture structural errors before compatibility adapters can turn a scalar,
// a truncated write or invalid JSON into a different, apparently valid call.
function prepareToolArguments(calls, rejected, turn) {
  return calls.map((call, index) => {
    const name = call?.function?.name;
    if (typeof name !== 'string' || !name.trim()) return null;
    let args;
    try {
      const raw = call.function.arguments;
      args = readArguments(raw);
      // A complete, single path in a read can lack its last brace. Never
      // infer a missing quote, a path fragment or an argument for a write.
      if (!args && (name === 'list_files' || name === 'read_file')
          && typeof raw === 'string' && raw.trimEnd().endsWith('"')) {
        const pathOnly = readArguments(raw + '}');
        if (isSinglePath(pathOnly)) args = pathOnly;
      }
    } catch (_) { args = null; }
    const id = String(call.id || 'invalid_' + turn + '_' + index).trim() || 'invalid_' + turn + '_' + index;
    if (!args) rejected.add(id);
    return {
      ...call,
      ...(!args ? { id } : {}),
      function: { ...call.function, arguments: JSON.stringify(args || {}) },
    };
  }).filter(Boolean);
}

module.exports = { validateArguments, prepareToolArguments, readArguments, stripTrailingCommas };
