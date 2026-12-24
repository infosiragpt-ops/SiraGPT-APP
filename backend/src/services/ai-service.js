// file: services/ai-service.js

const OpenAI = require('openai');
const { toFile } = require('openai');
const fs = require('fs');
const prisma = require('../config/database');
const { GoogleGenAI, Modality } = require("@google/genai");
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');
const PptxGenJS = require('pptxgenjs');
const vectorPPTService = require('./vector-ppt-service');
const { fitMessagesToContext, getCompletionLimit } = require('./context-window');
const { evaluateResponse, buildCorrectivePrompt } = require('./quality-guard');
const { checkFormatCompliance, buildFormatRepairPrompt, reflowIntoParagraphs } = require('./format-compliance');
const { getBreaker, CircuitBreakerError } = require('./circuit-breaker');
const {
    buildProviderChatPayload,
    classifyProviderError,
} = require('./ai-product-os/litellm-gateway');
const { applyAnthropicCacheToMessages } = require('./anthropic-cache-formatter');
const openaiSampling = require('./ai/openai-sampling-params');
const { guardedRetryOptions, confirmRetry, isPermissionDenial } = require('./ai/request-retry-check');
// Billing failover walks at most this many funded replacements per turn
// (prod 2026-09-28: the first replacement, xAI, had no credit either).
const MAX_BILLING_FAILOVER_HOPS = 2;

// Turn failure tracker context (Admin → Logs → «Fallos de respuesta»). The
// notes only matter when the turn fails; they never alter a response.
function noteTurnContext(kind, data) {
    try { require('./observability/turn-failures').noteTurn(kind, data); } catch (_) { /* advisory */ }
}
const { attachConversationSummary } = require('./conversation-summarizer');
const objectStorage = require('./object-storage');

let __anthropicSummarizerClient = null;
// Key the memo by the key it was built with: the admin-connections bridge
// swaps ANTHROPIC_API_KEY at runtime and a first-use memo froze the old key.
let __anthropicSummarizerKeyFp = null;
function getAnthropicSummarizerClient() {
    const apiKey = process.env.ANTHROPIC_API_KEY || process.env.SIRA_ANTHROPIC_API_KEY;
    if (!apiKey) { __anthropicSummarizerClient = null; __anthropicSummarizerKeyFp = null; return null; }
    const fp = require('../utils/provider-key-health').fingerprint(apiKey);
    if (__anthropicSummarizerClient && __anthropicSummarizerKeyFp === fp) return __anthropicSummarizerClient;
    try {
        const Anthropic = require('@anthropic-ai/sdk');
        __anthropicSummarizerClient = new Anthropic({ apiKey, fetch: sharedFetch });
        __anthropicSummarizerKeyFp = fp;
        return __anthropicSummarizerClient;
    } catch (err) {
        console.warn('[conversation-summarizer] anthropic client init failed:', err?.message || err);
        return null;
    }
}
const { GEMA4_MODEL_ID } = require('./plan-credits-catalog');
const {
    inferProviderFromModelId,
    resolveGenerateProvider,
    PROVIDER_UNAVAILABLE_MESSAGE,
} = require('./ai/provider-inference');
const { sharedFetch } = require('../utils/provider-http-agent');
const {
    isCustomProvider,
    isSiraMiniAlias,
    createCustomProviderClient,
    SIRA_MINI_DEFAULT_BASE_URL,
    SIRA_MINI_UNAVAILABLE_MESSAGE,
} = require('./ai/custom-provider-client');
const {
    createAnthropicStreamingClient,
    createMoonshotClient,
    createXaiClient,
    stripVendorPrefix,
} = require('./ai/first-party-chat-clients');
const { resolveThinkingLevelForTurn, isTrivialChatTurn } = require('./trivial-turn');
const {
    publicGenerateErrorMessage,
    classifyGenerateError,
    isProviderClientError,
    closeGenerateSseWithError,
} = require('./ai/generate-sse-close');

const HEARTBEAT_INTERVAL_MS = 15000;

// Bounded timeout (ms) for the direct OpenAI REST calls made through axios
// (container file upload + code-interpreter image download). The OpenAI SDK
// client has its own timeout, but these two raw axios calls did not — a
// stalled TCP connection or an unresponsive endpoint would hang the whole
// request indefinitely, tying up the handler. Configurable via
// SIRAGPT_OPENAI_HTTP_TIMEOUT_MS, clamped to [1s, 10min]; default 2min to
// accommodate large file transfers.
const OPENAI_HTTP_TIMEOUT_MS = (() => {
    const raw = Number(process.env.SIRAGPT_OPENAI_HTTP_TIMEOUT_MS);
    if (Number.isFinite(raw) && raw >= 1_000 && raw <= 600_000) return Math.floor(raw);
    return 120_000;
})();

/**
 * writeWithBackpressure — write a frame to an Express response and, if
 * the kernel send buffer is full, await the `drain` event before
 * resolving. Returning the awaitable from inside the provider read loop
 * propagates pause-pressure naturally: the OpenAI/undici reader stops
 * pulling bytes from the upstream socket while we wait. Without this we
 * would queue chunks in V8 indefinitely on slow clients (mobile uplink,
 * large HTML artifacts, etc.) and trade latency for memory.
 */
function writeWithBackpressure(res, frame) {
    if (!res || res.writableEnded || res.destroyed) return Promise.resolve(false);
    let ok;
    try { ok = res.write(frame); }
    catch { return Promise.resolve(false); }
    if (ok !== false) return Promise.resolve(true);
    return new Promise((resolve) => {
        const cleanup = () => {
            res.off?.('drain', onDrain);
            res.off?.('close', onTerminal);
            res.off?.('error', onTerminal);
        };
        const onDrain = () => { cleanup(); resolve(true); };
        const onTerminal = () => { cleanup(); resolve(false); };
        res.on('drain', onDrain);
        res.on('close', onTerminal);
        res.on('error', onTerminal);
    });
}

/**
 * Resolve the fallback model chain from env. Comma-separated names,
 * e.g. FALLBACK_MODELS=gpt-4o-mini,anthropic/claude-3.5-sonnet,gpt-3.5-turbo.
 * Empty / missing returns a provider-diverse chain. Independent providers are
 * tried before another model on the same account so billing/auth outages fail
 * over without serial dead hops.
 */
function isPinnedLocalGenerate(provider, model) {
    return isCustomProvider(provider) || /^sira$/i.test(String(provider || '').trim()) || isSiraMiniAlias(model);
}

const VISION_READER_CAUSES = Object.freeze({
    billing: 'no tienen saldo ahora',
    auth: 'tienen la clave rechazada',
    forbidden: 'rechazaron la solicitud',
    rate_limit: 'alcanzaron su límite de solicitudes por minuto',
    unavailable: 'no responden ahora',
    breaker: 'no responden ahora',
    unconfigured: 'no están configurados',
});

/**
 * Closing message when a text-only pick sent its image to the vision
 * runtimes and none could read it. The picked model was never called.
 */
function buildVisionReaderFailureMessage(reason) {
    const cause = VISION_READER_CAUSES[String(reason || '')] || 'no pudieron analizarla ahora';
    return `No pude leer la imagen: el modelo que elegiste no ve imágenes y los modelos de visión disponibles ${cause}. `
        + 'Elige un modelo que vea imágenes o escribe aquí el contenido de la imagen y lo resuelvo.';
}

// SDKs use APIUserAbortError (name: "Error") for both Stop and deadlines.
// The signal is the source of truth; the SDK error name is not provenance.
function isTimeoutAbortReason(reason) {
    return reason?.name === 'TimeoutError'
        || /^(?:E_TIMEOUT|TIMEOUT|OPERATION_TIMEOUT|ETIMEDOUT)$/.test(String(reason?.code || ''));
}

function clientAbortError(signal) {
    const reason = signal && signal.reason;
    if (isTimeoutAbortReason(reason)) return reason;
    if (reason && typeof reason === 'object' && reason.name === 'AbortError') return reason;
    return Object.assign(new Error('Request was aborted by the client.'), { name: 'AbortError', code: 'ABORT_ERR' });
}

function isPinnedUserGenerate(provider, model) {
    if (isPinnedLocalGenerate(provider, model)) return true;
    // Any explicit picker model is user-pinned — never silent-swap vendors.
    // Empty model keeps the legacy chain for internal callers (timeout tests).
    if (String(model || '').trim()) return true;
    return /^(Gemini|Anthropic|OpenAI|Kimi|Moonshot|DeepSeek|Custom)$/i.test(String(provider || '').trim());
}

function getFallbackChain(primaryProvider = '', primaryModel = '') {
    // User-pinned picker models (Mini, Gemini, Claude, GPT, Kimi, Sira pair,
    // leftover Grok/Z.ai, …) must never walk gemini → gpt-4o-mini → Flash.
    if (isPinnedUserGenerate(primaryProvider, primaryModel)) return [];

    const raw = (process.env.FALLBACK_MODELS || '').trim();
    if (raw) return raw.split(',').map(s => s.trim()).filter(Boolean);

    const primary = String(primaryProvider || '').trim().toLowerCase();
    const candidates = [
        { provider: 'gemini', model: 'gemini-2.5-flash', enabled: !!process.env.GEMINI_API_KEY },
        { provider: 'openai', model: 'gpt-4o-mini', enabled: !!process.env.OPENAI_API_KEY },
        { provider: 'deepseek', model: 'deepseek-v4-flash', enabled: !!process.env.DEEPSEEK_API_KEY },
        { provider: 'openrouter', model: 'moonshotai/kimi-k2.6', enabled: !!process.env.OPENROUTER_API_KEY },
    ];
    const defaults = [];
    // Cross-provider recovery comes first. A provider-wide billing or auth
    // outage should not send the request through another model on the same
    // account before trying a configured independent provider.
    for (const candidate of candidates) {
        if (candidate.enabled && candidate.provider !== primary) defaults.push(candidate.model);
    }
    for (const candidate of candidates) {
        if (candidate.enabled && candidate.provider === primary) defaults.push(candidate.model);
    }
    if (process.env.OPENAI_API_KEY) defaults.push('gpt-3.5-turbo');
    return [...new Set(defaults)];
}

// ── Siragpt 1.0 — modelo combinado ──────────────────────────
// Base de razonamiento: openai/gpt-oss-120b vía OpenRouter.
// Preprocesador de visión: gemini-2.5-flash-lite vía Gemini directo.
// Cuando el usuario envía imágenes con siragpt-1.0, primero las describimos
// con Gemini y el texto resultante se inyecta en el prompt antes de llamar
// al modelo base (que no soporta visión).
const SIRAGPT_COMBINED_ID = 'siragpt-1.0';
const SIRAGPT_BASE_MODEL = 'openai/gpt-oss-120b';
const SIRAGPT_VISION_MODEL = 'gemini-2.5-flash-lite';

function isSiragptCombined(model) {
    if (!model) return false;
    return /^siragpt-1(\.0)?$/i.test(String(model).trim());
}

/**
 * Route a model name to the provider the siraGPT backend uses for it.
 * Keeps the fallback chain provider-agnostic: the caller passes a list of
 * model names and we figure out which SDK base URL + key to use.
 */
function providerForModel(model) {
    if (!model) return 'OpenAI';
    const m = String(model).trim();
    const configuredGema4Model = String(process.env.GEMA4_MODEL_ID || GEMA4_MODEL_ID).trim();
    if (m === configuredGema4Model || /^gema4[-\s]?31b$/i.test(m)) {
        return process.env.GEMA4_PROVIDER || 'OpenAI';
    }
    if (isSiragptCombined(m)) return 'OpenRouter';
    return inferProviderFromModelId(m);
}

function normalizeChatProvider(provider, model) {
    return resolveGenerateProvider(provider, model);
}

function normalizeModelForProvider(provider, model) {
    const m = String(model || '').trim();
    if (!m) return m;
    const p = String(provider || '').trim();
    if (/^anthropic$/i.test(p)) return stripVendorPrefix(m, ['anthropic/']);
    if (/^(kimi|moonshot)$/i.test(p)) return stripVendorPrefix(m, ['moonshotai/', 'moonshot/']);
    if (/^gemini$/i.test(p)) return stripVendorPrefix(m, ['google/']);
    if (/^openai$/i.test(p) && !/gpt-oss/i.test(m)) return stripVendorPrefix(m, ['openai/']);
    if (/^(meta|llama)$/i.test(p)) return stripVendorPrefix(m, ['meta/', 'llama/', 'meta-llama/']);
    return m;
}

// Vision routing lives in ./ai/vision-runtime (shared with the file
// processor). Kept as local names so the call sites below read unchanged.
const {
    modelSupportsVision,
    selectVisionRuntime,
    shouldAttachVisionContent,
} = require('./ai/vision-runtime');
const imageAttachmentVision = require('./image-attachment-vision');

/**
 * Classify a provider error as transient (safe to retry) vs terminal.
 * Transient: rate limits (429), request timeouts (408), server errors
 * (500-504), and network-level failures. Terminal errors (401 auth,
 * 400 bad request, content-filter refusals) are NOT retried — retrying
 * them won't change the outcome and just delays the user-facing error.
 */
function isTransientProviderError(err) {
    if (!err || err.name === 'AbortError') return false;
    return classifyProviderError(err).retryable === true;
}

// Live progress (services/turn-progress): when the timeline says a model
// has not answered yet, while it still may.
const WAITING_NOTICE_MS = [8000, 20000];

// Category of a failed model attempt for the live timeline — the cause the
// user is told (sin saldo, clave rechazada, límite por minuto, no responde…),
// never the provider's own error text. Shared with the agentic loop.
const {
    failureCategoryOf: progressFailureCategory,
    retryAfterSecondsOf,
    effectiveThinkingLevel,
} = require('./turn-progress');

