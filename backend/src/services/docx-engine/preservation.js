'use strict';

const X = require('./xml-scan');
const { XMLValidator } = require('fast-xml-parser');

const MAX_COMPARISONS = 4_000_000;
const MAIN = 'word/document.xml';

// Exact LCS. Trim common ends, index only matching pairs and update the
// increasing subsequence in reverse row order (Hunt–Szymanski). A long
// insertion and two entirely disjoint stories both cost linear time.
// A dense, unresolved middle must never masquerade as zero changes.
function diffCount(a, b) {
  const n = a.length;
  const m = b.length;
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let ae = n;
  let be = m;
  while (ae > prefix && be > prefix && a[ae - 1] === b[be - 1]) { ae--; be--; }
  const locations = new Map();
  for (let i = prefix; i < be; i++) {
    const key = b[i];
    if (!locations.has(key)) locations.set(key, []);
    locations.get(key).push(i);
  }
  let pairs = 0;
  for (let i = prefix; i < ae; i++) {
    pairs += locations.get(a[i])?.length || 0;
    if (pairs > MAX_COMPARISONS) return { complete: false, changed: null, removed: null, added: null };
  }
  const tails = [];
  for (let i = prefix; i < ae; i++) {
    const hits = locations.get(a[i]);
    if (!hits) continue;
    for (let j = hits.length - 1; j >= 0; j--) {
      const pos = hits[j];
      let low = 0;
      let high = tails.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (tails[mid] < pos) low = mid + 1; else high = mid;
      }
      tails[low] = pos;
    }
  }
  const common = prefix + n - ae + tails.length;
  return { complete: true, removed: n - common, added: m - common, changed: Math.max(n, m) - common };
}

function paragraphSignatures(xml, root = X.scan(xml)) {
  return X.descendants(root, 'w:p').map(p => X.outerXml(xml, p));
}

// Preserve element order and all attribute values. Attribute order has no
// meaning in XML. Never sort the children, omit revision data or rely on a
// regex looking for the last closing section tag.
function sectionSignature(xml, node) {
  const attrs = X.attributes(xml, node);
  const contents = [];
  let position = node.openEnd;
  for (const child of node.children) {
    const text = xml.slice(position, child.start);
    if (text.trim()) contents.push(text);
    contents.push(sectionSignature(xml, child));
    position = child.end;
  }
  const tail = xml.slice(position, node.closeStart);
  if (tail.trim()) contents.push(tail);
  return [node.name, attrs, contents];
}

// A reorder retains more identical paragraphs as a multiset than can be
// matched in order. Treat duplicates by occurrence, never by Set membership.
function reordered(before, after, diff) {
  const remaining = new Map();
  for (const text of before) remaining.set(text, (remaining.get(text) || 0) + 1);
  let common = 0;
  for (const text of after) {
    const count = remaining.get(text);
    if (count) {
      remaining.set(text, count - 1);
      common++;
    }
  }
  return common > before.length - diff.removed;
}

// An insertion cannot move an unchanged unique paragraph backwards or
// by more than the growth. Compare stable anchors, not their absolute IDs.
// When explicit tool-authorized deletions occurred, surviving unique anchors
// must still stay in strict document order and shift left by at most maxDeletions.
function displaced(before, after, maxDeletions = 0) {
  const positions = list => {
    const map = new Map();
    list.forEach((p, i) => map.set(p, map.has(p) ? null : i));
    return map;
  };
  const original = positions(before), current = positions(after);
  let delta = 0;
  let prevJ = -1;
  const maxShift = Math.max(0, after.length - before.length + maxDeletions);
  for (const [p, i] of original) {
    const j = current.get(p);
    if (i == null || j == null) continue;
    if (maxDeletions > 0) {
      if (j <= prevJ || j - i < -maxDeletions || j - i > maxShift) return true;
      prevJ = j;
    } else {
      if (j - i < delta || j - i > after.length - before.length) return true;
      delta = j - i;
    }
  }
  return false;
}

function inspect(xml, main) {
  const root = X.scan(xml);
  if (root.children.length !== 1 || (main && !X.child(root.children[0], 'w:body')))
    throw new Error('unrecognized_story');
  const signatures = paragraphSignatures(xml, root);
  const markers = [];
  const sections = [];
  const counts = [];
  let paragraphs = 0;
  let populated = 0;
  let inSection = 0;
  X.walk(root, node => {
    if (node.name === 'w:p') {
      paragraphs++;
      inSection++;
      if (X.descendants(node, 'w:t').some(t => X.innerXml(xml, t).trim())) populated++;
    }
    if (node.name === 'w:sectPr') {
      sections.push(JSON.stringify([node.parent.name, sectionSignature(xml, node)]));
      counts.push(inSection);
      inSection = 0;
      return false;
    }
    if (['w:footnote', 'w:endnote', 'w:comment'].includes(node.name))
      markers.push({ offset: paragraphs, xml: X.startTag(xml, node) });
    if (['w:numPr', 'w:pageBreakBefore', 'w:bookmarkStart', 'w:bookmarkEnd', 'w:commentRangeStart',
      'w:commentRangeEnd', 'w:footnoteReference', 'w:endnoteReference', 'w:hyperlink', 'w:drawing',
      'w:object', 'w:instrText', 'w:fldChar', 'w:fldSimple'].includes(node.name) ||
      (node.name === 'w:br' && ['column', 'page'].includes(X.attr(xml, node, 'w:type')))) {
      markers.push({ offset: paragraphs, xml: ['w:hyperlink', 'w:fldSimple'].includes(node.name)
        ? X.startTag(xml, node) : X.outerXml(xml, node) });
    }
    return true;
  });
  counts.push(inSection);
  return { signatures, paragraphs, populated, sections, counts, markers };
}

