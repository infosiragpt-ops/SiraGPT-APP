'use strict';

/**
 * The pictures of a conversation, newest first: the ones the person sent and
 * the ones drawn here. /generate-image leaves its picture in the `files` of its
 * answer; the chat's own tool leaves only a link in the answer's text, so a
 * question about that picture used to find nothing. Every read is limited to
 * the owner of the chat.
 */

const { _internal: { isImageEntry } } = require('./image-followup-context');
const { askedPicture, namesExercise, linkedPictures, PICTURE_IN_VIEW } = require('./media-request');
const { fileList, lastPiece, modelsIn, clipOf } = require('../chat-pieces');

const LONGEST_READ = 60;
const MOST_PICTURES = 8;
const VISIBLE_MIME_RE = /^image\/(?:png|jpe?g|webp|gif|avif)$/i;
const ARTIFACT_RE = /^artifact:([a-f0-9]{6,64})$/i;
const LINK_RE = /\/api\/agent\/artifact\/([a-f0-9]{6,64})\b/i;
const TASK_STATE_RE = /```agent-task-state\n[\s\S]*?\n```/g;
const OWN_LINK_RE = /(?:https?:\/\/[^\s/]+)?\/(?:uploads|api\/agent\/artifact)\/[^\s"')]+/g;

const decoded = (name) => { try { return decodeURIComponent(name); } catch { return name; } };
const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();

/** What a person reads in a stored message: no task state and no file links. */
const readableText = (content) => oneLine(String(content || '')
  .replace(TASK_STATE_RE, ' ')
  .replace(/!?\[([^[\]]*)\]\([^)\s]*\)/g, '$1')
  .replace(OWN_LINK_RE, ' '));

const fileIdOf = (file) => {
  const id = String(file?.fileId || file?.id || (typeof file === 'string' ? file : ''));
  const drawn = !id && LINK_RE.exec(String(file?.url || file?.downloadUrl || ''));
  return drawn ? `artifact:${drawn[1]}` : id;
};

function picturesOf(message, files) {
  const answers = message.role !== 'USER';
  // A drawn picture is known by what was asked for; a sent one, by its name and
  // by the text read in it when it was uploaded. An answer can show one that
  // the person sent (picture-memory.js).
  const pictures = files.filter(isImageEntry).map((file) => {
    const drawn = answers && !file.sent;
    return {
      id: fileIdOf(file),
      drawn,
      // «Aries», of the twelve signs that were asked for at once.
      about: oneLine(drawn ? [file.title, file.prompt].filter(Boolean).join(' · ') : file.name || file.originalName),
      text: drawn ? '' : oneLine(file.extractedText),
    };
  });
  if (answers) {
    for (const { id, name, figure } of linkedPictures(message.content)) {
      const about = figure ? oneLine(decoded(name).replace(/\.\w+$/, '').replace(/[-_]+/g, ' ')) : '';
      pictures.push({ id, drawn: true, figure, about, text: '' });
    }
  }
  return pictures.filter(({ id }, index) => id && pictures.findIndex((other) => other.id === id) === index);
}

/**
 * The latest messages of the person's own chat, newest first, each with its
 * files and pictures, and the chart, plan, app, video or song it shows (chat-pieces.js);
 * those `before` a question, when that question is answered again. An unknown
 * chat, one of somebody else or a failed read is empty.
 *
 * @returns {Promise<Array<{ role: string, content: string, text: string, piece: object|null, clip: object|null, models: object[], pictures: Array<{ id: string, drawn: boolean, figure?: boolean, about: string, text: string }>, fileIds: string[], fileNames: string[] }>>}
 */
async function readChat(prisma, { userId, chatId, before = null, take = LONGEST_READ } = {}) {
  if (!userId || !chatId || !prisma?.chat?.findFirst || !prisma.message?.findMany) return [];
  try {
    const chat = await prisma.chat.findFirst({ where: { id: String(chatId), userId, deletedAt: null }, select: { id: true } });
    if (!chat) return [];
    const rows = await prisma.message.findMany({
      where: { chatId: chat.id, deletedAt: null },
      orderBy: { timestamp: 'desc' },
      ...(before ? { cursor: { id: String(before) }, skip: 1 } : {}),
      take: Math.min(LONGEST_READ, take),
      select: { role: true, content: true, files: true },
    });
    return rows.map((message) => {
      const files = fileList(message);
      return {
        role: message.role,
        content: message.content,
        text: readableText(message.content),
        piece: lastPiece(message),
        clip: clipOf(message),
        models: modelsIn(message),
        pictures: picturesOf(message, files),
        fileIds: files.map(fileIdOf).filter(Boolean),
        fileNames: files.filter((file) => !isImageEntry(file)).map((file) => oneLine(file?.name || file?.originalName || file?.filename)).filter(Boolean),
      };
    });
  } catch { return []; }
}

/** The latest pictures that are still in view, and how many messages back they are: a newer chart or plan takes their place. */
function picturesInView(messages) {
  const newer = messages.findIndex(({ piece }) => piece);
  const visible = messages.slice(0, newer < 0 ? PICTURE_IN_VIEW : Math.min(newer, PICTURE_IN_VIEW)).map(({ pictures }) => pictures.filter(({ figure }) => !figure));
  const back = visible.findIndex((pictures) => pictures.length);
  return { back, pictures: back < 0 ? [] : visible[back] };
}

