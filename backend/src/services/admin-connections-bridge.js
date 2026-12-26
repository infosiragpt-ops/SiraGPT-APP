'use strict';

/**
 * admin-connections-bridge — feeds the chat path with API keys
 * configured via /admin/connections without refactoring the
 * provider-routing layer.
 *
 * Strategy: at boot, and after any write to `admin_connections`,
 * the most-recent enabled row per providerKey wins. Its decrypted
 * apiKey is written into `process.env.<PROVIDER>_API_KEY`,
 * overriding whatever the .env file shipped. If no enabled row
 * exists for a provider, the original .env value is restored.
 *
 * Why mutate process.env? The chat path reads provider keys lazily
 * (`process.env.OPENAI_API_KEY` per request), so a runtime swap is
 * picked up immediately on the next call — no PM2 restart needed,
 * no refactor of the 6+ `createProviderClient` call sites.
 *
 * Constraints:
 *   - cluster-mode (PM2 SCALE=true) only updates the worker that
 *     handled the write; other workers stay stale until reload.
 *     The deployment is single-instance today, so this is fine.
 *     A follow-up could broadcast via Redis pub/sub.
 *   - admin_connections.apiKey is stored with the `enc:v1:` prefix
 *     plus an AES-256-CBC ciphertext from utils/encryption.js.
 */

const prisma = require('../config/database');
const { decrypt } = require('../utils/encryption');

const CUSTOM_BASE_URL_ENV = 'CUSTOM_BASE_URL';
const CUSTOM_API_KEY_ENV = 'CUSTOM_API_KEY';

const PROVIDER_ENV_MAP = Object.freeze({
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  cerebras: 'CEREBRAS_API_KEY',
  zai: 'ZAI_API_KEY',
  kimi: 'MOONSHOT_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  xai: 'XAI_API_KEY',
  together: 'TOGETHER_API_KEY',
  fireworks: 'FIREWORKS_API_KEY',
  fal: 'FAL_KEY',
  meta: 'MODEL_API_KEY',
  // TypeSafe AI (Jev decision model). Read lazily per request by
  // services/providers/typesafe.js — same mechanism as the chat providers.
  typesafe: 'TYPESAFE_API_KEY',
  // Music providers (production-music module): admin-managed keys feed the
  // music services, which read these env vars lazily per request — same
  // mechanism as the chat providers above. ELEVENLABS_API_KEY also serves
  // TTS; SUNO_API_KEY targets a Suno-compatible gateway (no official API).
  elevenlabs: 'ELEVENLABS_API_KEY',
  minimax: 'MINIMAX_API_KEY',
  suno: 'SUNO_API_KEY',
  // Speech-to-text providers of the transcription pool (audio-transcriber
  // cloudProviders reads these lazily per job, so a key pasted in
  // Admin → Conexiones is live on the next recording).
  assemblyai: 'ASSEMBLYAI_API_KEY',
  deepgram: 'DEEPGRAM_API_KEY',
  // Web search engines (Búsqueda rápida ladder in agents/web-search/
  // fast-search.js). Read lazily per search call, so a key pasted in
  // Admin → Conexiones is live on the next query.
  perplexity: 'PERPLEXITY_API_KEY',
  brave: 'BRAVE_SEARCH_API_KEY',
  tavily: 'TAVILY_API_KEY',
  exa: 'EXA_API_KEY',
  // `custom` is intentionally absent: each AdminConnection has its own
  // base URL (Ollama / vLLM / LM Studio). Live chat reads the row at
  // request time via services/ai/custom-provider-client.js — stuffing
  // OPENAI_BASE_URL would clobber the real OpenAI client.
});

const PROVIDER_ENV_ALIASES = Object.freeze({
  fal: ['FAL_API_KEY'],
  cerebras: ['GEMA4_API_KEY'],
  kimi: ['KIMI_API_KEY'],
  meta: ['META_API_KEY', 'LLAMA_API_KEY'],
  perplexity: ['PPLX_API_KEY'],
  brave: ['BRAVE_API_KEY'],
});

// providerKey (lowercase, panel form) → provider value in AiModel.provider column
const PROVIDER_CATALOG_MAP = Object.freeze({
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  mistral: 'Mistral',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  cerebras: 'Cerebras',
  zai: 'Z.ai',
  kimi: 'Kimi',
  deepseek: 'DeepSeek',
  xai: 'xAI',
  together: 'Together',
  fireworks: 'Fireworks',
  fal: 'fal.ai',
  meta: 'Meta',
  typesafe: 'TypeSafe',
  elevenlabs: 'ElevenLabs',
  minimax: 'MiniMax',
  suno: 'Suno',
});

