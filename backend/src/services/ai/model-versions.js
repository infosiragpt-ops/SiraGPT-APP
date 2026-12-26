'use strict';

/**
 * Providers switch a model off some months after its next version. SiraGPT's
 * own calls (what a message asks for, the text of a picture, a title, a
 * memory) name theirs in a hundred files and in the .env. This is who answers
 * for each one, on the same API and with the same key: its next version and,
 * while it lives, the one that was named.
 *
 * The model that a person picked is never changed for another (AGENTS.md
 * §13): when its provider retires it, the person is told and it leaves the
 * picker.
 */

const { AsyncLocalStorage } = require('async_hooks');
const { acceptedPayload } = require('./openai-sampling-params');
const { confirmRetry } = require('./request-retry-check');

const DATED = '(?:-20\\d\\d-\\d\\d-\\d\\d|-\\d{4})?(?:-preview)?$';
const named = (names) => new RegExp(`^(?:${names})${DATED}`);

// OpenAI ends GPT-4o and GPT-4.1 on 14 January 2027, and Google ended Gemini
// 2.5 on 1 December 2026. Who takes over is what each provider says, or what
// it has at the same price.
const SMALL = named('gpt-4o(?:-mini)?|chatgpt-4o-latest|gpt-4\\.1(?:-mini|-nano)?|gpt-3\\.5-turbo(?:-16k)?|gpt-5-(?:mini|nano)|o[134]-mini');
const LARGE = named('gpt-4(?:-32k|-turbo)?|gpt-4\\.5|gpt-5|o1|o3');
const GEMINI = [
  [/^gemini-(?:1\.5|2\.0|2\.5)-(?:flash|pro)(?:-preview)?-tts$/, 'gemini-3.8-flash-tts'],
  [/^gemini-(?:1\.5|2\.0|2\.5)-flash(?!.*(?:image|audio|live))/, 'gemini-3.5-flash-lite'],
  [/^gemini-(?:1\.5|2\.0|2\.5)-pro/, 'gemini-3.8-flash'],
];
const behind = (vendor, rules) => rules.map(([rule, next]) => [rule, next, vendor]);
const OPENAI = [[SMALL, 'gpt-6-luna'], [LARGE, 'gpt-6-sol'], [/^gpt-4o(?:-mini)?-search-preview/, 'gpt-5-search-api']];
const DEEPSEEK = [[/^deepseek-(?:chat|reasoner|coder)$/, 'deepseek-v4-flash']];
const NEXT = {
  'api.openai.com': OPENAI,
  'generativelanguage.googleapis.com': GEMINI,
  'api.deepseek.com': DEEPSEEK,
  'api.cerebras.ai': [[/^(?:llama-?[34]|qwen-3)/, 'gpt-oss-120b']],
  'openrouter.ai': [...behind('openai/', OPENAI), ...behind('google/', GEMINI), ...behind('deepseek/', DEEPSEEK)],
};

const REST_MS = 60 * 60_000;
const DAY_MS = 24 * REST_MS;
const resting = new Map(); // the ones that this account cannot use yet
const gone = new Map(); // the ones that their provider says it no longer has

const bare = (model) => String(model || '').slice(String(model || '').lastIndexOf('/') + 1).toLowerCase();
const picks = new AsyncLocalStorage();
/** Runs a turn: the model that the person picked for it keeps its name, with or without its vendor. */
const asPicked = (model, work) => picks.run(bare(model), work);

const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
const lives = (list, model) => !(list.get(model) > Date.now());

/** The models that answer for this one at that provider, in the order they are tried. */
function versionsOf(model, host) {
  if (picks.getStore() === bare(model)) return [model];
  const [, next, vendor = ''] = (NEXT[host] || []).find(([rule, , of = '']) => (
    model.startsWith(of) && rule.test(model.slice(of.length).toLowerCase()))) || [];
  if (!next) return [model];
  const versions = [vendor + next, model].filter((one) => lives(resting, one) && lives(gone, one));
  return versions.length ? versions : [vendor + next];
}

const statusOf = (err) => Number(err?.status ?? err?.statusCode) || 0;

