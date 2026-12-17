'use strict';

// A cover is a range of body blocks, not a Word page object. Never infer its
// end from the first year, a paragraph count, or a cached lastRenderedPageBreak.
const X = require('./xml-scan');
const { protectedReason } = require('./model');
const { createDocxSession } = require('./session');

const PART = 'word/document.xml';
const compact = (s) => String(s || '').normalize('NFC').replace(/[\s\u00ad]/gu, '');
const BODY_HEADING = /^(?:(?:[ivxlcdm]+|\d+)[.)-]?\s+)?(?:introducci[oó]n|resumen|[ií]ndice|planteamiento del problema|cap[ií]tulo\s+(?:i|1))[.:]?$/iu;
const noBoundary = 'No pude separar la portada del resto sin arriesgar el contenido. ¿Con qué título empieza la página que debo conservar?';
const protectedCover = 'La portada contiene elementos protegidos o vinculados a otras páginas. Adjunta una copia editable sin esos vínculos para hacer el cambio.';

// Match the whole request. A negation, quoted example, second edit or
// directive about the study period still belongs to the selected editor.
function coverRequest(instruction) {
  const text = String(instruction || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[¿?¡!.,]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:por favor )?(?:en (?:el|este|mi) (?:word|documento|archivo) )?(?:(?:me )?puedes |podrias )?/, '')
    .replace(/ por favor$/, '')
    .replace(/ (?:a este|de este|al|del|de mi|a mi) (?:documento|word|archivo)(?: de word)?$/, '');
  const match = /^(?:quita|elimina|borra|retira)(?:r)?(?:le|me)? (?:solo |unicamente )?(?:(?:el )?ano (?:de |en ))?(?:la )?(?:caratula|portada)$/.exec(text);
  if (!match) return null;
  return /\bano\b/.test(text) ? 'year' : 'cover';
}

function explicitBoundary({ body, xml }) {
  for (const block of body.children) {
    if (block.name === 'w:sdt') {
      const gallery = X.descendants(block, 'w:docPartGallery')[0];
      if (gallery && /^(?:cover pages?|portadas?)$/i.test(X.attr(xml, gallery, 'w:val'))) {
        return { end: block.end };
      }
    }
    if (block.name !== 'w:p') continue;
    const props = X.child(block, 'w:pPr');
    const before = props && X.child(props, 'w:pageBreakBefore');
    if (before && !/^(?:0|false|off)$/i.test(X.attr(xml, before, 'w:val') || '')) {
      return { end: block.start, separator: before };
    }
    const br = X.descendants(block, 'w:br').find((n) => X.attr(xml, n, 'w:type') === 'page');
    if (br) {
      // A page break can be the first run of the next heading. Deleting that
      // paragraph would lose the heading. A mid-text break is ambiguous.
      if (br.parent.name !== 'w:r' || br.parent.parent !== block) return null;
      const content = X.descendants(block, 'w:t').filter((n) => X.innerXml(xml, n).trim())
        .concat(X.descendants(block, 'w:drawing'), X.descendants(block, 'w:pict'));
      if (!content.some((n) => n.start > br.start)) return { end: block.end };
      if (!content.some((n) => n.start < br.start)) return { end: block.start, separator: br };
      return null;
    }
    const section = props && X.child(props, 'w:sectPr');
    if (section) {
      const type = X.child(section, 'w:type');
      if (!type || X.attr(xml, type, 'w:val') === 'nextPage') return { end: block.end };
      return null;
    }
  }
  return null;
}

function renderedBoundary(model, pageTexts) {
  if (!pageTexts?.[0] || !pageTexts[1]) return null;
  // Match all the visible text of page one to a contiguous prefix of whole
  // paragraphs, and confirm the next block actually starts on page two.
  const first = compact(pageTexts[0]);
  const second = compact(pageTexts[1]);
  let prefix = '';
  for (const p of model.paragraphs) {
    const text = compact(p.text);
    if (!text) {
      // Text alone cannot place a floating object between these two pages.
      if (p.hasObject && prefix) return null;
      continue;
    }
    if (prefix && first.includes(prefix) && p.node.parent === model.body && second.includes(text.slice(0, 64))
      && !first.includes(prefix + text)) return { end: p.node.start };
    prefix += text;
    if (prefix.length > first.length || !first.includes(prefix)) break;
  }
  return null;
}

