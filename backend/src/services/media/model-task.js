'use strict';

/**
 * A 3D model asked for in a chat: what the message may be about, who reads it,
 * what draws and builds it, and what is kept with the answer so that the next
 * message can change it. /generate-3d makes it as a task of the chat, and the
 * chat's own tool does when the page is closed or something else is asked too.
 */

const fs = require('node:fs/promises');
const prisma = require('../../config/database');
const { readChat, picturesInView } = require('./chat-pictures');
const { PICTURE_IN_VIEW } = require('./media-request');
const { resolveImageSource } = require('./image-source');
const { isPictureType } = require('./picture-for-model');
const { conversationText } = require('../chat-pieces');
const { planModels, makeModels, TOGETHER } = require('./model-3d');
const { solidMaker, buildSolid } = require('./solid-from-picture');
const { convertGlb } = require('./glb');
const { shownAt } = require('./picture-card');
const { pictureName } = require('./picture-file');
const { saveMadeFile, publicUploadUrl } = require('./made-file');

const MOST_SENT = 8;
const MOST_OLDER = 6;
const LONGEST_CONVERSATION = 16_000;
const MIME = { glb: 'model/gltf-binary', stl: 'model/stl', obj: 'model/obj' };
const PICTURE_TYPE = { 'image/jpeg': 'jpg', 'image/webp': 'webp' };
/** When whoever read the message said nothing for the person. */
const DONE_ES = (titles) => `${titles.length > 1 ? 'Tus modelos 3D están listos' : 'Tu modelo 3D está listo'}: ${titles.map((title) => `«${title}»`).join(', ')}.`;

const failure = (code, message) => Object.assign(new Error(message), { code });

/** The file of a person, whole. Null when it is not theirs or is not there any more. */
async function ownFile(userId, fileId) {
  const record = fileId && await prisma.file.findFirst({ where: { id: String(fileId), userId, deletedAt: null } });
  if (!record) return null;
  const { path, cleanup } = await require('../object-storage').toLocalTemp(record.path).catch(() => ({}));
  try { return path ? { record, buffer: await fs.readFile(path) } : null; } catch { return null; } finally { await cleanup?.(); }
}

const short = (text) => (String(text || '').length > 160 ? `${text.slice(0, 160)}…` : String(text || ''));
const describe = ({ drawn, about }) => (drawn ? `drawn in this chat${about ? ` for «${short(about)}»` : ''}` : `sent by the person${about ? ` as «${short(about)}»` : ''}`);

/**
 * What a message may be about: the models that the chat gave last, and its
 * pictures, first the ones that whoever reads the message has to see.
 */
async function readView({ userId, chatId, before = null, sentIds = [], repliedId = null }) {
  const [messages, rows] = await Promise.all([
    readChat(prisma, { userId, chatId, before, take: 2 * PICTURE_IN_VIEW }),
    sentIds.length ? prisma.file.findMany({ where: { id: { in: sentIds }, userId, deletedAt: null } }) : [],
  ]);
  rows.sort((a, b) => sentIds.indexOf(a.id) - sentIds.indexOf(b.id));
  const inChat = messages.flatMap(({ pictures }) => pictures).filter(({ id, figure }, index, all) => !figure && all.findIndex((one) => one.id === id) === index);
  const sent = rows.filter(({ mimeType }) => isPictureType(mimeType)).slice(0, MOST_SENT);
  const first = [
    ...(repliedId ? [{ id: repliedId, needed: true, about: `the one that the person is replying to${inChat.some(({ id }) => id === repliedId) ? `, ${describe(inChat.find(({ id }) => id === repliedId))}` : ''}` }] : []),
    // The one that they are replying to comes with the message too.
    ...sent.filter(({ id }) => id !== repliedId).map(({ id, originalName }) => ({ id, needed: true, about: `sent with this message as «${short(originalName)}»` })),
  ];
  const seen = first.length ? first : picturesInView(messages).pictures.map((picture) => ({ id: picture.id, shown: true, about: describe(picture) }));
  return {
    messages, sent: rows,
    models: messages.find(({ models }) => models.length)?.models || [],
    pictures: [...seen, ...inChat.filter(({ id }) => !seen.some((one) => one.id === id)).slice(0, MOST_OLDER).map((picture) => ({ id: picture.id, about: `${describe(picture)}, further back in the chat` }))],
  };
}

