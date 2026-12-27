'use strict';

/**
 * The image model of a turn that names none.
 *
 * Pictures are asked for in words, so nobody picks an image model on screen:
 * the first active model of the admin catalog that can do the job answers.
 * That is: the user's plan includes it, its provider is connected and has
 * credit and, to change a picture, the model edits. Without one that edits, a
 * connected model still redraws a follow-up («ponle un sombrero»). When none
 * is connected the first one is returned, and its own error names the cause.
 */

// Grok image rows were once saved as TEXT; the curator reads both.
const ACTIVE_ROWS = {
  where: { type: { in: ['IMAGE', 'TEXT'] }, isActive: true },
  select: { id: true, name: true, provider: true, type: true, isActive: true },
  orderBy: { createdAt: 'asc' },
};
const NO_MODEL = {
  code: 'image_model_unavailable',
  error: 'No hay un modelo de imagen activo en este momento. Inténtalo más tarde.',
};
const REST_MS = 10 * 60_000;
// Another try cannot cure these; a provider that is slow or refuses the
// words of one picture is not one of them.
const REFUSALS = new Set(['billing', 'auth', 'forbidden', 'unconfigured']);
const resting = new Map();

/** The active image rows of the catalog, in its order. */
async function activeImageRows(prisma, plan) {
  const { curateVisibleAdminMediaModels } = require('../visible-model-catalog');
  const engine = require('./image-engine');
  const plans = require('../ai-product-os/model-router');
  const rows = curateVisibleAdminMediaModels(await prisma.aiModel.findMany(ACTIVE_ROWS), 'IMAGE', {
    allowedNames: new Set(),
    isRoutable: (name) => Boolean(engine.resolveImageModelRoute(name)),
  });
  return rows.filter((row) => {
    const entry = plan ? plans.getModel(row.name) : null;
    return !entry || plans.isPlanEligible(entry.plans, plan);
  });
}

/** Where a catalog row runs: a slug of the catalog runs on OpenRouter, whatever family it belongs to. */
function runsOn({ provider, name }) {
  const { resolveGenerateProvider } = require('../ai/provider-inference');
  return require('./image-model-capabilities').engineProviderForModel(resolveGenerateProvider(provider, name), name);
}

async function imageModels({ prisma, editing = false, background, plan } = {}) {
  const { imageModelCapabilities } = require('./image-model-capabilities');
  const { isOutOfCredit } = require('../ai/billing-failover');
  const engine = require('./image-engine');
  const rows = (await activeImageRows(prisma, plan)).map((row) => {
    const provider = runsOn(row);
    return {
      model: row.name,
      provider: row.provider,
      able: !editing || (imageModelCapabilities(row)?.imageEdit === true
        && (!background || engine.canEditImage({ model: row.name, provider, background }))),
      ready: engine.isProviderConfigured(provider) && !isOutOfCredit(provider) && !(resting.get(row.name) > Date.now()),
    };
  });
  const rank = ({ able, ready }) => (ready ? 0 : 2) + (able ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b));
}

/**
 * @param {{ prisma: object, editing?: boolean, background?: 'transparent', plan?: string }} options
 * @returns {Promise<{ model: string, provider: string } | null>} null without an active image model
 */
async function activeImageModel(options) {
  const [choice] = await imageModels(options);
  return choice ? { model: choice.model, provider: choice.provider } : null;
}

/** The same, for a new installation too: its catalog has no rows until somebody lists them. */
async function imageModelForTurn(options) {
  const active = await activeImageModel(options);
  if (active) return active;
  const sync = require('../model-sync-service');
  await sync.ensureStaticCatalogModels({ types: ['IMAGE'], maxAgeMs: sync.STATIC_CATALOG_MEMO_MS }).catch(() => null);
  return activeImageModel(options);
}

/** Whether the model draws nothing at all now: no credit, a rejected key, not allowed or gone from its provider. */
function cannotDraw(failure) {
  const { imageFailureCause, isImageModelGone } = require('../image-error-classifier');
  return REFUSALS.has(imageFailureCause(failure)) || isImageModelGone(failure);
}

/**
 * The model that takes over when the provider of another one has no credit,
 * rejects the key, forbids the model or no longer has it: nobody chose that
 * model, so the picture does not depend on it. It rests meanwhile.
 *
 * @param {{ model: string, provider: string }} failed
 * @param {{ attempts?: object[], message?: string }} failure what the image engine returned or threw
 * @returns {Promise<{ model: string, provider: string } | null>} null when another model would not help, or none is left
 */
async function nextImageModel(failed, failure, options) {
  const { isImageBillingError, isImageModelGone } = require('../image-error-classifier');
  if (!cannotDraw(failure)) return null;
  if (isImageModelGone(failure)) console.warn(`[images] ${failed.provider}/${failed.model} no longer exists at its provider: turn it off in Admin → Modelos`);
  resting.set(failed.model, Date.now() + REST_MS);
  // The credit is the account's: every model of that provider is out of it.
  // (With a little left, a text answer can still be paid.)
  if (isImageBillingError(failure)) require('../ai/billing-failover').markOutOfCredit(runsOn({ provider: failed.provider, name: failed.model }), failure);
  const next = (await imageModels(options)).find(({ model, able, ready }) => able && ready && model !== failed.model);
  return next ? { model: next.model, provider: next.provider } : null;
}

/**
 * One picture by the active model that can do the job, or by the next one when its provider refuses.
 * @param {{ prisma: object, editing?: boolean, background?: 'transparent', plan?: string }} options
 * @param {(model: string) => Promise<object>} draw  one attempt with the image engine
 * @returns {Promise<object>} what the engine answered, or that no image model is active
 */
async function withActiveModel(options, draw) {
  let choice = await imageModelForTurn(options);
  if (!choice) return { ok: false, ...NO_MODEL };
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const result = await draw(choice.model);
    // eslint-disable-next-line no-await-in-loop
    const next = result.ok ? null : await nextImageModel(choice, result, options);
    if (!next) return result;
    choice = next;
  }
}

module.exports = { activeImageModel, imageModelForTurn, nextImageModel, withActiveModel, cannotDraw, NO_MODEL, _resting: resting };