/** quality-guard verdict reason → the category the timeline explains. */
function qualityReasonCategory(reason) {
    const r = String(reason || '');
    if (/^too-short/.test(r)) return 'too_short';
    if (/^refusal/.test(r)) return 'refusal';
    if (r === 'empty' || r === 'punctuation-only') return 'empty';
    if (/thin$/.test(r)) return 'thin';
    return null;
}

function currentThinkingLevel() {
    return process.env.SIRA_THINKING_LEVEL || process.env.DEEPSEEK_V4_THINKING || 'high';
}

// Claude-style reasoning streaming master switch. ON by default; set
// SIRAGPT_REASONING_STREAM=0|off|false to restore the legacy behaviour
// (chain-of-thought discarded, gpt-oss excluded for first-byte latency).
function reasoningStreamEnabled() {
    const v = String(process.env.SIRAGPT_REASONING_STREAM || '').trim().toLowerCase();
    return v !== '0' && v !== 'off' && v !== 'false';
}

function normalizeTemperature(value, fallback = 0.55) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.min(2, Math.max(0, numeric));
}

/**
 * Localized, professional fallback message for when every retry fails
 * and no content has been streamed yet. Uses the resolved response
 * language so the user isn't suddenly spoken to in English mid-chat.
 */
/**
 * generateStream's `modelLabel`: a display name, or a getter returning one (or
 * a Promise of one). The getter is only called on failure and waited for at
 * most MODEL_LABEL_WAIT_MS. Never throws; '' when unknown.
 */
const MODEL_LABEL_WAIT_MS = 400;
async function resolveModelLabelOption(option) {
    try {
        const value = typeof option === 'function' ? option() : option;
        if (value && typeof value.then === 'function') {
            let timer = null;
            const settled = await Promise.race([
                Promise.resolve(value).catch(() => ''),
                new Promise((resolve) => {
                    timer = setTimeout(() => resolve(''), MODEL_LABEL_WAIT_MS);
                    if (timer && typeof timer.unref === 'function') timer.unref();
                }),
            ]);
            if (timer) clearTimeout(timer);
            return String(settled || '').trim();
        }
        return String(value || '').trim();
    } catch {
        return '';
    }
}

function getFallbackMessage(language) {
    // Phrasing from the siraGPT brain spec — kept identical to what the
    // product promises, translated per language-policy resolution. No
    // technical detail leaks into this copy; the real error is logged
    // server-side and surfaced on the SSE error channel with
    // `recovered: true` for UI telemetry.
    const messages = {
        es: 'Hubo un problema procesando tu solicitud. Por favor intenta de nuevo.',
        en: 'There was a problem processing your request. Please try again.',
        pt: 'Houve um problema ao processar sua solicitação. Por favor, tente novamente.',
        fr: "Un problème est survenu lors du traitement de votre demande. Veuillez réessayer.",
        de: 'Bei der Verarbeitung Ihrer Anfrage ist ein Problem aufgetreten. Bitte versuchen Sie es erneut.',
        it: 'Si è verificato un problema durante l\'elaborazione della richiesta. Riprova.',
    };
    return messages[language] || messages.es;
}

class AIService {

    /**
     * Devuelve el cliente de IA correctamente configurado según el nombre del proveedor.
     * @param {string} provider - Nombre del proveedor (p. ej. "OpenAI", "Gemini", "OpenRouter")
     * @returns {OpenAI} - Instancia del cliente de OpenAI
     */
    getClient(provider) {
        // Route every provider through the shared keep-alive fetch so we
        // amortize TLS handshakes across requests. See provider-http-agent.js.
        // Bound time-to-first-headers so a stalled/half-open connection on a
        // non-streaming call (vision describe, image/PPT structure) fails fast
        // instead of inheriting the SDK's 10-minute default. For streaming the
        // per-attempt AbortController + 30s first-byte timer fire earlier, and
        // the SDK clears this timer once headers arrive, so it never truncates
        // a long healthy stream — it is a strict backstop on the happy path.
        const baseOpts = { fetch: sharedFetch, timeout: OPENAI_HTTP_TIMEOUT_MS };
        // A third-party branch without its key must NOT build a client: the
        // OpenAI SDK would fall back to OPENAI_API_KEY and send it to that
        // host. Same 503 «Conexión no disponible» as the Meta branch.
        const requireKey = (label, ...names) => {
            for (const name of names) {
                const value = String(process.env[name] || '').trim();
                if (value) return value;
            }
            const err = new Error(PROVIDER_UNAVAILABLE_MESSAGE);
            err.code = 'PROVIDER_CONNECTION_UNAVAILABLE';
            err.status = 503;
            err.provider = label;
            throw err;
        };

        if (provider === "Gemini") {
            return new OpenAI({
                ...baseOpts,
                apiKey: requireKey('Gemini', 'GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'),
                baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
            });
        }

        if (provider === "OpenRouter") {
            return new OpenAI({
                ...baseOpts,
                apiKey: requireKey('OpenRouter', 'OPENROUTER_API_KEY'),
                baseURL: "https://openrouter.ai/api/v1",
                defaultHeaders: {
                    'HTTP-Referer': process.env.NEXT_PUBLIC_URL || process.env.FRONTEND_URL || 'http://localhost:3000',
                    'X-Title': 'SiraGPT',
                },
            });
        }

        if (provider === "DeepSeek") {
            // Native ids only: the picker's «DeepSeek V4 Pro» is named with
            // its OpenRouter slug (`deepseek/deepseek-v4-pro`), which the
            // direct API rejects with 400.
            const { withDeepSeekDirectModelIds } = require('./ai/deepseek-billing-failover');
            const deepseekKey = requireKey('DeepSeek', 'DEEPSEEK_API_KEY');
            return withDeepSeekDirectModelIds(new OpenAI({
                ...baseOpts,
                apiKey: deepseekKey,
                baseURL: "https://api.deepseek.com",
            }));
        }

        // Failover rungs (billing-failover DEFAULT_ORDER): each on its own
        // host — without a branch they went to api.openai.com.
        if (/^cerebras$/i.test(String(provider || ''))) {
            return new OpenAI({
                ...baseOpts,
                apiKey: requireKey('Cerebras', 'CEREBRAS_API_KEY'),
                baseURL: process.env.CEREBRAS_BASE_URL || "https://api.cerebras.ai/v1",
            });
        }

        if (/^groq$/i.test(String(provider || ''))) {
            return new OpenAI({
                ...baseOpts,
                apiKey: requireKey('Groq', 'GROQ_API_KEY'),
                baseURL: process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
            });
        }

        if (/^mistral$/i.test(String(provider || ''))) {
            return new OpenAI({
                ...baseOpts,
                apiKey: requireKey('Mistral', 'MISTRAL_API_KEY'),
                baseURL: process.env.MISTRAL_BASE_URL || "https://api.mistral.ai/v1",
            });
        }

        if (/^(z\.ai|zai)$/i.test(String(provider || ''))) {
            return new OpenAI({
                ...baseOpts,
                apiKey: requireKey('Z.ai', 'ZAI_API_KEY'),
                baseURL: process.env.ZAI_BASE_URL || "https://api.z.ai/api/paas/v4",
            });
        }

        if (isCustomProvider(provider) || /^sira$/i.test(String(provider || '').trim())) {
            return createCustomProviderClient({
                url: SIRA_MINI_DEFAULT_BASE_URL,
                apiKey: null,
                authType: 'None',
            });
        }

        if (/^anthropic$/i.test(String(provider || ''))) {
            return createAnthropicStreamingClient({
                fetchImpl: sharedFetch,
                timeout: OPENAI_HTTP_TIMEOUT_MS,
            });
        }

        if (/^(kimi|moonshot)$/i.test(String(provider || ''))) {
            return createMoonshotClient({
                fetchImpl: sharedFetch,
                timeout: OPENAI_HTTP_TIMEOUT_MS,
            });
        }

        if (/^(xai|x-ai|grok)$/i.test(String(provider || ''))) {
            return createXaiClient({
                fetchImpl: sharedFetch,
                timeout: OPENAI_HTTP_TIMEOUT_MS,
            });
        }

        if (/^(meta|llama)$/i.test(String(provider || ''))) {
            const apiKey = String(
                process.env.MODEL_API_KEY || process.env.META_API_KEY || process.env.LLAMA_API_KEY || '',
            ).trim();
            if (!apiKey) {
                const err = new Error(PROVIDER_UNAVAILABLE_MESSAGE);
                err.code = 'PROVIDER_CONNECTION_UNAVAILABLE';
                err.status = 503;
                err.provider = 'Meta';
                throw err;
            }
            return new OpenAI({
                ...baseOpts,
                apiKey,
                baseURL: process.env.META_BASE_URL || process.env.LLAMA_BASE_URL || 'https://api.meta.ai/v1',
            });
        }

        // Proveedor por defecto: OpenAI
        return openaiSampling.wrapOpenAIChatClient(new OpenAI({
            ...baseOpts,
            apiKey: process.env.OPENAI_API_KEY,
        }));
    }

    /**
     * Detect if user is requesting document creation from existing content
     * @param {string} userRequest - Latest user message
     * @param {Array} messages - Full conversation history
     * @returns {boolean} - True if this is a document creation request
     */
    isDocumentCreationFromExistingContent(userRequest, messages) {
        const request = userRequest.toLowerCase();

        // Keywords that indicate document creation from existing content
        const documentKeywords = [
            'create', 'convert', 'make', 'generate', 'save as', 'export',
            'pdf', 'word', 'doc', 'docx', 'document', 'file'
        ];

        const referenceKeywords = [
            'above', 'previous', 'earlier', 'that content', 'the content',
            'what you gave me', 'what you provided', 'your response',
            'from your answer', 'with the information', 'uper wala content',
            'jo tumne diya', 'jo content', 'pehle wala'
        ];

        const hasDocumentKeyword = documentKeywords.some(keyword => request.includes(keyword));
        const hasReferenceKeyword = referenceKeywords.some(keyword => request.includes(keyword));

        // Check if there's substantial content in recent assistant messages
        const recentAssistantMessages = messages
            .filter(msg => msg.role === 'assistant' && msg.content)
            .slice(-3); // Last 3 assistant messages

        const hasSubstantialPreviousContent = recentAssistantMessages.some(msg =>
            msg.content && msg.content.length > 500
        );

        return hasDocumentKeyword && hasReferenceKeyword && hasSubstantialPreviousContent;
    }

    /**
     * Helper function to convert image file to base64 format for vision API
     * @param {string} imagePath - Path to the image file
     * @param {string} mimeType - MIME type of the image
     * @returns {object} - Formatted image object for vision API
     */
    async prepareImageForVision(imagePath, mimeType) {
        let tempFile = null;
        try {
            // A turn may hold the pre-offload local path while the upload
            // pipeline has already moved the binary to R2 and deleted the
            // local copy: resolve it to the current R2 ref instead of failing.
            if (typeof imagePath === 'string' && imagePath && !objectStorage.isRemote(imagePath)) {
                const localCandidate = path.isAbsolute(imagePath)
                    ? imagePath
                    : path.join(__dirname, '../../', imagePath);
                if (!fs.existsSync(localCandidate)) {
                    const resolved = await objectStorage.resolveReadableRef(localCandidate);
                    if (objectStorage.isRemote(resolved)) imagePath = resolved;
                }
            }
            // R2 refs ("r2:<key>") point to object storage, not the local disk —
            // materialize a temp copy first or fs.existsSync below always fails.
            if (objectStorage.isRemote(imagePath)) {
                tempFile = await objectStorage.toLocalTemp(imagePath);
            }

            const sourcePath = tempFile ? tempFile.path : imagePath;
            const fullPath = path.isAbsolute(sourcePath)
                ? sourcePath
                : path.join(__dirname, '../../', sourcePath);

            if (!fs.existsSync(fullPath)) {
                console.error(`Image file not found: ${fullPath}`);
                noteTurnContext('attachment_missing', { kind: 'image', file: path.basename(String(fullPath)) });
                return null;
            }

            const imageData = fs.readFileSync(fullPath);
            const base64Image = imageData.toString('base64');

            return {
                type: 'image_url',
                image_url: {
                    url: `data:${mimeType};base64,${base64Image}`,
                    detail: 'high' // Use high detail for better analysis
                }
            };
        } catch (error) {
            console.error('Error preparing image for vision:', error);
            return null;
        } finally {
            if (tempFile) { try { await tempFile.cleanup(); } catch { /* best-effort */ } }
        }
    }

    /**
     * Genera la respuesta de la IA y la envía al cliente mediante streaming.
     * @param {object} options - Objeto de opciones
     * @param {string} options.provider - Proveedor a utilizar
     * @param {string} options.model - Modelo a utilizar
     * @param {Array<object>} options.messages - Array de mensajes a enviar a la IA
     * @param {import('express').Response} options.res - Objeto Express response sobre el que se hará el streaming
     * @param {Array<object>} options.files - Array de archivos subidos (opcional)
     * @returns {Promise<string>} - Contenido completo generado
     */
    /**
     * Siragpt 1.0 — preprocesa imágenes adjuntas con Gemini 2.5 Flash Lite
     * y devuelve una descripción de texto. La descripción se inyecta en el
     * último mensaje del usuario y las imágenes se quitan del payload para
     * que el modelo base (openai/gpt-oss-120b, solo texto) pueda responder.
     * Devuelve null si Gemini falla; el caller decide cómo degradar.
     */
    async describeImagesWithGemini(imageFiles, userText) {
        if (!process.env.GEMINI_API_KEY) {
            console.warn('[siragpt-1.0] GEMINI_API_KEY no configurada — no se puede preprocesar visión');
            return null;
        }
        try {
            const client = this.getClient('Gemini');
            const contentArray = [{
                type: 'text',
                text: `Describe en español, con detalle y precisión, lo que aparece en la(s) imagen(es) adjunta(s). ` +
                    `Si contienen texto, transcríbelo literalmente preservando saltos de línea. ` +
                    `Si contienen ecuaciones, formúlalas en LaTeX. ` +
                    `Si es un diagrama, describe su estructura. ` +
                    `Pregunta original del usuario para contexto: "${(userText || '').slice(0, 500)}"`,
            }];
            for (const f of imageFiles) {
                const img = await this.prepareImageForVision(f.path, f.mimeType);
                if (img) contentArray.push(img);
            }
            const completion = await client.chat.completions.create({
                model: SIRAGPT_VISION_MODEL,
                messages: [{ role: 'user', content: contentArray }],
                stream: false,
                temperature: 0.2,
            });
            const text = completion?.choices?.[0]?.message?.content || '';
            return typeof text === 'string' ? text.trim() : null;
        } catch (err) {
            console.error('[siragpt-1.0] Fallo preprocesando imágenes con Gemini:', err?.message || err);
            return null;
        }
    }

