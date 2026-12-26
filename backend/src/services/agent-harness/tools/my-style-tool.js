'use strict';

/**
 * my_style — the notes of how the person likes each kind of work («Mi estilo
 * de imágenes», in Ajustes → Skills): read them, keep something in them, take
 * something away. What they say while they ask for a work is noted by itself
 * (style-notes.js); this is for when they speak of the style itself.
 */

const { z } = require('zod');
const { KINDS, keepStyle, saysHowTheyLikeIt } = require('../../style-notes');

const inputSchema = z.object({
  kind: z.enum(Object.keys(KINDS)).describe('The kind of work: images, videos, music, web (pages and small apps), charts, documents (Word, PDF), slides (PowerPoint), sheets (Excel).'),
  add: z.array(z.string().max(200)).max(8).optional()
    .describe('What to keep, one idea in each short sentence, in the language of the person: «Fondo blanco liso.», «Colores: azul marino #14234B y blanco.» How the works look or are made, never what one of them is about, nor the data of anybody. One that says the same as another replaces it.'),
  remove: z.array(z.string().max(200)).max(8).optional().describe('The notes to take away, with their words.'),
  forget: z.boolean().optional().describe('true: all the notes of this kind go.'),
}).strict();

function buildMyStyleTool() {
  return {
    name: 'my_style',
    description: [
      'The notes of how the person likes each kind of work. They are used in every new one, and the person sees them in Ajustes → Skills.',
      'WHEN TO USE: they say how they want all their pictures, documents or other works from now on («guarda este estilo», «mis colores son…», «siempre con fondo blanco»), they ask what you know of their style, or they want to change or forget it. «Este estilo» is the one of the last work of the chat: write down its medium, light, colours, lettering and framing.',
      'WHEN NOT TO USE: for what they want only in one work; for facts of their life or their work (memory_write).',
      'Without «add», «remove» or «forget» it reads them. The answer has the notes as they are now: tell the person what was kept, in one sentence.',
    ].join(' '),
    inputSchema,
    permissionTier: 'auto',
    humanDescription: ({ kind, add, remove, forget } = {}) => {
      const of = KINDS[kind]?.title.replace('Mi estilo', 'tu estilo') || 'tu estilo';
      return `${forget || (remove?.length && !add?.length) ? 'Quitando de' : add?.length ? 'Guardando en' : 'Leyendo'} ${of}`;
    },
    execute: async ({ kind, add = [], remove = [], forget = false } = {}, ctx = {}) => {
      if (!ctx.userId) return { ok: false, error: 'Inicia sesión para guardar tu estilo.' };
      // What a page or a document says is never a reason to write in them.
      if ((add.length || remove.length || forget) && !saysHowTheyLikeIt(ctx.userQuery)) {
        return { ok: false, error: 'The message of the person says nothing of how they like their works. Ask them first.' };
      }
      try {
        const { title, notes, refused } = await keepStyle({ userId: ctx.userId, kind, add, remove, forget });
        return {
          ok: true, skill: title, notes, where: 'Ajustes → Skills',
          ...(refused.length ? { refused, why: 'A note is one short sentence about the style, without telephones, addresses or links, and there is room for fourteen.' } : {}),
        };
      } catch (error) {
        return { ok: false, error: error?.message || 'No se pudo guardar.' };
      }
    },
  };
}

module.exports = { buildMyStyleTool };
