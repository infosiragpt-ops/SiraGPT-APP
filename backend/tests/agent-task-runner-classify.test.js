/**
 * Tests for agent-task-runner's exported helper functions.
 * Does NOT invoke the full runAgentTaskJob (that requires OpenAI).
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  classifyTaskError,
  normalizeAgentRuntimeModel,
  buildAttachmentGroundedFallbackAnswer,
  shouldRunSourcePreservingEdit,
} = require('../src/services/agents/agent-task-runner');

test('source-preserving edits run even when the user forbids creating a new document', () => {
  const request = [
    'Edita profesionalmente este documento completo.',
    'Mejora la claridad y haz el contenido más interesante.',
    'Devuélveme el mismo archivo Word editado; no crees un documento nuevo, un resumen ni un anexo.',
  ].join(' ');

  assert.equal(shouldRunSourcePreservingEdit({
    request,
    fileIds: ['uploaded-docx'],
  }), true);
});

test('classifyTaskError: rate-limit errors are retryable', () => {
  for (const msg of [
    'Rate limit exceeded, retry in 20s',
    'rate_limit_error: too many requests',
    '429 Too Many Requests',
  ]) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, true, `should be retryable: ${msg}`);
    assert.equal(result.reason, 'rate-limited', `reason should be rate-limited: ${msg}`);
    assert.ok(result.ttlMs > 0, `ttlMs should be positive: ${msg}`);
  }
});

test('classifyTaskError: timeout / network errors are retryable', () => {
  for (const msg of ['timeout of 60000ms exceeded', 'ETIMEDOUT', 'ECONNRESET', 'socket hang up']) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, true, `should be retryable: ${msg}`);
    assert.equal(result.reason, 'network-timeout', `reason should be network-timeout: ${msg}`);
  }
});

test('classifyTaskError: 5xx server errors are retryable', () => {
  const err = new Error('Internal Server Error');
  err.statusCode = 502;
  const result = classifyTaskError(err);
  assert.equal(result.retryable, true);
  assert.equal(result.reason, 'server-error');
});

test('classifyTaskError: auth failures are NOT retryable', () => {
  for (const msg of ['Invalid API key', 'Authentication failed', 'OPENAI_API_KEY not configured']) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, false, `should NOT be retryable: ${msg}`);
    assert.equal(result.reason, 'auth-failure', `reason should be auth-failure: ${msg}`);
  }
  const err401 = new Error('Unauthorized');
  err401.code = 401;
  const result = classifyTaskError(err401);
  assert.equal(result.retryable, false);
  assert.equal(result.reason, 'auth-failure');
});

test('classifyTaskError: validation errors are NOT retryable', () => {
  for (const msg of ['Missing taskId', 'Invalid payload', 'taskId is required']) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, false, `should NOT be retryable: ${msg}`);
    assert.equal(result.reason, 'validation-error', `reason should be validation-error: ${msg}`);
  }
});

test('classifyTaskError: unknown errors are NOT retryable (prevents retry storms)', () => {
  const result = classifyTaskError(new Error('something unexpected happened'));
  assert.equal(result.retryable, false);
  assert.equal(result.reason, 'unknown');
});

test('classifyTaskError: aborted/cancelled errors are NOT retryable', () => {
  for (const msg of ['Tarea aborted by user', 'The operation was canceled']) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, false, `should NOT be retryable: ${msg}`);
    assert.equal(result.reason, 'aborted', `reason should be aborted: ${msg}`);
  }
  const abortErr = new Error('boom');
  abortErr.name = 'AbortError';
  const result = classifyTaskError(abortErr);
  assert.equal(result.retryable, false);
  assert.equal(result.reason, 'aborted');
});

test('classifyTaskError: quota / billing errors are NOT retryable', () => {
  for (const msg of [
    'You exceeded your current quota — insufficient_quota',
    'Quota exceeded for this organization',
    'Billing not enabled for this account',
  ]) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, false, `should NOT be retryable: ${msg}`);
    assert.equal(result.reason, 'quota-exhausted', `reason should be quota-exhausted: ${msg}`);
  }
  const err402 = new Error('payment'); err402.statusCode = 402;
  assert.equal(classifyTaskError(err402).reason, 'quota-exhausted');
});

test('classifyTaskError: context length errors are NOT retryable', () => {
  for (const msg of [
    'context_length_exceeded: prompt is 130000 tokens',
    'This model maximum context length is 128000',
    'Please reduce the length of the messages',
  ]) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, false, `should NOT be retryable: ${msg}`);
    assert.equal(result.reason, 'context-length', `reason should be context-length: ${msg}`);
  }
});

test('classifyTaskError: content policy refusals are NOT retryable', () => {
  for (const msg of ['flagged by content_policy filter', 'Response was flagged by safety filter']) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, false, `should NOT be retryable: ${msg}`);
    assert.equal(result.reason, 'content-policy');
  }
});

test('classifyTaskError: DNS errors are retryable', () => {
  for (const msg of ['getaddrinfo ENOTFOUND api.openai.com', 'EAI_AGAIN dns lookup failed']) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, true, `should be retryable: ${msg}`);
    assert.equal(result.reason, 'dns-failure');
    assert.ok(result.ttlMs > 0);
  }
});

test('classifyTaskError: 408 / 504 gateway timeouts route to network-timeout', () => {
  const err = new Error('Gateway Timeout'); err.statusCode = 504;
  const r = classifyTaskError(err);
  assert.equal(r.retryable, true);
  assert.equal(r.reason, 'network-timeout');
});

test('classifyTaskError: ttlMs jitter stays within ±25% of base', () => {
  // Sample many results — average should be near base, all within band.
  const samples = Array.from({ length: 50 }, () => classifyTaskError(new Error('rate limit hit')).ttlMs);
  for (const t of samples) {
    assert.ok(t >= 11_000 && t <= 19_000, `jittered ttl out of band: ${t}`);
  }
});

test('classifyTaskError: null/undefined returns non-retryable', () => {
  assert.equal(classifyTaskError(null).retryable, false);
  assert.equal(classifyTaskError(undefined).retryable, false);
});

test('classifyTaskError: model-unavailable errors are NOT retryable', () => {
  for (const msg of [
    'The model `gpt-4-foo` does not exist',
    'model_not_found: unknown model id',
    'This model has been retired and decommissioned',
    'no such model: claude-2',
  ]) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, false, `should NOT be retryable: ${msg}`);
    assert.equal(result.reason, 'model-unavailable', `reason should be model-unavailable: ${msg}`);
  }
});

test('classifyTaskError: payload-too-large errors are NOT retryable', () => {
  const err413 = new Error('payload too large'); err413.statusCode = 413;
  assert.equal(classifyTaskError(err413).reason, 'payload-too-large');
  const err = new Error('Request Entity Too Large');
  assert.equal(classifyTaskError(err).reason, 'payload-too-large');
});

test('classifyTaskError: 501 not-implemented is NOT retryable', () => {
  const err = new Error('Not Implemented'); err.statusCode = 501;
  const r = classifyTaskError(err);
  assert.equal(r.retryable, false);
  assert.equal(r.reason, 'not-implemented');
});

test('classifyTaskError: SSL/TLS errors are retryable', () => {
  for (const msg of [
    'unable to verify the first certificate',
    'CERT_HAS_EXPIRED',
    'self signed certificate in certificate chain',
    'TLS handshake failure',
  ]) {
    const result = classifyTaskError(new Error(msg));
    assert.equal(result.retryable, true, `should be retryable: ${msg}`);
    assert.equal(result.reason, 'ssl-error', `reason should be ssl-error: ${msg}`);
    assert.ok(result.ttlMs > 0);
  }
});

test('normalizeAgentRuntimeModel: OpenAI models pass through', () => {
  const result = normalizeAgentRuntimeModel('gpt-4o');
  assert.equal(result.displayModel, 'gpt-4o');
  assert.equal(result.runtimeModel, 'gpt-4o');
  assert.equal(result.runtimeProvider, 'selected-openai');
  assert.equal(result.remapped, false);
});

test('normalizeAgentRuntimeModel: DeepSeek models keep their provider (no fallback to gpt-4o-mini)', () => {
  const result = normalizeAgentRuntimeModel('deepseek-v4-flash');
  assert.equal(result.displayModel, 'deepseek-v4-flash');
  assert.equal(result.runtimeModel, 'deepseek-v4-flash');
  assert.equal(result.runtimeProvider, 'selected-deepseek');
  assert.equal(result.remapped, false);
});

test('normalizeAgentRuntimeModel: OpenRouter slugs (anthropic, kimi, etc.) keep their provider', () => {
  const claude = normalizeAgentRuntimeModel('anthropic/claude-3.5-sonnet');
  assert.equal(claude.runtimeProvider, 'selected-openrouter');
  assert.equal(claude.runtimeModel, 'anthropic/claude-3.5-sonnet');
  assert.equal(claude.remapped, false);

  const kimi = normalizeAgentRuntimeModel('moonshotai/kimi-k2.6');
  assert.equal(kimi.runtimeProvider, 'selected-openrouter');
  assert.equal(kimi.remapped, false);
});

test('normalizeAgentRuntimeModel: openai/* and google/* slugs route via OpenRouter (NOT force-remapped to gpt-4o-mini)', () => {
  // Regression: `openai/gpt-5.5` is an OpenRouter aggregator slug, not a native
  // OpenAI id. Previously it fell through to null → gpt-4o-mini (remapped:true),
  // silently downgrading the user's selected model.
  const gpt55 = normalizeAgentRuntimeModel('openai/gpt-5.5');
  assert.equal(gpt55.runtimeProvider, 'selected-openrouter');
  assert.equal(gpt55.runtimeModel, 'openai/gpt-5.5');
  assert.equal(gpt55.remapped, false);

  const gemini = normalizeAgentRuntimeModel('google/gemini-3.5-pro');
  assert.equal(gemini.runtimeProvider, 'selected-openrouter');
  assert.equal(gemini.runtimeModel, 'google/gemini-3.5-pro');
  assert.equal(gemini.remapped, false);
});

test('normalizeAgentRuntimeModel: bare gpt-* stays native OpenAI; deepseek/* slug goes OpenRouter', () => {
  const nativeOpenAI = normalizeAgentRuntimeModel('gpt-4o');
  assert.equal(nativeOpenAI.runtimeProvider, 'selected-openai');
  assert.equal(nativeOpenAI.remapped, false);

  // Slug form is an aggregator id, not the direct DeepSeek API.
  const dsSlug = normalizeAgentRuntimeModel('deepseek/deepseek-chat');
  assert.equal(dsSlug.runtimeProvider, 'selected-openrouter');
  assert.equal(dsSlug.remapped, false);

  // Bare deepseek id still uses the direct DeepSeek API.
  const dsDirect = normalizeAgentRuntimeModel('deepseek-v4-flash');
  assert.equal(dsDirect.runtimeProvider, 'selected-deepseek');
  assert.equal(dsDirect.remapped, false);
});

test('normalizeAgentRuntimeModel: any unknown slash slug routes via OpenRouter (contract lock)', () => {
  const result = normalizeAgentRuntimeModel('foo/bar-model');
  assert.equal(result.runtimeProvider, 'selected-openrouter');
  assert.equal(result.runtimeModel, 'foo/bar-model');
  assert.equal(result.remapped, false);
});

test('normalizeAgentRuntimeModel: Gemini models keep their provider', () => {
  const result = normalizeAgentRuntimeModel('gemini-2.5-pro');
  assert.equal(result.runtimeProvider, 'selected-gemini');
  assert.equal(result.runtimeModel, 'gemini-2.5-pro');
  assert.equal(result.remapped, false);
});

test('normalizeAgentRuntimeModel: unknown bare names fall back to OpenAI default', () => {
  const result = normalizeAgentRuntimeModel('totally-unknown-model-x9');
  assert.equal(result.displayModel, 'totally-unknown-model-x9');
  assert.ok(result.runtimeModel.includes('gpt-4o-mini'));
  assert.equal(result.runtimeProvider, 'openai-fallback');
  assert.equal(result.remapped, true);
});

test('normalizeAgentRuntimeModel: a bare claude-* id runs on Anthropic, never remapped', () => {
  const result = normalizeAgentRuntimeModel('claude-sonnet-4');
  assert.equal(result.runtimeModel, 'claude-sonnet-4');
  assert.equal(result.runtimeProvider, 'selected-anthropic');
  assert.equal(result.remapped, false);
});

test('normalizeAgentRuntimeModel: respects AGENT_TASK_RUNTIME_MODEL env override for unknown names', () => {
  process.env.AGENT_TASK_RUNTIME_MODEL = 'gpt-4.1-nano';
  const result = normalizeAgentRuntimeModel('totally-unknown-model-x9');
  assert.equal(result.runtimeModel, 'gpt-4.1-nano');
  delete process.env.AGENT_TASK_RUNTIME_MODEL;
});

test('buildAttachmentGroundedFallbackAnswer: returns professional document answer from extracted context', () => {
  const context = [
    'Contexto inicial de archivos adjuntos ya extraido por siraGPT.',
    '### Archivo adjunto 1: informe.pdf',
    'El informe describe un programa de vacunacion comunitaria con cobertura creciente durante tres trimestres consecutivos.',
    'Los resultados muestran reduccion de hospitalizaciones y mejor adherencia cuando se combinan brigadas moviles con recordatorios por SMS.',
    'La principal limitacion reportada es la falta de personal en zonas rurales y la necesidad de reforzar la cadena de frio.',
    'El documento recomienda monitoreo semanal, capacitacion del equipo local y priorizacion de adultos mayores.',
  ].join('\n');

  const answer = buildAttachmentGroundedFallbackAnswer({
    goal: 'Resume el documento y dame recomendaciones',
    uploadedFileContext: context,
    reason: 'el proveedor externo falló',
  });

  assert.match(answer, /Análisis del documento adjunto/);
  assert.match(answer, /Resumen ejecutivo/);
  assert.match(answer, /vacunacion comunitaria/);
  assert.match(answer, /Siguiente paso recomendado/);
  assert.doesNotMatch(answer, /Nota operativa|runtime principal|respuesta segura/i);
});

// Prod 2026-09-27: «model failover: grok-4.7 → Cerebras → OpenAI:gpt-4o-mini»
// with a dead OpenAI key burned a round-trip on every failover. A key the
// provider already rejected is not a fallback.
test('resolveAgentModelFailoverRuntimes skips providers whose key was rejected', () => {
  const { resolveAgentModelFailoverRuntimes } = require('../src/services/agents/agent-task-runner');
  const keyHealth = require('../src/utils/provider-key-health');
  const env = { CEREBRAS_API_KEY: 'c-key', OPENAI_API_KEY: 'dead-key', GEMINI_API_KEY: 'g-key', DEEPSEEK_API_KEY: 'd-key' };
  keyHealth.clear();
  try {
    // Same ladder as the chat failover since 2026-09-28: DeepSeek first,
    // OpenAI (prepaid, dry that night) after the free-standing rungs.
    const before = resolveAgentModelFailoverRuntimes({ detected: { provider: 'xAI' } }, env).map((r) => r.provider);
    assert.deepEqual(before, ['DeepSeek', 'Cerebras', 'Gemini', 'OpenAI']);
    keyHealth.markRejected('OpenAI', 'dead-key', Object.assign(new Error('401 Incorrect API key provided'), { status: 401 }));
    const after = resolveAgentModelFailoverRuntimes({ detected: { provider: 'xAI' } }, env);
    assert.deepEqual(after.map((r) => r.provider), ['DeepSeek', 'Cerebras', 'Gemini']);
    assert.ok(after.every((r) => r.apiKeyEnv), 'runtimes carry the env name so a later rejection can be memoised');
    // A rotated key re-arms the provider.
    const rotated = resolveAgentModelFailoverRuntimes({ detected: { provider: 'xAI' } }, { ...env, OPENAI_API_KEY: 'fresh-key' });
    assert.ok(rotated.some((r) => r.provider === 'OpenAI'));
  } finally {
    keyHealth.clear();
  }
});

test('reviews are read-only unless the user also asks for changes', () => {
  const fileIds = ['source.docx'];
  const runner = require('../src/services/agent-runner');
  for (const request of [
    'Revisa esta predicción y dime resumen, riesgos y recomendación profesional.',
    'Revisa el informe profesional y dime si hay errores de redacción',
    'Por favor, revisa el Word e indica los riesgos sin modificar el original',
    'Analiza el documento y señala las correcciones sin editar nada',
    'Explica cómo reemplazar un título de este Word',
    'Describe cómo insertar un gráfico en este Excel',
    'Dime si se puede editar el documento',
    'No edites nada de mi documento',
    'Resume este documento sin modificar el original',
    'Revisa el documento completo',
  ]) {
    assert.equal(shouldRunSourcePreservingEdit({ request, fileIds }), false, request);
    assert.equal(runner.shouldRunAgentRunner({ text: request, fileIds, priorArtifactFormat: 'docx' }), false, request);
    assert.equal(runner.isRunnerOnlyDocumentTurn(request, { priorArtifactFormat: 'docx' }), false, request);
  }
  for (const request of [
    'Revisa el Word y corrige los errores de redacción',
    'Revisa el archivo y agrega una tabla de riesgos',
    'Describe el documento y cambia el título',
    'Revisa el archivo e inserta la tabla',
    'Edita el informe y hazlo profesional',
    'Revisa la ortografía de este Word',
    'Reemplaza «recomendaciones» por «hallazgos» en el documento',
  ]) {
    assert.equal(shouldRunSourcePreservingEdit({ request, fileIds }), true, request);
  }
  assert.equal(shouldRunSourcePreservingEdit({
    request: 'Revisa el informe y dime los riesgos sin modificarlo', preferRecentArtifact: true, fileIds,
  }), false);
});