    /**
     * Describe imágenes adjuntas con el runtime de visión que esté
     * configurado (OpenAI → Gemini → OpenRouter, según selectVisionRuntime).
     * A diferencia de describeImagesWithGemini, no depende de una key
     * concreta. Devuelve la descripción en texto o null si no hay proveedor
     * de visión disponible o la llamada falla; el caller decide cómo degradar.
     * @param {Array<{path: string, mimeType: string}>} imageFiles
     * @param {string} userText - pregunta original del usuario (contexto)
     */
    async describeAttachedImages(imageFiles, userText, opts = {}) {
        // `pinned`: the user picked the model. When it can see, it describes
        // the images itself (owner policy: a picked model is not replaced);
        // a text-only pick cannot read pixels, so a vision runtime does, and
        // `detailed` tells the caller which one so it can say so.
        let runtime = null;
        let pickedProvider = String(opts.provider || '');
        let pickedModel = String(opts.model || '');
        try {
            if (pickedProvider || pickedModel) {
                pickedProvider = normalizeChatProvider(pickedProvider, pickedModel);
                pickedModel = normalizeModelForProvider(pickedProvider, pickedModel);
            }
        } catch (_) { /* keep raw ids */ }
        if (opts.pinned === true && pickedProvider && pickedModel && modelSupportsVision(pickedProvider, pickedModel)) {
            runtime = { provider: pickedProvider, model: pickedModel, switched: false, picked: true };
        } else {
            runtime = selectVisionRuntime('', '');
            if (!runtime.switched) {
                console.warn('[vision-describe] sin proveedor de visión configurado — no se pueden describir imágenes');
                return null;
            }
        }
        const finish = (text) => (opts.detailed === true
            ? { text: text || null, provider: runtime.provider, model: runtime.model, picked: runtime.picked === true }
            : (text || null));
        try {
            const client = this.getClient(runtime.provider);
            const contentArray = [{
                type: 'text',
                text: `Describe en español, con detalle y precisión, lo que aparece en la(s) imagen(es) adjunta(s). ` +
                    `Si contienen texto, transcríbelo literalmente preservando saltos de línea. ` +
                    `Si contienen ecuaciones, formúlalas en LaTeX. ` +
                    `Si es un diagrama, logotipo o ilustración, describe su estructura, formas y colores. ` +
                    `Pregunta original del usuario para contexto: "${(userText || '').slice(0, 500)}"`,
            }];
            for (const f of imageFiles) {
                const img = await this.prepareImageForVision(f.path, f.mimeType);
                if (img) contentArray.push(img);
            }
            if (contentArray.length === 1) return finish(null);
            const completion = await client.chat.completions.create({
                model: runtime.model,
                messages: [{ role: 'user', content: contentArray }],
                stream: false,
                temperature: 0.2,
            });
            const text = completion?.choices?.[0]?.message?.content || '';
            return finish(typeof text === 'string' && text.trim() ? text.trim() : null);
        } catch (err) {
            console.error('[vision-describe] fallo describiendo imágenes:', err?.message || err);
            return finish(null);
        }
    }

    /**
     * Answer an image turn directly with a vision model (non-streaming).
     * Used by the recovery paths (chat stream failure, agent-task runner) so an
     * image is ALWAYS read as pixels: the selected model when it can see,
     * otherwise the configured vision runtimes. OCR text is only a hint.
     * Returns the answer text or '' when no vision runtime answered.
     * @param {Array<{path: string, mimeType?: string, name?: string}>} imageFiles
     * @param {string} userText
     * @param {{provider?: string, model?: string, ocrHint?: string, signal?: AbortSignal}} [opts]
     */
    async answerImagesWithVision(imageFiles, userText, opts = {}) {
        let provider = opts.provider || '';
        let model = opts.model || '';
        try {
            if (provider || model) {
                provider = normalizeChatProvider(provider, model);
                model = normalizeModelForProvider(provider, model);
            }
        } catch (_) { /* keep raw ids */ }
        const result = await imageAttachmentVision.answerImageTurnWithVision({
            prompt: userText,
            imageFiles,
            provider,
            model,
            ocrHint: opts.ocrHint || '',
            signal: opts.signal || null,
            prepareImage: (p, mime) => this.prepareImageForVision(p, mime),
            getClient: (p) => this.getClient(p),
            normalizeModel: (p, m) => normalizeModelForProvider(p, m),
            // A picked vision model is the only runtime (owner policy).
            pinned: opts.pinned === true,
        });
        if (result.text) {
            console.log(`[image-vision] answered with ${result.provider}:${result.model}`);
        } else if (result.attempts.length) {
            console.warn(`[image-vision] no vision runtime answered (${result.attempts.length} attempt(s))`);
        }
        // `detailed`: the whole outcome (the picked model's error included)
        // for callers that report its exact cause.
        if (opts.detailed === true) return { ...result, provider: result.provider || provider, model: result.model || model };
        return result.text || '';
    }

    /**
     * TypeSafe Jev turn. Emits the same `text_delta` frames as a chat
     * completion so the SSE consumer, persistence and usage accounting stay
     * untouched, and returns the rendered card as the assistant content.
     */
    async streamTypeSafeDecision({ model, messages, res, signal, userPrompt = '', onProviderFailure = null }) {
        // eslint-disable-next-line global-require
        const decisionChat = require('./typesafe-decision-chat');
        const textOf = (m) => {
            if (!m) return '';
            if (typeof m.content === 'string') return m.content;
            if (Array.isArray(m.content)) {
                return m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
            }
            return '';
        };
        const turns = (Array.isArray(messages) ? messages : []).filter((m) => m && m.role !== 'system');
        const last = turns.length ? turns[turns.length - 1] : null;
        const prompt = String(userPrompt || '').trim() || textOf(last);
        const history = (last && last.role === 'user' ? turns.slice(0, -1) : turns)
            .map((m) => ({ role: m.role, content: textOf(m) }))
            .filter((m) => m.content);
        const out = await decisionChat.runDecisionTurn({ text: prompt, history, model, signal });
        if (out.error) {
            console.warn(`[typesafe] decision turn failed: ${out.error.code || ''} ${out.error.message || ''}`);
            if (typeof onProviderFailure === 'function' && out.error.code !== 'typesafe_invalid_request') {
                try { onProviderFailure({ code: 'provider_failure', provider: 'TypeSafe', model, reason: out.error.code }); } catch { /* advisory */ }
            }
        }
        await writeWithBackpressure(res, `data: ${JSON.stringify({ type: 'text_delta', content: out.text })}\n\n`);
        return out.text;
    }

