'use strict';

/** What is asked of whoever sees a picture, told by how each question begins and not by its turn. */
const KINDS = {
  list: /^Someone asked for/, // what has to be seen in it
  look: /^(?:The image was painted for someone|The first image is a picture and the second is what)/,
  copy: /^Copy what is written in the image/, // by who does not know what it had to say
  spell: /^Each image is a detail of a larger picture, after its number/,
  which: /^Each image is a detail of a larger picture, after its question/,
  closer: /^The first image is a picture that was just painted/,
};

/** One of the above, or `write` for whoever words what is painted. */
const kindOf = ({ system }) => Object.keys(KINDS).find((kind) => KINDS[kind].test(system)) || 'write';

/** The words of a question, without its pictures. */
const wordsIn = ({ user }) => (typeof user === 'string' ? user : user.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n'));

const picturesIn = ({ user }) => (typeof user === 'string' ? [] : user.filter(({ type }) => type === 'image_url').map(({ image_url: { url } }) => Buffer.from(url.split(',')[1], 'base64')));

/**
 * Somebody who sees, and answers each kind of question in its own way.
 * @param {object} says  a reply for each kind, as text or as a function of the question and of how many there were of its kind
 * @returns {Function & { asked: Array<{ kind: string, words: string }> }}  one that has no answer says nothing
 */
function whoSees(says = {}) {
  const asked = [];
  const ask = async (question) => {
    const kind = kindOf(question);
    const before = asked.filter((one) => one.kind === kind).length;
    asked.push({ kind, words: wordsIn(question), question });
    const reply = says[kind];
    return (typeof reply === 'function' ? await reply(question, before) : reply) ?? null;
  };
  return Object.assign(ask, { asked });
}

module.exports = { kindOf, wordsIn, picturesIn, whoSees };
