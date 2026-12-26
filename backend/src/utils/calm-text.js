'use strict';

/**
 * A text for the readers that search it for patterns. Thousands of blanks in a
 * row (empty cells, an empty page) or one endless word (a picture embedded in
 * the text) say nothing and take long to search. Its lines, and the space that
 * code and tables have in front and between, stay as they are: some readers
 * quote what they find. The text that a model or a person reads is the original.
 * A paragraph in a language without spaces (Chinese, Thai) is not one word.
 */

const LONGEST_BLANK = 24;
const LONGEST_GAP = 80; // in front of a line, or between two words of it
const MOST_EMPTY_LINES = 5;
const LONGEST_WORD = 2000;

const calmText = (text) => String(text ?? '')
  .replace(/\s+/g, (blank) => {
    if (blank.length <= LONGEST_BLANK) return blank;
    const lines = blank.split('\n');
    const gap = lines.pop().slice(-LONGEST_GAP);
    return '\n'.repeat(Math.min(lines.length, MOST_EMPTY_LINES)) + gap;
  })
  .replace(/[^\s\p{Lo}]+/gu, (word) => (word.length > LONGEST_WORD
    ? `${word.slice(0, LONGEST_WORD / 2)}…${word.slice(-LONGEST_WORD / 2)}`.toWellFormed() : word));

/** The same file, with a text to be searched. */
function calmFile(file) {
  try {
    return typeof file?.extractedText === 'string' ? { ...file, extractedText: calmText(file.extractedText) } : file;
  } catch {
    return file;
  }
}

/**
 * `first.*then` in one line, whatever is between them. As one pattern, it reads
 * the rest of the line again from each `first`: here it is read once.
 * @returns {{ test: (text: string) => boolean }}
 */
const inOrder = (first, then) => ({
  test: (text) => String(text ?? '').split(/[\n\r\u2028\u2029]/).some((line) => {
    const at = first.exec(line);
    return at !== null && then.test(line.slice(at.index + at[0].length));
  }),
});

module.exports = { calmText, calmFile, inOrder, LONGEST_GAP, LONGEST_WORD };