    async generateStream({ provider, model, messages, systemBlocks, chatId, res, signal, streamId, files, language = 'es', userPrompt = '', qualityGuard = true, temperature = 0.55, skipDoneSentinel = false, reasoningSink = null, maxOutputTokens = null, client = null, customConnection = null, thinkingLevel = null, thinkingLevelExplicit = false, trivialTurn = null, toolChoice = undefined, tools = undefined, onProviderFailure = null, onModelFailover = null, modelLabel = null, onProgress = null, mayReusePrompt = null }) {
        // Live progress (services/turn-progress modelSink): structured events
        // only — the Spanish labels are built by the sink. Synchronous, never
        // awaited, and a throwing sink never touches the stream.
        const progress = (ev) => { try { if (typeof onProgress === 'function') onProgress(ev); } catch (_) { /* advisory */ } };
        // The route hands us a client for the provider it resolved. When an
        // image turn has to leave a text-only model, `provider` changes below;
        // that client must then NOT be reused (live 2026-09-02: Meta's client
        // was asked for an OpenAI model → 404). Remember what it was built for.
        const requestedProvider = provider;
        // The route just verified the prompt. After image preparation,
        // summarization, backoff, failover or repair, it needs a new grant.
        // Reuse the document runner's per-call retry protocol so an SDK or
        // first-party adapter cannot silently repeat this sensitive request.
        const verifyReuse = typeof mayReusePrompt === 'function' ? mayReusePrompt : null;
        const reviewOptions = verifyReuse ? guardedRetryOptions({ signal }, verifyReuse) : null;
        let preparedAsync = Boolean(files?.length);
        let visionFallbackModels = [];
        // A text-only pick routed to a vision runtime: the model that runs
        // (and fails) is not the one the user picked.
        let visionSwitched = false;
        // ── Siragpt 1.0 — modelo combinado ──
        // Si el caller pidió siragpt-1.0 y hay imágenes adjuntas, las
        // describimos primero con Gemini 2.5 Flash Lite, inyectamos la
        // descripción en el último mensaje y vaciamos `files` para que el
        // pipeline siguiente trate la conversación como texto puro. Luego
        // remapeamos a openai/gpt-oss-120b vía OpenRouter (modelo base).
        if (isSiragptCombined(model)) {
            const imageFiles = Array.isArray(files)
                ? files.filter(f => f && f.mimeType && f.mimeType.startsWith('image/'))
                : [];
            if (imageFiles.length > 0) {
                const lastMsg = messages[messages.length - 1];
                const userText = typeof lastMsg?.content === 'string'
                    ? lastMsg.content
                    : (Array.isArray(lastMsg?.content)
                        ? (lastMsg.content.find(p => p.type === 'text')?.text || '')
                        : '');
                console.log(`[siragpt-1.0] Preprocesando ${imageFiles.length} imagen(es) con ${SIRAGPT_VISION_MODEL}`);
                const description = await this.describeImagesWithGemini(imageFiles, userText);
                if (description) {
                    const block = `\n\n[Análisis visual realizado por Gemini 2.5 Flash Lite sobre ${imageFiles.length} imagen(es) adjunta(s):]\n${description}\n[Fin del análisis visual]`;
                    if (lastMsg) lastMsg.content = (userText || '') + block;
                } else {
                    if (lastMsg) lastMsg.content = (userText || '') +
                        `\n\n[No se pudo analizar la(s) imagen(es) adjunta(s). Responde sobre el texto disponible.]`;
                }
                // Vaciar files: el modelo base no soporta visión.
                files = [];
            }
            provider = 'OpenRouter';
            model = SIRAGPT_BASE_MODEL;
        }

        provider = normalizeChatProvider(provider, model);
        model = normalizeModelForProvider(provider, model);
        if (/^typesafe$/i.test(String(provider || ''))) {
            // TypeSafe Jev: a System One decision model. It has no chat
            // completions endpoint, so the whole turn is served by the
            // decision adapter (state + typed questions → calibrated
            // probabilities) and rendered as a deterministic Markdown card.
            return await this.streamTypeSafeDecision({ model, messages, res, signal, userPrompt, onProviderFailure });
        }
        let fullResponseContent = '';
        let hasStreamedAnyContent = false;
        // The model the last attempt ran on (live progress «failed» row).
        let lastAttemptModel = model;
        const normalizedTemperature = normalizeTemperature(temperature);

        // Heartbeat: SSE comment line sent every 15s so intermediaries
        // (nginx, Cloudflare, load balancers) don't close the connection
        // as idle during long-tail completions. Comments are `: text\n\n`
        // and are ignored by EventSource parsers, so they never show up
        // as content on the client.
        const writeHeartbeat = () => { try { res.write(`: ping ${Date.now()}\n\n`); } catch { /* socket gone */ } };

        // Fit the payload to the target model's context window BEFORE we
        // pick the client. Running this before vision expansion keeps the
        // token estimate honest for the text portion — images are added
        // after and the provider handles their size separately.
        const fit = fitMessagesToContext(messages, model);
        if (fit.droppedCount > 0) {
            console.log(`✂️  context trim: dropped ${fit.droppedCount} middle message(s), ${fit.totalTokens}/${fit.budget} tokens after fit`);
        }
        let workingMessages = fit.messages;

        // Conversation summarizer — when fitMessagesToContext drops the
        // middle of a long thread, replace the static "[Nota interna: se
        // omitieron N mensaje(s)]" breadcrumb with a real LLM-generated
        // summary so the model regains context about what was discussed
        // in the gap. Best-effort: silent fallback on any failure keeps
        // us on the original breadcrumb.
        if (fit.droppedCount > 0 && Array.isArray(fit.droppedMessages) && fit.droppedMessages.length > 0) {
            preparedAsync = true;
            progress({ type: 'summarize_history', messages: fit.droppedMessages.length });
            let summaryApplied = false;
            let summaryReason = null;
            try {
                const summaryResult = await attachConversationSummary({
                    messages: workingMessages,
                    droppedMessages: fit.droppedMessages,
                    chatId: chatId || `anon:${streamId || 'x'}`,
                    language,
                    anthropicClient: getAnthropicSummarizerClient(),
                });
                summaryReason = summaryResult.reason || null;
                if (summaryResult.applied) {
                    summaryApplied = true;
                    workingMessages = summaryResult.messages;
                    console.log(`📚 conversation summary: applied reason=${summaryResult.reason} dropped=${fit.droppedCount}`);
                } else if (summaryResult.reason && summaryResult.reason !== 'no_breadcrumb' && summaryResult.reason !== 'no_dropped') {
                    console.log(`📚 conversation summary: skipped reason=${summaryResult.reason}`);
                }
            } catch (_summarizerErr) { summaryReason = 'summarizer_error'; /* keep the original breadcrumb */ }
            progress({ type: 'summarize_done', applied: summaryApplied, reason: summaryReason });
        }

        // Anthropic prompt-cache hook. When the caller supplied
        // `systemBlocks` (the structured form of the system prompt) and
        // the downstream provider is Anthropic — directly or via
        // OpenRouter routed to Claude — rewrite the leading system
        // message into content-block form so the gateway can place
        // `cache_control: { type: 'ephemeral' }` markers on the stable
        // groups (master rules, persona, project, user profile,
        // memory). For every other provider this is a no-op.
        if (Array.isArray(systemBlocks) && systemBlocks.length > 0) {
            const cacheAttempt = applyAnthropicCacheToMessages(workingMessages, systemBlocks, { provider, model });
            if (cacheAttempt.applied) {
                workingMessages = cacheAttempt.messages;
                console.log(`🧊 anthropic cache: applied=${cacheAttempt.applied} breakpoints=${cacheAttempt.breakpoints} provider=${provider} model=${model}`);
            }
        }

        // Start the heartbeat only AFTER the throwing prep above
        // (fitMessagesToContext / applyAnthropicCacheToMessages) so an
        // exception there can't leak the 15s interval; declared here (not
        // inside the try) so the `finally` below can still clear it.
        const heartbeat = setInterval(writeHeartbeat, HEARTBEAT_INTERVAL_MS);

        try {
            // ✅ IMPROVED: Handle images properly for vision API
            if (files && files.length > 0) {
                // MIME **or** extension: a HEIC/octet-stream upload is still an
                // image and must reach the model as pixels, not as OCR text.
                const imageFiles = imageAttachmentVision.imageAttachments(files);

                if (imageFiles.length > 0) {
                    console.log(`📸 Processing ${imageFiles.length} image(s) for vision API`);
                    progress({
                        type: 'vision_prep',
                        files: imageFiles.length,
                        name: imageFiles[0] ? (imageFiles[0].originalName || imageFiles[0].name || '') : '',
                    });

                    const lastMessage = workingMessages[workingMessages.length - 1];
                    const textContent = typeof lastMessage.content === 'string'
                        ? lastMessage.content
                        : lastMessage.content.find(item => item.type === 'text')?.text || '';

                    // Add hard vision instructions so text-only fallback answers
                    // never claim the uploaded image cannot be processed.
                    // Task-first protocol: the previous "please transcribe and
                    // format them using proper LaTeX" wording OVERRODE terse
                    // user instructions — an attached exercise + "resolver"
                    // came back as a bare transcription instead of the solved
                    // exercise. The user's text is the TASK; the image is the
                    // content it applies to.
                    const mathInstructionText = textContent +
                        '\n\nIMAGE PROCESSING CONTRACT: The uploaded image(s) are attached to this same message as vision inputs. ' +
                        'Inspect those image inputs directly. If the user asks to transcribe, return the visible text exactly and preserve line breaks when useful. ' +
                        'Do not say that images cannot be processed unless every image attachment failed to load server-side.' +
                        '\n\nIMAGE TASK PROTOCOL:' +
                        '\n- The user\'s instruction is the TASK; the attached image is the CONTENT it applies to.' +
                        '\n- A brief instruction ("resolver", "deriva", "calcula", "simplifica", "solve", "derive", "evaluate") means: perform that operation COMPLETELY, step by step, on the exercise shown in the image — e.g. for a derivative, apply the quotient/chain/product rules and simplify to the final result.' +
                        '\n- NEVER answer with only a transcription or description of the image unless the user explicitly asks for a transcription.' +
                        '\n- Format every mathematical expression in LaTeX: inline $...$, display $$...$$. ' +
                        'Fractions $\\frac{a}{b}$, roots $\\sqrt{x}$, integrals $\\int_{a}^{b} f(x) dx$, sums $\\sum_{i=1}^{n} x_i$, ' +
                        'Greek $\\alpha, \\beta, \\pi$, sub/superscripts $x_1, y^2$, matrices $\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$.';

                    // Build content array with text and images
                    const contentArray = [
                        { type: 'text', text: mathInstructionText }
                    ];

                    // Add all images to the content
                    let failedImageName = '';
                    for (const imageFile of imageFiles) {
                        const imageContent = await this.prepareImageForVision(imageFile.path, imageAttachmentVision.imageMimeFor(imageFile));
                        if (imageContent) {
                            contentArray.push(imageContent);
                            console.log(`✅ Added image to vision API: ${imageFile.name}`);
                        } else {
                            if (!failedImageName) failedImageName = imageFile.originalName || imageFile.name || '';
                            if (res && typeof res === 'object') {
                                // The turn-outcome guard in the generate route reads
                                // this to explain an empty turn as a lost attachment.
                                res.locals = res.locals || {};
                                res.locals.imageLoadFailures = (res.locals.imageLoadFailures || 0) + 1;
                            }
                        }
                    }
                    // Live progress: what really reaches the model — the timeline
                    // never says «Imagen lista» for an image that failed to load
                    // or was removed because no runtime can see it.
                    const loadedImages = contentArray.filter((part) => part.type === 'image_url').length;
                    const visionReady = (stripped) => progress({
                        type: 'vision_ready',
                        model,
                        requested: imageFiles.length,
                        loaded: loadedImages,
                        stripped,
                        failedName: failedImageName,
                    });

                    if (contentArray.some(part => part.type === 'image_url')) {
                        const visionRuntime = selectVisionRuntime(provider, model);
                        if (shouldAttachVisionContent(provider, model, visionRuntime)) {
                            if (visionRuntime.switched) {
                                console.log(`[vision] Routing image turn through vision-capable runtime: ${provider}:${model} -> ${visionRuntime.provider}:${visionRuntime.model}`);
                                progress({ type: 'vision_switch', from: model, to: visionRuntime.model });
                                provider = visionRuntime.provider;
                                model = visionRuntime.model;
                                visionSwitched = true;
                                visionFallbackModels = (visionRuntime.fallbacks || []).map((c) => c.model);
                            } else {
                                console.log(`[vision] Using selected vision-capable runtime: ${provider}:${model}`);
                                // A model the user picked that can see answers the
                                // image itself and only itself (owner policy: a
                                // picked model is never switched); if it fails, the
                                // turn ends with its transparent error. Internal
                                // turns without a pick still walk the other vision
                                // runtimes instead of a canned "no text" fallback.
                                visionFallbackModels = isPinnedUserGenerate(provider, model)
                                    ? []
                                    : imageAttachmentVision
                                        .visionRuntimesForTurn(provider, model)
                                        .map((c) => c.model)
                                        .filter((m) => m && m !== model);
                            }
                            lastMessage.content = contentArray;
                            visionReady(0);
                        } else {
                            visionReady(loadedImages);
                            const imageCount = contentArray.filter(p => p.type === 'image_url').length;
                            const imageNames = imageFiles.map(f => f.name || f.originalName || 'imagen').join(', ');
                            console.warn(`[vision] No vision-capable model available for ${provider}:${model} — stripping ${imageCount} image(s) from message`);
                            const textPart = contentArray.find(p => p.type === 'text');
                            const notice = `\n\n[El usuario adjuntó ${imageCount} imagen(es): ${imageNames}. Este modelo no soporta entrada de imagen, por lo que las imágenes no pudieron ser procesadas. Responde basándote en el texto disponible.]`;
                            lastMessage.content = (textPart?.text || '') + notice;
                        }
                    } else {
                        lastMessage.content = contentArray;
                        visionReady(0);
                    }
                }
            }

            // Build the model chain: primary first, then env-configured
            // fallbacks. Deduped so the primary doesn't get tried twice.
            // A user-selected catalog model (Mini / Gemini / Claude / GPT /
            // Kimi / Sira pair) never walks to another vendor.
            const pinnedUser = isPinnedUserGenerate(provider, model);
            // Only internal requests without a picked model may move to
            // another provider. A picked model keeps its provider and the
            // user is told exactly why it could not answer.
            const failoverAllowed = !pinnedUser && !isPinnedLocalGenerate(provider, model);
            // A vision turn that left the selected (text-only) model may still
            // hit a dead runtime (invalid key, retired model id): walk the
            // remaining vision-capable runtimes before giving up.
            const baseFallbacks = pinnedUser ? [] : getFallbackChain(provider, model);
            const fallbackModels = [...visionFallbackModels, ...baseFallbacks]
                .filter((m, i, arr) => m && m !== model && arr.indexOf(m) === i);
            const modelChain = [model, ...fallbackModels];
            const resolveAttemptClient = (currentProvider, currentModel) => {
                if (client && (currentProvider === requestedProvider || isPinnedLocalGenerate(currentProvider, currentModel))) {
                    return client;
                }
                if (customConnection && customConnection.url && isPinnedLocalGenerate(currentProvider, currentModel)) {
                    return createCustomProviderClient(customConnection);
                }
                if (currentProvider === 'DeepSeek') {
                    // Failover rung on DeepSeek: same second transport as the
                    // route client when the direct account is dry.
                    const { providerConnectionReady } = require('./ai/provider-inference');
                    if (providerConnectionReady('OpenRouter')) {
                        return require('./ai/deepseek-billing-failover').wrapDeepSeekClient(this.getClient('DeepSeek'), {
                            fallbackClientFactory: () => this.getClient('OpenRouter'),
                        });
                    }
                }
                return this.getClient(currentProvider);
            };

            console.log(`🤖 Generating with primary=${provider}:${model}, fallback=[${fallbackModels.join(', ') || 'none'}]`);
            noteTurnContext('model', { provider, model, fallbacks: fallbackModels.slice(0, 6) });
            console.log(`📝 Messages count: ${workingMessages.length}`);

            // Outer loop: walk the model chain. Inner loop: retry each
            // model up to 2 times on transient errors (spec: "reintenta
            // una vez con el mismo modelo"). We only advance to the next
            // model if NO content has been streamed yet — once the user
            // sees text, we commit to the current model even if it fails
            // mid-stream (a partial answer is always better than a fresh
            // one that duplicates it).
            const MAX_ATTEMPTS_PER_MODEL = 2;
            const FIRST_BYTE_TIMEOUT_MS = 30_000;
            let lastError = null;
            // Rung that produced lastError (a vision fallback may differ from
            // the picked model) and whether it was our first-byte timeout;
            // firstFailure is the picked model's own (rung 0) failure.
            let lastFailure = null;
            let firstFailure = null;
            // Live progress: why the previous rung failed (for the failover
            // row) and which model the last attempt ran on.
            let lastFailCategory = null;
            // Every failure feeds the «sin saldo» / rejected-key memo that
            // the picker reads. Internal unpinned requests may recover on
            // another provider; a selected model keeps its own API and
            // surfaces E_PROVIDER annotated with the cause.
            const billingFailoverMod = require('./ai/billing-failover');
            const providerOverrides = new Map();
            let billingFailover = null;
            // Prod 2026-09-28: Anthropic «sin saldo» → xAI, which had no credit
            // either → user error. A fallback that is itself unfunded is marked
            // and the next funded candidate is tried (max MAX_BILLING_FAILOVER_HOPS).
            let billingFailoverHops = 0;
            const billingFailoverTried = new Set();
            const turnHasImages = workingMessages.some((msg) => Array.isArray(msg && msg.content)
                && msg.content.some((part) => part && part.type === 'image_url'));
            for (let m = 0; m < modelChain.length; m++) {
                const currentModel = modelChain[m];
                const currentProvider = m === 0 ? provider : (providerOverrides.get(currentModel) || providerForModel(currentModel));
                const currentRuntimeModel = normalizeModelForProvider(currentProvider, currentModel);
                // Claude-style extended thinking. When reasoning streaming is
                // ON (default) the chain-of-thought a reasoning model emits in
                // `delta.reasoning` / `delta.reasoning_content` is forwarded to
                // the client as typed SSE frames instead of being discarded —
                // the gateway's applyThinkingControls adds the OpenRouter
                // `reasoning: { effort }` param for supported models. When OFF
                // we restore the old behaviour for gpt-oss (exclude, so the
                // user isn't staring at silence until the final answer).
                const extraPayload = { temperature: normalizedTemperature };
                const turnThinkingLevel = resolveThinkingLevelForTurn({
                    thinkingLevel,
                    userPrompt,
                    fallback: currentThinkingLevel(),
                });
                const isTrivial = trivialTurn === true || isTrivialChatTurn(userPrompt);
                const thinkingDisabled = isTrivial || String(turnThinkingLevel).toLowerCase() === 'disabled';
                // OpenRouter-shaped `reasoning` 400s on Meta/Llama/Muse Spark
                // ("unknown parameter reasoning"). Only attach it for OpenRouter.
                if (thinkingDisabled && currentProvider === 'OpenRouter') {
                    extraPayload.reasoning = { exclude: true };
                }
                if (thinkingDisabled && currentProvider === 'Anthropic') {
                    extraPayload.thinking = { type: 'disabled' };
                }
                if (!reasoningStreamEnabled() && currentProvider === 'OpenRouter' && /gpt-oss/i.test(currentRuntimeModel)) {
                    extraPayload.reasoning = { exclude: true };
                }
                // Custom GPTs / long-form trained deliverables may pass a higher
                // maxOutputTokens so the model can finish a full chapter in one
                // turn instead of stopping mid-outline. Still hard-capped by the
                // model completion limit. Trivial §3.2 turns stay ≤256.
                const requestedMax = Number(maxOutputTokens);
                const modelCap = getCompletionLimit(currentRuntimeModel);
                // Meta Muse Spark counts its reasoning tokens against max_tokens:
                // at 256 a plain "hola" finished with `length` and no content.
                // Keep a roomier trivial cap there (reasoning_effort is minimal).
                const trivialCap = /^(meta|llama)$/i.test(String(currentProvider || '')) ? 1024 : 256;
                const effectiveMaxOutput = isTrivial
                    ? Math.min(trivialCap, modelCap || trivialCap)
                    : (Number.isFinite(requestedMax) && requestedMax > 0
                        ? Math.min(modelCap, Math.max(1024, Math.floor(requestedMax)))
                        : Math.min(modelCap, 16384));
                const providerPayload = buildProviderChatPayload({
                    provider: currentProvider,
                    model: currentRuntimeModel,
                    messages: workingMessages,
                    stream: true,
                    thinkingLevel: turnThinkingLevel,
                    // Composer "Esfuerzo": the user's level reaches the
                    // provider knob only when it is still the turn's level
                    // (a trivial turn downgrades it to disabled).
                    thinkingLevelExplicit: Boolean(thinkingLevelExplicit) && !thinkingDisabled
                        && String(turnThinkingLevel) === String(thinkingLevel),
                    extra: extraPayload,
                    maxOutputTokens: effectiveMaxOutput,
                    tools: Array.isArray(tools) ? tools : [],
                    toolChoice: isTrivial ? 'none' : toolChoice,
                });
                const payload = providerPayload.payload;
                // The reasoning level this rung really sends (live progress):
                // disabled, the user's explicit level when a knob carries it,
                // else nothing is claimed.
                const sentThinking = effectiveThinkingLevel(payload, {
                    level: turnThinkingLevel,
                    disabled: thinkingDisabled,
                    explicit: Boolean(thinkingLevelExplicit) && !thinkingDisabled
                        && String(turnThinkingLevel) === String(thinkingLevel),
                });

                if (hasStreamedAnyContent) break;

                // The previous rung could not answer and this one takes over:
                // the timeline closes its row with the cause and opens the next.
                if (m > 0) {
                    progress({ type: 'failover', from: modelChain[m - 1], to: currentModel, reason: lastFailCategory || 'unavailable' });
                }

                // A rung already memoised as unfunded (no credit, or a 401
                // key) is not called again: straight to the next candidate.
                // The memo is not refreshed on a skip.
                // Vision runtimes reading an image for a text-only pick are not
                // the user's model either: a dead account among them is skipped
                // too (it used to be re-called every turn, ~40 s of failures).
                const skipUnfunded = (failoverAllowed || visionSwitched) && billingFailoverMod.enabled()
                    && Boolean(billingFailoverMod.unfundedReason(currentProvider));
                if (skipUnfunded) {
                    lastError = billingFailoverMod.unfundedMemoError(currentProvider);
                    lastFailure = { provider: currentProvider, model: currentModel, timedOut: false };
                    lastFailCategory = billingFailoverMod.unfundedReason(currentProvider) || 'billing';
                    lastAttemptModel = currentModel;
                    console.warn(`[billing-failover] ${currentProvider}:${currentRuntimeModel} omitido (sin saldo o clave rechazada, memo activo)`);
                }

                for (let attempt = 1; !skipUnfunded && attempt <= MAX_ATTEMPTS_PER_MODEL; attempt++) {
                    if (signal && signal.aborted) throw clientAbortError(signal);
                    if (reviewOptions && preparedAsync) await confirmRetry(reviewOptions);
                    preparedAsync = true;
                    lastAttemptModel = currentModel;
                    progress({
                        type: 'attempt_start',
                        model: currentModel,
                        attempt,
                        maxAttempts: MAX_ATTEMPTS_PER_MODEL,
                        slot: m + 1,
                        slots: modelChain.length,
                        thinking: sentThinking,
                    });

                    // Per-attempt controller: composes the client signal with a
                    // 30s first-byte timer. If the provider hasn't emitted a
                    // single token within FIRST_BYTE_TIMEOUT_MS we abort THIS
                    // attempt — not the whole turn — so the retry/fallback
                    // chain can try the next slot.
                    const attemptCtrl = new AbortController();
                    const onParentAbort = () => attemptCtrl.abort(clientAbortError(signal));
                    if (signal) signal.addEventListener('abort', onParentAbort, { once: true });
                    let firstByteSeen = false;
                    let timedOut = false;
                    const firstByteTimer = setTimeout(() => {
                        if (!firstByteSeen) { timedOut = true; attemptCtrl.abort(new Error(`First-byte timeout after ${FIRST_BYTE_TIMEOUT_MS}ms`)); }
                    }, FIRST_BYTE_TIMEOUT_MS);
                    // Silence before the first byte is told with facts: at 8 s
                    // and 20 s the timeline says the model has not answered
                    // yet and when the automatic retry happens. unref'd, and
                    // cleared on the first byte / abort / attempt end.
                    const attemptStartedAt = Date.now();
                    const waitTimers = WAITING_NOTICE_MS
                        .filter((ms) => ms < FIRST_BYTE_TIMEOUT_MS)
                        .map((ms) => {
                            const timer = setTimeout(() => {
                                if (firstByteSeen || attemptCtrl.signal.aborted) return;
                                progress({
                                    type: 'waiting',
                                    model: currentModel,
                                    attempt,
                                    maxAttempts: MAX_ATTEMPTS_PER_MODEL,
                                    waitedMs: ms,
                                    timeoutMs: FIRST_BYTE_TIMEOUT_MS,
                                    willRetry: attempt < MAX_ATTEMPTS_PER_MODEL || m < modelChain.length - 1,
                                    // What happens at the limit: the same model
                                    // again, or the next one of the chain.
                                    retrySameModel: attempt < MAX_ATTEMPTS_PER_MODEL,
                                    nextModel: attempt >= MAX_ATTEMPTS_PER_MODEL && m < modelChain.length - 1
                                        ? modelChain[m + 1]
                                        : null,
                                });
                            }, ms);
                            if (timer && typeof timer.unref === 'function') timer.unref();
                            return timer;
                        });
                    const clearWaitTimers = () => { for (const timer of waitTimers) clearTimeout(timer); };
                    const noteFirstByte = (kind) => {
                        clearWaitTimers();
                        progress({ type: 'first_byte', model: currentModel, kind, ms: Date.now() - attemptStartedAt });
                    };

                    try {
                        const attemptClient = resolveAttemptClient(currentProvider, currentModel);
                        // Per-(provider, model) circuit breaker: if a provider
                        // has been failing consistently, short-circuit the call
                        // so we move to the next model in the chain instantly
                        // instead of waiting for another timeout. On recovery,
                        // a single probe call flips us back to CLOSED.
                        const breaker = getBreaker(`${currentProvider}:${currentRuntimeModel}`, {
                            failureThreshold: 5,
                            resetTimeoutMs: 60_000,
                        });
                        // A caller-side 4xx (bad request, no credit, rejected
                        // key, per-minute limit) proves the provider answered:
                        // it never trips the breaker, or the user would read
                        // «no está respondiendo» instead of the real cause.
                        // No credit counts as answered at any status. The
                        // user's Stop is neutral. Our own first-byte timeout,
                        // 408s, 5xx and network faults still count.
                        const breakerOpts = {
                            isFailure: (e) => {
                                if (isPermissionDenial(e)) return 'ignore';
                                if (!e) return true;
                                const status = Number(e.status || e.statusCode || (e.response && e.response.status)) || 0;
                                // A response already received is evidence even
                                // if Stop raced with its delivery to this catch.
                                if (status >= 400 && status < 500 && status !== 408) return false;
                                if (status >= 400) return billingFailoverMod.failoverReasonFor(e) !== 'billing';
                                if (timedOut) return true;
                                if (signal && signal.aborted) return 'ignore';
                                return billingFailoverMod.failoverReasonFor(e) !== 'billing';
                            },
                        };
                        const requestOptions = verifyReuse
                            ? guardedRetryOptions({ signal: attemptCtrl.signal }, verifyReuse)
                            : { signal: attemptCtrl.signal };
                        const stream = await breaker.execute(async () => {
                            try {
                                return await attemptClient.chat.completions.create(payload, requestOptions);
                            } catch (error) {
                                if (signal?.aborted || currentProvider !== 'OpenAI' || Number(error?.status) !== 400) throw error;
                                // Reasoning-class OpenAI model that rejects a
                                // sampling knob («Unsupported value:
                                // 'temperature'»): retry once without it and
                                // memoise the model so later turns skip it.
                                const unsupported = openaiSampling.unsupportedSamplingParamFromError(error);
                                if (unsupported && Object.prototype.hasOwnProperty.call(payload, unsupported)) {
                                    openaiSampling.rememberUnsupported(currentRuntimeModel, unsupported);
                                    console.warn(`[generateStream] ${currentRuntimeModel}: '${unsupported}' rejected (${error.message}); retrying without it`);
                                    openaiSampling.stripUnsupportedSampling(currentRuntimeModel, payload);
                                    delete payload[unsupported];
                                    if (verifyReuse) await confirmRetry(requestOptions);
                                    return attemptClient.chat.completions.create(payload, requestOptions);
                                }
                                // Composer "Esfuerzo" on an OpenAI model we
                                // misclassified: drop reasoning_effort once
                                // instead of failing the turn.
                                if (!payload.reasoning_effort || !/reasoning/i.test(String(error?.message || ''))) {
                                    throw error;
                                }
                                console.warn(`[generateStream] ${currentRuntimeModel}: reasoning_effort rejected (${error.message}); retrying without it`);
                                delete payload.reasoning_effort;
                                if (verifyReuse) await confirmRetry(requestOptions);
                                return attemptClient.chat.completions.create(payload, requestOptions);
                            }
                        }, breakerOpts);

                        // Per-attempt reasoning state. A retry/fallback restarts
                        // the trace, so the accumulators reset with each attempt
                        // and only the attempt that returns commits to the sink.
                        const reasoningOn = reasoningStreamEnabled();
                        let reasoningText = '';
                        let reasoningDetails = [];
                        let reasoningStartedAt = 0;
                        let reasoningDoneSent = false;
                        const emitReasoningDone = async () => {
                            if (!reasoningStartedAt || reasoningDoneSent) return;
                            reasoningDoneSent = true;
                            const durationMs = Date.now() - reasoningStartedAt;
                            if (reasoningSink && typeof reasoningSink === 'object') {
                                reasoningSink.text = reasoningText;
                                reasoningSink.details = reasoningDetails.length ? reasoningDetails : null;
                                reasoningSink.durationMs = durationMs;
                            }
                            await writeWithBackpressure(res, `data: ${JSON.stringify({ type: 'reasoning_done', durationMs })}\n\n`);
                        };

                        for await (const chunk of stream) {
                            // Guard `choices` itself, not just `[0]`: OpenRouter (and others)
                            // legitimately emit usage-only / keep-alive chunks with NO `choices`
                            // array. `chunk.choices[0]` on such a frame throws a non-retryable
                            // TypeError from inside the read loop, truncating an otherwise-healthy
                            // turn. With the full optional chain such frames yield `delta = {}`
                            // and the loop body is a no-op for them — identical visible output.
                            const delta = chunk?.choices?.[0]?.delta || {};
                            // DeepSeek emits `reasoning_content`; OpenRouter emits `reasoning`.
                            // Tracking both prevents the first-byte timeout from firing while
                            // a reasoning model is still in its internal-thinking phase.
                            const reasoningChunk = delta.reasoning_content || delta.reasoning || '';
                            const contentChunk = delta.content || '';
                            if (reasoningChunk && !firstByteSeen) {
                                firstByteSeen = true;
                                clearTimeout(firstByteTimer);
                                noteFirstByte('reasoning');
                            }
                            // Claude-style thinking trace: forward the reasoning
                            // delta as a typed frame. The payload key is
                            // `reasoning` (NOT `content`) on purpose — a stale
                            // client that only reads `content` keeps ignoring
                            // these frames instead of gluing the chain-of-thought
                            // onto the visible answer.
                            if (reasoningOn && reasoningChunk && typeof reasoningChunk === 'string') {
                                if (!reasoningStartedAt) reasoningStartedAt = Date.now();
                                reasoningText += reasoningChunk;
                                await writeWithBackpressure(res, `data: ${JSON.stringify({ type: 'reasoning_delta', reasoning: reasoningChunk })}\n\n`);
                            }
                            // Raw OpenRouter reasoning_details blocks (signed
                            // Anthropic thinking, encrypted traces…) — persisted
                            // verbatim, never streamed to the client.
                            if (reasoningOn && Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
                                reasoningDetails = reasoningDetails.concat(delta.reasoning_details);
                            }
                            // Tool-call deltas (name arrives on the first frame,
                            // argument fragments after). The plain chat path
                            // sends no tools today, but reasoning models routed
                            // here must not have their tool intent silently
                            // swallowed.
                            if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
                                for (const tc of delta.tool_calls) {
                                    await writeWithBackpressure(res, `data: ${JSON.stringify({
                                        type: 'tool_call_delta',
                                        index: tc.index ?? 0,
                                        ...(tc.function?.name ? { name: tc.function.name } : {}),
                                        ...(tc.function?.arguments ? { argsDelta: tc.function.arguments } : {}),
                                    })}\n\n`);
                                }
                            }
                            if (contentChunk) {
                                if (!firstByteSeen) { firstByteSeen = true; clearTimeout(firstByteTimer); noteFirstByte('content'); }
                                // First visible token closes the thinking phase.
                                await emitReasoningDone();
                                if (billingFailover && billingFailover.noticePending && billingFailover.to.model === currentModel) {
                                    billingFailover.noticePending = false;
                                    fullResponseContent += billingFailover.noticeText;
                                    await writeWithBackpressure(res, `data: ${JSON.stringify({
                                        type: 'model_failover',
                                        reason: billingFailover.reason || 'billing',
                                        from: billingFailover.from.label,
                                        to: billingFailover.to.label,
                                        notice: billingFailover.notice,
                                    })}\n\n`);
                                    await writeWithBackpressure(res, `data: ${JSON.stringify({ type: 'text_delta', content: billingFailover.noticeText })}\n\n`);
                                }
                                fullResponseContent += contentChunk;
                                hasStreamedAnyContent = true;
                                await writeWithBackpressure(res, `data: ${JSON.stringify({ type: 'text_delta', content: contentChunk })}\n\n`);
                            }
                        }
                        // Model thought but never produced content (tool-call-only
                        // or empty completion): still close the trace so the UI
                        // collapses instead of shimmering forever.
                        await emitReasoningDone();

                        if (!hasStreamedAnyContent) {
                            // The user pressed Stop (or the tab closed) before the
                            // first token: WE cut the provider stream, the model
                            // did not answer empty. Surface the client abort it
                            // is — never a provider failure (no «❌ Error from
                            // xAI API: Empty completion», no error frame, no memo).
                            if (signal && signal.aborted) throw clientAbortError(signal);
                            throw Object.assign(new Error('Empty completion — model returned no content'), { code: 'EMPTY_COMPLETION' });
                        }
                        // Whitespace/punctuation-only deltas count as empty:
                        // the provider streamed bytes but no actual answer.
                        // Reset accumulators AND emit a clear-frame so the
                        // retry / fallback chain starts clean instead of
                        // appending the next answer to a leading space.
                        if (!fullResponseContent.replace(/[\s.,!?¿¡:;\-—…“”"'`()\[\]{}]+/g, '')) {
                            try { res.write(`data: ${JSON.stringify({ replace: true, content: '' })}\n\n`); } catch { /* socket gone */ }
                            fullResponseContent = '';
                            hasStreamedAnyContent = false;
                            if (billingFailover && billingFailover.to.model === currentModel) billingFailover.noticePending = true;
                            if (signal && signal.aborted) throw clientAbortError(signal);
                            throw Object.assign(new Error('Empty completion — model streamed only whitespace'), { code: 'EMPTY_COMPLETION' });
                        }

                        console.log(`✅ Response on ${currentProvider}:${currentRuntimeModel} attempt ${attempt} (${fullResponseContent.length} chars)`);
                        // It answered: a «sin saldo» / per-minute memo of this
                        // provider is stale (top-up, window passed).
                        billingFailoverMod.noteProviderAnswered(currentProvider);

                        // Quality guard — rule #10 of the spec. Runs once,
                        // after a successful primary stream. If the reply
                        // looks weak (refusal template, too short for a
                        // non-yes/no question, punctuation-only), we kick
                        // off a corrective non-streaming pass and, if it
                        // produced something richer, replace the already
                        // streamed text in the UI and persist that corrected
                        // version as the final assistant message.
                        if (qualityGuard) {
                            const verdict = evaluateResponse({ response: fullResponseContent, userPrompt });
                            if (verdict.weak) {
                                console.warn(`🧪 quality-guard flagged: ${verdict.reason} — running corrective pass`);
                                progress({ type: 'quality_pass', reason: qualityReasonCategory(verdict.reason) });
                                if (reviewOptions) await confirmRetry(reviewOptions);
                                const corrected = await this._runCorrectivePass({
                                    verifyReuse,
                                    provider: currentProvider,
                                    model: currentRuntimeModel,
                                    baseMessages: workingMessages,
                                    userPrompt,
                                    language,
                                    signal,
                                    temperature: normalizedTemperature,
                                });
                                const cleanCorrected = (corrected || '').trim();
                                const correctedVerdict = evaluateResponse({ response: cleanCorrected, userPrompt });
                                const longEnoughToReplace = cleanCorrected.length >= Math.max(40, Math.floor(fullResponseContent.trim().length * 0.8));
                                const qualityReplaced = Boolean(cleanCorrected && !correctedVerdict.weak && longEnoughToReplace);
                                if (qualityReplaced) {
                                    const replacement = billingFailover && billingFailover.to.model === currentModel
                                        && !cleanCorrected.startsWith(billingFailover.noticeText.trim())
                                        ? `${billingFailover.noticeText}${cleanCorrected}`
                                        : cleanCorrected;
                                    res.write(`data: ${JSON.stringify({ replace: true, content: replacement })}\n\n`);
                                    fullResponseContent = replacement;
                                }
                                progress({ type: 'quality_done', replaced: qualityReplaced });
                            }

                            // Format obedience — the user asked for an exact
                            // shape («dame un resumen en 2 párrafos», «en un
                            // solo párrafo», «máximo 100 palabras»). Verify the
                            // finished answer; if it drifted, one repair pass on
                            // the SAME model with the answer + context kept,
                            // then a zero-model reflow of its own sentences.
                            // Same model, same API: never a provider switch.
                            const noticePrefix = billingFailover && billingFailover.to.model === currentModel
                                && fullResponseContent.startsWith(billingFailover.noticeText)
                                ? billingFailover.noticeText
                                : '';
                            const answerBody = fullResponseContent.slice(noticePrefix.length);
                            const formatCheck = checkFormatCompliance(answerBody, userPrompt || '');
                            if (formatCheck.applicable && !formatCheck.compliant) {
                                console.warn(`🧪 format-compliance flagged: ${formatCheck.reasons.join(',')} — running repair pass`);
                                progress({ type: 'quality_pass', reason: null });
                                let repaired = '';
                                if (reviewOptions) await confirmRetry(reviewOptions);
                                const corrected = await this._runCorrectivePass({
                                    verifyReuse,
                                    provider: currentProvider,
                                    model: currentRuntimeModel,
                                    baseMessages: workingMessages,
                                    userPrompt,
                                    language,
                                    signal,
                                    temperature: Math.min(normalizedTemperature, 0.3),
                                    messagesOverride: [
                                        ...workingMessages,
                                        { role: 'assistant', content: answerBody },
                                        { role: 'user', content: buildFormatRepairPrompt(formatCheck, language) },
                                    ],
                                });
                                const cleanCorrected = String(corrected || '').trim();
                                if (cleanCorrected && checkFormatCompliance(cleanCorrected, formatCheck.spec).compliant) {
                                    repaired = cleanCorrected;
                                } else if (formatCheck.wantedParagraphs) {
                                    const reflowed = reflowIntoParagraphs(cleanCorrected || answerBody, formatCheck.wantedParagraphs);
                                    if (reflowed && checkFormatCompliance(reflowed, formatCheck.spec).compliant) repaired = reflowed;
                                }
                                if (repaired && !(signal && signal.aborted)) {
                                    const replacement = `${noticePrefix}${repaired}`;
                                    res.write(`data: ${JSON.stringify({ replace: true, content: replacement })}\n\n`);
                                    fullResponseContent = replacement;
                                }
                                progress({ type: 'quality_done', replaced: Boolean(repaired) });
                            }
                        }

                        return fullResponseContent;
                    } catch (err) {
                        if (isPermissionDenial(err)) throw err;
                        lastError = err;

                        // Distinguish OUR first-byte timeout (retriable) from
                        // the external client abort (terminal) — both show
                        // up as AbortError from the SDK.
                        const isOurTimeout = timedOut || err.code === 'TIMEOUT';
                        lastFailure = { provider: currentProvider, model: currentModel, timedOut: isOurTimeout, error: err };
                        if (m === 0) firstFailure = lastFailure;
                        // Preserve the caller's cause even when an SDK throws
                        // a plain Error. Both Stop and caller deadlines are
                        // terminal; neither starts another provider attempt.
                        if (signal?.aborted && !isProviderClientError(err)) throw clientAbortError(signal);
                        // Empty-completion reset (above) already cleared
                        // hasStreamedAnyContent + fullResponseContent, so
                        // this guard naturally lets EMPTY_COMPLETION fall
                        // into the retry/fallback path. Defensive check in
                        // case a future refactor reorders things.
                        if (hasStreamedAnyContent && err.code !== 'EMPTY_COMPLETION') throw err;

                        // CircuitBreakerError means this provider is currently
                        // shorted. Don't waste retries here — fall straight to
                        // the next model in the chain.
                        if (err instanceof CircuitBreakerError) {
                            lastFailCategory = 'breaker';
                            progress({ type: 'attempt_failed', model: currentModel, attempt, maxAttempts: MAX_ATTEMPTS_PER_MODEL, category: 'breaker', willRetry: false });
                            console.warn(`⚡ ${currentProvider}:${currentModel} breaker OPEN (next probe at ${err.nextAttemptAt.toISOString()}) — skipping to fallback`);
                            break;
                        }

                        const retryable = !signal?.aborted
                            && (isOurTimeout || isTransientProviderError(err) || err.code === 'EMPTY_COMPLETION');
                        const isLastAttemptForModel = attempt >= MAX_ATTEMPTS_PER_MODEL;
                        const classified = classifyProviderError(err);
                        const reason = isOurTimeout ? 'first-byte timeout' : (classified.error_class || err.status || err.code || err.name || 'unknown');
                        lastFailCategory = progressFailureCategory(err, { timedOut: isOurTimeout, classified });
                        progress({
                            type: 'attempt_failed',
                            model: currentModel,
                            attempt,
                            maxAttempts: MAX_ATTEMPTS_PER_MODEL,
                            category: lastFailCategory,
                            willRetry: retryable && !isLastAttemptForModel,
                            timeoutMs: isOurTimeout ? FIRST_BYTE_TIMEOUT_MS : null,
                            retryAfterSeconds: retryAfterSecondsOf(err),
                        });
                        console.warn(`⚠️ ${currentProvider}:${currentRuntimeModel} attempt ${attempt}/${MAX_ATTEMPTS_PER_MODEL} failed (${reason}): ${err.message}${retryable && !isLastAttemptForModel ? ' — retrying' : (m < modelChain.length - 1 ? ' — falling back' : '')}`);
                        noteTurnContext('provider_attempt_failed', {
                            provider: currentProvider,
                            model: currentRuntimeModel,
                            attempt,
                            status: Number(err && (err.status || err.statusCode)) || null,
                            reason: String(reason || '').slice(0, 60),
                            message: String((err && err.message) || '').slice(0, 200),
                        });

                        if (!retryable || isLastAttemptForModel) break; // break attempt loop → try next model

                        // Exponential backoff with jitter: ~400ms, ~900ms
                        const backoff = 400 * attempt * attempt + Math.floor(Math.random() * 200);
                        await new Promise(r => setTimeout(r, backoff));
                    } finally {
                        clearTimeout(firstByteTimer);
                        clearWaitTimers();
                        if (signal) signal.removeEventListener('abort', onParentAbort);
                    }
                }

                // Preserve an HTTP error received concurrently with Stop. A
                // new attempt/rung would replace it with a synthetic abort.
                if (signal?.aborted) break;

                const failoverReason = billingFailoverMod.failoverReasonFor(lastError);
                const failoverEligible = Boolean(failoverReason) && !hasStreamedAnyContent
                    && billingFailoverMod.enabled() && !(signal && signal.aborted);
                // Every failing rung feeds the memo (billing → «sin saldo»,
                // 401 → rejected key), not only the last one of the chain.
                if (failoverEligible && failoverReason !== 'unfunded_memo') billingFailoverMod.recordProviderFailure(currentProvider, lastError, failoverReason);
                if (failoverEligible && billingFailoverHops < MAX_BILLING_FAILOVER_HOPS && m === modelChain.length - 1) {
                    billingFailoverTried.add(currentProvider);
                    if (!failoverAllowed) continue;
                    // The notice names the real cause; a memo skip carries
                    // the reason it was memoised for.
                    const noticeReason = failoverReason === 'unfunded_memo'
                        ? (billingFailoverMod.unfundedReason(currentProvider) || 'billing')
                        : failoverReason;
                    let candidate = null;
                    try {
                        candidate = await billingFailoverMod.pickFailoverModel({
                            fromProvider: billingFailover ? billingFailover.from.provider : currentProvider,
                            fromModel: billingFailover ? billingFailover.from.model : currentModel,
                            needsVision: turnHasImages,
                            excludeProviders: [...billingFailoverTried],
                        });
                    } catch (pickErr) {
                        console.warn('[billing-failover] no se pudo elegir un modelo de reemplazo:', pickErr?.message || pickErr);
                    }
                    if (candidate) {
                        billingFailoverHops += 1;
                        const notice = billingFailoverMod.buildNotice({ fromLabel: candidate.fromLabel, toLabel: candidate.label, reason: noticeReason });
                        billingFailover = {
                            from: billingFailover
                                ? { ...billingFailover.from }
                                : { provider: currentProvider, model: currentModel, label: candidate.fromLabel },
                            to: { provider: candidate.provider, model: candidate.model, label: candidate.label },
                            reason: noticeReason,
                            notice,
                            noticeText: `_${notice}_\n\n`,
                            noticePending: true,
                        };
                        providerOverrides.set(candidate.model, candidate.provider);
                        modelChain.push(candidate.model);
                        console.warn(`[billing-failover] ${currentProvider}:${currentRuntimeModel} ${noticeReason} (${failoverReason === 'unfunded_memo' ? 'memo' : (Number(lastError?.status || lastError?.statusCode) || failoverReason)}) → ${candidate.provider}:${candidate.model}${billingFailoverHops > 1 ? ` (salto ${billingFailoverHops}/${MAX_BILLING_FAILOVER_HOPS})` : ''}`);
                        if (typeof onModelFailover === 'function') {
                            try {
                                onModelFailover({
                                    reason: noticeReason,
                                    from: { ...billingFailover.from },
                                    to: { ...billingFailover.to },
                                    notice,
                                });
                            } catch (_) { /* advisory */ }
                        }
                        noteTurnContext('model_failover', {
                            reason: noticeReason,
                            fromProvider: currentProvider,
                            fromModel: currentRuntimeModel,
                            fromLabel: candidate.fromLabel,
                            toProvider: candidate.provider,
                            toModel: candidate.model,
                            toLabel: candidate.label,
                            status: Number(lastError && (lastError.status || lastError.statusCode)) || null,
                            message: String((lastError && lastError.message) || '').slice(0, 200),
                        });
                    } else {
                        // Nothing funded and healthy to answer: an honest
                        // Spanish error instead of the raw provider text.
                        noteTurnContext('model_failover_exhausted', {
                            reason: noticeReason,
                            fromProvider: currentProvider,
                            fromModel: currentRuntimeModel,
                            tried: [...billingFailoverTried].slice(0, 6),
                            status: Number(lastError && (lastError.status || lastError.statusCode)) || null,
                            message: String((lastError && lastError.message) || '').slice(0, 200),
                        });
                        const exhaustedMessage = noticeReason === 'billing'
                            ? 'Ningún modelo con saldo pudo responder ahora. Inténtalo de nuevo en unos minutos.'
                            : 'Ningún modelo disponible pudo responder ahora. Inténtalo de nuevo en unos minutos.';
                        lastError = Object.assign(new Error(exhaustedMessage), {
                            code: 'E_PROVIDER',
                            status: 503,
                            cause: lastError,
                        });
                    }
                }
            }

            // A picked model that could not answer: carry the cause (no
            // credit, key rejected, provider down, per-minute limit + wait)
            // so the closing error tells the user exactly what happened. The
            // cause is the picked model's own failure, never a vision
            // fallback's (a switched text-only pick reports the runtime that
            // ran).
            if (!failoverAllowed && lastError) {
                const failure = !visionSwitched && firstFailure ? firstFailure : lastFailure;
                if (failure) {
                    if (failure.error) lastError = failure.error;
                    billingFailoverMod.annotateProviderFailure(lastError, {
                        provider: failure.provider,
                        model: failure.model,
                        reason: failure.timedOut ? 'unavailable' : null,
                    });
                }
            }

            // All models exhausted with no content streamed.
            throw lastError || new Error('AI generation failed after exhausting fallback chain');
        } catch (apiError) {
            if (isPermissionDenial(apiError)) return fullResponseContent;
            const providerHttpError = isProviderClientError(apiError);
            if (
                signal?.aborted && !isTimeoutAbortReason(signal.reason)
                && !providerHttpError
            ) {
                console.warn(`AI stream aborted by client for provider: ${provider}.`);
                noteTurnContext('provider_aborted', { provider, model, streamedChars: String(fullResponseContent || '').length });
                return fullResponseContent;
            }
            // The provider that actually failed (the last vision runtime of a
            // switched image turn, not the first one) names the log and the
            // failure report: «Error from Gemini API: … platform.openai.com»
            // sent the admin to the wrong account.
            const failedProvider = (apiError && apiError.siraProvider) || provider;
            const failedModel = (apiError && apiError.siraModel) || model;
            console.error(`❌ Error from ${failedProvider} API:`, apiError.message || apiError);
            if (!hasStreamedAnyContent) {
                progress({
                    type: 'failed',
                    model: lastAttemptModel,
                    category: apiError?.siraFailureReason || progressFailureCategory(apiError, { timedOut: false }),
                    retryAfterSeconds: apiError?.siraRetryAfterSeconds ?? null,
                });
            }

            // RLHF implicit signal: the caller (generate route) feeds this
            // failure into routing-feedback + sira_rlhf_* telemetry. Advisory,
            // never throws, never changes what the user sees.
            const failureCause = {
                failureReason: apiError?.siraFailureReason || null,
                failureProvider: apiError?.siraProvider || null,
                retryAfterSeconds: apiError?.siraRetryAfterSeconds ?? null,
            };
            const reportProviderFailure = (code) => {
                noteTurnContext('provider_failure', {
                    code,
                    provider: failedProvider,
                    model: failedModel,
                    status: Number(apiError && (apiError.status || apiError.statusCode)) || null,
                    reason: String(apiError?.code || apiError?.status || apiError?.name || 'error').slice(0, 48),
                    message: String(apiError?.message || '').slice(0, 200),
                    partial: hasStreamedAnyContent === true,
                    failureReason: failureCause.failureReason,
                });
                if (typeof onProviderFailure !== 'function') return;
                try {
                    onProviderFailure({
                        code,
                        provider: failedProvider,
                        model: failedModel,
                        reason: String(apiError?.code || apiError?.status || apiError?.name || 'error').slice(0, 48),
                        message: String(apiError?.message || '').slice(0, 200),
                        partial: hasStreamedAnyContent === true,
                        streamedChars: String(fullResponseContent || '').length,
                        ...failureCause,
                    });
                } catch { /* advisory */ }
            };

            // If we already streamed part of the answer, append a short,
            // in-language note so the user understands why the reply cut off,
            // instead of just getting a silent truncation.
            if (hasStreamedAnyContent) {
                reportProviderFailure('partial_stream');
                const note = '\n\n' + getFallbackMessage(language);
                try { res.write(`data: ${JSON.stringify({ content: note })}\n\n`); } catch { /* socket may be gone */ }
                return fullResponseContent + note;
            }

            // User-selected catalog model: honest Spanish error. Never recover
            // by swapping to another vendor / DeepSeek V4 Flash.
            // Write error + [DONE] + end so Caddy does not turn an incomplete
            // SSE body into HTTP 502 (Meta 400 unknown parameter reasoning).
            if (isPinnedUserGenerate(provider, model) || providerHttpError) {
                const mini = isPinnedLocalGenerate(provider, model);
                const classified = classifyGenerateError(apiError);
                // 100% transparent: which model and which cause (sin saldo,
                // clave rechazada, proveedor no responde, límite por minuto +
                // segundos). The code stays the classified one (E_PROVIDER).
                // The picker's display name wins, except when a text-only
                // pick was routed to a vision runtime (that runtime failed).
                // `modelLabel` may be a getter (string | Promise<string>) so
                // the caller's display-name lookup stays off the first-byte
                // path: it is only awaited here, on failure, and bounded.
                const pickedLabel = !mini && apiError?.siraFailureReason && !visionSwitched
                    ? await resolveModelLabelOption(modelLabel)
                    : '';
                const transparent = !mini && apiError?.siraFailureReason
                    ? require('./ai/billing-failover').buildFailureMessage({
                        modelLabel: pickedLabel || apiError.siraModelLabel || '',
                        reason: apiError.siraFailureReason,
                        retryAfterSeconds: apiError.siraRetryAfterSeconds,
                    })
                    : null;
                // A text-only pick whose image went to the vision runtimes: the
                // picked model was never called, so «el modelo elegido no pudo
                // responder» would blame it. Say that the image could not be read.
                const visionReaderMessage = !mini && visionSwitched
                    ? buildVisionReaderFailureMessage(apiError?.siraFailureReason)
                    : null;
                const message = mini
                    ? SIRA_MINI_UNAVAILABLE_MESSAGE
                    : (visionReaderMessage || transparent || classified.message);
                const error = mini ? 'sira_mini_unavailable' : classified.code;
                reportProviderFailure(error);
                closeGenerateSseWithError(res, { message, code: error, recovered: false });
                return message;
            }

            // Nothing was streamed — deliver a professional fallback as the
            // assistant's reply AND surface the technical error on a side
            // channel so the UI can toast/retry if it wants to.
            const fallback = getFallbackMessage(language);
            reportProviderFailure('provider_fallback');
            try {
                res.write(`data: ${JSON.stringify({ content: fallback })}\n\n`);
                res.write(`data: ${JSON.stringify({ error: `AI service (${provider}) is temporarily unavailable.`, recovered: true })}\n\n`);
            } catch { /* socket may be gone */ }
            return fallback;
        } finally {
            clearInterval(heartbeat);
            // Signal end-of-stream so the client can cleanly close its
            // reader and unblock the composer. When skipDoneSentinel is
            // set the caller (route handler) writes [DONE] after DB
            // persistence so the client doesn't race a selectChat before
            // the assistant message is committed.
            if (!skipDoneSentinel) {
              try { res.write(`data: [DONE]\n\n`); } catch { /* socket gone */ }
            }
        }
    }

    /**
     * Run a single corrective pass when the primary response was flagged
     * as weak (refusal template, too short, empty). Uses a one-shot
     * non-streaming completion so we can validate the length before
     * committing it back to the user's chat stream. This is NOT streamed
     * to the UI — the caller streams the returned string itself.
     */
    async _runCorrectivePass({ provider, model, baseMessages, userPrompt, language, signal, temperature = 0.55, messagesOverride = null, verifyReuse = null }) {
        // The corrective pass runs AFTER the user-visible stream finished, on
        // the same SSE connection — the client only gets [DONE] (and
        // un-pins the stop button) when this returns. Without a hard ceiling,
        // a slow non-streaming completion can keep the composer locked for
        // 30-60s even though the response is already on screen. Cap at
        // CORRECTIVE_PASS_TIMEOUT_MS (env-tunable, default 8s) and silently
        // bail — the original streamed answer stays as-is, and [DONE] fires
        // promptly so the UI returns to send-mode.
        const TIMEOUT_MS = Number(process.env.CORRECTIVE_PASS_TIMEOUT_MS) || 8000;
        const timeoutCtrl = new AbortController();
        const timer = setTimeout(() => timeoutCtrl.abort(new Error('corrective_pass_timeout')), TIMEOUT_MS);
        const onParentAbort = () => timeoutCtrl.abort(signal?.reason);
        if (signal) {
            if (signal.aborted) timeoutCtrl.abort(signal.reason);
            else signal.addEventListener('abort', onParentAbort, { once: true });
        }
        try {
            const client = this.getClient(provider);
            const correctivePrompt = buildCorrectivePrompt(userPrompt || '', language);
            const messages = Array.isArray(messagesOverride) && messagesOverride.length
                ? messagesOverride
                : [
                    ...baseMessages.slice(0, -1),
                    { role: 'user', content: correctivePrompt },
                ];
            const providerPayload = buildProviderChatPayload({
                provider,
                model,
                messages,
                stream: false,
                thinkingLevel: resolveThinkingLevelForTurn({
                    userPrompt,
                    fallback: currentThinkingLevel(),
                }),
                extra: { temperature: normalizeTemperature(temperature) },
                maxOutputTokens: Math.min(getCompletionLimit(model), 16384),
            });
            const resp = await client.chat.completions.create(
                providerPayload.payload,
                verifyReuse ? guardedRetryOptions({ signal: timeoutCtrl.signal }, verifyReuse) : { signal: timeoutCtrl.signal }
            );
            return resp.choices?.[0]?.message?.content || '';
        } catch (err) {
            if (isPermissionDenial(err)) throw err;
            // Classify by the signals, not by err.name: the OpenAI SDK
            // surfaces our own abort as APIUserAbortError("Request was
            // aborted."), which used to be logged as a real failure (prod
            // 2026-10-03). Our 8 s ceiling → "abandoned"; the user's Stop /
            // a closed stream → quiet; anything else → the provider failed.
            const parentAborted = Boolean(signal?.aborted);
            const wasTimeout = timeoutCtrl.signal.aborted && !parentAborted;
            if (wasTimeout) {
                console.warn(`corrective pass abandoned after ${TIMEOUT_MS}ms — returning original response`);
            } else if (!parentAborted) {
                console.warn('corrective pass failed:', err.message || err);
            }
            return '';
        } finally {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onParentAbort);
        }
    }

