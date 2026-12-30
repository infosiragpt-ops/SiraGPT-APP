'use strict';

/**
 * A pattern is prepared the first time that it reads something. All together, that was up to a second of the first message on a phone,
 * and of everybody's when the server had just started. These steps do it before: the server all of them before it listens
 * (chat-runtime-warmup.js), and the page one at a time while it has nothing else to do (lib/chat/warm-picture-reading.ts).
 */

const pictureFormats = require('./picture-format');
const { pictureCount, pictureDoubt } = require('./media-request');

const NEW = 'hazme un flyer y una historia para mi bar, 2x1 en cervezas, con mi logo y mi Instagram';
const CHANGE = 'cambia el fondo a azul, hazla vertical y dame 2 opciones';

/** @returns {Array<() => void>} each one short, and none with an effect */
const readerSteps = () => [
  // The first use of a pattern prepares it, and the second makes it fast: two steps.
  ...pictureFormats.READER.COSTLY.flatMap((re) => [() => ''.search(re), () => ''.search(re)]),
  () => pictureDoubt('hola'),
  () => pictureDoubt(NEW),
  () => pictureDoubt(CHANGE, { inView: 'picture' }),
  () => pictureCount(CHANGE, { editing: true }),
  () => pictureFormats.asksOnlyForFormat(CHANGE),
  () => pictureFormats.readFormats(NEW, pictureFormats.readFormat),
  () => pictureFormats.readFormats(CHANGE, pictureFormats.readNewFormat),
];

module.exports = { readerSteps };