function yearCandidate(paragraph) {
  const line = paragraph.text.trim();
  // Separate a date line from a date range or a year embedded in the title.
  const match = /^(?:(?:año\s*[:–-]?\s*)|(?:[\p{L} .’'–,-]{1,55}?[,\-–—]\s*))?((?:19|20)\d{2})$/iu.exec(line);
  if (!match) return null;
  const year = match[1];
  const remove = line.match(/[\s,–—-]*\d{4}$/u)[0];
  return { paragraph, year, remove: /^año\b/iu.test(line) ? line : remove };
}

function hasPageMap(rendered) {
  return Number.isSafeInteger(rendered?.pages) && rendered.pages > 0
    && Array.isArray(rendered.pageTexts) && rendered.pageTexts.length === rendered.pages
    && Boolean(compact(rendered.pageTexts[0]));
}

function prepareCoverEdit(session, kind, before) {
  // A manual break can follow several automatically paginated chapters.
  // It describes a boundary, never the number of the page it ends.
  if (!hasPageMap(before) || before.pages < 2) return { question: noBoundary };
  const model = session.model(PART);
  const { xml, body, paragraphs } = model;
  const explicit = explicitBoundary(model);
  // A thesis can have an automatically paginated cover and a later manual
  // break at the end of its introduction. Never cut through page two.
  const rendered = renderedBoundary(model, before.pageTexts);
  const boundary = rendered && (!explicit || rendered.end < explicit.end) ? rendered : explicit;
  if (!boundary || body.name !== 'w:body') return { question: noBoundary };
  const { end, separator } = boundary;
  const cover = paragraphs.filter((p) => p.node.end <= end);
  const next = paragraphs.find((p) => p.node.start >= end && p.text.trim());
  const first = compact(before.pageTexts[0]);
  const nextText = compact(next?.text).slice(0, 64);
  if (!next || !cover.some((p) => p.text.trim() || p.hasObject)
    || !nextText || !compact(before.pageTexts[1]).includes(nextText)
    || cover.some((p) => BODY_HEADING.test(p.text.trim()))
    || cover.some((p) => p.text.trim() && !first.includes(compact(p.text)))) {
    return { question: noBoundary };
  }

  if (kind === 'year') {
    const dates = cover.map(yearCandidate).filter(Boolean);
    if (dates.length !== 1) {
      return { question: dates.length
        ? 'Hay varios años posibles en la portada. ¿Qué línea contiene el año que quieres quitar?'
        : 'No identifiqué un año de fecha en la portada. ¿Cómo dice exactamente la línea que debo editar?' };
    }
    const { paragraph, year, remove } = dates[0];
    if (paragraph.protectedReason || paragraph.hasObject) return { question: protectedCover };
    session.apply('delete', { target: paragraph.id, text: remove });
    const expectedText = paragraph.text.replace(remove, '');
    return {
      kind, year, summary: 'Quité el año ' + year + ' de la portada y conservé las demás fechas.',
      check(reopened) {
        const target = reopened.byId.get(paragraph.id)?.paragraph;
        if (!target || target.text !== expectedText) return false;
        const structure = (source, n) => X.outerXml(source, n).replace(/<w:t\b[^>]*>[^<]*<\/w:t>/g, '<w:t/>');
        return reopened.xml.slice(0, target.node.start) === xml.slice(0, paragraph.node.start)
          && reopened.xml.slice(target.node.end) === xml.slice(paragraph.node.end)
          && structure(reopened.xml, target.node) === structure(xml, paragraph.node);
      },
    };
  }

  const removed = body.children.filter((b) => b.end <= end);
  // Do not sever cross-boundary ranges or detach shared section headers.
  if (removed.some((node) => !['w:p', 'w:tbl', 'w:sdt'].includes(node.name) || protectedReason(xml, node))
    || cover.some((p) => p.protectedReason)
    || /<w:(?:headerReference|footerReference|commentRange\w+|permStart|permEnd|footnoteReference|endnoteReference)\b/.test(xml.slice(body.openEnd, end))
    || (separator && protectedReason(xml, separator.parent.parent))
    || (/<w:titlePg\b/.test(xml) && /<w:(?:header|footer)Reference\b[^>]*w:type=["']first["']/.test(xml))) {
    return { question: protectedCover };
  }
  const marks = new Set();
  for (const mark of X.descendants(body, 'w:bookmarkStart')) {
    if (mark.start < end) marks.add(X.attr(xml, mark, 'w:id'));
  }
  if (X.descendants(body, 'w:bookmarkEnd').some((m) => m.start < end && !marks.delete(X.attr(xml, m, 'w:id'))) || marks.size) {
    return { question: protectedCover };
  }
  const splices = [{ start: body.openEnd, end, text: '' }];
  if (separator) splices.push({ start: separator.start, end: separator.end, text: '' });
  session.commit(PART, splices);
  session.changes.push({ op: 'delete_cover', target: 'document' });
  const suffix = separator ? xml.slice(end, separator.start) + xml.slice(separator.end) : xml.slice(end);
  return {
    kind, next: nextText, summary: 'Quité la portada y conservé el contenido que le sigue.',
    check: (reopened) => reopened.xml === xml.slice(0, body.openEnd) + suffix,
  };
}

function reviewCoverEdit(plan, buffer, before, after) {
  const reopened = createDocxSession(buffer).model(PART);
  const whole = plan.kind === 'cover';
  let passed = hasPageMap(before) && hasPageMap(after) && before.pages >= 2
    && after.pages === before.pages - (whole ? 1 : 0) && plan.check(reopened);
  if (passed) {
    const first = compact(after.pageTexts[0]);
    const occurrences = (s) => compact(s).split(plan.year).length - 1;
    passed = whole
      ? first.includes(plan.next) && compact(before.pageTexts[1]).includes(plan.next)
      : occurrences(before.pageTexts[0]) === occurrences(first) + 1;
  }
  return { passed, issues: passed ? [] : ['No pude comprobar el cambio de la portada y la conservación del resto del documento.'],
    missing_information: [], scope: plan.kind };
}

module.exports = { coverRequest, prepareCoverEdit, reviewCoverEdit };