    async generateImageFromImage(imagePath, prompt, provider) {
        try {
            if (provider === "Gemini") {
                const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

                const imageData = fs.readFileSync(imagePath);
                const base64Image = imageData.toString("base64");

                const requestPrompt = [
                    { text: prompt },
                    {
                        inlineData: {
                            mimeType: "image/png",
                            data: base64Image,
                        },
                    },
                ];

                const response = await ai.models.generateContent({
                    // gemini-2.5-flash-image-preview → 404 on this account;
                    // gemini-2.5-flash-image is the current edit model.
                    model: "gemini-2.5-flash-image",
                    contents: requestPrompt,
                });

                for (const part of response.candidates[0].content.parts) {
                    if (part.inlineData && part.inlineData.data) {
                        return part.inlineData.data;
                    }
                }

                throw new Error("No image returned by Gemini");

            } else {
                const openai = new OpenAI({
                    apiKey: process.env.OPENAI_API_KEY,
                });

                const imageFile = await toFile(fs.createReadStream(imagePath), null, {
                    type: "image/png",
                });

                const response = await openai.images.edit({
                    image: imageFile,
                    prompt: prompt,
                    model: 'gpt-image-1',
                    n: 1,
                    size: '1024x1024',
                    quality: 'auto',
                });

                const image_base64 = response.data[0].b64_json;
                return image_base64;
            }
        } catch (error) {
            console.error("Error:", error.message);
            throw error;
        }
    }

