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

/**
 * @param {{ prisma: object, editing?: boolean, background?: 'transparent', plan?: string }} options
 * @returns {Promise<{ model: string, provider: string } | null>} null without an active image model
 */
async function activeImageModel({ prisma, editing = false, background, plan } = {}) {
  const { imageModelCapabilities, engineProviderForModel } = require('./image-model-capabilities');
  const { resolveGenerateProvider } = require('../ai/provider-inference');
  const { isOutOfCredit } = require('../ai/billing-failover');
  const engine = require('./image-engine');
  const rows = (await activeImageRows(prisma, plan)).map((row) => {
    const provider = resolveGenerateProvider(row.provider, row.name);
    const runsOn = engineProviderForModel(provider, row.name);
    return {
      model: row.name,
      provider: row.provider,
      edits: imageModelCapabilities(row)?.imageEdit === true
        && (!background || engine.canEditImage({ model: row.name, provider: runsOn, background })),
      ready: engine.isProviderConfigured(runsOn) && !isOutOfCredit(provider),
    };
  });
  const able = editing ? rows.filter((row) => row.edits) : rows;
  const choice = able.find((row) => row.ready) || rows.find((row) => row.ready) || able[0] || rows[0];
  return choice ? { model: choice.model, provider: choice.provider } : null;
}

module.exports = { activeImageModel };
