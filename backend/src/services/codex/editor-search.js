'use strict';

const { EDITOR_MAX_BYTES, listEditorFiles, protectedEditorPath, sanitizeRelPath } = require('./editor-file-contract');

const sources = new Set(('js cjs mjs jsx ts tsx mts cts vue svelte astro css scss sass less html htm json jsonc yaml yml toml ' +
  'md mdx rst txt graphql gql prisma sql xml svg py pyi sh bash java kt kts gradle c h cpp cc hpp cs go rs php rb swift ' +
  'lua dart scala ex exs erl clj r ps1 tf proto ipynb tex').split(' '));
const ignored = new Set(['node_modules', 'build', 'dist', 'coverage', 'vendor', 'target', '__pycache__']);
const hidden = /(?:^|[\/_.-])(?:credentials?|secrets?|passwords?|tokens?|private.?key|api.?keys?|id_rsa)(?:[\/_.-]|$)/i;
const forbidden = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u;
const busy = new Set();

function searchable(path) {
  if (!sanitizeRelPath(path) || protectedEditorPath(path) || hidden.test(path)) return false;
  const parts = path.toLowerCase().split('/');
  if (parts.some(part => part.startsWith('.') || ignored.has(part))) return false;
  const name = parts.at(-1);
  if (/^(?:package-lock\.json|pnpm-lock\.yaml)$|\.min\.[^.]+$/.test(name)) return false;
  return ['makefile', 'dockerfile', 'procfile', 'gemfile'].includes(name) ||
    (name.includes('.') && sources.has(name.split('.').at(-1)));
}

function searchRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['query', 'filter', 'matchCase', 'wholeWord'].includes(key))) return null;
  const { query, matchCase = false, wholeWord = false, filter = '' } = body;
  if (typeof query !== 'string' || !query.trim() || query.length > 128 || forbidden.test(query) ||
      typeof filter !== 'string' || filter.length > 128 || forbidden.test(filter) ||
      typeof matchCase !== 'boolean' || typeof wholeWord !== 'boolean') return null;
  return { query, filter: filter.trim().toLowerCase(), matchCase, wholeWord };
}

function context(value) {
  if (typeof value !== 'string' || value.length > 56) throw Error('invalid_search_context');
  return value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ');
}

function projectHits(output, paths, { query, matchCase }) {
  const allowed = new Set(paths);
  const { scanned, skipped, truncated, hits } = output || {};
  if (output?.ok !== true || !Array.isArray(hits) || hits.length > 150 || typeof truncated !== 'boolean' ||
      !Number.isInteger(scanned) || !Number.isInteger(skipped) || scanned < 0 || skipped < 0 ||
      scanned + skipped > paths.length || (!truncated && scanned + skipped !== paths.length)) {
    throw Error('invalid_search_response');
  }
  const literal = new RegExp('^(?:' + query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')$', matchCase ? 'u' : 'iu');
  const revisions = new Map(), seen = new Set();
  const result = hits.map(entry => {
    const { path, revision, row, column, match, before, after } = entry;
    const id = JSON.stringify([path, row, column]);
    if (!allowed.has(path) || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) ||
        (revisions.has(path) && revisions.get(path) !== revision) || seen.has(id) ||
        ![row, column].every(n => Number.isInteger(n) && n > 0 && n <= EDITOR_MAX_BYTES) ||
        typeof match !== 'string' || match.length !== query.length || forbidden.test(match) ||
        !literal.test(match)) {
      throw Error('invalid_search_hit');
    }
    revisions.set(path, revision);
    seen.add(id);
    const hit = { path, revision, row, column, match };
    if (before !== undefined || after !== undefined) {
      hit.before = context(before);
      hit.after = context(after);
    }
    return hit;
  });
  if (revisions.size > scanned) throw Error('invalid_search_count');
  return { hits: result, scanned, skipped, truncated };
}

// The managed runner has sole filesystem access. Enumerate the owner's
// Git-visible files here. Never accept an arbitrary path list from a caller.
async function searchProject(runner, projectId, input) {
  if (busy.has(projectId)) throw Object.assign(Error('search_busy'), { code: 'search_busy' });
  busy.add(projectId);
  try {
    const listing = await listEditorFiles(runner, projectId, { timeoutMs: 8000 });
    if (!listing) throw Error('search_list_failed');
    const { filter, ...query } = input;
    const eligible = listing.files.filter(p => searchable(p) && p.toLowerCase().includes(filter));
    const paths = eligible.slice(0, 500);
    const result = paths.length
      ? projectHits(await runner.searchEditorFiles(projectId, { ...query, paths }), paths, query)
      : { hits: [], scanned: 0, skipped: 0, truncated: false };
    return { ...result, truncated: result.truncated || listing.truncated || eligible.length > paths.length };
  } finally { busy.delete(projectId); }
}

module.exports = { searchRequest, searchProject };
