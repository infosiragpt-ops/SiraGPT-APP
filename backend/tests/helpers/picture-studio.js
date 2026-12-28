'use strict';

/**
 * Somebody who sees what was painted, and an image model, that are wrong as often as a test says. They answer
 * what the harness asks from what there really is in the picture, so a test knows what had to be found.
 */

const { kindOf, wordsIn } = require('./picture-questions');
const { inWords } = require('../../src/services/media/picture-checks');

/** The same numbers every time for each seed, between 0 and 1. */
function dice(seed) {
  let state = (seed * 7919 + 104729) % 2147483647;
  const throwOne = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
  throwOne(); throwOne();
  return throwOne;
}

/** «Mistura» → «Msitura», «S/ 15» → «S/ 51»: two letters of its longest word change places. */
function misspelt(text) {
  const lettersOf = (word) => word.replace(/[^\p{L}\p{N}]/gu, '').length;
  const word = text.split(/\s+/).sort((a, b) => lettersOf(b) - lettersOf(a))[0];
  const at = [...word].findIndex((letter, index) => (index > 0 || word.length < 4) && lettersOf(word.slice(index, index + 2)) === 2 && letter.toLowerCase() !== word[index + 1].toLowerCase());
  return text.replace(word, at < 0 ? `${word}x` : word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2));
}

/**
 * @param {() => { checks: object[], texts: Map<number, string|null>, counts: Map<number, number>, wrong: Set<number>, also?: string[] }} painted
 *   what there is in the picture that is shown: what each text says (null when it is not there), how many there are of each thing,
 *   which points of the list are not so, and the texts that nobody asked for
 * @param {{ misses?: number, alarms?: number, random?: () => number }} [eyes]  how often something wrong is not seen, and something right is taken for wrong
 */
function whoReads(painted, { misses = 0, alarms = 0, random = () => 1 } = {}) {
  const wrongFor = (isWrong) => (random() < (isWrong ? misses : alarms) ? !isWrong : isWrong);
  const box = (index) => `10,${5 + 11 * index},60,9`;
  let placed = new Set();
  const asked = {};
  const read = (index) => {
    const { checks, texts, wrong } = painted();
    const wanted = checks[index].text;
    if (!wrongFor(wrong.has(index))) return wanted;
    return wrong.has(index) ? texts.get(index) : misspelt(wanted);
  };
  const counted = (index) => {
    const { checks, counts, wrong } = painted();
    const wanted = checks[index].count;
    if (!wrongFor(wrong.has(index))) return wanted;
    return wrong.has(index) ? counts.get(index) : wanted + 2;
  };
  const of = (kind) => painted().checks.flatMap((check, index) => (check.kind === kind ? [index] : []));
  const lines = (question) => wordsIn(question).split('\n').filter((line) => /^\d+[.:]/.test(line));
  const answers = {
    look: () => painted().checks.map((check, index) => {
      const no = wrongFor(painted().wrong.has(index));
      if (no) placed.add(index);
      return `${index + 1}: seen. ${no ? `NO: ${inWords(check)} [${box(index)}] «mal ${index + 1}»` : 'YES'}`;
    }).join('\n'),
    copy: () => [
      ...of('words').flatMap((index) => { const text = read(index); if (!text) return []; placed.add(index); return [`READ ${box(index)}: ${text}`]; }),
      ...(painted().also || []).map((text) => `READ 20,88,40,8: ${text}`),
      ...of('count').map((index, at) => `COUNT ${at + 1}: ${counted(index)}`),
      'NONE',
    ].join('\n'),
    spell: () => of('words').filter((index) => placed.has(index)).map((index, at) => `${at + 1}: ${[...(read(index) || '_')].map((letter) => (letter === ' ' ? '  ' : letter)).join('·')}`).join('\n'),
    which: (question) => lines(question).map((line, at) => {
      const [first, second] = [/A: (\S+) or/, /or B: (\S+)$/].map((re) => re.exec(line)[1].replace(/·/g, ''));
      const there = [...painted().texts.values()].join(' ').split(/\s+/);
      return `${at + 1}: ${(there.includes(first) || !there.includes(second)) !== wrongFor(false) ? 'A' : 'B'}`;
    }).join('\n'),
    closer: (question) => lines(question).map((line, at) => {
      const { checks, wrong, also = [] } = painted();
      const [, what] = /^\d+\. COUNT (.+)$/.exec(line) || [];
      if (what) return `${at + 1}: one by one, TOTAL ${counted(checks.findIndex((check) => check.what === what))}`;
      const index = checks.findIndex((check) => line.includes(`«${inWords(check)}»`) || (check.kind === 'words' && line.includes(`«${check.text}» is written in it exactly`)));
      if (index >= 0) return `${at + 1}: seen. ${wrongFor(wrong.has(index)) ? 'NO' : 'YES'}`;
      return `${at + 1}: seen. ${also.some((text) => line.includes(text)) ? 'YES' : 'NO'}`;
    }).join('\n'),
  };
  return Object.assign(async (question) => {
    const kind = kindOf(question);
    asked[kind] = (asked[kind] || 0) + 1;
    if (kind === 'look') placed = new Set(); // the first question about each picture
    return answers[kind]?.(question) ?? null;
  }, { asked });
}

/**
 * An image model that gets each point wrong as often as `rates` says by its kind. What it is told is likelier to come out
 * right the next time, and what is put right in its place leaves the rest as it was.
 * @returns {{ paint: Function, repair: Function, ask: Function, stateOf: (result: object) => object, paintings: () => number }}
 */
function studio({ checks, rates, eyes = {}, random, heeds = 0.5 }) {
  const states = new Map();
  let shown = null;
  let made = 0;
  const chance = (check) => rates[check.kind] * (check.kind === 'count' ? Math.min(2, check.count / 3) : 1);
  // Not a picture: nobody opens it (picture-eval.test.js).
  const show = async (state) => {
    made += 1;
    const b64 = Buffer.from(`painting ${made}`).toString('base64');
    states.set(b64, state);
    shown = state;
    return { images: [{ b64 }] };
  };
  const drawn = (fails, before) => {
    const state = { checks, texts: new Map(before?.texts), counts: new Map(before?.counts), wrong: new Set(before?.wrong) };
    checks.forEach((check, index) => {
      const wrong = fails(check, index);
      if (wrong === null) return;
      state.wrong[wrong ? 'add' : 'delete'](index);
      if (check.kind === 'words') state.texts.set(index, !wrong ? check.text : random() < 0.2 ? null : misspelt(check.text));
      if (check.kind === 'count') state.counts.set(index, wrong ? check.count + (random() < 0.5 && check.count > 1 ? -1 : 1) : check.count);
    });
    return state;
  };
  const isTold = (words, check) => words.includes(check.text || check.what);
  return {
    paint: (words, again) => show(drawn((check) => random() < chance(check) * (again && isTold(words.split('A first attempt')[1] || '', check) ? 1 - heeds : 1))),
    repair: async (picture, { words }) => show(drawn((check) => (isTold(words, check) ? random() < chance(check) * (1 - heeds) + 0.1 : null), states.get(picture.toString('base64')))),
    ask: whoReads(() => shown, { ...eyes, random }),
    stateOf: ({ images: [{ b64 }] }) => states.get(b64),
    paintings: () => made,
  };
}

module.exports = { dice, misspelt, whoReads, studio };