// providerKey → { url, authHeader: (key) => headers }
const PROVIDER_PROBE = Object.freeze({
  openai:     { url: 'https://api.openai.com/v1/models',                            auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  anthropic:  { url: 'https://api.anthropic.com/v1/models',                         auth: (k) => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01' }) },
  gemini:     { url: 'https://generativelanguage.googleapis.com/v1beta/openai/models', auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  mistral:    { url: 'https://api.mistral.ai/v1/models',                            auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  groq:       { url: 'https://api.groq.com/openai/v1/models',                       auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  openrouter: { url: 'https://openrouter.ai/api/v1/auth/key',                       auth: (k) => ({ Authorization: `Bearer ${k}` }) }, // /auth/key requires valid user
  cerebras:   { url: 'https://api.cerebras.ai/v1/models',                           auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  zai:        { url: 'https://api.z.ai/api/paas/v4/models',                          auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  kimi:       { url: 'https://api.moonshot.ai/v1/models',                            auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  deepseek:   { url: 'https://api.deepseek.com/v1/models',                          auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  xai:        { url: 'https://api.x.ai/v1/models',                                  auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  together:   { url: 'https://api.together.xyz/v1/models',                          auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  fireworks:  { url: 'https://api.fireworks.ai/inference/v1/models',                auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  meta:       { url: 'https://api.meta.ai/v1/models',                               auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  typesafe:   { url: 'https://api.typesafe.ai/v1/models',                           auth: (k) => ({ Authorization: `Bearer ${k}` }) },
  fal:        { url: 'https://api.fal.ai/v1/models?limit=1',                         auth: (k) => ({ Authorization: /^key\s+/i.test(k) ? k : `Key ${k}` }) },
  // ElevenLabs authenticates with xi-api-key (not Bearer). GET /v1/models is
  // a lightweight key check — it lists TTS models, not music, but a 200
  // proves the key is valid for the account that also serves Music.
  elevenlabs: { url: 'https://api.elevenlabs.io/v1/models',                         auth: (k) => ({ 'xi-api-key': k }) },
  // AssemblyAI authenticates with a bare `authorization` header; listing
  // transcripts (limit 1) is the lightweight key check. Deepgram uses the
  // `Token` scheme; listing projects proves the key.
  assemblyai: { url: 'https://api.assemblyai.com/v2/transcript?limit=1',             auth: (k) => ({ authorization: k }) },
  // /v1/auth/token answers for any valid key, including a transcription-only
  // (usage:write) key that /v1/projects would refuse with 403.
  deepgram:   { url: 'https://api.deepgram.com/v1/auth/token',                       auth: (k) => ({ Authorization: `Token ${k}` }) },
  // MiniMax and the Suno gateway expose no verified lightweight key-check
  // endpoint, so they are intentionally unprobed: the write path fail-open
  // accepts them and reconcile reports them as present-but-unprobed.
});

const KEY_PREFIX = 'enc:v1:';
const UNREADABLE_KEY_REASON = 'Clave ilegible — vuelve a guardarla. Se guardó con otra clave de cifrado del servidor y no se puede leer: pega la API key de nuevo y guarda.';

// A row encrypted with an older ENCRYPTION key can't be read back ("bad
// decrypt"). That's a configuration state, not a per-boot error: warn ONCE per
// row (id + provider, never the ciphertext) and let the panel ask the admin to
// paste the key again.
const _undecryptableWarned = new Set();
function noteUndecryptableKey(row = {}) {
  const id = row && row.id ? String(row.id) : '';
  const providerKey = row && row.providerKey ? String(row.providerKey) : '';
  const k = id || providerKey || 'unknown';
  if (_undecryptableWarned.has(k)) return;
  _undecryptableWarned.add(k);
  console.warn(`[admin-connections] clave ilegible en la conexión ${id || '?'} (${providerKey || '?'}): se cifró con otra clave del servidor; se ignora hasta que un admin la vuelva a guardar en Admin → Conexiones.`);
}

function unwrap(stored, row = null) {
  if (!stored || typeof stored !== 'string') return null;
  if (!stored.startsWith(KEY_PREFIX)) return stored;
  try {
    return decrypt(stored.slice(KEY_PREFIX.length));
  } catch (_err) {
    noteUndecryptableKey(row || {});
    return null;
  }
}

// Snapshot of the original .env values so we can restore when an
// admin connection is removed/disabled. Captured once, on first apply.
const envSnapshot = {};
let snapshotCaptured = false;

function captureSnapshotOnce() {
  if (snapshotCaptured) return;
  for (const providerKey of Object.keys(PROVIDER_ENV_MAP)) {
    for (const env of [PROVIDER_ENV_MAP[providerKey], ...(PROVIDER_ENV_ALIASES[providerKey] || [])]) {
      envSnapshot[env] = process.env[env] || '';
    }
  }
  envSnapshot[CUSTOM_BASE_URL_ENV] = process.env[CUSTOM_BASE_URL_ENV] || '';
  envSnapshot[CUSTOM_API_KEY_ENV] = process.env[CUSTOM_API_KEY_ENV] || '';
  snapshotCaptured = true;
}

let applying = false; // simple re-entrancy guard for concurrent calls

async function applyAdminConnections() {
  if (applying) return;
  applying = true;
  try {
    captureSnapshotOnce();

    const rows = await prisma.adminConnection.findMany({
      where: { enabled: true, apiKey: { not: null } },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, providerKey: true, apiKey: true, updatedAt: true },
    });

    // All enabled rows per provider, most recent first. The winner is the
    // FIRST candidate whose key survives the auth probe below — so a bad
    // paste in the panel (e.g. a Fish Audio key saved as "openai") can never
    // shadow an older working connection or the .env key. Incidente real:
    // fish_… aplicado sobre OPENAI_API_KEY dejó todo turno agéntico OpenAI
    // en 401 → fallback a stream plano, sin herramientas.
    const candidatesByProvider = new Map();
    for (const r of rows) {
      if (!candidatesByProvider.has(r.providerKey)) candidatesByProvider.set(r.providerKey, []);
      candidatesByProvider.get(r.providerKey).push(r);
    }

    // Auth-gate: 401/403 from the provider rejects the candidate; network
    // errors / timeouts / 5xx do NOT (fail-open — a transient outage must not
    // demote a valid key). Kill switch: SIRAGPT_CONN_BRIDGE_PROBE=0.
    const probeEnabled = String(process.env.SIRAGPT_CONN_BRIDGE_PROBE || '').trim() !== '0';
    async function keyIsRejected(providerKey, plainKey) {
      if (!probeEnabled) return false;
      const spec = PROVIDER_PROBE[providerKey];
      if (!spec) return false;
      try {
        const res = await fetch(spec.url, {
          method: 'GET',
          headers: { Accept: 'application/json', ...spec.auth(plainKey) },
          signal: AbortSignal.timeout(6000),
        });
        return res.status === 401 || res.status === 403;
      } catch {
        return false; // inconclusive → accept
      }
    }

    const applied = [];
    const restored = [];
    const rejected = [];
    await Promise.all(Object.entries(PROVIDER_ENV_MAP).map(async ([providerKey, envVar]) => {
      const envVars = [envVar, ...(PROVIDER_ENV_ALIASES[providerKey] || [])];
      let chosen = null;
      for (const candidate of candidatesByProvider.get(providerKey) || []) {
        const plain = unwrap(candidate.apiKey, candidate);
        if (!plain) continue;
        if (await keyIsRejected(providerKey, plain)) {
          rejected.push(providerKey);
          console.warn(`[admin-connections-bridge] ${providerKey} connection key rejected by upstream auth (401/403) — trying the next candidate`);
          continue;
        }
        chosen = plain;
        break;
      }
      if (chosen) {
        // Another key may have the models that the one before did not.
        if (envVars.some((name) => process.env[name] !== chosen)) require('./ai/model-versions').forget();
        for (const name of envVars) process.env[name] = chosen;
        applied.push(providerKey);
        try { require('../utils/provider-key-health').clear(providerKey); } catch (_) { /* optional */ }
        return;
      }
      // No usable winner — restore original .env value if it changed.
      let didRestore = false;
      for (const name of envVars) {
        if (process.env[name] !== envSnapshot[name]) {
          process.env[name] = envSnapshot[name];
          didRestore = true;
        }
      }
      if (didRestore) restored.push(providerKey);
    }));

    await applyCustomConnectionEnv();

    if (applied.length || restored.length || rejected.length) {
      console.log(
        '[admin-connections-bridge] applied:',
        applied.join(',') || 'none',
        '· restored:',
        restored.join(',') || 'none',
        '· rejected:',
        rejected.join(',') || 'none'
      );
    }

    // Fire-and-forget provider health reconciliation. This intentionally
    // does not change AiModel.isActive; admins control availability from
    // /admin/models after each sync.
    await reconcileCatalog().catch((e) =>
      console.error('[admin-connections-bridge] reconcileCatalog failed:', e.message)
    );
  } catch (err) {
    console.error('[admin-connections-bridge] applyAdminConnections failed:', err.message);
  } finally {
    applying = false;
  }
}

async function applyCustomConnectionEnv() {
  captureSnapshotOnce();
  let rows = [];
  try {
    rows = await prisma.adminConnection.findMany({
      where: { enabled: true, providerKey: 'custom' },
      orderBy: { updatedAt: 'desc' },
      select: { url: true, apiKey: true },
    });
  } catch (err) {
    console.warn('[admin-connections-bridge] custom connection lookup failed:', err.message);
    return;
  }

  const row = Array.isArray(rows) ? rows.find((item) => String(item?.url || '').trim()) : null;
  if (!row) {
    if (envSnapshot[CUSTOM_BASE_URL_ENV] !== undefined) {
      process.env[CUSTOM_BASE_URL_ENV] = envSnapshot[CUSTOM_BASE_URL_ENV];
    }
    if (envSnapshot[CUSTOM_API_KEY_ENV] !== undefined) {
      process.env[CUSTOM_API_KEY_ENV] = envSnapshot[CUSTOM_API_KEY_ENV];
    }
    return;
  }

  process.env[CUSTOM_BASE_URL_ENV] = String(row.url).trim();
  const key = unwrap(row.apiKey, row);
  if (key) process.env[CUSTOM_API_KEY_ENV] = key;
}

async function probeKey(providerKey, apiKey) {
  const spec = PROVIDER_PROBE[providerKey];
  if (!spec || !apiKey) return { ok: false, status: 0, error: 'missing_api_key' };
  try {
    const res = await fetch(spec.url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...spec.auth(apiKey) },
      signal: AbortSignal.timeout(8000),
    });
    return { ok: res.ok, status: res.status, error: res.ok ? null : `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, status: 0, error: String(err?.message || err || 'probe failed') };
  }
}

/**
 * For each provider whose env var is set (either from .env or from a
 * panel row), probe the upstream /models endpoint.
 *
 * Updates the connection row's lastSyncedAt/lastSyncOk so the panel
 * can show a green/red dot per connection without an extra round-trip.
 * AiModel.isActive is never changed here; model availability is an
 * explicit admin choice.
 */
async function reconcileCatalog() {
  const prisma = require('../config/database');
  const { describeConnectionProbeFailure } = require('./connection-probe-reason');
  const results = {};
  for (const [providerKey, envVar] of Object.entries(PROVIDER_ENV_MAP)) {
    const key = [envVar, ...(PROVIDER_ENV_ALIASES[providerKey] || [])]
      .map((name) => process.env[name])
      .find((value) => value && String(value).trim());
    if (!key) {
      results[providerKey] = { healthy: false, reason: 'no_key' };
      continue;
    }
    // Providers without a verified probe endpoint (MiniMax, Suno gateway)
    // report present-but-unprobed instead of a misleading red dot.
    if (!PROVIDER_PROBE[providerKey]) {
      results[providerKey] = { healthy: true, reason: 'unprobed' };
      continue;
    }
    const probe = await probeKey(providerKey, key);
    results[providerKey] = { healthy: probe.ok, reason: 'probed', status: probe.status, error: probe.error };
  }

  // Mirror to admin_connections rows so the panel sees the health.
  const conns = await prisma.adminConnection.findMany({ select: { id: true, providerKey: true, apiKey: true } });
  for (const c of conns) {
    const r = results[c.providerKey];
    if (!r) continue;
    // A healthy active credential cannot certify a different unreadable
    // connection row. Preserve its actionable failure until it is re-saved.
    const unreadable = Boolean(c.apiKey && unwrap(c.apiKey, c) === null);
    await prisma.adminConnection.update({
      where: { id: c.id },
      data: {
        lastSyncedAt: new Date(),
        lastSyncOk: !unreadable && !!r.healthy,
        lastSyncError: unreadable ? UNREADABLE_KEY_REASON.slice(0, 240) : r.healthy ? null : (r.reason === 'no_key'
          ? 'Sin API key configurada.'
          : describeConnectionProbeFailure({ providerKey: c.providerKey, status: r.status, error: r.error }).slice(0, 240)),
      },
    }).catch(() => {});
  }

  return results;
}

module.exports = {
  UNREADABLE_KEY_REASON,
  noteUndecryptableKey,
  applyAdminConnections,
  applyCustomConnectionEnv,
  reconcileCatalog,
  PROVIDER_ENV_MAP,
  PROVIDER_CATALOG_MAP,
};