    /**
     * Generate an image using DALL-E
     * @param {string} prompt - Text prompt for image generation
     * @param {string} provider - AI provider
     * @param {string} model - AI model
     * @returns {Promise<string|null>} - Base64 encoded image or null
     */
    async generateImage(prompt, provider = "OpenAI", model = "gpt-image-2") {
        try {
            const client = this.getClient(provider);
            console.log(`🎨 Generating image with gpt-image-2 for prompt: "${prompt}"`);

            const response = await client.images.generate({
                // dall-e-3 was removed from this account (400 model does not
                // exist) → default to gpt-image-2, which REJECTS response_format
                // (b64_json by default) and only accepts auto/high/medium/low
                // quality (rejects 'standard'/'hd').
                model: model,
                prompt: prompt,
                n: 1,
                size: "1024x1024",
                quality: "auto",
            });

            const image_b64 = response.data[0].b64_json;
            return image_b64;

        } catch (error) {
            console.error('❌ Error generating image with DALL-E:', error.message);
            return null; // Return null if image generation fails
        }
    }

    // Helper: Upload file to OpenAI
    async uploadFileToContainer(filepath, containerId) {
        const form = new FormData();
        form.append('file', fs.createReadStream(filepath));

        const response = await axios.post(
            `https://api.openai.com/v1/containers/${containerId}/files`,
            form,
            {
                headers: {
                    ...form.getHeaders(),
                    Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
                },
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
                timeout: OPENAI_HTTP_TIMEOUT_MS,
            }
        );

        return response.data;
    }

