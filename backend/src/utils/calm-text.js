'use strict';

/**
 * A text for the readers that search it for patterns. Thousands of blanks in a
 * row (empty cells, an empty page) or one endless word (a picture embedded in
 * the text) say nothing and take long to search. Only what is searched: the
 * text that a model or a person reads stays as it is.
 */

const LONGEST_BLANK = 24;
const LONGEST_WORD = 2000;

const calmText = (text) => String(text ?? '')
  .replace(/\s+/g, (blank) => {
    if (blank.length <= LONGEST_BLANK) return blank;
    return blank.includes('\n') ? '\n\n' : blank.slice(0, LONGEST_BLANK);
  })
  .replace(/\S+/g, (word) => (word.length > LONGEST_WORD ? `${word.slice(0, LONGEST_WORD)}…` : word));

/** The same file, with a text to be searched. */
function calmFile(file) {
  try {
    return typeof file?.extractedText === 'string' ? { ...file, extractedText: calmText(file.extractedText) } : file;
  } catch {
    return file;
  }
}

module.exports = { calmText, calmFile, LONGEST_BLANK, LONGEST_WORD };