/** «It does not exist or you do not have access to it»: most say both at once, and only they know which. */
const mayLackAccess = (err) => /\bhave access\b/i.test(String(err?.message || ''));

/** The provider no longer has this model: it says so, or it is one of those that end and it does not find it. */
function isGone(err) {
  const message = String(err?.message || '');
  if (mayLackAccess(err)) {
    const [, model = ''] = /\bmodel[\s`'":]+([\w./:-]+)/i.exec(message) || [];
    return Object.values(NEXT).flat().some(([rule, , vendor = '']) => model.startsWith(vendor) && rule.test(model.slice(vendor.length).toLowerCase()));
  }
  const { isImageModelGone } = require('../image-error-classifier');
  return ['model_not_found', 'model_decommissioned'].includes(err?.code)
    || /model not exist|is not a valid model id|no endpoints found for|not_found_error[^}]*\bmodel: /i.test(message)
    || isImageModelGone(err);
}

/** Whether the provider said today that it no longer has the model. */
const isRetired = (model) => !lives(gone, String(model || ''));

/** Whether the version before this one takes over: not when the key, the credit or the person's Stop ends both. */
function givesWay(model, err) {
  const { isBillingError } = require('./billing-failover');
  if (/abort/i.test(`${err?.name} ${err?.constructor?.name}`) || statusOf(err) === 401 || isBillingError(err)) return false;
  if (isGone(err) || [403, 404].includes(statusOf(err))) resting.set(model, Date.now() + REST_MS);
  console.warn(`[models] ${model} did not answer; the one before it does:`, String(err?.message || err).slice(0, 200));
  return true;
}

/**
 * Asks the model or the version that answers for it.
 * @param {string} host of the provider's API
 * @param {(model: string) => Promise<any>} work rejects with `status` when the provider refuses
 */
async function askVersion(model, host, work) {
  const versions = versionsOf(model, host);
  let first;
  for (const version of versions) {
    try {
      return await work(version);
    } catch (err) {
      if (version !== versions.at(-1) && givesWay(version, err)) {
        first = err;
        continue;
      }
      if (version === model && isGone(err)) gone.set(model, Date.now() + DAY_MS);
      throw first && isGone(err) ? first : err;
    }
  }
}

/** The body for another model than the one it was written for. */
function bodyFor(body, model, host) {
  if (model === body.model) return body;
  const next = acceptedPayload({ ...body, model });
  // The limit of a short answer counts what is reasoned too: who was asked did not reason, unless it was made for that.
  const asked = ['reasoning', 'reasoning_effort', 'thinking'].some((field) => next[field] !== undefined);
  if (!next.messages || asked || /^(?:o[134]|deepseek-reasoner)\b/.test(bare(body.model))) return next;
  if (host === 'openrouter.ai') next.reasoning = { effort: 'none' };
  else if (/^gpt-6/.test(model)) next.reasoning_effort = 'none';
  else if (/^deepseek-v4/.test(model)) next.thinking = { type: 'disabled' };
  return next;
}

/** Every client of the OpenAI SDK asks through here, whoever made it. */
function installModelVersions(OpenAI = require('openai').OpenAI) {
  const { makeRequest } = OpenAI.prototype;
  if (makeRequest.versions) return;
  OpenAI.prototype.makeRequest = async function makeRequestOfVersion(asked, retries, retryOf) {
    const options = await asked;
    const model = options?.body?.model;
    // A retry of the SDK is for the version that it was made with.
    if (typeof model !== 'string' || retryOf !== undefined) return makeRequest.call(this, options, retries, retryOf);
    const host = hostOf(this.baseURL);
    let tries = 0;
    return askVersion(model, host, async (version) => {
      // Whoever sends what a person wrote may have to ask again before it is sent again.
      if (tries++) await confirmRetry(options);
      return makeRequest.call(this, { ...options, body: bodyFor(options.body, version, host) }, retries, retryOf);
    });
  };
  OpenAI.prototype.makeRequest.versions = true;
}

/** Another key may have what the one before did not. */
const forget = () => { resting.clear(); gone.clear(); };

module.exports = { askVersion, asPicked, forget, installModelVersions, isGone, isRetired, mayLackAccess, versionsOf };
