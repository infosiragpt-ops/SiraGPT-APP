'use strict';

// Only the editor that issued a verified DOCX can substantiate its pagination
// paragraph. A serialized file card, upload or historical result has no key.
const checked = new WeakMap();
const valid = n => Number.isSafeInteger(n) && n > 0;
const pages = n => n === 1 ? '1 página' : n + ' páginas';

function pageSummary({ pagesBefore, pagesAfter }) {
  if (!valid(pagesAfter)) return '';
  if (!valid(pagesBefore)) return 'La copia tiene ' + pages(pagesAfter) + '.';
  return pagesBefore === pagesAfter
    ? 'La copia conserva ' + pages(pagesAfter) + ', igual que el original.'
    : 'El documento pasó de ' + pages(pagesBefore) + ' a ' + pages(pagesAfter) + '.';
}

function recordRenderedCopy(artifact, verification) {
  const report = verification?.report;
  if (artifact.format !== 'docx' || !artifact.id || artifact.validation?.passed !== true ||
    verification?.ok !== true || report?.rendered !== true || !valid(report.pagesBefore) || !valid(report.pagesAfter) ||
    report.pageCountChanged !== (report.pagesBefore !== report.pagesAfter)) return;
  checked.set(artifact.validation, { id: artifact.id, sentence: pageSummary(report) });
}

function verifiedPageSummary(delivery) {
  const file = delivery?.length === 1 && delivery[0];
  if (file?.format !== 'docx') return undefined;
  const recorded = checked.get(file.validation);
  return recorded && recorded.id === file.artifactId ? recorded.sentence : null;
}

module.exports = { pageSummary, recordRenderedCopy, verifiedPageSummary };