    /**
     * Generate a PowerPoint presentation using AI
     * @param {string} prompt - User's request for PPT content
     * @param {string} provider - AI provider to use
     * @param {string} model - AI model to use
     * @returns {Promise<object>} - Generated PPT file information
     */
    /**
     * Generate a Vector-based PowerPoint presentation (Gamma-style)
     * @param {string} prompt - User's request for PPT content
     * @param {string} provider - AI provider to use
     * @param {string} model - AI model to use
     * @returns {Promise<object>} - Generated Vector PPT file information
     */
    async generateVectorPPT(prompt, provider = "OpenAI", model = "gpt-4o") {
        try {
            console.log('🎨 Starting VECTOR presentation generation (Gamma-style)...');
            return await vectorPPTService.generateVectorPresentation(prompt, provider, model);
        } catch (error) {
            console.error('❌ Error generating vector PPT:', error);
            throw error;
        }
    }

    /**
     * Generate a PowerPoint presentation using AI (WITH IMAGES - OLD VERSION)
     * @param {string} prompt - User's request for PPT content
     * @param {string} provider - AI provider to use
     * @param {string} model - AI model to use
     * @returns {Promise<object>} - Generated PPT file information
     */
    async generatePPT(prompt, provider = "OpenAI", model = "gpt-4o") {
        try {
            const client = this.getClient(provider);

            // Create a detailed prompt for generating PPT structure
            const systemMessage = {
                role: 'system',
                content: `You are an expert presentation creator. When asked to create a PowerPoint presentation, you must respond with a JSON object that contains the presentation structure. The JSON should have this format:
{
  "title": "Presentation Title",
  "slides": [
    {
      "type": "title",
      "title": "Main Title",
      "subtitle": "A concise and engaging subtitle for the presentation"
    },
    {
      "type": "content",
      "title": "Slide Title",
      "content": [
        "First detailed bullet point explaining a key concept.",
        "Second bullet point elaborating on the previous one with examples.",
        "Third bullet point providing further insights or data.",
        "Fourth conclusive bullet point summarizing the slide's topic."
      ]
    },
    {
      "type": "two-column",
      "title": "Comparative Analysis",
      "leftContent": ["Point 1 with details", "Point 2 with details"],
      "rightContent": ["Counter-point A with details", "Counter-point B with details"]
    },
    {
      "type": "content-with-image",
      "title": "Visualizing the Concept",
      "content": ["Bullet point explaining the visual.", "Another point on its importance."],
      "imagePrompt": "A photorealistic image of a modern office with people collaborating."
    }
  ]
}

Available slide types: "title", "content", "two-column", "content-with-image".
For "content-with-image" slides, provide a concise, descriptive \`imagePrompt\` for DALL-E to generate a relevant image.
The first slide must always be of type "title" and must include a subtitle.
Generate 5-10 slides based on the topic. For each content slide, generate at least 4-6 meaningful and detailed bullet points.
The content should be clear, concise, professional, and easy to understand.
Only respond with the JSON object, no additional text.`
            };

            const messages = [
                systemMessage,
                {
                    role: 'user',
                    content: `Create a professional PowerPoint presentation about: ${prompt}`
                }
            ];

            console.log('🎨 Generating PPT structure with AI...');

            const response = await client.chat.completions.create({
                model: model,
                messages: messages
            });

            const aiResponse = response.choices[0].message.content;

            // Parse JSON response
            let pptStructure;
            try {
                // Try to extract JSON if wrapped in markdown code blocks
                const jsonMatch = aiResponse.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
                const jsonString = jsonMatch ? jsonMatch[1] : aiResponse;
                pptStructure = JSON.parse(jsonString.trim());
            } catch (parseError) {
                console.error('Failed to parse AI response as JSON:', parseError);
                throw new Error('AI did not return valid JSON structure');
            }

            // Generate the actual PPT file
            const ppt = new PptxGenJS();

            // Set presentation properties
            ppt.author = 'AI Assistant';
            ppt.company = 'Your Company';
            ppt.subject = pptStructure.title || 'AI Generated Presentation';
            ppt.title = pptStructure.title || 'Presentation';

            // Define color scheme
            const colors = {
                primary: '0078D4',
                secondary: '4A5568',
                accent: '38B2AC',
                background: 'FFFFFF',
                text: '1A202C'
            };

            const timestamp = Date.now();

            // Process each slide
            for (const [index, slideData] of pptStructure.slides.entries()) {
                const slide = ppt.addSlide();

                // Add a slide master for consistent branding
                slide.addText(`Slide ${slide.slideNumber}`, {
                    x: 0.5, y: '95%', w: '90%', h: 0.25,
                    align: 'center', fontSize: 10, color: colors.secondary
                });


                if (slideData.type === 'title') {
                    // Title slide
                    slide.background = { color: colors.primary };
                    slide.addText(slideData.title, {
                        x: 0.5,
                        y: 2.0,
                        w: 9.0,
                        h: 1.5,
                        fontSize: 44,
                        bold: true,
                        color: 'FFFFFF',
                        align: 'center'
                    });
                    if (slideData.subtitle) {
                        slide.addText(slideData.subtitle, {
                            x: 0.5,
                            y: 3.8,
                            w: 9.0,
                            h: 0.8,
                            fontSize: 24,
                            color: 'FFFFFF',
                            align: 'center'
                        });
                    }
                } else if (slideData.type === 'content') {
                    // Content slide with bullet points
                    slide.addText(slideData.title, {
                        x: 0.5,
                        y: 0.5,
                        w: 9.0,
                        h: 0.8,
                        fontSize: 32,
                        bold: true,
                        color: colors.primary
                    });

                    const bulletPoints = slideData.content.map(point => ({
                        text: point,
                        options: { bullet: true, fontSize: 18, color: colors.text }
                    }));

                    slide.addText(bulletPoints, {
                        x: 0.5,
                        y: 1.5,
                        w: 9.0,
                        h: 4.0,
                        fontSize: 18,
                        color: colors.text
                    });
                } else if (slideData.type === 'two-column') {
                    // Two-column slide
                    slide.addText(slideData.title, {
                        x: 0.5,
                        y: 0.5,
                        w: 9.0,
                        h: 0.8,
                        fontSize: 32,
                        bold: true,
                        color: colors.primary
                    });

                    // Left column
                    const leftBullets = slideData.leftContent.map(point => ({
                        text: point,
                        options: { bullet: true, fontSize: 16, color: colors.text }
                    }));
                    slide.addText(leftBullets, {
                        x: 0.5,
                        y: 1.5,
                        w: 4.25,
                        h: 4.0
                    });

                    // Right column
                    const rightBullets = slideData.rightContent.map(point => ({
                        text: point,
                        options: { bullet: true, fontSize: 16, color: colors.text }
                    }));
                    slide.addText(rightBullets, {
                        x: 5.25,
                        y: 1.5,
                        w: 4.25,
                        h: 4.0
                    });
                } else if (slideData.type === 'content-with-image') {
                    // Content slide with an image
                    slide.addText(slideData.title, {
                        x: 0.5, y: 0.5, w: 9.0, h: 0.8,
                        fontSize: 32, bold: true, color: colors.primary
                    });

                    // Text content on the left
                    const bulletPoints = (slideData.content || []).map(point => ({
                        text: point,
                        options: { bullet: true, fontSize: 16, color: colors.text }
                    }));
                    slide.addText(bulletPoints, {
                        x: 0.5, y: 1.5, w: 4.5, h: 4.0
                    });

                    // Image on the right
                    if (slideData.imagePrompt) {
                        console.log(`🖼️ Generating image for slide: "${slideData.title}"`);
                        const imageB64 = await this.generateImage(slideData.imagePrompt);
                        if (imageB64) {
                            // Add image to PPTX from base64
                            slide.addImage({
                                data: `data:image/png;base64,${imageB64}`,
                                x: 5.5, y: 1.5, w: 4.0, h: 4.0,
                            });

                            // Save the image to a file for frontend access
                            try {
                                const imageBuffer = Buffer.from(imageB64, 'base64');
                                const imagesDir = path.join(__dirname, '../../uploads/images');
                                await fs.promises.mkdir(imagesDir, { recursive: true });
                                const imageFilename = `ppt-image-${timestamp}-${index}.png`;
                                const imageFilepath = path.join(imagesDir, imageFilename);
                                await fs.promises.writeFile(imageFilepath, imageBuffer);

                                // Update the slide data with the public URL
                                slideData.imageUrl = `/uploads/images/${imageFilename}`;
                                console.log(`✅ Image saved and URL set for frontend: ${slideData.imageUrl}`);
                            } catch (saveError) {
                                console.error('Error saving presentation image:', saveError);
                            }
                        } else {
                            console.log(`⚠️ Image generation failed, skipping image for this slide.`);
                        }
                    }
                }
            }

            // Save the presentation
            const uploadsDir = path.join(__dirname, '../../uploads/presentations');
            await fs.promises.mkdir(uploadsDir, { recursive: true });

            const filename = `presentation-${timestamp}.pptx`;
            const filepath = path.join(uploadsDir, filename);

            await ppt.writeFile({ fileName: filepath });

            const baseUrl = process.env.BASE_URL || `http://localhost:${process.env.PORT || 5000}`;
            const downloadUrl = `${baseUrl}/uploads/presentations/${filename}`;

            console.log('✅ PPT generated successfully:', filename);

            return {
                filename,
                downloadUrl,
                structure: pptStructure,
                slideCount: pptStructure.slides.length
            };

        } catch (error) {
            console.error('❌ Error generating PPT:', error);
            throw error;
        }
    }

