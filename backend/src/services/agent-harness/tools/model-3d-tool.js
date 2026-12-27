'use strict';

/**
 * create_3d_model — a real 3D model made, or changed, inside an answer. The
 * page asks /generate-3d; this is for the messages that are answered with the
 * page closed and for the ones that ask for something else too. The chat route
 * offers it with `ctx.models3d`: who reads the request, and how it is shown.
 */

const { z } = require('zod');

const TIMEOUT_MS = 12 * 60_000;

const inputSchema = z.object({
  request: z.string().min(1).max(4000).describe('What they want, with their own words and what the conversation adds: of which picture or thing it is, or what changes in the model that they have; its colour, what it is made of, how large it is, and the types of file that they need (GLB always comes; STL to print, OBJ to edit).'),
}).strict();

function buildModel3dTool() {
  return {
    name: 'create_3d_model',
    description: [
      'Makes a real 3D model, an object that the person turns round in the chat and downloads: from a picture of the conversation, their logo, a name, or only from words. It also changes the model that the chat shows (thicker, another colour, metal, larger, with a hat) and gives it as STL or OBJ.',
      'WHEN TO USE: they want a thing «en 3D», an object to print in 3D, to see in augmented reality or to take to a game, a GLB, STL or OBJ of a picture or a thing, or a change of the model in view.',
      'WHEN NOT TO USE: a picture that only looks 3D («una ilustración estilo 3D», a render) is generate_image; a 3D chart is create_chart; a part with exact measures that fits another, a molecule or the graph of a function is made with python_exec.',
      'It finds the pictures and the models of the chat by itself. The app shows the model with the answer: never write a link to it nor describe a file that is not in the result.',
    ].join(' '),
    inputSchema,
    permissionTier: 'auto',
    timeoutMs: TIMEOUT_MS,
    abortOnTimeout: true,
    humanDescription: () => 'Modelando en 3D',
    execute: async ({ request } = {}, ctx = {}) => {
      const { models3d, userId, chatId } = ctx;
      if (!models3d || !userId || !chatId) return { ok: false, code: 'model_3d_unavailable', error: 'Los modelos 3D no están disponibles en este mensaje.' };
      const refused = await require('../../agents/visual-media-tools').planRefusal(ctx, 'model_3d');
      if (refused) return refused;
      const { readView, makeAsked, whyNot } = require('../../media/model-task');
      const recovered = new Set((ctx.recoveredFileIds || []).map(String));
      try {
        const view = await readView({ userId, chatId, sentIds: (ctx.fileIds || []).map(String).filter((id) => !recovered.has(id)) });
        const made = await makeAsked({
          userId, chatId, plan: ctx.userPlan, prompt: request, view, timeZone: ctx.timeZone, signal: ctx.callSignal || ctx.signal,
          sees: () => ctx.pictureReader(), reads: models3d.reads, everywhere: models3d.everywhere,
        });
        // Something has to be known first: the person is asked.
        if (!made.files.length) return { ok: true, made: 0, ask: made.reply };
        if (made.tokens) await ctx.chargePictures?.({ model: 'model-3d', count: made.tokens / 1000 });
        models3d.show(made.files);
        return {
          ok: true,
          models: made.files.filter(({ type }) => type === 'model3d').map(({ title, made: { size, finish } }) => ({ title, sizeCm: size, finish })),
          files: made.files.map(({ name }) => name),
          message: made.reply,
        };
      } catch (error) {
        if ((ctx.callSignal || ctx.signal)?.aborted) throw error;
        console.warn('[model-3d] the chat could not make it:', error?.code || error?.name, error?.message);
        const unavailable = ['E_AUTH', 'E_QUOTA'].includes(error?.code);
        return { ok: false, code: unavailable ? 'model_3d_unavailable' : error?.code || 'E_MODEL_3D', error: whyNot(error) || 'No se pudo crear el modelo 3D. Vuelve a pedirlo en unos minutos.' };
      }
    },
  };
}

module.exports = { buildModel3dTool, TIMEOUT_MS };
