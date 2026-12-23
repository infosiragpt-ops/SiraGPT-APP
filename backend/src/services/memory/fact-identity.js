'use strict';

const crypto = require('node:crypto');

function fold(text) {
  return String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
}

// A whole address is an exact identifier. Folding is useful for prose, but
// paths and query values can refer to distinct resources solely by case.
function linkText(value) {
  const text = String(value || '').trim();
  return /^https?:\/\/\S+$/i.test(text) ? text : null;
}

function factKey(text) {
  const link = linkText(text);
  return link ? 'url\0' + link : fold(text);
}

function digest(key) {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
}

function contentHash(text) {
  return digest(factKey(text));
}

// Before shared identities, the optional vector sink wrote an extra row
// with a different digest. Use this only to identify an exact legacy copy.
function legacyVectorHash(text) {
  return crypto.createHash('sha256')
    .update(String(text || '').trim().toLowerCase().replace(/\s+/g, ' ')).digest('hex');
}

// A confirmed single-item removal is narrower than a fuzzy match. In
// particular, do not remove a longer note or a different-case URL.
function sameText(a, b) {
  const normalized = value => String(value || '').replace(/\s+/g, ' ').trim();
  return !!a && !!b && normalized(a) === normalized(b);
}

module.exports = { sameText, fold, linkText, factKey, digest, contentHash, legacyVectorHash };