    async generateChartWithCodeInterpreter(messages, fileId) {
        const client = this.getClient("OpenAI");

        // Combine messages into a single string prompt for the 'input' field
        const prompt = messages.map(m => `${m.role}: ${m.content}`).join('\\n\\n');
        let instructions = `
You are a data visualization expert. Based on the conversation history, when asked to create a chart or graph,
write and run Python code to generate the visualization.
You must save the output as an image file and provide a reference to it.
You are a professional developer; I will give you a scenario, you understand that and create a chart accordingly. Whenever a chart or graph is discussed, you write and run code using the python tool to answer the question.
`;

        let containerId = null;
        let tempContainer = null;

        if (fileId) {
            const fileRecord = await prisma.file.findUnique({ where: { id: fileId } });
            if (!fileRecord || !fs.existsSync(fileRecord.path)) {
                throw new Error("File not found or path is invalid for chart generation.");
            }

            tempContainer = await client.containers.create({
                name: `chart-gen-container-${Date.now()}`,
            });
            containerId = tempContainer.id;

            await this.uploadFileToContainer(fileRecord.path, containerId);
            console.log(`File ${fileRecord.originalName} uploaded to container ${containerId} for chart generation.`);

            instructions += `\n\nA file named '${fileRecord.originalName}' has been uploaded and is available in your environment. Please use this file to generate the requested chart.`;
        }

        const resp = await client.responses.create({
            model: "gpt-4.1",
            tools: [
                {
                    type: "code_interpreter",
                    container: containerId ? containerId : { type: "auto" },
                },
            ],
            instructions,
            input: prompt,
        });

        let pythonCode = null;
        let imageUrl = null;

        // Find the code and the file citation from the response
        for (const output of resp.output) {
            if (output.type === 'code_interpreter_call') {
                pythonCode = output.code;
            }
            if (output.type === 'message' && output.content) {
                for (const contentItem of output.content) {
                    if (contentItem.annotations) {
                        for (const annotation of contentItem.annotations) {
                            if (annotation.type === 'container_file_citation') {
                                const { file_id, container_id } = annotation;
                                if (file_id && container_id) {
                                    console.log(`Found file citation: container_id=${container_id}, file_id=${file_id}`);

                                    const downloadUrl = `https://api.openai.com/v1/containers/${container_id}/files/${file_id}/content`;
                                    const imageResponse = await axios.get(downloadUrl, {
                                        headers: { 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}` },
                                        responseType: 'arraybuffer',
                                        timeout: OPENAI_HTTP_TIMEOUT_MS,
                                    });

                                    const uploadsDir = path.join(__dirname, '../../uploads/images');
                                    await fs.promises.mkdir(uploadsDir, { recursive: true });

                                    const timestamp = Date.now();
                                    const filename = `chart-${timestamp}.png`;
                                    const filepath = path.join(uploadsDir, filename);

                                    await fs.promises.writeFile(filepath, imageResponse.data);

                                    const baseUrl = process.env.BASE_URL || `http://localhost:${process.env.PORT || 5000}`;
                                    imageUrl = `${baseUrl}/uploads/images/${filename}`;
                                    console.log(`Image saved successfully at: ${imageUrl}`);
                                }
                            }
                        }
                    }
                }
            }
        }

        return { imageUrl, pythonCode, response: resp.output };
    }
}

const service = new AIService();
service.__test = {
    buildVisionReaderFailureMessage,
    modelSupportsVision,
    selectVisionRuntime,
    shouldAttachVisionContent,
    providerForModel,
    normalizeChatProvider,
    normalizeModelForProvider,
    getFallbackChain,
    isPinnedLocalGenerate,
    isPinnedUserGenerate,
    resolveThinkingLevelForTurn,
    currentThinkingLevel,
    publicGenerateErrorMessage,
    isProviderClientError,
    closeGenerateSseWithError,
};
service.modelSupportsVision = modelSupportsVision;
service.selectVisionRuntime = selectVisionRuntime;
service.OPENAI_HTTP_TIMEOUT_MS = OPENAI_HTTP_TIMEOUT_MS;

module.exports = service;