/** Whether a picture came with the message or is still in view in the chat. */
async function besidePicture(prisma, { userId, chatId, sent = [] }) {
  if (picturesInView(await readChat(prisma, { userId, chatId, take: PICTURE_IN_VIEW })).pictures.length) return true;
  if (!userId || !sent.length) return false;
  try {
    const files = await prisma.file.findMany({ where: { id: { in: sent.map(String) }, userId }, select: { originalName: true, mimeType: true } });
    return files.some(isImageEntry);
  } catch { return false; }
}

const wordsIn = (text) => String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]{4,}/g) || [];
/** «qué significa el logo de adidas» is not about the cat that the chat drew. */
const mayShow = ({ drawn, about }, shows) => !drawn || !about || !shows
  || wordsIn(shows).some((word) => wordsIn(about).some((other) => other.slice(0, 4) === word.slice(0, 4)));

/**
 * The pictures that `askedPicture` (media-request) names: those of the latest
 * message that carries any, of the last three when it means several. `from`
 * looks at the person's or at the ones drawn here first: «de la imagen que te
 * di» is not about the picture the chat drew in between. «Explica la imagen 3»
 * after a newer document is about that document: none here.
 */
function askedPictures(messages, { from, several, shows }) {
  const carriers = messages.filter(({ role, pictures, fileIds }) => pictures.length || (role === 'USER' && fileIds.length));
  if (!from && !carriers[0]?.pictures.length) return [];
  const shown = carriers.filter(({ pictures }) => pictures.length);
  const named = shown.filter(({ role }) => (role === 'USER') === (from === 'USER'));
  return (from && named.length ? named : shown).slice(0, several ? 3 : 1)
    .flatMap(({ pictures }) => pictures).filter((picture) => mayShow(picture, shows));
}

/** Whether every one of these files of the person is something else than a picture. */
async function noneIsPicture(prisma, userId, ids) {
  try {
    const files = await prisma.file.findMany({ where: { id: { in: ids }, userId }, select: { originalName: true, mimeType: true } });
    return files.length === ids.length && !files.some(isImageEntry);
  } catch { return false; }
}

/**
 * The pictures of the chat that the model has to see to answer this message.
 *
 * @param {{ userId: string, chatId: string, prompt: string, intent?: string|null, sent?: string[] }} turn
 *   intent  what the model of the turn read in the message (picture-judge.js);
 *           without it the words decide.
 *   sent    the files of this message. The documents of the chat travel again
 *           with every message; a file the chat does not know was attached now,
 *           and a picture is the one replied to: the message is about those,
 *           unless they are documents and it is known to need the picture too
 *           («¿el muro de la foto cumple este contrato?»).
 * @returns {Promise<string[]>} their ids
 */
async function picturesForTurn(prisma, { userId, chatId, prompt, intent = null, sent = [] }) {
  const asked = askedPicture(prompt);
  const inView = ['about', 'both', 'edit'].includes(intent);
  const exercise = !intent && !asked && namesExercise(prompt);
  if (!inView && !exercise && !(asked && (intent !== 'words' || asked.from))) return [];
  const messages = await readChat(prisma, { userId, chatId });
  const documents = new Set(messages.flatMap(({ fileIds, pictures }) => fileIds.filter((id) => !pictures.some((picture) => picture.id === id))));
  const attached = sent.map(String).filter((id) => !documents.has(id));
  if (attached.length && !((inView || asked?.from) && await noneIsPicture(prisma, userId, attached))) return [];
  let pictures = asked ? askedPictures(messages, asked) : [];
  if (!pictures.length && inView) ({ pictures } = picturesInView(messages));
  // «¿cuál es la respuesta correcta?», right after the chat drew an exercise.
  if (!pictures.length && exercise) pictures = messages.find(({ role }) => role !== 'USER')?.pictures || [];
  return [...new Set(pictures.map(({ id }) => id))].slice(0, MOST_PICTURES);
}

/**
 * A picture the chat drew with its own tool, in the shape of an attachment.
 * Null for any other id, a picture of somebody else or a file that is gone.
 */
function drawnPictureFile(id, userId) {
  const artifactId = ARTIFACT_RE.exec(String(id || ''))?.[1];
  if (!artifactId || !userId) return null;
  const { artifactDirectory, readArtifactMetadata, resolveLocalArtifactPath } = require('../agents/artifact-local-source');
  const directory = artifactDirectory();
  const metadata = readArtifactMetadata(artifactId, directory);
  if (!metadata || metadata.deletedAt || String(metadata.ownerUserId) !== String(userId) || !VISIBLE_MIME_RE.test(metadata.mime || '')) return null;
  const path = resolveLocalArtifactPath(metadata, directory, artifactId) || metadata.storageRef;
  if (!path) return null;
  const name = metadata.filename || 'imagen';
  return {
    id: `artifact:${artifactId}`, name, originalName: name, extractedText: '', mimeType: metadata.mime, type: 'image', attachmentKind: 'image', path,
    url: `/api/agent/artifact/${artifactId}?name=${encodeURIComponent(name)}`,
  };
}

module.exports = { readChat, readableText, picturesOf, noneIsPicture, picturesInView, besidePicture, picturesForTurn, drawnPictureFile };
