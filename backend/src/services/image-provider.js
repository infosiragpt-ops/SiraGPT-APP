'use strict';

/**
 * F4 PR15 — Image provider abstraction.
 *
 * Wraps the underlying image-generation backends behind a stable
 * `generate(spec)` interface so route handlers can switch providers
 * via env `IMAGE_PROVIDER` without changes. Three providers ship in
 * this PR:
 *
 *   - mock   (default)  — placeholder URL, no external call. Useful
 *                         for unit tests + the F4 "transparent mock"
 *                         disclaimer when no API key is present.
 *   - openai            — calls the OpenAI Images API (DALL-E).
 *                         Requires OPENAI_API_KEY.
 *   - none              — disabled; every request fails 503. Use this
 *                         on prod when you want to surface "service
 *                         under maintenance" without changing code.
 *
 * Returns shape:
 *   { ok: true, assets: [{ url, format, sizeBytes? }], providerUsed }
 *   { ok: false, code: 'PROVIDER_DOWN' | 'MODERATED' | 'PROVIDER_ERROR',
 *     reason?: string, providerUsed }
 *
 * Refund-on-failure is handled by the caller via charge-credits.refundLastCharge.
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_PROVIDER = process.env.IMAGE_PROVIDER || 'openai';
const DEFAULT_IMAGE_TIMEOUT_MS = 120_000;
const MAX_IMAGE_TIMEOUT_MS = 3_570_000;

function resolveImageTimeoutMs(env = process.env) {
  const parsed = Number.parseInt(env.IMAGE_GEN_TIMEOUT_MS || '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_IMAGE_TIMEOUT_MS;
  return Math.min(MAX_IMAGE_TIMEOUT_MS, Math.max(1_000, parsed));
}

function pickProvider(spec) {
  if (spec && spec.provider) return spec.provider;
  return DEFAULT_PROVIDER;
}

function buildMockSvg(prompt) {
  // Tiny inline SVG placeholder so a UI can render *something* during
  // the F4 rollout while a real provider key is being wired up.
  const safePrompt = String(prompt || '').slice(0, 80).replace(/[<>&]/g, ' ');
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">',
    '  <rect width="100%" height="100%" fill="#0d1117"/>',
    '  <text x="50%" y="48%" text-anchor="middle" fill="#7d8590" font-family="system-ui" font-size="20">Vista previa simulada</text>',
    `  <text x="50%" y="56%" text-anchor="middle" fill="#7d8590" font-family="system-ui" font-size="14">${safePrompt}</text>`,
    '</svg>',
  ].join('\n');
}

async function generateMock(spec) {
  if (spec?.signal?.aborted) throw spec.signal.reason;
  const { prompt, n = 1 } = spec;
  const assets = [];
  for (let i = 0; i < Math.min(n, 4); i += 1) {
    assets.push({
      url: 'data:image/svg+xml;utf8,' + encodeURIComponent(buildMockSvg(prompt)),
      format: 'svg',
      sizeBytes: 512,
      isMock: true,
    });
  }
  return { ok: true, assets, providerUsed: 'mock' };
}

async function generateOpenAI(spec) {
  if (spec?.signal?.aborted) throw spec.signal.reason;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, code: 'PROVIDER_DOWN', reason: 'OPENAI_API_KEY missing', providerUsed: 'openai' };
  }
  const [width, height] = String(spec.size || '').split('x').map(Number);
  const result = await require('./media/image-engine').generateImage({
    prompt: String(spec.prompt || '').slice(0, 4000), provider: 'openai', model: spec.model, pinned: spec.pinned,
    canvas: width > 0 && height > 0 ? { width, height } : undefined,
    n: Math.min(spec.n || 1, 4), timeoutMs: resolveImageTimeoutMs(), signal: spec.signal,
  });
  if (result.ok) return { ok: true, assets: result.images.map(({ b64 }) => ({ url: `data:image/png;base64,${b64}`, format: 'png' })), providerUsed: 'openai' };
  if (spec?.signal?.aborted) throw spec.signal.reason;
  const { isImageSafetyRefusal } = require('./image-error-classifier');
  return {
    ok: false, code: isImageSafetyRefusal(result) ? 'MODERATED' : 'PROVIDER_ERROR',
    reason: result.attempts.at(-1)?.error || result.error, providerUsed: 'openai',
  };
}

async function generateNone() {
  return { ok: false, code: 'PROVIDER_DOWN', reason: 'IMAGE_PROVIDER=none', providerUsed: 'none' };
}

async function generate(spec) {
  if (spec?.signal?.aborted) throw spec.signal.reason;
  const provider = pickProvider(spec);
  switch (provider) {
    case 'mock':   return generateMock(spec);
    case 'openai': return generateOpenAI(spec);
    case 'none':   return generateNone();
    default:
      return { ok: false, code: 'PROVIDER_DOWN', reason: `unknown provider ${provider}`, providerUsed: provider };
  }
}

module.exports = {
  DEFAULT_PROVIDER,
  generate,
  pickProvider,
  resolveImageTimeoutMs,
};
