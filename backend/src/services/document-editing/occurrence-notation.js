'use strict';

// Input is case/diacritic folded instruction text with quoted values removed.
// These aliases name occurrences only, not paragraphs, slides or filenames.
const mention = '(?:aparicion|mencion|coincidencia|ocurrencia|vez)';
const indicator = '(?:numero |n\\.?[º°] ?|# ?)?';
const numberedMention = '(?:\\d+\\.?ª ' + mention + '|' + mention + ' ' + indicator + '\\d+)';
const notation = new RegExp('(^| )(' + numberedMention + ')(?=[ ,;:]|[.!]?$)', 'g');
const unit = new RegExp(mention);

function normalizeOccurrenceNotation(masked) {
  return masked.replace(notation, (_, prefix, selector) =>
    prefix + unit.exec(selector)[0] + ' ' + /\d+/.exec(selector)[0]);
}

module.exports = { mention, indicator, numberedMention, normalizeOccurrenceNotation };
