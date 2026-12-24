'use strict';

const { createHash } = require('node:crypto');
const { sourceBody } = require('./source-blocks');

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function tableRows(block) {
  return [block.headers, ...block.rows].map(row => row.map(String));
}

// Hash the planned data separately from the bytes actually read back from
// the package. A ZIP, a table count or a list of keywords cannot prove
// that the cells stayed in the same rows and columns.
function expectedContent(plan, htmlSections) {
  if (plan.sourceContent && plan.format === 'docx') {
    const items = sourceBody(plan).flatMap(block => {
      if (block.type === 'table') return [tableRows(block)];
      if (block.type === 'code') return block.text.split('\n');
      return [block.text];
    });
    // A direct conversion has no generated date, preamble or table of
    // contents. Attachments can add their own material before the source.
    const withReferences = Boolean(plan.referenceFiles?.length || plan.researchEvidenceTable?.rows?.length);
    if (withReferences) items.unshift('Contenido');
    return { bodyDigest: digest([plan.title, ...items]), bodyCount: items.length, withReferences };
  }
  if (plan.sourceContent && htmlSections) {
    const items = [['h1', plan.title]];
    const tables = [];
    const tags = { heading: 'h3', bullet: 'li', note: 'blockquote', code: 'pre' };
    for (const section of htmlSections) {
      items.push(['h2', section.heading]);
      for (const b of section.blocks) {
        if (b.type === 'table') {
          tables.push(tableRows(b));
          items.push(['table', tables.at(-1)]);
        } else items.push([tags[b.type] || 'p', b.text]);
      }
    }
    return { bodyDigest: digest(items), tablesDigest: digest(tables) };
  }
  if (plan.researchReport || plan.qualityTargets?.professionalBlueprint
    || plan.formulaBlocks?.length || plan.researchEvidenceTable) return {};
  const blocks = plan.sourceContent ? sourceBody(plan) : (plan.blocks || []);
  const tables = blocks.map(b => b.type === 'table' ? b : b.table).filter(Boolean);
  return tables.length ? { tablesDigest: digest(tables.map(tableRows)) } : {};
}

function readWordContent(xml, expected) {
  if (!expected.bodyDigest && !expected.tablesDigest) return {};
  const $ = require('cheerio').load(xml, { xml: true });
  const body = $('w\\:body').children('w\\:p,w\\:tbl').toArray();
  const text = node => $(node).find('w\\:t').text();
  const table = node => $(node).children('w\\:tr').toArray()
    .map(row => $(row).children('w\\:tc').toArray().map(text));
  if (expected.bodyDigest) {
    const nodes = expected.withReferences && body.length > expected.bodyCount
      ? [body[0], ...body.slice(-expected.bodyCount)] : body;
    const items = nodes.map(node => node.name === 'w:tbl' ? table(node) : text(node));
    return { intactBody: digest(items) === expected.bodyDigest };
  }
  const tables = body.filter(node => node.name === 'w:tbl').map(table);
  return { intactRows: digest(tables) === expected.tablesDigest };
}

function readHtmlContent(html, expected) {
  if (!expected.tablesDigest && !expected.bodyDigest) return {};
  const $ = require('cheerio').load(html);
  const tables = $('table').toArray().map(table => $(table).find('tr').toArray()
    .map(row => $(row).children('th,td').toArray().map(cell => $(cell).text())));
  const checks = { intactRows: digest(tables) === expected.tablesDigest };
  if (expected.bodyDigest) {
    let table = 0;
    const items = $('main').find('h1,h2,h3,p,li,blockquote,pre,table').toArray().map(node =>
      [node.name, node.name === 'table' ? tables[table++] : $(node).text()]);
    checks.intactBody = digest(items) === expected.bodyDigest;
  }
  return checks;
}

module.exports = { expectedContent, readWordContent, readHtmlContent };
