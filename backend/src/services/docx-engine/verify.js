'use strict';

/**
 * Verification of an edited package before it is delivered:
 *   1. structural: every ZIP entry outside the edited parts is byte-identical;
 *      edited parts are well-formed XML.
 *   2. diff: which paragraphs/rows changed, compared with what the ops touched.
 *   3. render: LibreOffice renders the result; page count vs the original and
 *      every value the model says it wrote is visible in the rendered text.
 * Returns { ok, issues[], report } — issues are Spanish, actionable sentences
 * the agent receives to self-correct.
 */

const { XMLValidator } = require('fast-xml-parser');
const X = require('./xml-scan');
const { resolveCellClaims, tableShape } = require('./table-proof');
const { assertBoundedOfficePackage } = require('../document-editing/edit-output-proof');

function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

const { diffCount, paragraphSignatures, compareStories } = require('./preservation');

function normalizeText(text) {
  return String(text || '')
    .toLocaleLowerCase('es')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s\u00ad]+/g, '')
    // The lam-alef ligature is read back from a PDF in the other order.
    .replace(/\u0627\u0644/g, '\u0644\u0627');
}

// Tracked page-layout changes may contain a nested w:sectPr. Only a
// direct child of w:body is the final section, including its full history.
function bodySectPr(xml) {
  const root = X.scan(xml);
  const body = X.child(root.children[0], 'w:body');
  const section = body && X.child(body, 'w:sectPr');
  return section ? X.outerXml(xml, section) : '';
}

/** The text of every paragraph of a story, in order, without what a tracked change removed. */
function storyLines(xml) {
  const lines = [];
  for (const p of X.descendants(X.scan(xml), 'w:p')) {
    const text = [];
    X.walk(p, node => {
      if (['w:p', 'w:del', 'w:moveFrom'].includes(node.name)) return false;
      if (node.name === 'w:t') text.push(X.decodeEntities(X.innerXml(xml, node)));
      return true;
    });
    if (text.length) lines.push(text.join(''));
  }
  return lines;
}

// Letters of the body: a running header or a page number is on every page and explains none.
const bodyLength = zip => normalizeText(storyLines(zip.file('word/document.xml').asText()).join('\n')).length;