/** The picture that each one is drawn as: by the active model that can, or by the next one when its provider refuses. */
const drawnBy = (plan) => async ({ prompt, pictures, signal }) => {
  const engine = require('./image-engine');
  const { withActiveModel } = require('./active-image-model');
  const [first, ...others] = pictures;
  const job = { prompt, aspectRatio: '1:1', quality: 'high', n: 1, signal };
  const result = await withActiveModel({ prisma, plan, editing: Boolean(first) }, (model) => (first
    ? engine.editImage({ ...job, model, imageBuffer: first.buffer, mimeType: first.mimeType, referenceImages: others.map(({ buffer, mimeType }) => ({ buffer, mimeType })), isNew: true })
    : engine.generateImage({ ...job, model })));
  if (!result.ok || !result.images?.length) throw Object.assign(new Error(result.error || 'the picture was not drawn'), { code: result.code, attempts: result.attempts || [] });
  const buffer = Buffer.from(result.images[0].b64, 'base64');
  return { buffer, mimeType: `image/${(await require('sharp')(buffer).metadata()).format}` };
};

/** What takes most of the time in what is going to be made. */
function wayOf(plans) {
  const ways = plans.map(({ make, words }) => (make === 'same' ? 'same' : `${make === 'flat' ? 'flat' : 'solid'}${words ? '-drawn' : ''}`));
  return ['solid-drawn', 'solid', 'flat-drawn', 'flat', 'same'].find((way) => ways.includes(way));
}

const UNAVAILABLE = new Set(['E_AUTH', 'E_QUOTA']);
/** Why one was not made, for the person. Empty when nothing else can be said than to try again. */
function whyNot(error) {
  if (UNAVAILABLE.has(error?.code) && !error.attempts) return 'No pude crear el modelo 3D: el servicio que les da volumen a las cosas no está disponible en este momento. Inténtalo más tarde. Un logo, unas letras o un dibujo plano sí los puedo pasar a 3D ahora.';
  if (error?.code === 'E_CONTENT') return 'No pude crear el modelo 3D: el servicio que lo construye no aceptó esa imagen. Prueba con otra foto o descríbeme lo que quieres.';
  if (error?.code === 'E_SHAPE') return 'No encontré una forma clara en esa imagen para darle volumen. Prueba con una más nítida y con el fondo liso.';
  if (error?.code === 'E_PROVIDER' && error.several) return 'No pude crear el modelo 3D: el servicio que une las fotos de varios lados no respondió. Pídelo otra vez en unos minutos, o dime que lo haga solo con la foto de frente.';
  if (error?.code === 'E_PICTURE') return 'No encontré esa imagen en este chat. Adjúntala y pídelo otra vez.';
  return error?.attempts ? require('../image-error-classifier').classifyImageGenError(error, {}).message : '';
}

/**
 * The models that a message asks for, made and saved.
 * @param {{ userId: string, chatId: string, plan?: string, prompt: string, view: object, timeZone?: string, signal?: AbortSignal,
 *   sees: () => Promise<Function|null>, reads?: Function|null, everywhere?: () => Promise<boolean>, doing?: (label: string) => void, expect?: (way: string, units: number) => void }} turn
 *   `sees`: who can look at a picture. `reads`: who answers when there is none. `everywhere`: whether their other chats are remembered.
 *   `doing`, `expect`: what the card says while it waits
 * @returns {Promise<{ reply: string, files: object[], tokens: number, partial: boolean }>}  without files when something has to be asked first
 */
