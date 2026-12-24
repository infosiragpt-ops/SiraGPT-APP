'use strict';

// Shared by the text sandbox and Coding. A numbered match is always literal
// and one-based. Overlapping starts count when selecting a single occurrence.
// Replace-all works left to right on non-overlapping spans of the ORIGINAL.
const MAX_OCCURRENCE = 100_000;
const MAX_BYTES = 50 * 1024 * 1024;

function literalEdit(source, find, replacement, { occurrence, replaceAll = false, maxBytes = MAX_BYTES } = {}) {
  function failure(reason, occurrences = 0) {
    return { ok: false, reason, occurrences, strategy: occurrences ? 'exact' : 'none' };
  }
  if (typeof source !== 'string' || typeof find !== 'string' || !find.length ||
      typeof replacement !== 'string' || typeof replaceAll !== 'boolean' ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 ||
      (occurrence !== undefined && (replaceAll || !Number.isSafeInteger(occurrence) ||
        occurrence <= 0 || occurrence > MAX_OCCURRENCE))) return failure('invalid_selection');
  if ([find, replacement].some(s => /[\uD800-\uDFFF]/u.test(s) || s.includes('\0'))) return failure('not_text');

  const start = source.indexOf(find);
  if (start < 0) return failure('not_found');
  const size = Buffer.byteLength(source);
  const difference = Buffer.byteLength(replacement) - Buffer.byteLength(find);
  let selected = start;
  let count = 1;
  if (replaceAll) {
    for (let at = source.indexOf(find, start + find.length); at >= 0; at = source.indexOf(find, at + find.length)) {
      count++;
      if (count > MAX_OCCURRENCE || size + count * difference > maxBytes) return failure('edit_too_large');
    }
  } else if (occurrence !== undefined) {
    for (let i = 1; i < occurrence; i++) {
      selected = source.indexOf(find, selected + 1);
      if (selected < 0) return failure('occurrence_not_found', i);
    }
  } else {
    let at = start;
    while ((at = source.indexOf(find, at + 1)) >= 0) {
      count++;
      if (count > MAX_OCCURRENCE) return failure('edit_too_large');
    }
    if (count !== 1) return failure('ambiguous', count);
  }
  if (size + count * difference > maxBytes) return failure('edit_too_large');
  const next = replaceAll
    ? source.replaceAll(find, () => replacement)
    : source.slice(0, selected) + replacement + source.slice(selected + find.length);
  return { ok: true, next, strategy: 'exact', occurrences: count };
}

module.exports = { literalEdit, MAX_OCCURRENCE };
