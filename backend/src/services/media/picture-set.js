'use strict';

/**
 * Several pictures from one message: the twelve signs, a carousel of five, a
 * logo in three ways, the same room in three styles. The model that words them
 * says how many there are, what each one is called and what it shows.
 */

const { setTimeout: pause } = require('node:timers/promises');
const { imageFailureCause, imageRetryAfterSeconds } = require('../image-error-classifier');

const LARGEST_SET = 20;
const LANES = 4; // what an image provider takes at once from an account without complaining
const LONGEST_NAME = 48;
const LONGEST_TEXT = 1200;

/** How that model answers when there are several. `shared` says what goes in the paragraph of all. */
const several = (shared) => `When the person wants several pictures (a number of them, one for each sign, day, name or step, the slides of a carousel, the pages of a story, a pack of stickers, options to choose from), each is a picture of its own. Then answer this way instead:

SET: ${shared}
1. Name | what this one shows, in 25 to 70 words, with its own words in quotes.
2. Name | the next one, and so on.

- Options to choose from («3 opciones de logo», «otras ideas») share nothing: write OPTIONS alone in the place of that first paragraph, and make each one another idea, composition and palette.
- The name is what the person would call that picture, in their language: one to five words.
- As many as they ask for, ${LARGEST_SET} at most: the first ones when they want more. What the conversation says that is already drawn is not drawn again.
- One picture with parts in it is one picture: a collage, a comic page with its panels, a calendar, a poster with the seven days, a storyboard on one sheet.`;

/** For the pieces that are painted after the first one of a set. */
const LIKE_THE_FIRST = 'The first supplied picture is another piece of the same set. Take from it the medium, the line, the palette, the light, the lettering, the framing, and the look of any character that appears again, so that both are seen as one set. Nothing else of it is kept: its subject, its scene and its words belong to that piece alone.';

const plainly = (text) => text.replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();

/**
 * @param {string} reply
 * @returns {{ alike: boolean, pieces: Array<{ name: string, text: string, prompt: string }> }|null}
 *   null when it speaks of one picture. `alike`: they belong together. `text`: what that one shows;
 *   `prompt`: the same with what all of them share.
 */
function readSet(reply) {
  const [, word, rest] = /^\W*(SET|OPTIONS)\b[*\s]*:?([\s\S]*)$/m.exec(String(reply || '')) || [];
  if (!word) return null;
  const [first, ...listed] = rest.split(/^[ \t]*\**\d{1,2}[.)]\**[ \t]+/m);
  const shared = plainly(first).slice(0, LONGEST_TEXT);
  const pieces = listed.flatMap((piece) => {
    const [name, ...text] = piece.split('|').map(plainly);
    const shows = (text.join(' | ') || name).slice(0, LONGEST_TEXT);
    if (shows.split(' ').length < 4) return [];
    return [{
      name: text.length && name.length <= LONGEST_NAME ? name.replace(/^["«“]|["»”]$/g, '') : '',
      text: shows,
      prompt: [shared, shows].filter(Boolean).join('\n\n'),
    }];
  });
  return pieces.length ? { alike: word === 'SET', pieces: pieces.slice(0, LARGEST_SET) } : null;
}

/**
 * Does every job, a few at a time and in order. One that fails does not end the others.
 * @returns {Promise<Array<{ value?: any, error?: Error }>>}
 */
async function inLanes(jobs, work, lanes = LANES) {
  const done = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(lanes, jobs.length) }, async () => {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      try { done[index] = { value: await work(jobs[index], index) }; } catch (error) { done[index] = { error }; }
    }
  }));
  return done;
}

/** How many times the work of one picture: the first one that the others follow, and then a lane each, where one that is painted `again` waits for itself. */
function turnsOf(jobs) {
  const inTheirLanes = (group) => {
    const times = group.map(({ again = 0 }) => 1 + again);
    return Math.max(0, ...times, Math.ceil(times.reduce((all, one) => all + one, 0) / LANES));
  };
  return inTheirLanes(jobs.filter(({ leads }) => leads)) + inTheirLanes(jobs.filter(({ leads }) => !leads));
}

/** «Libra y Piscis», «Libra, Escorpio y Piscis» */
const listed = (names) => [names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' y ');

/** What the answer says of a set that is not whole; null when it is. */
function whatIsMissing({ ready, asked, names }) {
  if (ready >= asked) return null;
  if (!names.length) return `Van las primeras ${ready} de ${asked}. Pídeme las que faltan y sigo.`;
  const called = names.every(Boolean) && names.length <= 6 ? `: ${names.length === 1 ? 'falta' : 'faltan'} ${listed(names)}` : '';
  return `Salieron ${ready} de ${asked}${called}. Pídeme ${asked - ready === 1 ? 'la que falta y la dibujo' : 'las que faltan y las dibujo'}.`;
}

const BUSY_FOR_MS = 20_000;
const TO_DRAW_MS = 30_000;

/**
 * Each picture is sent once. When the provider says that it is busy, the ones
 * that were not sent yet wait for as long as it says; the refused one is not sent again.
 * @param {{ until: number, signal?: AbortSignal, now?: () => number, sleep?: (ms: number) => Promise<void> }} limits
 *   `until`: when the pictures have to be done.
 * @returns {(draw: () => Promise<any>) => Promise<any>}
 */
function inTurns({ until, signal, now = Date.now, sleep = (ms) => pause(ms, undefined, { signal }) }) {
  let busy = { end: 0 };
  return async (draw) => {
    while (busy.end > now()) {
      if (busy.end + TO_DRAW_MS > until) throw busy.error;
      await sleep(busy.end - now());
    }
    try { return await draw(); } catch (error) {
      const end = now() + ((imageRetryAfterSeconds(error) || 0) * 1000 || BUSY_FOR_MS);
      if (imageFailureCause(error) === 'rate_limit' && end > busy.end) busy = { end, error };
      throw error;
    }
  };
}

/** What the words say of how many they want. `mayBeOne`: that number may be of what one picture shows. */
const howMany = (count, mayBeOne = false) => {
  if (!(count > 1)) return '';
  return mayBeOne
    ? `The number ${count} in the request may be how many pictures they want, each one of its own, or say something of a single picture: how many things it shows, such as a flyer with 6 photos in it, or a price, a date, an age or a size. Read which of the two it is.`
    : `They want ${count} pictures.`;
};

module.exports = { LARGEST_SET, LANES, LIKE_THE_FIRST, howMany, several, readSet, inLanes, inTurns, turnsOf, whatIsMissing };
