'use strict';

const { load } = require('cheerio');
const PizZip = require('pizzip');
const { sourceLink, findingOrReason } = require('./research-evidence');

function normalize(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}
function sameText(a, b) {
  return normalize(a) === normalize(b);
}
function externalTargets(zip, part) {
  const $ = xml(zip, part);
  return new Map($('Relationship[TargetMode="External"]').toArray().map(r => [$(r).attr('Id'), $(r).attr('Target')]));
}
function xml(zip, name) {
  return load(zip.file(name).asText(), { xml: true });
}
function wordChecks(zip, { title, sections, researchSources: sources }) {
  const $ = xml(zip, 'word/document.xml');
  const paragraphs = $('w\\:body > w\\:p').toArray();
  const byStyle = name => paragraphs.filter(p => $(p).find('w\\:pStyle').attr('w:val') === name);
  const headings = byStyle('Heading1');
  const rows = $('w\\:tbl').first().find('w\\:tr').toArray().slice(1);
  const targets = externalTargets(zip, 'word/_rels/document.xml.rels');
  return {
    approvedTitle: sameText($(byStyle('Title')[0]).text(), title),
    approvedOutline: sections.every((section, i) => sameText($(headings[i]).text(), section)),
    evidenceMatrix: rows.length === sources.length && sources.every((s, i) => {
      const cells = $(rows[i]).find('w\\:tc');
      return sameText(cells.first().text(), '[' + s.label + '] ' + s.title)
        && sameText(cells.last().text(), findingOrReason(s));
    }),
    sourceLinks: targets.size === sources.filter(sourceLink).length && sources.every(s => {
      const ref = paragraphs.find(p => normalize($(p).text()).startsWith('[' + s.label + '] ' + normalize(s.title)));
      const href = sourceLink(s);
      return !!ref && (!href || targets.get($(ref).find('w\\:hyperlink').attr('r:id')) === href);
    }),
  };
}
function deckChecks(zip, { title, sections, outlineApproved, slidePlan, researchSources: sources }) {
  const { manifest, slides } = slidePlan;
  const slide = n => xml(zip, 'ppt/slides/slide' + n + '.xml');
  const offset = manifest.includeAgenda ? 3 : 2;
  const pages = slides.map((s, i) => slide(i + offset));
  const notes = normalize(xml(zip, 'ppt/notesSlides/notesSlide1.xml').root().text());
  const bibliography = manifest.includeReferences ? slide(manifest.totalSlides) : null;
  const targets = bibliography ? externalTargets(zip, 'ppt/slides/_rels/slide' + manifest.totalSlides + '.xml.rels') : null;
  return {
    approvedTitle: sameText(slide(1)('a\\:t').first().text(), title),
    approvedOutline: pages.length === manifest.contentSlides
      && (!outlineApproved || sections.length === pages.length)
      && pages.every(($, i) => sameText($('a\\:t').first().text(), outlineApproved ? sections[i] : slides[i].title)),
    visibleCitations: pages.every(($, i) => {
      const labels = slides[i].sourceCitations || [];
      const parts = $('a\\:t').toArray().map(t => normalize($(t).text()));
      const footer = parts.find(text => text.startsWith('Evidencia: '));
      const body = parts.filter(text => text !== footer).join(' ');
      return labels.length > 0 && labels.every(label => sources.some(s => '[' + s.label + ']' === label)
        && body.includes(label) && footer?.includes(label));
    }),
    sourceLinks: (!targets || targets.size === sources.filter(sourceLink).length) && sources.every(s => {
      const id = '[' + s.label + ']';
      if (!notes.includes(id + ' ' + normalize(s.title))) return false;
      const href = sourceLink(s);
      if (href && !notes.includes(href)) return false;
      if (!bibliography) return true;
      const shape = bibliography('p\\:sp').toArray().find(p => normalize(bibliography(p).text()).startsWith(id + ' '));
      const link = bibliography(shape).find('a\\:hlinkClick').attr('r:id');
      return !!shape && (!href || targets.get(link) === href);
    }),
  };
}

// Audit the OOXML we will actually hand out, independently of the planner
// or HTML preview. A good aggregate layout score cannot waive missing data.
function auditResearchPackage(plan, buffer) {
  try {
    const zip = new PizZip(buffer);
    return plan.format === 'docx' ? wordChecks(zip, plan) : deckChecks(zip, plan);
  } catch {
    return { researchPackage: false };
  }
}
module.exports = { auditResearchPackage };
