'use strict';

const { publicAddress } = require('../services/web/public-target');
const { readable } = require('../services/agents/web-search/result-identity');
const { WEB_ADDRESS } = require('../orchestration/web-address');

/**
 * Metadata of a message copied into another chat («Guardar en mi cuenta» on a
 * share). A transcription handed off to the background («te aviso aquí»)
 * belongs to the chat that asked for it: its result and its «Detener» stay
 * there. The copy keeps the words and is marked (`mediaDeliveryCopy`), so it
 * never waits on, or stops, another chat's work. Same rule as the client's
 * branch copy (lib/chat/branch-metadata.ts withoutMediaDeliveryState).
 */

const STATE_FIELDS = new Set(['mediaDeliveryHandoff', 'mediaDeliveryAmended', 'mediaDeliveryChanges']);
const STOP_REASONS = new Set(['media_delivery_handoff', 'media_delivery_amended']);

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cleanRecord(record) {
  const carried = Object.keys(record).some(key => STATE_FIELDS.has(key)) || STOP_REASONS.has(record.stoppedReason);
  if (!carried) return record;
  const clean = Object.fromEntries(Object.entries(record).filter(([key]) => !STATE_FIELDS.has(key)
    && !(key === 'stoppedReason' && STOP_REASONS.has(record.stoppedReason))));
  return { ...clean, mediaDeliveryCopy: true };
}

/** The metadata as given (object or JSON string), without the original chat's pending transcription. */
function withoutMediaDeliveryState(metadata) {
  if (isPlainRecord(metadata)) return cleanRecord(metadata);
  if (typeof metadata !== 'string') return metadata;
  let parsed;
  try { parsed = JSON.parse(metadata); } catch (_) { return metadata; }
  if (!isPlainRecord(parsed)) return metadata;
  const clean = cleanRecord(parsed);
  return clean === parsed ? metadata : JSON.stringify(clean);
}

function parsedJson(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

// A shared attachment is a label. No capability to load the original file,
// provider identifier, storage path, OCR text, long-paste preview or binary.
function sharedFiles(value) {
  const files = parsedJson(value);
  if (!Array.isArray(files)) return null;
  const labels = [];
  for (const file of files) {
    if (!isPlainRecord(file)) continue;
    const label = file.originalName || file.name;
    if (typeof label !== 'string') continue;
    const name = readable(label.split(/[?#]/, 1)[0].split(/[/\\]/).pop(), 255);
    if (!name || name === '.' || name === '..') continue;
    const mimeType = file.mimeType || file.type;
    labels.push({
      name, originalName: name,
      ...(typeof mimeType === 'string' && /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(mimeType) ? { mimeType } : {}),
      ...(Number.isSafeInteger(file.size) && file.size >= 0 ? { size: file.size } : {}),
    });
  }
  return labels.length ? labels : null;
}

function publicExcerpt(text, length) {
  return typeof text !== 'string' ? '' : readable(text
    .replace(WEB_ADDRESS, link => /[?#]/.test(link) || !publicAddress(link) ? '[URL]' : link)
    .replace(/(^|[\s?&;])[^?&;\s=]+=[^\s]+/gu, '$1[…]'), length);
}

function sharedSource(value) {
  const row = isPlainRecord(value) ? value : {};
  // Links with parameters may identify a private document. Never substitute
  // a shorter destination or relay a title/snippet echoing a hidden link.
  const link = !row.urlWithheld && typeof row.url === 'string' && !/[?#]/.test(row.url) && publicAddress(row.url);
  const domain = link ? link.hostname.replace(/^www\./, '') : '';
  return {
    ...(link ? { url: link.href, domain, title: publicExcerpt(row.title, 240) || domain, snippet: publicExcerpt(row.snippet, 600) }
      : { url: '', urlWithheld: true, title: '', snippet: '' }),
    ...(Number.isSafeInteger(row.readerIndex) && row.readerIndex > 0 && row.readerIndex <= 100 ? { readerIndex: row.readerIndex } : {}),
    ...(typeof row.contextIncluded === 'boolean' ? { contextIncluded: row.contextIncluded } : {}),
    ...(typeof row.truncated === 'boolean' ? { truncated: row.truncated } : {}),
    ...(['verified', 'unverified', 'inferred'].includes(row.confidence) ? { confidence: row.confidence } : {}),
  };
}

// Match the URL precedence and ordering used by lib/chat/research-links.
// Deduplicate before withholding parameters: two different records may have
// the same path. Never include the paper's abstract or the provider payload.
function sharedResearchReferences(records) {
  const sources = [];
  const seen = new Set();
  for (const row of records.slice(0, 100)) {
    if (!isPlainRecord(row)) continue;
    const doi = typeof row.doi === 'string' ? row.doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '') : '';
    const resolver = /^10\.\d{4,9}\/[^\s?#\\]+$/i.test(doi) ? 'https://doi.org/' + doi : '';
    const target = publicAddress(row.url) || publicAddress(row.htmlUrl) || publicAddress(resolver) || publicAddress(row.pdfUrl);
    if (!target || seen.has(target.href)) continue;
    seen.add(target.href);
    sources.push(sharedSource({ url: target.href, title: row.title }));
  }
  return sources;
}

// Public GET and import use this same allowlist. Private memories, search
// queries, turn keys, tool state and future fields are not transcript data.
function sharedMetadata(value) {
  const row = parsedJson(value);
  if (!isPlainRecord(row)) return null;
  const result = {};
  if (withoutMediaDeliveryState(row).mediaDeliveryCopy === true) result.mediaDeliveryCopy = true;
  if (row.stoppedByUser === true) {
    result.stoppedByUser = true;
    if (typeof row.stoppedEmpty === 'boolean') result.stoppedEmpty = row.stoppedEmpty;
  }
  if (Array.isArray(row.webSources)) result.webSources = row.webSources.slice(0, 100).map(sharedSource);
  const isResearch = row.kind === 'research' || row.source === 'agentic-search';
  if (!result.webSources?.length && isResearch && Array.isArray(row.selectedSources)) {
    result.webSources = sharedResearchReferences(row.selectedSources);
  }
  const coverage = row.webSearchMeta?.readerCoverage;
  if (isPlainRecord(coverage)) {
    const { requested, fetched, partial, skipped } = coverage;
    if ([requested, fetched, partial, skipped].every(n => Number.isSafeInteger(n) && n >= 0)
      && requested && fetched === (result.webSources?.length || 0) && fetched + skipped <= requested && partial <= fetched) {
      result.webSearchMeta = { readerCoverage: { requested, fetched, partial, skipped } };
    }
  }
  return Object.keys(result).length ? result : null;
}

module.exports = { withoutMediaDeliveryState, sharedFiles, sharedMetadata };