async function makeAsked({ userId, chatId, plan, prompt, view, timeZone, signal, sees, reads = null, everywhere = async () => false, doing = () => {}, expect = () => {} }) {
  const access = { prisma, userId, chatId, signal, requireChatOwnership: true, anyChat: true };
  const open = async (picture) => {
    if (picture.buffer) return picture;
    const source = await resolveImageSource({ fileId: picture.id }, access).catch(() => null);
    if (!source) throw failure('E_PICTURE', 'a picture is not there any more');
    return Object.assign(picture, { buffer: source.buffer, mimeType: source.mimeType, url: shownAt(source, userId) });
  };
  const opened = async (picture) => open(picture).then(() => picture, (error) => { if (picture.needed) throw error; return null; });
  const look = await sees();
  const uploads = view.sent.filter(({ mimeType }) => isPictureType(mimeType)).map(({ id }) => id);
  const [seen, models, found] = await Promise.all([
    Promise.all(view.pictures.filter(({ needed, shown }) => needed || shown).map(opened)),
    Promise.all(view.models.map(async (file) => {
      const [glb, picture] = await Promise.all([ownFile(userId, file.fileId), file.pictureId ? open({ id: file.pictureId }).catch(() => null) : null]);
      return glb && { glb: glb.buffer, picture, made: { title: file.title, ...file.made } };
    })),
    // «mi logo en 3D», with the logo in another chat.
    require('./picture-memory').placeInPicture({
      prisma, userId, chatId, prompt, fileId: view.pictures.find(({ needed, shown }) => needed || shown)?.id || null, uploads, isNew: true, everywhere, reader: async () => look, timeZone, signal,
    }).catch((error) => { console.warn('[model-3d] picture memory failed:', error?.code || error?.name); return null; }),
  ]);
  signal?.throwIfAborted();
  if (found?.missing) return { reply: 'No encontré esa imagen en tus chats. Adjúntala aquí y la paso a 3D.', files: [], tokens: 0, partial: true };
  const pictures = [
    ...(found?.pictures || []).map(({ id, source, name, url }) => ({ id, buffer: source.buffer, mimeType: source.mimeType, url, about: `from an earlier chat of the person${name ? `, «${short(name)}»` : ''}: the one that they speak of` })),
    ...seen.filter(Boolean),
    ...view.pictures.filter(({ needed, shown }) => !needed && !shown),
  ];
  const there = models.filter(Boolean);
  const conversation = conversationText(view.messages, { documents: await require('../agents/piece-task').documentsOf(view.messages, userId), room: LONGEST_CONVERSATION });
  const asked = await planModels({ request: prompt, conversation, models: there, pictures, ask: there.some(({ picture }) => picture) || pictures.some(({ buffer }) => buffer) ? look : reads || look });
  signal?.throwIfAborted();
  if (asked.ask) return { reply: asked.ask, files: [], tokens: 0, partial: true };

  const { plans, images } = asked;
  expect(wayOf(plans), Math.ceil(plans.length / TOGETHER));
  const fal = plans.some(({ make }) => make === 'solid' || make === 'any') ? await solidMaker({ prisma }) : null;
  let second = false;
  const another = () => { second = true; doing('Sigo con otro servicio 3D'); };
  const { models: ready, failures } = await makeModels(plans, {
    models: there, images, open, look, signal, doing,
    draw: drawnBy(plan),
    build: fal && ((sides) => buildSolid(sides, { fal, signal, another })),
  });
  const files = (await Promise.all(ready.map((model) => saved(model, userId)))).flat();
  const missing = ready.flatMap(({ made, formats, files: given }) => formats.filter((type) => !given.some((file) => file.type === type)).map((type) => `${type.toUpperCase()} de «${made.title}»`));
  return {
    files,
    partial: failures.length > 0,
    tokens: 1000 * ready.reduce((sum, { drawn, built }) => sum + drawn + Number(built), 0),
    reply: [
      asked.reply || DONE_ES(ready.map(({ made }) => made.title)),
      second && ready.some(({ built }) => built) && 'El servicio que uso primero no respondió, así que lo construyó otro.',
      missing.length > 0 && `No pude preparar el ${missing.join(' ni el ')}: descárgalo en GLB, que abre en cualquier programa 3D.`,
      failures.length > 0 && `${failures.length > 1 ? 'Faltaron' : 'Faltó'} ${failures.map(({ title }) => `«${title || 'uno'}»`).join(', ')}. ${whyNot(failures[0].error) || 'Vuelve a pedirlo en unos minutos.'}`,
    ].filter(Boolean).join('\n\n'),
  };
}

/** A model and what goes with it, as files of the answer. */
async function saved({ glb, picture, made, files }, userId) {
  const { title, ...rest } = made;
  const keep = (type, buffer) => {
    const name = pictureName({ title, type });
    return saveMadeFile({ type, mimeType: MIME[type], buffer }, { userId, name, called: name });
  };
  // The picture that it was made from: the next change begins there.
  const from = !picture || picture.id ? picture : await (async () => {
    const type = PICTURE_TYPE[picture.mimeType] || 'png';
    const file = await saveMadeFile({ type, mimeType: picture.mimeType, buffer: picture.buffer }, { userId, name: pictureName({ title, type }), called: pictureName({ title, type }) });
    return { id: file.fileId, url: file.url };
  })();
  const model = await keep('glb', glb);
  return [
    { ...model, type: 'model3d', title, made: rest, ...(from ? { pictureId: from.id, posterUrl: from.url } : {}) },
    ...await Promise.all(files.map(async ({ type, buffer }) => ({ ...await keep(type, buffer), type: 'document' }))),
  ];
}

/** A model of the person in another type of file, for the menu of the viewer. Null when it is not theirs. */
async function inAnotherType(userId, fileId, type, signal) {
  const model = await ownFile(userId, fileId);
  if (!model || model.record.mimeType !== MIME.glb) return null;
  return { buffer: await convertGlb(model.buffer, type, { signal }), mimeType: MIME[type], name: model.record.originalName.replace(/\.glb$/i, `.${type}`) };
}

/** The pictures and the documents that came with the message, as its bubble shows them. */
const asSent = (rows, userId) => (rows.length ? JSON.stringify(rows.map((record) => ({
  id: record.id, fileId: record.id, name: record.originalName, filename: record.filename, type: record.mimeType, url: publicUploadUrl(shownAt({ record }, userId)),
}))) : undefined);

module.exports = { readView, makeAsked, inAnotherType, asSent, whyNot };