async function verifyEditedDocx({
  originalBuffer,
  editedBuffer,
  changedParts = [],
  expectedValues = [],
  structured = false,
  preserveTables = true,
  coverPlan = null,
  structuralPlan = null,
  contextPlan = null,
  allowAddedMarkers = false,
  // Part → the original with only the session's own removals applied.
  removals = null,
  render = null,
  originalRender = null,
  // The user asked for margins / orientation / page size: the section may change.
  allowSectionChange = false,
} = {}) {
  const issues = [];
  const report = { changedParts, identicalEntries: 0, totalEntries: 0 };

  let original;
  let edited;
  try {
    original = assertBoundedOfficePackage(originalBuffer);
    edited = assertBoundedOfficePackage(editedBuffer);
  } catch {
    report.invalidPackage = true;
    return { ok: false, issues: ['El archivo editado no es un ZIP de Word válido.'], report };
  }
  const authorizedStructure = Boolean(structuralPlan?.matches(edited));
  if (structuralPlan && !authorizedStructure) {
    report.scopeChanged = true;
    issues.push('La edición no coincide con la ubicación autorizada.');
  }
  const priorIssues = issues.length;
  const changed = new Set(changedParts);
  let actualChanges = 0;
  for (const name of Object.keys(original.files)) {
    const a = original.file(name);
    if (!a || a.dir) continue;
    report.totalEntries += 1;
    const b = edited.file(name);
    if (!b) {
      issues.push(`Falta la parte ${name} en el archivo editado.`);
      continue;
    }
    if (changed.has(name)) {
      if (!bytesEqual(a.asUint8Array(), b.asUint8Array())) actualChanges += 1;
      continue;
    }
    if (bytesEqual(a.asUint8Array(), b.asUint8Array())) report.identicalEntries += 1;
    else issues.push(`La parte ${name} cambió sin que ninguna operación la editara.`);
  }
  for (const name of Object.keys(edited.files)) {
    if (!edited.files[name].dir && !original.file(name)) issues.push(`Se agregó una parte no autorizada: ${name}.`);
  }
  if (issues.length > priorIssues) report.partChanged = true;
  if (!actualChanges) report.noChange = true;
  if (!actualChanges) issues.push('El documento no contiene ningún cambio efectivo respecto del original.');
  report.diff = {};
  for (const name of changed) {
    if (!original.file(name) || !edited.file(name)) {
      issues.push(`Falta la parte editada ${name}.`);
      continue;
    }
    const after = edited.file(name)?.asText() || '';
    const valid = XMLValidator.validate(after);
    if (valid !== true) {
      report.invalidPackage = true;
      issues.push(`La parte ${name} quedó con XML inválido (${valid.err?.msg || 'error'}).`);
      continue;
    }
    const before = original.file(name)?.asText() || '';
    if (name === 'word/numbering.xml' && authorizedStructure) continue;
    if (!/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name)) {
      report.partChanged = true;
      issues.push('La operación no autoriza cambios en esta parte de Word.');
      continue;
    }
    if (preserveTables && (before.includes('<w:tbl') || after.includes('<w:tbl'))) {
      if (tableShape(before) !== tableShape(after)) {
        report.tableChanged = true;
        issues.push('Cambió una propiedad de tabla, fila o celda sin autorización.');
      } else report.tablesVerified = true;
    }
    try {
      // Removing or adding the whole cover: the plan attests every other byte.
      const coverProof = name === 'word/document.xml' && ['cover', 'add'].includes(coverPlan?.kind) &&
        coverPlan.check(require('./session').createDocxSession(editedBuffer).model(name));
      const rules = { name, allowSectionChange, exactProof: coverProof || authorizedStructure, allowAddedMarkers };
      const { diff, reason: strict } = compareStories(before, after, rules);
      const reason = strict && removals?.has(name) ? compareStories(removals.get(name), after, rules).reason : strict;
      report.diff[name] = diff;
      if (reason) {
        report.preservationError = reason;
        if (reason === 'section_changed') {
          report.sectionChanged = true;
          issues.push('La configuración de página de una sección cambió sin autorización.');
        } else if (reason === 'incomplete_diff') issues.push('La comparación es demasiado extensa para verificarla por completo.');
        else if (reason === 'paragraph_loss') issues.push('Faltan párrafos o contenido del original.');
        else issues.push('Se alteró la numeración, un salto u otro elemento protegido del documento.');
      }
    } catch {
      report.preservationError = 'incomplete_diff';
      report.diff[name] = { complete: false, changed: null };
      issues.push('No se pudo completar la comparación de la estructura del documento.');
    }
  }

  // Check claimed values in reopened story text even when no renderer exists.
  const lines = [];
  try {
    for (const name of Object.keys(edited.files)) {
      if (!/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name)) continue;
      lines.push(...storyLines(edited.file(name).asText()));
    }
  } catch {
    report.preservationError = 'incomplete_diff';
    issues.push('No pude comprobar todos los textos del documento.');
  }
  const story = lines.map(normalizeText).join('\n');
  const claims = (expectedValues || []).map((v) => String(v || '').trim()).filter(Boolean);
  let values = [];
  try {
    // A structurally resolved request can itself insert literal text such
    // as "A – B: C". Only model claims need descriptor interpretation.
    const { proofs, literals } = structured ? { proofs: [], literals: claims } : resolveCellClaims(claims, original, edited, issues);
    if (issues.some(i => i.includes('intersección'))) report.missingCell = true;
    if (proofs.length) report.cells = proofs;
    values = literals;
  } catch {
    report.missingCell = true;
    issues.push('No pude leer la estructura de la tabla para comprobar los cambios.');
  }
  let listSession;
  for (const value of values) {
    if (story.includes(normalizeText(value))) continue;
    const label = /^([1-9]\d{0,4})([.)])\s+(.+)$/u.exec(value);
    if (label) {
      try {
        listSession ||= require('./session').createDocxSession(editedBuffer);
        const [p] = require('./context-edit').listPoint(listSession.model('word/document.xml'), listSession, Number(label[1]), label[2]);
        if (p && p.text.trim().normalize('NFC') === label[3].trim().normalize('NFC')) continue;
      } catch { /* Lack of a resolved numbering definition cannot prove a claim. */ }
    }
    report.missingValue = true;
    issues.push('El valor «' + value.slice(0, 60) + '» no aparece en la ubicación comprobable de la copia.');
  }
  report.rendered = false;
  if (typeof render === 'function') {
    try {
      const after = await render(editedBuffer);
      if (!Number.isSafeInteger(after?.pages) || after.pages < 1 || typeof after.text !== 'string') throw new Error('Render sin páginas o texto válido');
      const before = originalRender ? await Promise.resolve().then(originalRender).catch(() => null) : null;
      if (originalRender && (!Number.isSafeInteger(before?.pages) || before.pages < 1 || typeof before.text !== 'string')) {
        report.renderError = 'ORIGINAL_RENDER_FAILED';
        throw new Error('Invalid original render');
      }
      report.pagesAfter = after.pages;
      if (before) report.pagesBefore = before.pages;
      report.pageCountChanged = Boolean(before && after.pages !== before.pages);
      if (contextPlan) {
        const proof = require('./rendered-preservation').verifyRenderedContent(before, after, contextPlan, original);
        if (proof === false) {
          report.renderedContentChanged = true;
          issues.push('No se pudo verificar el orden y la conservación del contenido visible en las páginas.');
        } else if (proof === true) report.renderedContentVerified = true;
      }
      const rendered = normalizeText(after.text);
      report.visibleAfter = rendered.length;
      if (before) report.visibleBefore = normalizeText(before.text).length;
      report.bodyChange = bodyLength(edited) - bodyLength(original);
      // pdftotext interleaves table columns line by line, so a value written
      // into a narrow cell ("Coherente con las variables de estudio.") rarely
      // survives as one contiguous string. When the value IS in the story XML,
      // accept it if its words are visible in the render; only values absent
      // from both are a real placement problem.
      const visibleInRender = (v) => {
        const value = normalizeText(v);
        if (rendered.includes(value)) return true;
        if (!story.includes(value)) return false;
        const words = String(v).split(/\s+/).map(normalizeText).filter(Boolean);
        if (!words.length) return false;
        let cursor = 0;
        return words.every(word => {
          const offset = rendered.indexOf(word, cursor);
          if (offset < 0) return false;
          cursor = offset + word.length;
          return true;
        });
      };
      const missing = values.filter((v) => !visibleInRender(v));
      if (missing.length) {
        report.missingVisible = true;
        issues.push(`Estos valores no aparecen en el documento renderizado: ${missing.map((v) => `«${v.slice(0, 60)}»`).join(', ')}. Verifica que la edición quedó en el lugar correcto.`);
      }
      report.rendered = true;
    } catch (err) {
      report.rendered = false;
      report.renderError ||= 'RENDER_FAILED';
      issues.push('No pude renderizar el archivo editado para comprobar que se abre y muestra los cambios.');
    }
  }
  return { ok: issues.length === 0, issues, report };
}

module.exports = { bodySectPr, verifyEditedDocx, diffCount, paragraphSignatures };