function compareStories(before, after, { name = MAIN, allowSectionChange = false, exactProof = false,
  allowAddedMarkers = false, allowedDeletions = null } = {}) {
  const a = inspect(before, name === MAIN);
  const b = inspect(after, name === MAIN);
  const diff = diffCount(a.signatures, b.signatures);
  const result = reason => ({ diff, reason });
  if (!diff.complete) return result('incomplete_diff');
  // Cover and structural plans must attest the entire remaining XML
  // against an exact, previously resolved boundary.
  if (exactProof) return result(null);
  if (a.sections.length !== b.sections.length ||
      (!allowSectionChange && a.sections.some((section, i) => section !== b.sections[i])))
    return result('section_changed');
  const delParas = Math.max(0, Number(allowedDeletions?.paragraphs) || 0);
  const delPopulated = Math.max(0, Number(allowedDeletions?.populated) || 0);
  const allowRemovedMarkers = Boolean(allowedDeletions?.allowRemovedMarkers);
  if (delParas === 0 && delPopulated === 0) {
    if ((b.paragraphs < a.paragraphs || b.populated < a.populated ||
      a.counts.some((count, i) => count > b.counts[i]))) return result('paragraph_loss');
  } else {
    const paraLoss = Math.max(0, a.paragraphs - b.paragraphs);
    const popLoss = Math.max(0, a.populated - b.populated);
    const sectionLoss = a.counts.reduce((sum, count, i) => sum + Math.max(0, count - (b.counts[i] ?? 0)), 0);
    if (b.paragraphs === 0 || paraLoss > delParas || popLoss > delPopulated || sectionLoss > delParas) {
      return result('paragraph_loss');
    }
  }
  if ((reordered(a.signatures, b.signatures, diff) || displaced(a.signatures, b.signatures, delParas))) return result('paragraph_order');
  // A new paragraph may shift a list, field or image. Preserve its identity,
  // order and relative position within the number of inserted paragraphs.
  {
    let k = 0;
    const growth = b.paragraphs - a.paragraphs;
    let shift = 0;
    const maxRightShift = Math.max(0, growth + delParas);
    for (const marker of a.markers) {
      if (allowRemovedMarkers) {
        let found = -1;
        for (let j = k; j < b.markers.length; j += 1) {
          if (b.markers[j].xml === marker.xml &&
              b.markers[j].offset >= marker.offset - delParas &&
              b.markers[j].offset <= marker.offset + maxRightShift) {
            found = j;
            break;
          }
        }
        if (found === -1) continue;
        k = found + 1;
        continue;
      }
      if (allowAddedMarkers) while (k < b.markers.length && b.markers[k].xml !== marker.xml) k++;
      const next = b.markers[k++];
      if (!next || marker.xml !== next.xml || next.offset < marker.offset + shift ||
          next.offset > marker.offset + growth) return result('structure_changed');
      shift = next.offset - marker.offset;
    }
    if (!allowAddedMarkers && !allowRemovedMarkers && k !== b.markers.length) return result('structure_changed');
  }
  return result(null);
}

// The general agent has no trusted patch ledger. A change of ZIP packaging,
// a different metadata entry or a missing story is insufficient evidence.
function checkRunnerDocx(a, b) {
  let changed = false;
  const failure = reason => ({ passed: false, reason });
  if (!a.file(MAIN) || !b.file(MAIN)) return failure('invalid_office_package');
  for (const [name, item] of Object.entries(a.files)) {
    if (item.dir) continue;
    const out = b.file(name);
    if (!out) return failure('word_part_missing');
    if (item.asNodeBuffer().equals(out.asNodeBuffer())) continue;
    if (/^word\/(?:document|header\d*|footer\d*|endnotes|footnotes)\.xml$/.test(name)) {
      const before = item.asText();
      const after = out.asText();
      if (XMLValidator.validate(before) !== true || XMLValidator.validate(after) !== true) return failure('invalid_office_package');
      const { reason, diff } = compareStories(before, after, { name });
      if (reason) return failure(reason);
      const { tableShape } = require('./table-proof');
      if (tableShape(before) !== tableShape(after)) return failure('table_changed');
      if (diff.changed) changed = true;
    } else if (!name.startsWith('docProps/')) return failure('word_resource_changed');
  }
  if (Object.keys(b.files).some(name => !b.files[name].dir && !a.file(name))) return failure('word_part_added');
  return changed ? { passed: true, scope: 'word_structure_and_paragraph_delta' } : failure('unchanged_document_content');
}

module.exports = { diffCount, paragraphSignatures, compareStories, checkRunnerDocx };
