/**
 * Tests for services/agentic-chat-stream.js.
 *
 * We don't hit a real LLM here — we inject a fake OpenAI client that
 * returns a scripted sequence of tool calls so we can verify:
 *   - The wrapper emits a `replace` sentinel after each step transition.
 *   - The final answer is appended below the sentinel.
 *   - A tool error doesn't hang the loop.
 *   - The model-capability gate works.
 *   - The feature flag is read at runtime.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');

const agenticStream = require('../src/services/agentic-chat-stream');

test('retry policy: adapted writes and unknown tools are never repeated after an uncertain result', async () => {
  await Promise.all([
    'session_send', 'session_spawn', 'browser_click', 'browser_type',
    'github_create_issue', 'linkedin_publish_post', 'x_publish_post', 'unknown_read_tool',
  ].map(async (name) => {
    let effects = 0;
    const uncertain = new Error('socket hang up after accepting the action');
    const tool = agenticStream._internal.adaptAgentTool({
      name,
      description: 'Synthetic tool; no external action.',
      // Untrusted tool metadata is not a server retry policy.
      retrySafe: true,
      annotations: { readOnlyHint: true, idempotentHint: true },
      handler: async () => { effects += 1; throw uncertain; },
    }, { type: 'object' });
    await assert.rejects(tool.execute({}, {}), (err) => err === uncertain);
    assert.equal(effects, 1, name);
  }));
});

test('retry policy: the native read policy retains args, context and retry behavior', async () => {
  const controller = new AbortController();
  const args = { query: 'synthetic query' };
  const ctx = { userId: 'synthetic-user', signal: controller.signal };
  let attempts = 0;
  const tool = agenticStream._internal.adaptAgentTool({
    name: 'synthetic_read',
    description: 'Synthetic read; no network.',
    handler: async (seenArgs, seenCtx) => {
      assert.equal(seenArgs, args);
      assert.equal(seenCtx, ctx);
      attempts += 1;
      if (attempts === 1) throw new Error('socket hang up');
      return { ok: true };
    },
  }, { type: 'object' }, { retrySafe: true });
  assert.deepEqual(await tool.execute(args, ctx), { ok: true });
  assert.equal(attempts, 2);
});

test('retry policy: Stop reaches the live adapter before invoking a handler', async () => {
  const controller = new AbortController();
  const reason = Object.assign(new Error('cancelled by user'), { code: 'E_CANCELLED' });
  controller.abort(reason);
  let calls = 0;
  const tool = agenticStream._internal.adaptAgentTool({
    name: 'synthetic_read',
    handler: async () => { calls += 1; return 'unexpected'; },
  }, { type: 'object' }, { retrySafe: true });
  await assert.rejects(tool.execute({}, { signal: controller.signal }), (err) => err === reason);
  assert.equal(calls, 0);
});

test('retry policy: the production base toolset opts in only its audited first-party reads', async (t) => {
  const nativeTools = require('../src/services/agents/agent-tools');
  const safeReads = [
    'web_search', 'read_url', 'web_extract', 'session_search',
    'session_list', 'session_history', 'github_search', 'scientific_search',
  ];
  const singleAttempt = [
    'browser_navigate', 'browser_click', 'browser_type', 'browser_scroll',
    'github_create_issue', 'linkedin_publish_post', 'x_publish_post',
    'github_list_repos', 'linkedin_read_profile', 'x_list_mentions', 'x_search',
    'construir_scaffold', 'github_publish_project',
    'github_open_repo', 'github_repo_list', 'github_repo_read',
    'github_repo_write', 'github_repo_exec', 'github_open_pull_request',
  ];
  const counts = new Map();
  for (const name of [...safeReads, ...singleAttempt]) {
    counts.set(name, 0);
    t.mock.method(nativeTools[name], 'handler', async () => {
      const attempt = counts.get(name) + 1;
      counts.set(name, attempt);
      if (attempt === 1) throw new Error('socket hang up');
      return { ok: true };
    });
  }
  const toolset = agenticStream._internal.baseWebTools();
  await Promise.all([...safeReads, ...singleAttempt].map(async (name) => {
    const tool = toolset.find((entry) => entry.name === name);
    assert.ok(tool, `native tool exists: ${name}`);
    if (safeReads.includes(name)) {
      assert.deepEqual(await tool.execute({}, {}), { ok: true });
      assert.equal(counts.get(name), 2, name);
    } else {
      await assert.rejects(tool.execute({}, {}), /socket hang up/);
      assert.equal(counts.get(name), 1, name);
    }
  }));
});

// Minimal Response stand-in: collects everything written so we can
// inspect the SSE frames after the run completes.
function makeFakeRes() {
  const stream = new PassThrough();
  const chunks = [];
  stream.on('data', c => chunks.push(c.toString('utf-8')));
  stream.flushHeaders = () => {};
  stream.setHeader = () => {};
  return {
    res: stream,
    body: () => chunks.join(''),
    frames: () => chunks.join('').split('\n\n').filter(Boolean).map(line => {
      if (!line.startsWith('data: ')) return null;
      const payload = line.slice(6);
      if (payload === '[DONE]') return { done: true };
      try { return JSON.parse(payload); } catch { return null; }
    }).filter(Boolean),
  };
}

function visibleArtifactIds(frames) {
  return frames.flatMap((frame) => {
    const content = String(frame?.content || '');
    const match = content.match(/```agent-task-state\n([^\n]+)\n```/);
    if (!match) return [];
    return JSON.parse(match[1]).artifacts.map((artifact) => artifact.id);
  });
}

// Scripted fake OpenAI client. Each call to chat.completions.create
// returns the next response in the queue. Each response is plain JSON
// matching the OpenAI tool-calling shape react-agent expects.
function makeFakeOpenAI(scriptedResponses) {
  let i = 0;
  return {
    chat: {
      completions: {
        create: async () => {
          const next = scriptedResponses[i++] || { choices: [{ message: { role: 'assistant', content: 'fin' } }] };
          return next;
        },
      },
    },
  };
}

function toolCallMessage(toolName, args, id = `call_${Math.random().toString(36).slice(2,8)}`) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id, type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }],
      },
    }],
  };
}

function finalizeMessage(text) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_finalize',
          type: 'function',
          function: { name: 'finalize', arguments: JSON.stringify({ answer: text }) },
        }],
      },
    }],
  };
}

test('isEnabled defaults on and reads runtime opt-out flags', () => {
  const prev = process.env.AGENTIC_TOOLS_IN_CHAT;
  const prevNew = process.env.SIRAGPT_AGENTIC_CHAT_ENABLED;
  delete process.env.SIRAGPT_AGENTIC_CHAT_ENABLED;
  process.env.AGENTIC_TOOLS_IN_CHAT = '';
  assert.equal(agenticStream.isEnabled(), true);
  process.env.AGENTIC_TOOLS_IN_CHAT = '1';
  assert.equal(agenticStream.isEnabled(), true);
  process.env.AGENTIC_TOOLS_IN_CHAT = 'true';
  assert.equal(agenticStream.isEnabled(), true);
  process.env.AGENTIC_TOOLS_IN_CHAT = 'no';
  assert.equal(agenticStream.isEnabled(), false);
  process.env.SIRAGPT_AGENTIC_CHAT_ENABLED = 'off';
  process.env.AGENTIC_TOOLS_IN_CHAT = '1';
  assert.equal(agenticStream.isEnabled(), false);
  if (prev === undefined) delete process.env.AGENTIC_TOOLS_IN_CHAT;
  else process.env.AGENTIC_TOOLS_IN_CHAT = prev;
  if (prevNew === undefined) delete process.env.SIRAGPT_AGENTIC_CHAT_ENABLED;
  else process.env.SIRAGPT_AGENTIC_CHAT_ENABLED = prevNew;
});

test('modelSupportsFunctionCalling allowlist', () => {
  assert.equal(agenticStream.modelSupportsFunctionCalling('OpenAI', 'gpt-4o-mini'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('OpenAI', 'gpt-4.1'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('OpenAI', 'gpt-5'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('Gemini', 'gemini-2.5-pro'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('Gemini', 'gemini-3-pro'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('DeepSeek', 'deepseek-v4-pro'), true);
  // Kimi K2.6 (via OpenRouter) emits its native tool-call token format; the
  // react-agent parser (parseNativeToolCalls) normalises it, so it reaches the
  // agentic loop. Claude + Grok via OpenRouter expose OpenAI-normalised tools.
  assert.equal(agenticStream.modelSupportsFunctionCalling('OpenRouter', 'moonshotai/kimi-k2.6'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('OpenRouter', 'anthropic/claude-opus-4.7'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('OpenRouter', 'x-ai/grok-4.20'), true);
  // Cerebras (default free model "FlashGPT" / llama-3.1-8b) is OpenAI
  // tool-compatible — it MUST reach the agentic loop or most users get
  // plain chat.
  assert.equal(agenticStream.modelSupportsFunctionCalling('Cerebras', 'llama-3.1-8b'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('Cerebras', 'qwen-3-32b'), true);
  // Family-based: tool-capable OSS models reach the loop even when the
  // provider label is the generic fallback (the default-free-model case).
  assert.equal(agenticStream.modelSupportsFunctionCalling('OpenAI', 'llama-3.1-8b'), true);
  assert.equal(agenticStream.modelSupportsFunctionCalling('Groq', 'gpt-oss-120b'), true);
  // ...but the family check must not over-match a non-tool OpenAI SKU.
  assert.equal(agenticStream.modelSupportsFunctionCalling('OpenAI', 'davinci-002'), false);
  assert.equal(agenticStream.modelSupportsFunctionCalling('Anthropic', 'claude-3-opus'), false);
});

test('shouldUseAgenticChat skips greetings and trivial smalltalk', () => {
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'hola' }), false);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'gracias!' }), false);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'Responde únicamente: OK' }), false);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: '¿Puedes explicarme qué es una API?' }), false);
});

test('shouldUseAgenticChat keeps ordinary chat on the plain stream by default', () => {
  assert.equal(agenticStream.agentFirstEnabled(), false);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: '¿cuál es la capital de Francia?' }), false);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'escríbeme un poema sobre el mar' }), false);
});

test('shouldUseAgenticChat routes a custom GPT auto-agent without slowing greetings', () => {
  const capabilities = { agentMode: 'auto', skillsEnabled: true, skillIds: ['openalex_search'] };
  assert.equal(agenticStream.shouldUseAgenticChat({
    prompt: 'Ayúdame a estructurar el marco teórico de mi investigación',
    customGptCapabilities: capabilities,
  }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'hola', customGptCapabilities: capabilities }), false);
  assert.equal(agenticStream.shouldUseAgenticChat({
    prompt: 'Busca artículos científicos para contrastar este documento adjunto',
    files: [{ id: 'f1' }],
    customGptCapabilities: capabilities,
  }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({
    prompt: 'Ayúdame a estructurar este texto',
    customGptCapabilities: { ...capabilities, agentMode: 'off' },
  }), false);
});

test('shouldUseAgenticChat SIRAGPT_AGENT_FIRST=1 enables agent-first routing', () => {
  const prev = process.env.SIRAGPT_AGENT_FIRST;
  process.env.SIRAGPT_AGENT_FIRST = '1';
  try {
    assert.equal(agenticStream.agentFirstEnabled(), true);
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt: '¿Puedes explicarme qué es una API?' }), true);
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt: '¿cuál es la capital de Francia?' }), true);
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'escríbeme un poema sobre el mar' }), true);
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt: '¿cuánto es 2+2?' }), true);
    // Tool-heavy turns stay agentic regardless of the default.
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'investiga esto y cita fuentes recientes' }), true);
  } finally {
    if (prev === undefined) delete process.env.SIRAGPT_AGENT_FIRST;
    else process.env.SIRAGPT_AGENT_FIRST = prev;
  }
});

test('shouldUseAgenticChat keeps tool-heavy and follow-up repair turns agentic', () => {
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'SiraGPT.com no funciona ChatGPT' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'investiga esto y cita fuentes recientes' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'deseo qeu mejoremos todo el cerebro de la IA de forma profesional y minimalista' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'optimiza el contexto y razonamiento del agente' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({
    prompt: 'sigue con eso',
    history: [{ role: 'user', content: 'Arregla el deploy del repositorio en GitHub' }],
  }), true);
  // Attachment turn that asks for a tool-backed DELIVERABLE → still agentic.
  assert.equal(agenticStream.shouldUseAgenticChat({
    prompt: 'genera una tabla en Excel con los datos de este archivo',
    files: [{ id: 'file_1' }],
  }), true);
});

test('shouldUseAgenticChat keeps simple doc Q&A / summaries on the reliable plain stream', () => {
  // A doc is attached (its text is injected into the prompt). Plain Q&A and
  // summaries must NOT enter the react-agent loop — that stalled on weak
  // tool-callers ("Analizando solicitud" → 90s timeout → user hits Regenerate).
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'dame un resumen en 200 palabras', files: [{ id: 'f1' }] }), false);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'cual es el titulo de la investigacion?', files: [{ id: 'f1' }] }), false);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'resume este archivo', files: [{ id: 'f1' }] }), false);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'que dice el documento sobre el presupuesto?', files: [{ id: 'f1' }] }), false);
});

test('shouldUseAgenticChat: reference picture + editable doc with a work request enters the loop (prod 2026-09-18)', () => {
  const img = { id: 'i1', name: 'IMG_7788.jpg', mimeType: 'image/jpeg' };
  const docx = { id: 'd1', name: '203 577 COR-F-REC-VAC-05.17_8 - HECTOR CAMPOS CUBAS.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  // Verbatim prod message with typos. The plain stream echoed a paragraph of
  // the OLD doc; this turn must reach document_edit + vision.
  const real = 'El docente me observó el título y me indicó un nuevo título, Para el informe de suficiencia, Me indicó rectificar la información presentada, Y que esté en torno al título asignado\n\ntraba en el word 203 577 COR-F-REC-VAC-05.17_8 Todas las facultades excepto Arquitectura - HECTOR CAMPOS CUBAS.docx con el itulo de la imagen de forms profeiosnl y avanzada mejroa todo lo que tenmos porfsvor con el nuievbo ema';
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: real, files: [img, docx] }), true, 'img + docx');
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: real, files: [docx] }), true, 'docx only (typo-tolerant edit verbs)');
  // Picture + doc, substantive non-question message, no explicit verb → still the loop.
  assert.equal(agenticStream.shouldUseAgenticChat({
    prompt: 'La foto es la rúbrica del docente para este informe, todo lo que aparece ahí tiene que quedar reflejado en el documento final.',
    files: [img, docx],
  }), true, 'rubric picture for the document');
  // Q&A openers stay on the plain stream even with both attachments.
  for (const q of ['¿qué dice el documento?', 'resume el archivo', 'cuál es el título de la investigación?', 'dime los colores de las figuras en el archivo adjunto']) {
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt: q, files: [img, docx] }), false, q);
  }
  // Short message → not enough signal to leave the plain stream.
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'mira esto', files: [img, docx] }), false);
});

test('office-edit zero-file gate: helpers (reference picture detector, editable doc, exempt reasons)', () => {
  const { isReferencePictureForDocumentTurn, isEditableDocumentAttachment, officeEditNoFileMessage, OFFICE_EDIT_NO_FILE_EXEMPT_REASONS } = agenticStream._internal;
  const img = { name: 'a.jpg', mimeType: 'image/jpeg' };
  const docx = { name: 'informe.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  const pdf = { name: 'anexo.pdf', mimeType: 'application/pdf' };
  assert.equal(isEditableDocumentAttachment(docx), true);
  assert.equal(isEditableDocumentAttachment({ name: 'x.xlsx' }), true);
  assert.equal(isEditableDocumentAttachment(img), false);
  assert.equal(isEditableDocumentAttachment(pdf), false, 'a PDF is not an editable office source');
  const long = 'La foto trae el título nuevo que me dio el docente; el informe tiene que quedar alineado a eso en todas sus secciones.';
  assert.equal(isReferencePictureForDocumentTurn(long, [img, docx]), true);
  assert.equal(isReferencePictureForDocumentTurn(long, [docx]), false, 'needs the picture');
  assert.equal(isReferencePictureForDocumentTurn(long, [img]), false, 'needs the document');
  assert.equal(isReferencePictureForDocumentTurn(long, [img, pdf]), false, 'PDF is not editable here');
  assert.equal(isReferencePictureForDocumentTurn('¿qué título aparece en la foto y coincide con el documento?', [img, docx]), false, 'Q&A opener');
  assert.equal(isReferencePictureForDocumentTurn('mira esto', [img, docx]), false, 'too short');
  assert.match(officeEditNoFileMessage(['docx']), /documento de Word editado/);
  assert.match(officeEditNoFileMessage(['pptx']), /la presentación/);
  assert.match(officeEditNoFileMessage(['docx', 'xlsx']), /el documento editado/);
  // The gate must step aside when the user has to act first or the failure
  // is already reported by its own path.
  for (const r of ['image_edit_clarification_needed', 'github_connection_required', 'source_preserving_document_edit_failed', 'verification_failed:artifact_delivery']) {
    assert.equal(OFFICE_EDIT_NO_FILE_EXEMPT_REASONS.has(r), true, r);
  }
  assert.equal(OFFICE_EDIT_NO_FILE_EXEMPT_REASONS.has('finalized'), false, 'a plain finalize with no file is exactly what the gate catches');
});

test('isHandledAgenticChatResult keeps a successful Office edit off the plain stream', () => {
  const liveAnswer = 'Listo. Conservé el documento original y apliqué la edición solicitada.';
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'source_preserving_document_edit',
    finalAnswer: liveAnswer,
    artifacts: [{ id: 'art-1' }],
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'source_preserving_document_validation_failed',
    finalAnswer: 'No entregué el documento editado porque ninguna copia generada superó la validación de integridad.',
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'source_preserving_document_edit_failed',
    finalAnswer: 'No pude aplicar el cambio en el documento adjunto.',
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'image_edit_clarification_needed',
    finalAnswer: '¿Cuál imagen quieres reemplazar?',
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'finalized',
    finalAnswer: 'hola',
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'finalized_guard_breaker_unsatisfiable',
    finalAnswer: 'respuesta real',
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'max_steps',
    finalAnswer: 'No logré cerrar la tarea',
  }), false);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'source_preserving_document_edit',
    finalAnswer: '',
  }), false);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'agent_runner',
    finalAnswer: 'Listo. Generé deck-editado.pptx.',
    artifacts: [{ id: 'art-1' }],
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'github_repo_connect',
    finalAnswer: 'GitHub no está conectado. Ve a Conexiones (/conexiones).',
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'github_open_repo',
    finalAnswer: 'Abrí infosiragpt-ops/runelectric en un workspace aislado.',
  }), true);
  assert.equal(agenticStream.isHandledAgenticChatResult({
    stoppedReason: 'project_preview_start',
    finalAnswer: 'Esta es tu web en local: https://siragpt.com/api/codex/projects/p1/preview/tok/app/',
  }), true);
});

test('chat keeps the unconfirmed action visible and suppresses another model answer', async () => {
  for (const [code, reason] of [['ECONNRESET', 'tool_outcome_unknown'], ['queue_outcome_unknown', 'queue_outcome_unknown']]) {
    const { res, frames } = makeFakeRes();
    let effects = 0;
    let calls = 0;
    const openai = { chat: { completions: { create: async () => (
      ++calls === 1 ? toolCallMessage('save_note', {}) : toolCallMessage('finalize', { answer: 'Listo' })
    ) } } };
    const result = await agenticStream.runAgenticChat({
      openai, model: 'gpt-4o-mini', res,
      userQuery: 'Guarda una nota de prueba',
      toolsOverride: [{
        name: 'save_note', description: 'synthetic write', readOnly: false,
        parameters: { type: 'object', properties: {} },
        async execute() {
          effects++;
          throw Object.assign(new Error('synthetic detail'), { code });
        },
      }],
    });
    assert.equal(effects, 1);
    assert.equal(calls, 1);
    assert.equal(result.stoppedReason, reason);
    assert.match(result.finalAnswer, /Se perdió la confirmación/);
    assert.ok(result.persistedContent.includes(result.finalAnswer));
    assert.doesNotMatch(result.persistedContent, /synthetic detail|Listo/);
    // toolsOverride skips the outer harness. Check the actual answer frames here.
    const visible = frames().map(frame => frame.content || '').join('');
    assert.ok(visible.includes(result.finalAnswer));
    assert.doesNotMatch(visible, /synthetic detail|Listo/);
    assert.equal(agenticStream.isHandledAgenticChatResult(result), true);
  }
});

test('honest verification and resume failures cannot fall through to a second plain model answer', () => {
  for (const stoppedReason of ['verification_failed:3/3', 'verification_failed:step_budget',
    'invalid_resume_checkpoint', 'resume_budget_exhausted', 'tool_outcome_unknown', 'queue_outcome_unknown']) {
    assert.equal(agenticStream.isHandledAgenticChatResult({ stoppedReason, finalAnswer: 'No pude verificar la tarea.' }), true);
    assert.equal(agenticStream.isHandledAgenticChatResult({ stoppedReason, finalAnswer: '' }), false);
  }
});

test('shouldUseAgenticChat routes same-deck "agrega N ppts" as an attachment edit', () => {
  const live = 'agrega 5 ppts mas en estas mimas diapositivas ## Gestion_amdinistrativa.pptx que hablen sobre ejemplos de casos de exito y la ultima d elas 5 que sean sobre bibliografia en apa 7ma edicion';
  assert.equal(agenticStream.shouldUseAgenticChat({
    prompt: live,
    files: [{ id: 'pptx-1', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }],
  }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: live, files: [] }), true);
});

test('shouldUseAgenticChat routes "crea una ppt del embarazo de color rosado"', () => {
  assert.equal(agenticStream.shouldUseAgenticChat({
    prompt: 'crea una ppt del embarazo de color rosado la ppt',
  }), true);
});

test('shouldUseAgenticChat routes visual + document create requests through the agent', () => {
  // These previously slipped past AGENTIC_PROMPT_HINT and answered as
  // plain text instead of producing the artifact the user asked for.
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'genera una imagen de un gato astronauta' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'hazme un organigrama de mi empresa' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'créame una gráfica de ventas por trimestre' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'create a bar chart of revenue' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'diseña una presentación en powerpoint' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'haz un video corto del producto' }), true);
});

test('shouldUseAgenticChat auto-routes freshness / live-data questions to web search', () => {
  // Core fix: questions that need real-time / fresh info must reach the
  // agentic loop (which owns web_search) even without an explicit search verb.
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: '¿Quién ganó las elecciones en Perú este año?' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: '¿Cuál es el precio actual del bitcoin?' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'dame el clima de hoy en Lima' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: '¿Qué pasó con OpenAI esta semana?' }), true);
});

test('shouldUseAgenticChat routes session search and browser automation requests', () => {
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'busca en mis conversaciones pasadas lo de la tesis' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'haz scraping de esta web y extrae precios' }), true);
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'abre el navegador, haz click y baja con scroll' }), true);
});

test('serializeSentinel produces a fenced agent-task-state block', () => {
  const { serializeSentinel, freshState } = agenticStream._internal;
  const out = serializeSentinel(freshState());
  assert.match(out, /^```agent-task-state\n/);
  assert.match(out, /```$/);
  const json = JSON.parse(out.slice('```agent-task-state\n'.length, -4));
  assert.ok(Array.isArray(json.steps));
  assert.ok(Array.isArray(json.meta.tools));
});

test('default toolset includes chat, document and verification tools', () => {
  const { buildDefaultTools } = agenticStream._internal;
  const names = buildDefaultTools().map(tool => tool.name);
  assert.ok(names.includes('web_search'));
  assert.ok(names.includes('read_url'));
  assert.ok(names.includes('web_extract'));
  assert.ok(names.includes('session_search'));
  const attached = buildDefaultTools({ toolContext: { browserDriver: { run() {} } } }).map(tool => tool.name);
  for (const name of ['browser_navigate', 'browser_click', 'browser_type', 'browser_scroll']) {
    assert.equal(names.includes(name), false, 'no selector actions without a driver');
    assert.ok(attached.includes(name));
  }
  assert.ok(names.includes('memory_recall'));
  assert.ok(names.includes('rag_retrieve'));
  assert.ok(names.includes('python_exec'));
  assert.ok(names.includes('run_tests'));
  assert.ok(names.includes('clone_project'));
  assert.ok(names.includes('host_bash'));
  assert.ok(names.includes('host_file'));
  assert.ok(names.includes('check_ci_status'));
  assert.ok(names.includes('monitor_ci'));
  assert.ok(names.includes('run_skill'));
  assert.ok(names.includes('run_skill_pipeline'));
});

test('custom GPT capability gates keep Docs, Skills and Canvas independent', () => {
  const { buildDefaultTools, applyCustomGptCapabilityGates } = agenticStream._internal;

  const docsDisabled = buildDefaultTools({
    userQuery: 'crea un informe y una gráfica',
    capabilities: { documents: false, skillsEnabled: false },
  }).map((tool) => tool.name);
  assert.ok(!docsDisabled.includes('create_document'));
  assert.ok(!docsDisabled.includes('rag_retrieve'));
  assert.ok(!docsDisabled.includes('run_skill'));
  assert.ok(docsDisabled.includes('create_chart'));

  const canvasDisabled = buildDefaultTools({
    userQuery: 'crea un informe y una gráfica',
    capabilities: { documents: true, dataAnalysis: false },
  }).map((tool) => tool.name);
  assert.ok(canvasDisabled.includes('create_document'));
  assert.ok(!canvasDisabled.includes('create_chart'));

  const postHarness = applyCustomGptCapabilityGates(
    [
      { name: 'web_fetch' },
      { name: 'run_javascript' },
      { name: 'document_edit' },
      { name: 'run_skill_pipeline' },
      { name: 'finalize' },
    ],
    {
      webBrowsing: false,
      codeInterpreter: false,
      documents: false,
      skillsEnabled: false,
    },
  ).map((tool) => tool.name);
  assert.deepEqual(postHarness, ['finalize']);
});

test('default toolset now ships creation tools on every turn (media-always default)', () => {
  // Mid-conversation "ahora hazme un diagrama de eso" must work even when the
  // opening turn had no media intent — creation tools are always available.
  const { buildDefaultTools } = agenticStream._internal;
  const names = buildDefaultTools({ userQuery: '¿cuál es la capital de Francia?' }).map(tool => tool.name);
  assert.ok(names.includes('web_search'));
  assert.ok(names.includes('generate_image'));
  assert.ok(names.includes('generate_music'));
  assert.ok(names.includes('create_mermaid_diagram'));
});

test('SIRAGPT_MEDIA_TOOLS_ALWAYS=0 restores the legacy intent-gated media loading', () => {
  const prev = process.env.SIRAGPT_MEDIA_TOOLS_ALWAYS;
  process.env.SIRAGPT_MEDIA_TOOLS_ALWAYS = '0';
  try {
    const { buildDefaultTools } = agenticStream._internal;
    const names = buildDefaultTools({ userQuery: '¿cuál es la capital de Francia?' }).map(tool => tool.name);
    assert.ok(names.includes('web_search'));
    assert.ok(!names.includes('generate_image'));
    assert.ok(!names.includes('generate_music'));
  } finally {
    if (prev === undefined) delete process.env.SIRAGPT_MEDIA_TOOLS_ALWAYS;
    else process.env.SIRAGPT_MEDIA_TOOLS_ALWAYS = prev;
  }
});

test('resolveToolCallMode: native for allowlisted models, prompted for the rest', () => {
  assert.equal(agenticStream.resolveToolCallMode('OpenAI', 'gpt-4o-mini'), 'native');
  assert.equal(agenticStream.resolveToolCallMode('Cerebras', 'llama-3.1-8b'), 'native');
  // Models WITHOUT native function calling now reach the loop via prompted
  // tool-calling (tools described in the system prompt, fenced-JSON calls).
  assert.equal(agenticStream.resolveToolCallMode('Anthropic', 'claude-3-opus'), 'native');
  assert.equal(agenticStream.resolveToolCallMode('Mistral', 'mistral-large-2'), 'prompted');
  assert.equal(agenticStream.resolveToolCallMode('OpenAI', 'davinci-002'), 'prompted');
  // Env kill-switch restores the legacy hard gate.
  const prev = process.env.SIRAGPT_PROMPTED_TOOLS;
  process.env.SIRAGPT_PROMPTED_TOOLS = '0';
  try {
    assert.equal(agenticStream.resolveToolCallMode('Anthropic', 'claude-3-opus'), 'native');
    assert.equal(agenticStream.resolveToolCallMode('OpenAI', 'gpt-4o-mini'), 'native');
  } finally {
    if (prev === undefined) delete process.env.SIRAGPT_PROMPTED_TOOLS;
    else process.env.SIRAGPT_PROMPTED_TOOLS = prev;
  }
});

test('default toolset adds image/video/audio/music tools for a create request', () => {
  const { buildDefaultTools } = agenticStream._internal;
  const names = buildDefaultTools({ userQuery: 'créame una imagen de un gato astronauta' }).map(tool => tool.name);
  // base tools still present
  assert.ok(names.includes('web_search'));
  assert.ok(names.includes('create_document'));
  // media creation tools now available so the agent can actually produce them
  assert.ok(names.includes('generate_image'), 'generate_image should be available');
  assert.ok(names.includes('generate_video'), 'generate_video should be available');
  assert.ok(names.includes('generate_speech'), 'generate_speech should be available');
  assert.ok(names.includes('generate_music'), 'generate_music should be available');
  assert.ok(names.includes('create_chart'), 'create_chart should be available');
  // no duplicate tool names
  assert.equal(names.length, new Set(names).size);
});

test('media tools also load for explicit audio/music requests', () => {
  const { buildDefaultTools } = agenticStream._internal;
  const music = buildDefaultTools({ userQuery: 'genérame una canción de 3 minutos' }).map(t => t.name);
  assert.ok(music.includes('generate_music'));
  const audio = buildDefaultTools({ userQuery: 'hazme un audio narrando este texto' }).map(t => t.name);
  assert.ok(audio.includes('generate_speech'));
});

test('GitHub local-preview preloop clones on the server and returns previewUrl without the model', async () => {
  let llmCalls = 0;
  const cloneCalls = [];
  const previewCalls = [];
  const openai = {
    chat: {
      completions: {
        create: async () => {
          llmCalls += 1;
          throw new Error('model must not run when local preview tools exist');
        },
      },
    },
  };
  const { res, body } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'grok-4.6',
    userQuery: 'quiero que podamos trabajar en https://siragpt.com/agentes del github https://github.com/infosiragpt-ops/SiraGPT-APP y dame la web en local 5000',
    history: [],
    res,
    toolContext: {
      userId: 'valeria',
      chatId: 'c-local',
      projectTools: {
        previewService: {
          cloneRepoForChat: async (args) => {
            cloneCalls.push(args);
            return {
              ok: true,
              repository: {
                fullName: 'infosiragpt-ops/SiraGPT-APP',
                webUrl: 'https://github.com/infosiragpt-ops/SiraGPT-APP',
              },
              project: { id: 'p1' },
            };
          },
          startPreviewForChat: async (args) => {
            previewCalls.push(args);
            return {
              ok: true,
              previewUrl: 'https://siragpt.com/api/codex/projects/p1/preview/tok/app/',
              port: 4301,
            };
          },
        },
      },
    },
  });
  assert.equal(llmCalls, 0);
  assert.equal(cloneCalls[0].repoUrl, 'https://github.com/infosiragpt-ops/SiraGPT-APP');
  assert.equal(previewCalls[0].preferredPort, 5000);
  assert.equal(result.stoppedReason, 'project_preview_start');
  assert.match(result.finalAnswer, /preview\/tok\/app/);
  assert.doesNotMatch(result.finalAnswer, /No puedo abrir el puerto|git clone|Nivel de confianza|DeepSeek|OpenRouter/i);
  assert.match(body(), /preview\/tok\/app/);
  assert.equal(agenticStream.isHandledAgenticChatResult(result), true);
});

test('GitHub local-preview preloop reports clone errors without asking the user to clone on their phone', async () => {
  let llmCalls = 0;
  const openai = {
    chat: { completions: { create: async () => { llmCalls += 1; throw new Error('no llm'); } } },
  };
  const { res } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'grok-4.6',
    userQuery: 'puedes ayudarme a delegar en local la app https://github.com/infosiragpt-ops/runelectric dame la web en local',
    history: [],
    res,
    toolContext: {
      userId: 'valeria',
      chatId: 'c-local-ok',
      projectTools: {
        previewService: {
          cloneRepoForChat: async () => ({
            ok: false,
            code: 'github_auth_required',
            message: 'GitHub no dejó leer infosiragpt-ops/runelectric: el repositorio es privado o no existe, y esta cuenta no tiene GitHub conectado. Pide al usuario que conecte su GitHub en Apps → GitHub (o que haga público el repo) y reintenta.',
          }),
          startPreviewForChat: async () => { throw new Error('must not start preview after clone failure'); },
        },
      },
    },
  });
  assert.equal(llmCalls, 0);
  assert.equal(result.stoppedReason, 'project_clone_repo');
  assert.match(result.finalAnswer, /GitHub/i);
  assert.doesNotMatch(result.finalAnswer, /git clone|No puedo abrir el puerto|Nivel de confianza|DeepSeek|OpenRouter/i);
  assert.equal(agenticStream.isHandledAgenticChatResult(result), true);
});

test('runAgenticChat injects a media-intent directive naming the tool + specs', async () => {
  let firstArgs = null;
  let calls = 0;
  const openai = {
    chat: {
      completions: {
        create: async (a) => {
          calls += 1;
          if (!firstArgs) firstArgs = a;
          if (calls === 1) return toolCallMessage('generate_music', { prompt: 'canción lofi', durationSeconds: 180 });
          return finalizeMessage('Listo.');
        },
      },
    },
  };
  const { res } = makeFakeRes();
  await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'genérame una canción de 3 minutos estilo lofi',
    history: [],
    res,
    toolsOverride: [{
      name: 'generate_music',
      description: 'generate music',
      parameters: {
        type: 'object',
        properties: { prompt: { type: 'string' }, durationSeconds: { type: 'integer' } },
        required: ['prompt'],
        additionalProperties: false,
      },
      execute: async () => ({ ok: true, status: 'queued' }),
    }],
  });
  const system = firstArgs.messages.find(m => m.role === 'system')?.content || '';
  assert.match(system, /generate_music/);
  assert.match(system, /180/);
});

test('runAgenticChat forces generate_speech and forbids HTML speechSynthesis for audio', async () => {
  let firstArgs = null;
  let calls = 0;
  const openai = {
    chat: {
      completions: {
        create: async (a) => {
          calls += 1;
          if (!firstArgs) firstArgs = a;
          if (calls === 1) return toolCallMessage('generate_speech', { text: 'Juan vende papas en el mercado' });
          return finalizeMessage('Audio listo.');
        },
      },
    },
  };
  const { res } = makeFakeRes();
  await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'créame un audio: Juan vende papas en el mercado',
    history: [],
    res,
    toolsOverride: [{
      name: 'generate_speech',
      description: 'generate speech',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
      execute: async () => ({ ok: true, downloadUrl: '/api/agent/artifact/x', mime: 'audio/mpeg' }),
    }],
  });
  const system = firstArgs.messages.find(m => m.role === 'system')?.content || '';
  assert.match(system, /generate_speech/);
  assert.match(system, /speechSynthesis|Web Speech API/);
  assert.match(system, /PROHIBIDO/);
});

test('runAgenticChat auto-selects generate_video first for "crea un video"', async () => {
  let firstCreateArgs = null;
  let createCalls = 0;
  let videoCalls = 0;
  const openai = {
    chat: {
      completions: {
        create: async (args) => {
          createCalls += 1;
          if (!firstCreateArgs) firstCreateArgs = args;
          if (createCalls === 1) {
            return toolCallMessage('generate_video', { prompt: 'crea un video' }, 'call_video');
          }
          return finalizeMessage('Video iniciado.');
        },
      },
    },
  };
  const { res } = makeFakeRes();

  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'crea un video',
    history: [],
    res,
    maxSteps: 4,
    toolsOverride: [{
      name: 'generate_video',
      description: 'generate a video',
      parameters: {
        type: 'object',
        properties: { prompt: { type: 'string' } },
        required: ['prompt'],
        additionalProperties: false,
      },
      execute: async (args) => {
        videoCalls += 1;
        assert.equal(args.prompt, 'crea un video');
        return { ok: true, status: 'queued', operationId: 'vid_1' };
      },
    }],
  });

  assert.deepEqual(firstCreateArgs.tool_choice, { type: 'function', function: { name: 'generate_video' } });
  const system = firstCreateArgs.messages.find(m => m.role === 'system')?.content || '';
  assert.match(system, /veo-fast/);
  assert.match(system, /duration: 8/);
  assert.equal(videoCalls, 1);
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(result.finalAnswer, 'Video iniciado.');
});

test('runAgenticChat does not force generate_video for video learning questions', async () => {
  let firstCreateArgs = null;
  let videoCalls = 0;
  const openai = {
    chat: {
      completions: {
        create: async (args) => {
          if (!firstCreateArgs) firstCreateArgs = args;
          return finalizeMessage('Para crear un video, empieza por un guion breve.');
        },
      },
    },
  };
  const { res } = makeFakeRes();

  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: '¿cómo crear un video?',
    history: [],
    res,
    maxSteps: 3,
    toolsOverride: [{
      name: 'generate_video',
      description: 'generate a video',
      parameters: {
        type: 'object',
        properties: { prompt: { type: 'string' } },
        required: ['prompt'],
        additionalProperties: false,
      },
      execute: async () => {
        videoCalls += 1;
        return { ok: true };
      },
    }],
  });

  assert.equal(firstCreateArgs.tool_choice, 'auto');
  const system = firstCreateArgs.messages.find(m => m.role === 'system')?.content || '';
  assert.doesNotMatch(system, /Activación automática de herramienta multimedia/);
  assert.doesNotMatch(system, /DEBES usar la herramienta `generate_video`/);
  assert.equal(videoCalls, 0);
  assert.equal(result.stoppedReason, 'finalized');
  assert.match(result.finalAnswer, /guion breve/);
});

test('runAgenticChat surfaces tool file_artifact events into state.artifacts', async () => {
  const openai = makeFakeOpenAI([
    toolCallMessage('fake_media', {}),
    finalizeMessage('Imagen lista.'),
  ]);
  const { res, frames } = makeFakeRes();

  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'créame una imagen de prueba',
    history: [],
    res,
    toolsOverride: [{
      name: 'fake_media',
      description: 'emits an artifact like the media tools do',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async (_args, ctx) => {
        if (ctx && typeof ctx.onEvent === 'function') {
          ctx.onEvent({
            type: 'file_artifact',
            artifact: {
              id: 'art1', filename: 'gato.png', format: 'png', mime: 'image/png',
              sizeBytes: 2048, downloadUrl: '/api/agent/artifact/art1?name=gato.png',
              category: 'music', kind: 'music', durationSeconds: 30, prompt: 'lofi test',
            },
          });
        }
        return { ok: true, downloadUrl: '/api/agent/artifact/art1?name=gato.png' };
      },
    }],
  });

  const last = frames().filter(f => f.replace).pop();
  assert.ok(last, 'expected a final replace frame');
  const open = '```agent-task-state\n';
  const jsonPart = last.content.slice(last.content.indexOf(open) + open.length, last.content.indexOf('\n```'));
  const state = JSON.parse(jsonPart);
  assert.ok(Array.isArray(state.artifacts));
  assert.equal(state.artifacts.length, 1);
  assert.equal(state.artifacts[0].filename, 'gato.png');
  assert.equal(state.artifacts[0].downloadUrl, '/api/agent/artifact/art1?name=gato.png');
  assert.equal(state.artifacts[0].mime, 'image/png');
  assert.equal(state.artifacts[0].category, 'music');
  assert.equal(state.artifacts[0].kind, 'music');
  assert.equal(state.artifacts[0].durationSeconds, 30);
  assert.equal(state.artifacts[0].prompt, 'lofi test');

  assert.match(result.persistedContent, /^```agent-task-state\n/);
  assert.match(result.persistedContent, /\n\nImagen lista\.$/);
  const persistedJson = result.persistedContent.match(/^```agent-task-state\n([\s\S]*?)\n```/)?.[1];
  assert.ok(persistedJson, 'expected a persisted artifact envelope');
  const persistedState = JSON.parse(persistedJson);
  assert.equal(persistedState.done, true);
  assert.deepEqual(persistedState.steps, []);
  assert.equal(persistedState.artifacts.length, 1);
  assert.equal(persistedState.artifacts[0].id, 'art1');
});

test('document edit cards keep only the matching upload and public version in live and reloaded chat', async () => {
  const { serializeBigIntFields, serializeChat } = require('../src/utils/bigint-serializer');
  const { res, frames } = makeFakeRes();
  const version = { id: 'version-4', version: 4, sourceFileId: 'upload-1' };
  const artifacts = [
    { documentVersion: { ...version, editPlan: 'private-plan', userId: 'private-owner' } },
    { sourceFileId: 'upload-2', documentVersion: null },
    { documentVersion: { ...version, sourceFileId: 'upload-2' } },
    { sourceFileId: 'other', documentVersion: { ...version, sourceFileId: 'other' } },
    { documentVersion: { ...version, version: 0 } },
    { documentVersion: version, validation: { passed: false } },
    { documentVersion: version, validation: { passed: true, documentEdit: { sourceFileId: 'upload-2' } } },
  ];
  const result = await agenticStream.runAgenticChat({
    openai: makeFakeOpenAI([toolCallMessage('document_edit', {}), finalizeMessage('Revisión lista.')]),
    model: 'gpt-4o-mini', userQuery: 'Revisa las copias adjuntas.', res,
    toolContext: { fileIds: ['upload-1', 'upload-2'] },
    toolsOverride: [{
      name: 'document_edit', description: 'edit', parameters: { type: 'object', properties: {} },
      execute: async (_args, ctx) => {
        artifacts.forEach((fields, i) => ctx.onEvent({ type: 'file_artifact', artifact: {
          id: 'doc-' + i, filename: 'Copia.docx', format: 'docx', downloadUrl: '/api/agent/artifact/doc-' + i,
          sourceFileId: 'upload-1', validation: { passed: true }, privateField: 'private-extra', ...fields,
        } }));
        return { ok: true };
      },
    }],
  });
  assert.equal(result.stoppedReason, 'finalized');
  const final = frames().filter(frame => frame.replace && visibleArtifactIds([frame]).length).at(-1);
  assert.ok(final, 'expected a live document card');
  const reloaded = serializeBigIntFields(serializeChat({ messages: [null, { source: 'agent-task' }]
    .map(metadata => ({ role: 'ASSISTANT', metadata, content: result.persistedContent })) }));
  for (const content of [final.content, result.persistedContent, ...reloaded.messages.map(row => row.content)]) {
    const envelope = content.match(/^```agent-task-state\n([^\n]+)\n```/);
    assert.ok(envelope);
    const [linked, sourceOnly, ...invalid] = JSON.parse(envelope[1]).artifacts;
    assert.equal(linked.sourceFileId, 'upload-1');
    assert.deepEqual(linked.documentVersion, version);
    assert.equal(sourceOnly.sourceFileId, 'upload-2');
    assert.equal(sourceOnly.documentVersion, undefined);
    assert.equal(invalid.length, artifacts.length - 2);
    assert.ok(invalid.every(card => card.downloadUrl && !card.sourceFileId && !card.documentVersion));
    assert.doesNotMatch(content, /private-plan|private-owner|private-extra/);
  }
});

test('buildPersistedContent leaves non-artifact answers as plain text', () => {
  const { buildPersistedContent, freshState } = agenticStream._internal;
  assert.equal(buildPersistedContent(freshState(), 'Respuesta simple.'), 'Respuesta simple.');
});

test('runAgenticChat still surfaces a single requested document as soon as it is created', async () => {
  const { res, frames } = makeFakeRes();
  let visibleDuringCreation = false;
  const result = await agenticStream.runAgenticChat({
    openai: makeFakeOpenAI([
      toolCallMessage('create_document', { filename: 'datos.xlsx' }),
      finalizeMessage('Excel listo.'),
    ]),
    model: 'gpt-4o-mini', userQuery: 'Prepara un Excel', res,
    toolsOverride: [{
      name: 'create_document', description: 'create file',
      parameters: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] },
      execute: async (_args, ctx) => {
        ctx.onEvent({ type: 'file_artifact', artifact: {
          id: 'single-xlsx', filename: 'datos.xlsx', format: 'xlsx', downloadUrl: '/single-xlsx',
        } });
        visibleDuringCreation = visibleArtifactIds(frames()).includes('single-xlsx');
        return { ok: true, artifactId: 'single-xlsx' };
      },
    }],
  });
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(visibleDuringCreation, true);
  assert.deepEqual(result.artifacts.map((artifact) => artifact.id), ['single-xlsx']);
});

test('runAgenticChat blocks finalize until every requested artifact is created and verified', async () => {
  const openai = makeFakeOpenAI([
    toolCallMessage('create_document', { filename: 'informe.docx' }, 'create_word'),
    toolCallMessage('verify_artifact', { artifactId: 'word1' }, 'verify_word'),
    finalizeMessage('Entregables listos.'),
    toolCallMessage('create_document', { filename: 'informe.pdf' }, 'create_pdf'),
    toolCallMessage('verify_artifact', { artifactId: 'pdf1' }, 'verify_pdf'),
    finalizeMessage('Entregables listos.'),
  ]);
  const { res, frames } = makeFakeRes();
  const artifacts = {
    'informe.docx': { id: 'word1', filename: 'informe.docx', format: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', downloadUrl: '/word1' },
    'informe.pdf': { id: 'pdf1', filename: 'informe.pdf', format: 'pdf', mime: 'application/pdf', downloadUrl: '/pdf1' },
  };

  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    // "Prepara" (not "crea") keeps this multi-artifact turn OUT of the
    // AgentRunner claim — a claimed turn without a runner file now ends in
    // an honest error instead of reaching the loop under test here.
    userQuery: 'Prepara el informe en Word y PDF',
    res,
    customGptCapabilities: { agentMode: 'auto', multipleArtifacts: true, maxArtifactsPerTurn: 6 },
    toolsOverride: [
      {
        name: 'create_document',
        description: 'create file',
        parameters: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] },
        execute: async ({ filename }, ctx) => {
          const artifact = artifacts[filename];
          ctx.onEvent({ type: 'file_artifact', artifact });
          return { ok: true, ...artifact };
        },
      },
      {
        name: 'verify_artifact',
        description: 'verify file',
        parameters: { type: 'object', properties: { artifactId: { type: 'string' } }, required: ['artifactId'] },
        execute: async ({ artifactId }) => ({ ok: true, artifactId }),
      },
    ],
  });

  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(result.artifacts.length, 2);
  assert.deepEqual(result.artifacts.map((artifact) => artifact.format).sort(), ['docx', 'pdf']);
  assert.ok(result.steps.length >= 6, 'guard should force the missing PDF workflow before finalizing');
  const cardsByFrame = frames().filter((frame) => frame.replace && String(frame.content).includes('```agent-task-state'))
    .map((frame) => visibleArtifactIds([frame]));
  const visibleCards = cardsByFrame.filter((ids) => ids.length > 0);
  assert.ok(visibleCards.length > 0, 'the complete delivery should appear in the stream');
  assert.ok(visibleCards.every((ids) => ids.sort().join(',') === 'pdf1,word1'),
    'the two requested cards become visible together only after verification');
});

test('runAgenticChat keeps an incomplete multi-file delivery out of the live stream after Stop', async () => {
  const controller = new AbortController();
  const { res, frames } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai: makeFakeOpenAI([toolCallMessage('create_document', { filename: 'datos.xlsx' })]),
    model: 'gpt-4o-mini',
    userQuery: 'Prepara un documento SPSS y un Excel con datos sintéticos',
    res,
    signal: controller.signal,
    toolsOverride: [{
      name: 'create_document', description: 'create file',
      parameters: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] },
      execute: async (_args, ctx) => {
        ctx.onEvent({ type: 'file_artifact', artifact: {
          id: 'only-xlsx', filename: 'datos.xlsx', format: 'xlsx', downloadUrl: '/only-xlsx',
        } });
        controller.abort();
        return { ok: true, artifactId: 'only-xlsx' };
      },
    }],
  });
  assert.equal(result.stoppedReason, 'aborted');
  assert.deepEqual(result.artifacts, []);
  assert.deepEqual(visibleArtifactIds(frames()), []);
  assert.doesNotMatch(result.persistedContent, /only-xlsx/);
});

test('runAgenticChat withholds a partial delivery when the model exhausts verification repairs', async () => {
  const { res, frames } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai: makeFakeOpenAI([
      toolCallMessage('create_document', { filename: 'datos.xlsx' }),
      finalizeMessage('Listos los archivos.'),
      finalizeMessage('Listos los archivos.'),
      finalizeMessage('Listos los archivos.'),
    ]),
    model: 'gpt-4o-mini',
    userQuery: 'Prepara un documento SPSS y un Excel con datos sintéticos',
    res,
    maxSteps: 5,
    toolsOverride: [{
      name: 'create_document', description: 'create file',
      parameters: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] },
      execute: async (_args, ctx) => {
        ctx.onEvent({ type: 'file_artifact', artifact: {
          id: 'only-xlsx', filename: 'datos.xlsx', format: 'xlsx', downloadUrl: '/only-xlsx',
        } });
        return { ok: true, artifactId: 'only-xlsx' };
      },
    }],
  });
  assert.match(result.stoppedReason, /^verification_failed/);
  assert.deepEqual(result.artifacts, []);
  assert.deepEqual(visibleArtifactIds(frames()), []);
  assert.doesNotMatch(result.persistedContent, /only-xlsx/);
});

test('runAgenticChat records a degraded multi-file delivery as failed in the harness', async (t) => {
  const reactAgent = require('../src/services/react-agent');
  const harnessModule = require('../src/services/agent-harness/run-agent-turn');
  let finishedReason = null;
  t.mock.method(reactAgent, 'run', async () => ({
    finalAnswer: 'Los dos archivos están listos.',
    stoppedReason: 'finalized',
    steps: [],
    exhaustedTools: ['verify_artifact'],
  }));
  t.mock.method(harnessModule, 'attachHarness', async ({ tools }) => ({
    tools,
    onStepStart() {},
    onStepDone() {},
    finish({ stoppedReason }) {
      finishedReason = stoppedReason;
      return { stoppedReason };
    },
  }));
  const { res } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai: makeFakeOpenAI([]),
    model: 'gpt-4o-mini',
    userQuery: 'Prepara un documento SPSS y un Excel con datos sintéticos',
    res,
  });
  assert.equal(result.stoppedReason, 'verification_failed:artifact_delivery');
  assert.deepEqual(result.artifacts, []);
  assert.equal(finishedReason, result.stoppedReason);
  assert.equal(result.agentRun?.stoppedReason, result.stoppedReason);
});

test('SAV and Excel generation cannot finalize at 1×1 and can repair to a verified 20×20 pair', async (t) => {
  // Keep the generic loop contract covered with a synonym outside AgentRunner's direct-file claim.
  const followup = require('../src/services/agents/generated-artifact-followup');
  const inspected = [];
  t.mock.method(followup, 'compareGeneratedSavXlsx', async ({ refs, forDeliveryValidation }) => {
    assert.equal(forDeliveryValidation, true);
    inspected.push(refs.map((ref) => ref.id));
    const repaired = refs.every((ref) => ref.id.endsWith('new'));
    const n = repaired ? 20 : 1;
    return { ok: true, metrics: {
      savRows: n, savColumns: n, excelRows: n, excelColumns: n,
      labelCount: n, comparedCells: n * n, differentCells: 0,
      headersMatch: true, matrixComparable: true,
    } };
  });
  const artifacts = Object.fromEntries([
    ['draft.sav', 'savold', 'sav'], ['draft.xlsx', 'xlsxold', 'xlsx'],
    ['repaired.sav', 'savnew', 'sav'], ['repaired.xlsx', 'xlsxnew', 'xlsx'],
  ].map(([filename, id, format]) => [filename, { id, filename, format, downloadUrl: `/${id}` }]));
  const script = [
    toolCallMessage('create_document', { filename: 'draft.sav' }),
    toolCallMessage('verify_artifact', { artifactId: 'savold' }),
    toolCallMessage('create_document', { filename: 'draft.xlsx' }),
    toolCallMessage('verify_artifact', { artifactId: 'xlsxold' }),
    finalizeMessage('Los 400 valores están verificados.'),
    toolCallMessage('create_document', { filename: 'repaired.sav' }),
    toolCallMessage('verify_artifact', { artifactId: 'savnew' }),
    toolCallMessage('create_document', { filename: 'repaired.xlsx' }),
    toolCallMessage('verify_artifact', { artifactId: 'xlsxnew' }),
    finalizeMessage('Los 400 valores están verificados.'),
  ];
  const { res } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai: makeFakeOpenAI(script), model: 'gpt-4o-mini',
    userQuery: 'prepara un documento de SPSS con una muestra de 20 de 20 preguntas y un Excel',
    res, maxSteps: 12,
    toolContext: { userId: 'owner', chatId: 'chat-a' },
    toolsOverride: [
      {
        name: 'create_document', description: 'create file',
        parameters: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] },
        execute: async ({ filename }, ctx) => {
          const artifact = artifacts[filename];
          ctx.onEvent({ type: 'file_artifact', artifact });
          return { ok: true, ...artifact };
        },
      },
      {
        name: 'verify_artifact', description: 'verify file',
        parameters: { type: 'object', properties: { artifactId: { type: 'string' } }, required: ['artifactId'] },
        execute: async ({ artifactId }) => ({ ok: true, artifactId }),
      },
    ],
  });
  assert.equal(result.stoppedReason, 'finalized');
  assert.deepEqual(inspected, [['savold', 'xlsxold'], ['savnew', 'xlsxnew']]);
  assert.ok(result.steps.length >= 10, 'the first finalize must be rejected before the repaired pair');
  assert.deepEqual(result.artifacts.map((artifact) => artifact.id).sort(), ['savnew', 'xlsxnew'],
    'obsolete draft files must not appear alongside the verified pair');
});

test('SAV and Excel byte comparison satisfies computation proof without a redundant model python_exec call', async (t) => {
  const followup = require('../src/services/agents/generated-artifact-followup');
  let comparisons = 0;
  t.mock.method(followup, 'compareGeneratedSavXlsx', async ({ refs, forDeliveryValidation }) => {
    assert.equal(forDeliveryValidation, true);
    assert.deepEqual(refs.map((ref) => ref.id), ['sav20', 'xlsx20']);
    comparisons += 1;
    return { ok: true, metrics: {
      savRows: 20, savColumns: 20, excelRows: 20, excelColumns: 20,
      labelCount: 20, comparedCells: 400, differentCells: 0,
      headersMatch: true, matrixComparable: true,
    } };
  });
  const artifacts = {
    'data.sav': { id: 'sav20', filename: 'data.sav', format: 'sav', downloadUrl: '/sav20' },
    'data.xlsx': { id: 'xlsx20', filename: 'data.xlsx', format: 'xlsx', downloadUrl: '/xlsx20' },
  };
  const script = [
    toolCallMessage('create_document', { filename: 'data.sav' }),
    toolCallMessage('verify_artifact', { artifactId: 'sav20' }),
    toolCallMessage('create_document', { filename: 'data.xlsx' }),
    toolCallMessage('verify_artifact', { artifactId: 'xlsx20' }),
    finalizeMessage('Entrego el SAV y el Excel con 20 casos y 20 preguntas.'),
  ];
  const { res } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai: makeFakeOpenAI(script), model: 'gpt-4o-mini',
    userQuery: 'prepara un documento de SPSS con una muestra de 20 de 20 preguntas y un Excel. Usa solo datos sintéticos.',
    res, maxSteps: 8,
    toolContext: { userId: 'owner', chatId: 'chat-a' },
    toolsOverride: [
      {
        name: 'create_document', description: 'create file',
        parameters: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] },
        execute: async ({ filename }, ctx) => {
          const artifact = artifacts[filename];
          ctx.onEvent({ type: 'file_artifact', artifact });
          return { ok: true, ...artifact };
        },
      },
      {
        name: 'verify_artifact', description: 'verify file',
        parameters: { type: 'object', properties: { artifactId: { type: 'string' } }, required: ['artifactId'] },
        execute: async ({ artifactId }) => ({ ok: true, artifactId }),
      },
      {
        name: 'python_exec', description: 'compute',
        parameters: { type: 'object', properties: {} },
        execute: async () => { throw new Error('The byte comparison already supplies computation proof'); },
      },
    ],
  });
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(result.artifacts.length, 2);
  assert.equal(comparisons, 1);
});

test('ordinary statistical requests still require executable computation', () => {
  const profile = agenticStream._internal.buildChatFinalizeProfile({
    userQuery: 'calcula la media de estos datos',
    availableToolNames: new Set(['python_exec']),
  });
  assert.ok(profile.requiredTools.includes('python_exec'));
});

test('SAV and Excel delivery plus extra analysis or output still requires model computation', () => {
  const { buildArtifactDeliveryContract } = require('../src/services/agents/artifact-delivery-contract');
  for (const extra of [
    'calcula el alfa de Cronbach',
    'calcula la media',
    'haz una regresión',
    'incluye una tabla de contingencia',
    'incluye una matriz de covarianza',
  ]) {
    const query = `dame un documento de SPSS con una muestra de 20 de 20 preguntas y un Excel; ${extra}`;
    const artifactDeliveryContract = buildArtifactDeliveryContract(query, { multipleArtifacts: false });
    assert.equal(artifactDeliveryContract.active, true);
    const profile = agenticStream._internal.buildChatFinalizeProfile({
      userQuery: query,
      artifactDeliveryContract,
      availableToolNames: new Set(['create_document', 'verify_artifact', 'python_exec']),
    });
    assert.ok(profile.requiredTools.includes('python_exec'), extra);
  }
});

test('buildThreadWorkContext preserves standing user goals from prior turns', () => {
  const { buildThreadWorkContext } = agenticStream._internal;
  const context = buildThreadWorkContext([
    { role: 'user', content: 'Quiero que cada chat sea un agente autónomo.' },
    { role: 'assistant', content: 'Voy a revisar el backend.' },
    { role: 'user', content: 'Necesito que pueda trabajar como Claude Code con repos.' },
  ], 'Aun no funciona, no entiende todo el hilo.');

  assert.match(context, /ongoing autonomous work session/);
  assert.match(context, /Professional minimal cognition profile/);
  assert.match(context, /direct answer or next action first/);
  assert.match(context, /cada chat sea un agente/);
  assert.match(context, /Claude Code/);
  assert.match(context, /Recent thread context/);
});

test('buildThreadWorkContext hardens broad AI-brain upgrade requests', () => {
  const { buildThreadWorkContext } = agenticStream._internal;
  const context = buildThreadWorkContext([], 'deseo qeu mejoremos todo el cerebro de la IA de forma profesional y minimalista');

  assert.match(context, /Normalize noisy Spanish\/English internally/);
  assert.match(context, /runtime behavior hardening/);
  assert.match(context, /small verifiable change/);
  assert.match(context, /avoid broad rewrites/);
});

test('runAgenticChat sends expanded thread context to the model', async () => {
  let firstCreateArgs = null;
  const openai = {
    chat: {
      completions: {
        create: async (args) => {
          firstCreateArgs = args;
          return finalizeMessage('Listo.');
        },
      },
    },
  };
  const { res } = makeFakeRes();

  await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'continua con eso',
    history: [
      { role: 'user', content: 'Quiero que cada hilo recuerde la meta completa.' },
      { role: 'assistant', content: 'Entendido.' },
    ],
    res,
  });

  const system = firstCreateArgs.messages.find(m => m.role === 'system')?.content || '';
  assert.match(system, /OpenClaw-Level Runtime Policy/);
  assert.match(system, /Capability Contract/);
  assert.match(system, /ongoing autonomous work session/);
  assert.match(system, /Professional minimal cognition profile/);
  assert.match(system, /cada hilo recuerde la meta completa/);
});

test('runAgenticChat injects attached-document text directly into the system prompt', async () => {
  let firstCreateArgs = null;
  const openai = {
    chat: {
      completions: {
        create: async (args) => { firstCreateArgs = args; return finalizeMessage('Listo.'); },
      },
    },
  };
  const { res } = makeFakeRes();

  await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'analiza este documento',
    history: [],
    res,
    attachedDocuments: '--- informe.pdf ---\nEl ingreso neto del Q3 fue 4.2 millones de dólares.',
  });

  const system = firstCreateArgs.messages.find(m => m.role === 'system')?.content || '';
  // The actual document content must reach the model so it never claims "no access".
  assert.match(system, /DOCUMENTOS ADJUNTOS POR EL USUARIO/);
  assert.match(system, /El ingreso neto del Q3 fue 4\.2 millones/);
  assert.match(system, /NUNCA digas que no tienes acceso/);
});

test('runAgenticChat injects the custom GPT persona into the system prompt (so it follows its instructions)', async () => {
  let firstCreateArgs = null;
  const openai = {
    chat: { completions: { create: async (args) => { firstCreateArgs = args; return finalizeMessage('Hecho.'); } } },
  };
  const { res } = makeFakeRes();

  await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'cual es la hipotesis 4?',
    history: [],
    res,
    customGptPersona: '## CUSTOM GPT EXECUTION CONTRACT: "Antecedentes de tesis"\nResponde SIEMPRE en un solo párrafo académico con citas numeradas.',
  });

  const system = firstCreateArgs.messages.find(m => m.role === 'system')?.content || '';
  assert.match(system, /CUSTOM GPT EXECUTION CONTRACT/);
  assert.match(system, /Antecedentes de tesis/);
  assert.match(system, /un solo párrafo académico/);
});

test('runAgenticChat omits the custom GPT persona when none is supplied', async () => {
  let firstCreateArgs = null;
  const openai = {
    chat: { completions: { create: async (args) => { firstCreateArgs = args; return finalizeMessage('Ok.'); } } },
  };
  const { res } = makeFakeRes();
  await agenticStream.runAgenticChat({ openai, model: 'gpt-4o-mini', userQuery: 'hola', history: [], res });
  const system = firstCreateArgs.messages.find(m => m.role === 'system')?.content || '';
  assert.equal(/CUSTOM GPT EXECUTION CONTRACT/.test(system), false);
});

test('runAgenticChat omits the attached-documents block when there are none', async () => {
  let firstCreateArgs = null;
  const openai = {
    chat: { completions: { create: async (args) => { firstCreateArgs = args; return finalizeMessage('Listo.'); } } },
  };
  const { res } = makeFakeRes();
  await agenticStream.runAgenticChat({ openai, model: 'gpt-4o-mini', userQuery: 'hola', history: [], res });
  const system = firstCreateArgs.messages.find(m => m.role === 'system')?.content || '';
  assert.equal(/DOCUMENTOS ADJUNTOS POR EL USUARIO/.test(system), false);
});

test('runAgenticChat emits sentinel + final answer with a stub tool', async () => {
  const openai = makeFakeOpenAI([
    toolCallMessage('echo', { text: 'hola' }),
    finalizeMessage('La respuesta final, con [fuente](https://ex.com).'),
  ]);
  const { res, frames } = makeFakeRes();

  await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: '¿Hola?',
    history: [],
    res,
    toolsOverride: [{
      name: 'echo',
      description: 'echo back',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      execute: async (args) => ({ ok: true, echoed: args.text }),
    }],
  });

  const fs = frames();
  // At least one initial sentinel + one final replace.
  const replaces = fs.filter(f => f.replace);
  assert.ok(replaces.length >= 2, `expected ≥2 replace frames, got ${replaces.length}`);
  // Final replace must include the answer text appended after the sentinel.
  const last = replaces[replaces.length - 1];
  assert.match(last.content, /agent-task-state/);
  assert.match(last.content, /La respuesta final/);
});

test('runAgenticChat blocks research finalization until required web_search succeeds', async () => {
  const openai = makeFakeOpenAI([
    finalizeMessage('Respuesta sin buscar.'),
    toolCallMessage('web_search', { query: 'fuentes recientes IA', maxResults: 2 }),
    finalizeMessage('Respuesta con evidencia web.'),
  ]);
  const { res } = makeFakeRes();
  let searchCount = 0;

  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'Investiga fuentes recientes sobre IA y cita evidencia',
    history: [],
    res,
    maxSteps: 5,
    toolsOverride: [{
      name: 'web_search',
      description: 'search the web',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' }, maxResults: { type: 'integer' } },
        required: ['query'],
        additionalProperties: false,
      },
      execute: async () => {
        searchCount += 1;
        return { ok: true, results: [{ title: 'Fuente', url: 'https://example.com' }] };
      },
    }],
  });

  assert.equal(searchCount, 1);
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(result.finalAnswer, 'Respuesta con evidencia web.');
  assert.equal(result.steps[0].actions[0].tool, 'finalize');
  assert.equal(result.steps[0].actions[0].observation.error, 'finalize_guard_failed');
  assert.deepEqual(result.steps[0].actions[0].observation.missingTools, ['web_search']);
});

test('runAgenticChat does not require run_tests for simple test/prueba prompts', async () => {
  const openai = makeFakeOpenAI([
    finalizeMessage('Respuesta simple.'),
  ]);
  const { res } = makeFakeRes();
  let runTestsCount = 0;

  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'test',
    history: [],
    res,
    maxSteps: 3,
    toolsOverride: [{
      name: 'run_tests',
      description: 'run tests',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        runTestsCount += 1;
        return { ok: true };
      },
    }],
  });

  assert.equal(runTestsCount, 0);
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(result.finalAnswer, 'Respuesta simple.');
  assert.notEqual(result.steps[0].actions[0].observation.error, 'finalize_guard_failed');
});

test('runAgenticChat passes request toolContext into tool execution', async () => {
  let seenCtx = null;
  const openai = makeFakeOpenAI([
    toolCallMessage('capture_ctx', {}),
    finalizeMessage('Contexto recibido.'),
  ]);
  const { res } = makeFakeRes();

  await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'usa contexto',
    history: [],
    res,
    toolContext: { userId: 'user-1', chatId: 'chat-1', fileIds: ['file-1'] },
    toolsOverride: [{
      name: 'capture_ctx',
      description: 'capture ctx',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async (_args, ctx) => {
        seenCtx = ctx;
        return { ok: true };
      },
    }],
  });

  assert.equal(seenCtx.userId, 'user-1');
  assert.equal(seenCtx.chatId, 'chat-1');
  assert.deepEqual(seenCtx.fileIds, ['file-1']);
  assert.ok('signal' in seenCtx);
});

test('runAgenticChat does not hang when a tool errors', async () => {
  const openai = makeFakeOpenAI([
    toolCallMessage('broken', {}),
    finalizeMessage('Lo intenté pero la herramienta falló.'),
  ]);
  const { res, frames } = makeFakeRes();

  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'falla?',
    history: [],
    res,
    toolsOverride: [{
      name: 'broken',
      description: 'always throws',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => { throw new Error('boom'); },
    }],
  });

  assert.match(result.finalAnswer, /Lo intenté/);
  const fs = frames();
  const last = fs.filter(f => f.replace).pop();
  assert.ok(last, 'expected at least one replace frame');
  assert.match(last.content, /Lo intenté/);

  // The failed step must surface WHY it failed (not just a red badge): the
  // sentinel that carries the step trace should name the broken tool and the
  // error reason on the errored step.
  const errFrame = fs.filter(f => f.replace && /"status":"error"/.test(f.content || '')).pop();
  assert.ok(errFrame, 'expected a sentinel frame with an errored step');
  assert.match(errFrame.content, /Error en broken/);
  assert.match(errFrame.content, /falló la ejecución/);
  assert.doesNotMatch(errFrame.content, /boom|gpt-4o-mini|executionProfile|openclaw-level/);
});

test('extractObservationError normalises tool error shapes', () => {
  const { extractObservationError } = agenticStream._internal;
  assert.equal(extractObservationError({ error: 'timeout' }), 'timeout');
  assert.equal(extractObservationError({ error: new Error('boom') }), 'boom');
  assert.equal(extractObservationError({ error: { message: 'denied' } }), 'denied');
  assert.equal(extractObservationError({ error: { detail: 'bad args' } }), 'bad args');
  assert.equal(extractObservationError({ message: 'fallback' }), 'fallback');
  // No error → empty (the step stays clean / "done").
  assert.equal(extractObservationError({ ok: true }), '');
  assert.equal(extractObservationError(null), '');
  // Collapses whitespace and caps very long messages.
  const long = extractObservationError({ error: 'x'.repeat(400) });
  assert.ok(long.length <= 200, `expected cap, got ${long.length}`);
  assert.equal(extractObservationError({ error: '  multi   line\n  msg ' }), 'multi line msg');
});

test('runAgenticChat caps iterations at maxSteps', async () => {
  // Reply with a tool call forever — runner must stop at maxSteps.
  const infiniteScript = Array.from({ length: 50 }, () =>
    toolCallMessage('echo', { text: 'again' }));
  const openai = makeFakeOpenAI(infiniteScript);
  const { res } = makeFakeRes();

  const t0 = Date.now();
  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    userQuery: 'loop',
    history: [],
    res,
    maxSteps: 3,
    toolsOverride: [{
      name: 'echo',
      description: 'echo',
      parameters: { type: 'object', properties: { text: { type: 'string' } } },
      execute: async () => ({ ok: true }),
    }],
  });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 10000, `expected fast cap, took ${elapsed}ms`);
  // Loop ended without an explicit finalize → fallback final answer is set.
  assert.ok(typeof result.finalAnswer === 'string' && result.finalAnswer.length > 0);
});

test('runAgenticChat source-preserving pre-loop short-circuits edit turns before the LLM', async () => {
  let llmCalls = 0;
  const openai = {
    chat: {
      completions: {
        create: async () => {
          llmCalls += 1;
          return finalizeMessage('should-not-run');
        },
      },
    },
  };
  const { res, frames } = makeFakeRes();
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    // This test targets the quick editor when the runner declines the
    // turn. A selected upload that cannot be opened must stop upstream.
    if (request === './agent-runner') {
      return { ...originalLoad.apply(this, arguments), shouldRunAgentRunner: () => false };
    }
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => true,
        tryGenerateSourcePreservingDocumentEdit: async () => ({
          content: 'Listo. Conservé el DOCX original y cambié el título.',
          artifact: {
            id: 'art-preloop',
            filename: 'informe_editado.docx',
            format: 'docx',
            mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            sizeBytes: 1234,
            downloadUrl: '/api/agent/artifact/art-preloop',
          },
          file: {
            type: 'doc',
            format: 'docx',
            filename: 'informe_editado.docx',
            url: '/api/agent/artifact/art-preloop',
          },
          validation: { passed: true },
          previewHtml: null,
        }),
      };
    }
    return originalLoad.apply(this, arguments);
  };
  // Re-require so the patched module is visible to the pre-loop require().
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'edita el documento: cambia el título a Informe Final',
      history: [],
      res,
      toolContext: {
        userId: 'u1',
        chatId: 'c1',
        fileIds: ['f1'],
        prisma: {},
      },
      toolsOverride: [{
        name: 'document_edit',
        description: 'edit',
        parameters: { type: 'object', properties: { instruction: { type: 'string' } } },
        execute: async () => ({ ok: true }),
      }],
    });
    assert.equal(llmCalls, 0, 'pre-loop must skip the LLM entirely on a successful surgical edit');
    assert.equal(result.stoppedReason, 'source_preserving_document_edit');
    assert.match(result.finalAnswer, /Conservé el DOCX original/);
    assert.equal(result.artifacts[0].id, 'art-preloop');
    assert.match(String(result.persistedContent || ''), /art-preloop/);
    assert.equal(agenticStream.isHandledAgenticChatResult(result), true);
    const body = frames();
    assert.ok(body.some((f) => f && f.type === 'file_artifact' && f.artifact && f.artifact.id === 'art-preloop'));
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

test('runAgenticChat source-preserving pre-loop runs from chatId when this turn has no fileIds', async () => {
  let llmCalls = 0;
  let receivedFileIds = null;
  const openai = {
    chat: {
      completions: {
        create: async () => {
          llmCalls += 1;
          return finalizeMessage('should-not-run');
        },
      },
    },
  };
  const { res, frames } = makeFakeRes();
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => true,
        tryGenerateSourcePreservingDocumentEdit: async (args) => {
          receivedFileIds = args.fileIds;
          return {
            content: 'Listo. Conservé el PPT original y agregué las diapositivas.',
            artifact: {
              id: 'art-followup',
              filename: 'Gestion_amdinistrativa_editado.pptx',
              format: 'pptx',
              mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              sizeBytes: 2048,
              downloadUrl: '/api/agent/artifact/art-followup',
            },
            validation: { passed: true },
          };
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'agrega 5 ppts mas en estas mimas diapositivas ## Gestion_amdinistrativa.pptx que hablen sobre ejemplos de casos de exito y la ultima d elas 5 que sean sobre bibliografia en apa 7ma edicion',
      history: [],
      res,
      toolContext: {
        userId: 'u1',
        chatId: 'c1',
        fileIds: [],
        prisma: {},
      },
      toolsOverride: [{
        name: 'document_edit',
        description: 'edit',
        parameters: { type: 'object', properties: { instruction: { type: 'string' } } },
        execute: async () => ({ ok: true }),
      }],
    });
    assert.equal(llmCalls, 0);
    assert.deepEqual(receivedFileIds, []);
    assert.equal(result.stoppedReason, 'source_preserving_document_edit');
    assert.equal(result.artifacts[0].id, 'art-followup');
    assert.equal(fresh.isHandledAgenticChatResult(result), true);
    assert.ok(frames().some((f) => f && f.type === 'file_artifact' && f.artifact && f.artifact.id === 'art-followup'));
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

test('runAgenticChat recovers chat attachment ids when this turn sends empty fileIds', async () => {
  let llmCalls = 0;
  let receivedFileIds = null;
  const openai = {
    chat: {
      completions: {
        create: async () => {
          llmCalls += 1;
          return finalizeMessage('should-not-run');
        },
      },
    },
  };
  const { res } = makeFakeRes();
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => true,
        tryGenerateSourcePreservingDocumentEdit: async (args) => {
          receivedFileIds = args.fileIds;
          return {
            content: 'Listo. Conservé el documento original y apliqué la edición solicitada.',
            artifact: {
              id: 'art-recovered',
              filename: 'deck_editado.pptx',
              format: 'pptx',
              mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              sizeBytes: 1024,
              downloadUrl: '/api/agent/artifact/art-recovered',
            },
            validation: { passed: true },
          };
        },
      };
    }
    if (request === './message-attachments' || request.endsWith('/message-attachments')) {
      return {
        resolveChatDocumentFileIds: async () => ['recovered-file-1'],
      };
    }
    return originalLoad.apply(this, arguments);
  };
  const attachmentsPath = require.resolve('../src/services/message-attachments');
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  delete require.cache[attachmentsPath];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'agrega 5 diapositivas a esta presentacion',
      history: [],
      res,
      toolContext: {
        userId: 'u1',
        chatId: 'c1',
        fileIds: [],
        prisma: { chat: {}, message: {} },
      },
      toolsOverride: [{
        name: 'document_edit',
        description: 'edit',
        parameters: { type: 'object', properties: { instruction: { type: 'string' } } },
        execute: async () => ({ ok: true }),
      }],
    });
    assert.equal(llmCalls, 0);
    assert.deepEqual(receivedFileIds, ['recovered-file-1']);
    assert.equal(result.stoppedReason, 'source_preserving_document_edit');
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
    delete require.cache[attachmentsPath];
  }
});

test('runAgenticChat source-preserving pre-loop streams every batch artifact without duplicating the singular alias', async () => {
  let llmCalls = 0;
  const openai = {
    chat: {
      completions: {
        create: async () => {
          llmCalls += 1;
          return finalizeMessage('should-not-run');
        },
      },
    },
  };
  const { res, frames } = makeFakeRes();
  const Module = require('module');
  const originalLoad = Module._load;
  const makeResult = (suffix) => ({
    artifact: {
      id: `art-batch-${suffix}`,
      filename: `informe-${suffix}-editado.docx`,
      format: 'docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 1200 + suffix,
      downloadUrl: `/api/agent/artifact/art-batch-${suffix}`,
    },
    file: {
      type: 'doc',
      format: 'docx',
      filename: `informe-${suffix}-editado.docx`,
      url: `/api/agent/artifact/art-batch-${suffix}`,
    },
    validation: { passed: true },
    version: { id: `version-${suffix}`, version: 2, sourceFileId: `f${suffix}` },
    previewHtml: `<p>preview ${suffix}</p>`,
  });
  const first = makeResult(1);
  const second = makeResult(2);
  Module._load = function patched(request, parent, isMain) {
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => true,
        tryGenerateSourcePreservingDocumentEdit: async () => ({
          batch: true,
          content: 'Listo. Edité y validé 2 documentos.',
          artifact: first.artifact, // compatibility alias; results[] is authoritative
          file: first.file,
          results: [first, second],
        }),
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'cambia el título en todos los documentos adjuntos',
      history: [],
      res,
      toolContext: {
        userId: 'u1',
        chatId: 'c1',
        fileIds: ['f1', 'f2'],
        prisma: {},
      },
      toolsOverride: [{
        name: 'document_edit',
        description: 'edit',
        parameters: { type: 'object', properties: { instruction: { type: 'string' } } },
        execute: async () => ({ ok: true }),
      }],
    });

    assert.equal(llmCalls, 0);
    assert.equal(result.stoppedReason, 'source_preserving_document_edit');
    assert.deepEqual(result.artifacts.map((artifact) => artifact.id), ['art-batch-1', 'art-batch-2']);
    assert.deepEqual(result.artifacts.map((artifact) => artifact.sourceFileId), ['f1', 'f2']);
    assert.deepEqual(
      frames()
        .filter((frame) => frame?.type === 'file_artifact')
        .map((frame) => frame.artifact.id),
      ['art-batch-1', 'art-batch-2'],
    );
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

test('runAgenticChat source-preserving pre-loop exposes only strictly validated batch artifacts', async () => {
  let llmCalls = 0;
  const openai = {
    chat: { completions: { create: async () => { llmCalls += 1; return finalizeMessage('should-not-run'); } } },
  };
  const { res, frames } = makeFakeRes();
  const Module = require('module');
  const originalLoad = Module._load;
  const makeResult = (id, validation) => ({
    validation,
    version: { id: `version-${id}`, version: 2, sourceFileId: `f-${id}` },
    artifact: {
      id: `art-${id}`,
      filename: `${id}-editado.docx`,
      format: 'docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 1024,
      downloadUrl: `/api/agent/artifact/art-${id}`,
    },
  });
  Module._load = function patched(request, parent, isMain) {
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => true,
        tryGenerateSourcePreservingDocumentEdit: async () => ({
          batch: true,
          content: 'Afirmación de éxito total que no debe usarse para un lote parcial.',
          results: [
            makeResult('valid', { passed: true }),
            makeResult('invalid', { passed: false, ok: true, reason: 'semantic_check_failed' }),
          ],
        }),
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'edita todos los documentos y conserva el original',
      history: [],
      res,
      toolContext: { userId: 'u1', chatId: 'c1', fileIds: ['f-valid', 'f-invalid'], prisma: {} },
      toolsOverride: [{
        name: 'document_edit',
        description: 'edit',
        parameters: { type: 'object', properties: { instruction: { type: 'string' } } },
        execute: async () => ({ ok: true }),
      }],
    });

    assert.equal(llmCalls, 0);
    assert.equal(result.stoppedReason, 'source_preserving_document_edit');
    assert.deepEqual(result.artifacts.map((artifact) => artifact.id), ['art-valid']);
    assert.equal(result.artifacts[0].validation.passed, true);
    assert.deepEqual(
      frames().filter((frame) => frame?.type === 'file_artifact').map((frame) => frame.artifact.id),
      ['art-valid'],
    );
    assert.match(result.finalAnswer, /No entregué 1 archivo/);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

test('runAgenticChat source-preserving validation failure ends honestly without LLM fallback or artifacts', async () => {
  let llmCalls = 0;
  const openai = {
    chat: { completions: { create: async () => { llmCalls += 1; return finalizeMessage('regenerated'); } } },
  };
  const { res, frames } = makeFakeRes();
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => true,
        tryGenerateSourcePreservingDocumentEdit: async () => ({
          content: 'Listo, supuesto éxito que no debe salir.',
          validation: { passed: false, ok: true, reason: 'requested_change_not_verified' },
          artifact: {
            id: 'art-invalid-only',
            filename: 'informe-editado.docx',
            format: 'docx',
            mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            sizeBytes: 1000,
            downloadUrl: '/api/agent/artifact/art-invalid-only',
          },
        }),
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'cambia solo el título y devuelve el mismo Word',
      history: [],
      res,
      toolContext: { userId: 'u1', chatId: 'c1', fileIds: ['f1'], prisma: {} },
      toolsOverride: [{
        name: 'document_edit',
        description: 'edit',
        parameters: { type: 'object', properties: { instruction: { type: 'string' } } },
        execute: async () => ({ ok: true }),
      }],
    });

    assert.equal(llmCalls, 0, 'validation failure must not fall through to the LLM loop');
    assert.equal(result.stoppedReason, 'source_preserving_document_validation_failed');
    assert.deepEqual(result.artifacts, []);
    assert.equal(frames().some((frame) => frame?.type === 'file_artifact'), false);
    assert.match(result.finalAnswer, /no generé un documento sustituto/i);
    assert.equal(frames().some((frame) => /supuesto éxito/.test(String(frame?.content || ''))), false);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

test('runAgenticChat precision ambiguity ends without model fallback, tools, or artifacts', async () => {
  let llmCalls = 0;
  let toolCalls = 0;
  const { res, frames } = makeFakeRes();
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => true,
        tryGenerateSourcePreservingDocumentEdit: async () => {
          throw Object.assign(new Error('Encontré 3 coincidencias. Indica el párrafo; el original se conserva.'), { code: 'DOCX_EDIT_AMBIGUOUS' });
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai: { chat: { completions: { create: async () => { llmCalls += 1; return finalizeMessage('must not regenerate'); } } } },
      model: 'gpt-4o-mini', userQuery: 'reemplaza "a" por "á" en el mismo Word', history: [], res,
      toolContext: { userId: 'u1', chatId: 'c1', fileIds: ['f1'], prisma: {} },
      toolsOverride: [{ name: 'document_edit', description: 'edit', parameters: { type: 'object', properties: {} },
        execute: async () => { toolCalls += 1; return { ok: true }; } }],
    });
    assert.equal(llmCalls, 0);
    assert.equal(toolCalls, 0);
    assert.equal(result.stoppedReason, 'source_preserving_document_edit_failed');
    assert.deepEqual(result.artifacts, []);
    assert.match(result.finalAnswer, /3 coincidencias/);
    assert.equal(frames().some((frame) => frame?.type === 'file_artifact'), false);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

test('runAgenticChat forces document_edit after a non-provider runner failure on attachment edit turns', async () => {
  let firstArgs = null;
  let calls = 0;
  const openai = {
    chat: {
      completions: {
        create: async (args) => {
          calls += 1;
          if (!firstArgs) firstArgs = args;
          if (calls === 1) {
            return toolCallMessage('document_edit', { instruction: 'cambia el título' }, 'call_edit');
          }
          return finalizeMessage('Listo, aquí está el archivo editado.');
        },
      },
    },
  };
  const { res } = makeFakeRes();
  // Bypass the pre-loop by making isSourcePreservingEditRequest return false
  // while isDocumentEditRequest still matches (via the real detector on the
  // userQuery). A verification failure can continue with the same selected
  // model; a provider failure must stop instead.
  const Module = require('module');
  const originalLoad = Module._load;
  const realAgentRunner = require('../src/services/agent-runner');
  Module._load = function patched(request, parent, isMain) {
    if (request === './agent-runner' || request.endsWith('/agent-runner')) {
      return {
        ...realAgentRunner,
        executeAgentRunnerTurn: async () => ({
          ok: false,
          skipped: false,
          artifacts: [],
          stoppedReason: 'verification_failed',
        }),
        hasConversationArtifacts: async () => false,
      };
    }
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => false,
        tryGenerateSourcePreservingDocumentEdit: async () => null,
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      provider: 'OpenAI',
      userQuery: 'edita el documento adjunto: cambia el título a Informe Final',
      history: [],
      res,
      toolContext: {
        userId: 'u1',
        chatId: 'c1',
        fileIds: ['f1'],
        prisma: {},
      },
      toolsOverride: [
        {
          name: 'document_edit',
          description: 'edit attached document',
          parameters: {
            type: 'object',
            properties: { instruction: { type: 'string' } },
            required: ['instruction'],
          },
          execute: async () => ({
            ok: true,
            engine: 'in-process',
            edited: [{ filename: 'x.docx', downloadUrl: '/a', sizeBytes: 1, valid: true }],
            summary: 'editado',
          }),
        },
        {
          name: 'create_document',
          description: 'create a NEW document',
          parameters: {
            type: 'object',
            properties: { filename: { type: 'string' } },
          },
          execute: async () => ({ ok: true }),
        },
        {
          name: 'docintel_analyze',
          description: 'analyze attached docs',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
        {
          name: 'docintel_retrieve',
          description: 'retrieve doc evidence',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        },
      ],
    });
    assert.ok(firstArgs, 'the model must be called at least once when pre-loop no-ops');
    assert.equal(
      firstArgs.tool_choice?.function?.name,
      'document_edit',
      'first step must force document_edit for attachment edit turns',
    );
    const toolNames = (firstArgs.tools || []).map((t) => t.function?.name || t.name);
    assert.ok(toolNames.includes('document_edit'));
    assert.ok(
      !toolNames.includes('create_document'),
      'create_document must be dropped so the model cannot regenerate a new file',
    );
    assert.ok(
      !toolNames.includes('docintel_analyze') && !toolNames.includes('docintel_retrieve'),
      'docintel must be dropped so weak models cannot "analyze" instead of editing',
    );
    const system = firstArgs.messages.find((m) => m.role === 'system')?.content || '';
    assert.match(system, /EDITAR el documento que ADJUNTO/);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

test('runAgenticChat does not switch pipelines after E_PROVIDER on an attachment edit', async () => {
  // The picked model's provider HAS a key: the runner's upstream E_PROVIDER
  // keeps the loop's own copy.
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-live-looking-openai-key';
  try {
    let modelCalls = 0;
    let editCalls = 0;
    const { res, frames } = makeFakeRes();
    await withStubbedAgentRunner({
      executeAgentRunnerTurn: async () => ({
        ok: false,
        skipped: false,
        artifacts: [],
        stoppedReason: 'E_PROVIDER',
        errorMessage: 'El modelo seleccionado no está disponible.',
      }),
    }, async (fresh) => {
      const result = await fresh.runAgenticChat({
        openai: { chat: { completions: { create: async () => {
          modelCalls += 1;
          return finalizeMessage('must not run');
        } } } },
        model: 'gpt-4o-mini',
        provider: 'OpenAI',
        userQuery: 'edita el documento adjunto: cambia el título a Informe Final',
        history: [],
        res,
        toolContext: { userId: 'u1', chatId: 'c1', fileIds: ['f1'] },
        toolsOverride: [{
          name: 'document_edit',
          description: 'edit attached document',
          parameters: { type: 'object', properties: {} },
          execute: async () => { editCalls += 1; return { ok: true }; },
        }],
      });
      assert.equal(modelCalls, 0);
      assert.equal(editCalls, 0);
      assert.deepEqual(result.artifacts, []);
      // The visible text is the loop's exact cause (owner policy), without a
      // raw «E_PROVIDER:» prefix; the code stays structured in stoppedReason.
      assert.equal(result.finalAnswer, 'No pude generar el documento. El modelo seleccionado no está disponible.');
      assert.doesNotMatch(result.finalAnswer, /E_PROVIDER/);
      assert.equal(String(frames().filter((frame) => frame?.replace).pop()?.content || ''), result.finalAnswer);
    });
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test('runAgenticChat: a picked model without a connection names the model and «no está configurada»', async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const { res, frames } = makeFakeRes();
    await withStubbedAgentRunner({
      // The runner's preflight: no key for the picked model's provider.
      executeAgentRunnerTurn: async () => ({
        ok: false,
        skipped: true,
        artifacts: [],
        stoppedReason: 'E_PROVIDER',
        errorMessage: 'El modelo seleccionado no está disponible. Reintenta o elige otro modelo.',
      }),
    }, async (fresh) => {
      const result = await fresh.runAgenticChat({
        openai: { chat: { completions: { create: async () => finalizeMessage('must not run') } } },
        model: 'gpt-4o-mini',
        provider: 'OpenAI',
        userQuery: 'edita el documento adjunto: cambia el título a Informe Final',
        history: [],
        res,
        toolContext: { userId: 'u1', chatId: 'c1', fileIds: ['f1'] },
        toolsOverride: [{
          name: 'document_edit',
          description: 'edit attached document',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ ok: true }),
        }],
      });
      assert.equal(
        result.finalAnswer,
        'No pude generar el documento. GPT-4o Mini no pudo responder: su conexión no está configurada. No cambié de modelo; elige otro en el selector o inténtalo más tarde.',
      );
      assert.doesNotMatch(result.finalAnswer, /gpt-4o-mini|E_PROVIDER|OpenRouter/);
      assert.equal(String(frames().filter((frame) => frame?.replace).pop()?.content || ''), result.finalAnswer);
    });
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test('turnPolicy observe mode attaches summary without changing behaviour', async () => {
  const cognitiveMetrics = require('../src/services/cognitive-metrics');
  const turnPolicy = require('../src/services/turn-policy');
  cognitiveMetrics.reset();
  const { res, frames } = makeFakeRes();
  const openai = makeFakeOpenAI([finalizeMessage('ok shadow')]);
  const policy = turnPolicy.buildTurnPolicy({
    model: 'gpt-4o-mini',
    provider: 'OpenAI',
    toolCallMode: 'native',
    routing: { shouldRunAgentic: true },
    capabilities: { toolCallMode: 'native' },
  });
  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'gpt-4o-mini',
    provider: 'OpenAI',
    userQuery: 'busca fuentes recientes sobre Prisma migrate',
    history: [],
    res,
    toolCallMode: 'native',
    turnPolicy: policy,
    toolsOverride: [{
      name: 'finalize',
      description: 'finalize',
      parameters: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] },
      execute: async ({ answer }) => ({ answer }),
    }],
  });
  assert.match(String(result.finalAnswer || ''), /ok shadow/);
  const snap = cognitiveMetrics.snapshot();
  assert.equal(snap.turnPolicy.total, 1);
  let foundPolicy = null;
  for (const frame of frames()) {
    if (!frame || typeof frame.content !== 'string') continue;
    const match = frame.content.match(/```agent-task-state\n([\s\S]*?)\n```/);
    if (!match) continue;
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed?.meta?.runtime?.turnPolicy) {
        foundPolicy = parsed.meta.runtime.turnPolicy;
        break;
      }
    } catch {
      // keep scanning
    }
  }
  assert.ok(foundPolicy, 'sentinel should include turnPolicy summary');
  assert.equal(foundPolicy.toolCallMode, 'native');
  assert.equal(foundPolicy.shouldRunAgentic, true);
  cognitiveMetrics.reset();
});

// ── F1 hardening: claimed document turns NEVER fall through to the ──────
// generic pipeline when the AgentRunner cannot deliver a file.

function withStubbedAgentRunner(overrides, fn) {
  const realAgentRunner = require('../src/services/agent-runner');
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === './agent-runner' || request.endsWith('/agent-runner')) {
      return { ...realAgentRunner, ...overrides };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  const restore = () => {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  };
  return fn(fresh).finally(restore);
}

test('runAgenticChat: "crea una ppt … celeste" + runner 402 → honest error, LLM loop NEVER runs', async () => {
  let llmCalls = 0;
  let createDocumentCalls = 0;
  const openai = {
    chat: {
      completions: {
        create: async () => {
          llmCalls += 1;
          return finalizeMessage('should-not-run');
        },
      },
    },
  };
  const { res, frames } = makeFakeRes();
  await withStubbedAgentRunner({
    executeAgentRunnerTurn: async () => ({
      ok: false,
      skipped: false,
      summary: '',
      artifacts: [],
      steps: [],
      stoppedReason: 'llm_402',
      errorMessage: 'This request requires more credits… can only afford 694.',
    }),
    hasConversationArtifacts: async () => false,
  }, async (fresh) => {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'crea una ppt del embarazo de color celeste la ppt',
      history: [],
      res,
      toolContext: { userId: 'u1', chatId: 'c1', fileIds: [], prisma: {} },
      toolsOverride: [{
        name: 'create_document',
        description: 'create a NEW document (generic pipeline entry)',
        parameters: { type: 'object', properties: { filename: { type: 'string' } } },
        execute: async () => {
          createDocumentCalls += 1;
          return { ok: true };
        },
      }],
    });
    assert.equal(llmCalls, 0, 'the LLM loop must never run for a claimed create-doc turn without a runner file');
    assert.equal(createDocumentCalls, 0, 'create_document (generic pipeline) must never be reachable');
    assert.equal(result.stoppedReason, 'agent_runner_failed');
    assert.match(result.finalAnswer, /créditos/);
    assert.match(result.finalAnswer, /402/);
    assert.match(result.finalAnswer, /plantilla genérica/);
    assert.equal(fresh.isHandledAgenticChatResult(result), true, 'the honest error must not fall back to the plain stream');
    const last = frames().filter((f) => f && f.replace).pop();
    assert.match(String(last?.content || ''), /plantilla genérica/);
  });
});

test('runAgenticChat: style follow-up "ponlas todas de color celeste" + runner no_llm → honest error, no loop', async () => {
  let llmCalls = 0;
  const openai = {
    chat: {
      completions: {
        create: async () => {
          llmCalls += 1;
          return finalizeMessage('should-not-run');
        },
      },
    },
  };
  const { res } = makeFakeRes();
  await withStubbedAgentRunner({
    executeAgentRunnerTurn: async () => ({
      ok: false,
      skipped: true,
      summary: '',
      artifacts: [],
      steps: [],
      stoppedReason: 'no_llm',
    }),
    hasConversationArtifacts: async () => true,
  }, async (fresh) => {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'ponlas todas de color celeste',
      history: [],
      res,
      toolContext: { userId: 'u1', chatId: 'c1', fileIds: [], prisma: {} },
      toolsOverride: [],
    });
    assert.equal(llmCalls, 0);
    assert.equal(result.stoppedReason, 'agent_runner_failed');
    assert.match(result.finalAnswer, /modelo de IA/);
    assert.match(result.finalAnswer, /plantilla genérica/);
  });
});

test('runAgenticChat: claimed EDIT turn with files keeps the surgical loop when the runner fails', async () => {
  // "edita … cambia el título" + attached file claims the runner via
  // WORK_RE + files, but it is NOT runner-only: when the runner cannot
  // deliver, the forced document_edit path must still be able to edit the
  // user's REAL file (it never touches the generic pipeline).
  let llmCalls = 0;
  const openai = {
    chat: {
      completions: {
        create: async () => {
          llmCalls += 1;
          return finalizeMessage('Listo, edité el documento.');
        },
      },
    },
  };
  const { res } = makeFakeRes();
  const realAgentRunner = require('../src/services/agent-runner');
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === './agent-runner' || request.endsWith('/agent-runner')) {
      return {
        ...realAgentRunner,
        executeAgentRunnerTurn: async () => ({
          ok: false,
          skipped: false,
          summary: '',
          artifacts: [],
          steps: [],
          stoppedReason: 'llm_402',
          errorMessage: '402',
        }),
        hasConversationArtifacts: async () => false,
      };
    }
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => false,
        tryGenerateSourcePreservingDocumentEdit: async () => null,
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'edita el documento adjunto: cambia el título a Informe Final',
      history: [],
      res,
      toolContext: { userId: 'u1', chatId: 'c1', fileIds: ['f1'], prisma: {} },
      toolsOverride: [{
        name: 'document_edit',
        description: 'edit attached document',
        parameters: { type: 'object', properties: { instruction: { type: 'string' } }, required: ['instruction'] },
        execute: async () => ({ ok: true }),
      }],
    });
    assert.ok(llmCalls >= 1, 'edit turns must keep the surgical document_edit loop');
    assert.notEqual(result.stoppedReason, 'agent_runner_failed');
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

test('buildChatFinalizeProfile: read-only summary over an attached doc waives the docintel/rag hard gate', () => {
  const available = new Set(['docintel_analyze', 'rag_retrieve', 'web_search']);
  const profile = agenticStream._internal.buildChatFinalizeProfile({
    userQuery: 'dame un resumen en un solo párrafo',
    fileIds: ['f1'],
    fileMetadata: [{ id: 'f1', mimeType: 'application/pdf', name: 'tesis.pdf' }],
    availableToolNames: available,
  });
  assert.ok(!profile.requiredTools.includes('docintel_analyze'),
    'summary turns must not hard-require docintel_analyze');
  assert.ok(!profile.requiredTools.includes('rag_retrieve'),
    'summary turns must not hard-require rag_retrieve');
});

test('buildChatFinalizeProfile: non-read-only attachment turns keep the docintel/rag gate', () => {
  const available = new Set(['docintel_analyze', 'rag_retrieve', 'web_search']);
  const profile = agenticStream._internal.buildChatFinalizeProfile({
    userQuery: 'usa el documento adjunto para preparar la propuesta',
    fileIds: ['f1'],
    fileMetadata: [{ id: 'f1', mimeType: 'application/pdf', name: 'tesis.pdf' }],
    availableToolNames: available,
  });
  assert.ok(profile.requiredTools.includes('docintel_analyze'),
    'non-read-only doc turns keep the private-context gate');
  assert.ok(profile.requiredTools.includes('rag_retrieve'),
    'non-read-only doc turns keep the private-context gate');
});

test('buildChatFinalizeProfile: read-only waiver never unlocks side-effect gates', () => {
  const available = new Set(['docintel_analyze', 'rag_retrieve', 'create_document', 'verify_artifact']);
  const profile = agenticStream._internal.buildChatFinalizeProfile({
    userQuery: 'crea un pdf con el resumen del documento',
    fileIds: ['f1'],
    fileMetadata: [{ id: 'f1', mimeType: 'application/pdf', name: 'tesis.pdf' }],
    availableToolNames: available,
  });
  assert.ok(profile.requiredTools.includes('create_document'),
    'deliverable turns must still require create_document');
});

test('runAgenticChat: an interrupted document editor never falls through to the loop or echoes the document', async () => {
  let llmCalls = 0;
  const { res, body } = makeFakeRes();
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => true,
        tryGenerateSourcePreservingDocumentEdit: async () => { throw new Error('Request was aborted.'); },
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai: { chat: { completions: { create: async () => { llmCalls += 1; return finalizeMessage('tiene la facultad de evaluar cada una de las preguntas'); } } } },
      model: 'grok-4.6', userQuery: 'EN EL MISMO WORD QIERO QUE AGREGES COMENTARIOS EN OBSERVACIONES PORFVAOR', history: [], res,
      toolContext: { userId: 'u1', chatId: 'c1', fileIds: ['f1'], prisma: {} },
      toolsOverride: [{ name: 'document_edit', description: 'edit', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) }],
    });
    assert.equal(llmCalls, 0);
    assert.equal(result.stoppedReason, 'source_preserving_document_edit_failed');
    assert.match(result.finalAnswer, /se interrumpió/);
    assert.deepEqual(result.artifacts, []);
    assert.match(body(), /se interrumpió/);
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

// ── Live progress of the loop (stream-design A.5) ──────────────────────────

function lastSentinelState(frames) {
  let state = null;
  for (const frame of frames) {
    const content = typeof frame?.content === 'string' ? frame.content : '';
    const match = content.match(/```agent-task-state\n([^\n]+)\n```/);
    if (match) state = JSON.parse(match[1]);
  }
  return state;
}

function allSentinelStates(frames) {
  return frames.map((frame) => {
    const content = typeof frame?.content === 'string' ? frame.content : '';
    const match = content.match(/```agent-task-state\n([^\n]+)\n```/);
    return match ? JSON.parse(match[1]) : null;
  }).filter(Boolean);
}

test('live progress: planning step, timed decide steps, agent_step stage frames and tickers that never leak', { timeout: 5000 }, async () => {
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const tickers = new Map();
  global.setTimeout = function trackedSetTimeout(fn, ms, ...rest) {
    const handle = realSetTimeout(fn, ms, ...rest);
    if (ms === 12000 || ms === 30000) tickers.set(handle, { ms, fn, handle, cleared: false, fired: false });
    return handle;
  };
  global.clearTimeout = function trackedClearTimeout(handle) {
    const entry = tickers.get(handle);
    if (entry) entry.cleared = true;
    return realClearTimeout(handle);
  };
  const progressLog = [];
  const progress = {
    protocol: 2,
    enabled: true,
    begin(phase, label, opts = {}) {
      const row = { phase, label, tool: opts.tool, detail: opts.detail, updates: [], result: null };
      progressLog.push(row);
      return {
        update(u) { row.updates.push(u); },
        done(l, o = {}) { row.result = { status: 'done', label: l, ...o }; },
        fail(l, o = {}) { row.result = { status: 'error', label: l, ...o }; },
      };
    },
  };
  try {
    let calls = 0;
    let firstCallStarted;
    const firstCall = new Promise(resolve => { firstCallStarted = resolve; });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const openai = {
      chat: {
        completions: {
          create: async (args) => {
            // The finalize-guard reviewer (no tools param): approve.
            if (!args || !args.tools) return { choices: [{ message: { role: 'assistant', content: '{"pass": true}' } }] };
            calls += 1;
            if (calls === 1) {
              firstCallStarted();
              await gate;
              return toolCallMessage('web_search', { query: 'precio del cobre 2026' }, 'call_s1');
            }
            return finalizeMessage('El cobre cotiza alto según reuters.com y bbc.com.');
          },
        },
      },
    };
    const { res, frames } = makeFakeRes();
    const run = agenticStream.runAgenticChat({
      openai,
      model: 'deepseek-v4-pro',
      userQuery: 'explícame qué es el cobre',
      history: [],
      res,
      maxSteps: 5,
      progress,
      contextTokens: 12400,
      toolsOverride: [{
        name: 'web_search',
        description: 'Search the web.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
        execute: async () => ({
          results: [
            { url: 'https://www.reuters.com/a', title: 'a' },
            { url: 'https://bbc.com/b', title: 'b' },
            { url: 'https://reuters.com/c', title: 'c' },
          ],
        }),
      }],
    });
    // Wait for the observed model boundary, not an arbitrary count of event-loop turns.
    // This retains all progress assertions and fails if the run ends first.
    await Promise.race([firstCall, run.then(() => { throw new Error('Run ended before its first model call'); })]);
    assert.equal(calls, 1, 'the first model call is in flight');

    const first = allSentinelStates(frames())[0];
    assert.equal(first.steps[0].id, 'agentic-start');
    assert.equal(first.steps[0].label, 'Planificando cómo responder');
    assert.equal(typeof first.steps[0].startedAt, 'number');
    assert.equal(first.steps[0].detail, 'DeepSeek V4 Pro');

    const planning = lastSentinelState(frames()).steps[0];
    // The route's prompt size is not the loop's own prompt: not quoted.
    assert.match(planning.detail, /^paso 1 de 5 · DeepSeek V4 Pro · \d+ herramientas disponibles$/);

    // The model is silent: the 12 s ticker tells a fact, not a canned phrase.
    const pending = [...tickers.values()].filter((t) => !t.cleared);
    assert.deepEqual(pending.map((t) => t.ms).sort(), [12000, 30000]);
    // Fire them now (as the event loop would at 12 s / 30 s).
    const fire = (t) => { realClearTimeout(t.handle); t.fired = true; t.fn(); };
    fire(pending.find((t) => t.ms === 12000));
    assert.equal(lastSentinelState(frames()).steps[0].detail, 'DeepSeek V4 Pro sin respuesta todavía · paso 1 de 5');
    fire(pending.find((t) => t.ms === 30000));
    assert.match(lastSentinelState(frames()).steps[0].detail, /^Tarda más de lo habitual · límite del paso \d+ s$/);

    release();
    const result = await run;
    assert.equal(result.stoppedReason, 'finalized');

    const final = lastSentinelState(frames());
    const start = final.steps.find((s) => s.id === 'agentic-start');
    assert.equal(start.status, 'done');
    assert.ok(start.endedAt >= start.startedAt);
    assert.match(start.detail, /^Decidió en .+: buscar en la web$/);
    const tool = final.steps.find((s) => s.id === 'step-1-0');
    assert.equal(tool.status, 'done');
    assert.equal(typeof tool.startedAt, 'number');
    assert.ok(tool.endedAt >= tool.startedAt);
    assert.equal(tool.detail, '3 resultados · 2 dominios');
    const decide = final.steps.find((s) => /-decide$/.test(s.id));
    assert.ok(decide, 'the second model call is its own step');
    assert.equal(decide.label, 'Decidiendo el siguiente paso');
    assert.equal(decide.status, 'done');
    assert.ok(decide.startedAt && decide.endedAt >= decide.startedAt);
    assert.match(decide.detail, /^Listo en /);

    const stageFrames = frames().filter((f) => f.type === 'stage' && f.tool === 'web_search');
    assert.equal(stageFrames.length, 1);
    assert.equal(stageFrames[0].phase, 'agent_step');
    assert.equal(Object.prototype.hasOwnProperty.call(stageFrames[0], 'callId'), false);

    const modelRows = progressLog.filter((row) => row.phase === 'agent_model');
    // A 50-char answer is not reviewed (the verifier's fast path): no row
    // claims a «Verificación superada» that never ran.
    assert.deepEqual(modelRows.map((row) => row.label), [
      'Planificando cómo responder',
      'Decidiendo el siguiente paso',
    ]);
    assert.ok(modelRows.every((row) => row.tool === 'model' && row.result && row.result.status === 'done'));
    assert.equal(final.steps.some((s) => /-verify-\d+$/.test(s.id)), false);
    assert.ok(modelRows[0].updates.some((u) => u.detail === 'DeepSeek V4 Pro sin respuesta todavía · paso 1 de 5'));
    for (const row of progressLog) {
      assert.doesNotMatch(`${row.label} ${row.detail || ''}`, /deepseek-v4-pro|openrouter/i);
    }

    assert.ok(tickers.size >= 4, 'two tickers per model call');
    assert.ok([...tickers.values()].every((t) => t.cleared || t.fired), 'no ticker survives the run');
  } finally {
    global.setTimeout = realSetTimeout;
    global.clearTimeout = realClearTimeout;
  }
});

test('live progress: a failed tool step says why by category; a short answer gets no verification row', async () => {
  const step = toolCallMessage('read_url', { url: 'https://example.com/lento' }, 'call_r1');
  step.choices[0].message.content = 'Plan privado de prueba para la operación';
  const openai = makeFakeOpenAI([
    step,
    finalizeMessage('No pude leer la página; esto es lo que sé.'),
  ]);
  const { res, frames } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'deepseek-v4-flash',
    userQuery: 'lee https://example.com/lento y resume',
    history: [],
    res,
    maxSteps: 4,
    progress: { protocol: 2, enabled: true, begin: () => ({ update() {}, done() {}, fail() {} }) },
    toolsOverride: [{
      name: 'read_url',
      description: 'Read a URL.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
        additionalProperties: false,
      },
      execute: async () => { throw new Error('fetch timed out after 15000ms (sk-hidden)'); },
    }],
  });
  assert.ok(result.finalAnswer);
  const final = lastSentinelState(frames());
  const failed = final.steps.find((s) => s.id === 'step-1-0');
  assert.equal(failed.status, 'error');
  assert.equal(failed.detail, 'Error: tiempo agotado');
  assert.ok(failed.endedAt >= failed.startedAt);
  // The answer is too short to be reviewed: nothing was verified, so no
  // verification step is shown.
  assert.equal(final.steps.some((s) => /-verify-\d+$/.test(s.id)), false);
  assert.doesNotMatch(JSON.stringify(final.steps.map((s) => s.detail || '')), /sk-hidden/);
  const trace = JSON.stringify(frames());
  assert.ok(!trace.includes('Plan privado de prueba'), 'the model draft is not a public status');
  assert.ok(!trace.includes('sk-hidden'), 'the public status must not copy raw exception text');
});

test('live progress: a reviewed answer shows the verification step, which the review really ran', async () => {
  let reviews = 0;
  const longAnswer = 'El cobre es un metal de transición muy buen conductor eléctrico y térmico. '.repeat(6);
  const openai = {
    chat: {
      completions: {
        create: async (args) => {
          if (!args || !args.tools) { reviews += 1; return { choices: [{ message: { role: 'assistant', content: '{"pass": true}' } }] }; }
          return finalizeMessage(longAnswer);
        },
      },
    },
  };
  const rows = [];
  const progress = {
    protocol: 2,
    enabled: true,
    begin(phase, label, opts = {}) {
      const row = { phase, label, tool: opts.tool, result: null };
      rows.push(row);
      return { update() {}, done(l) { row.result = { status: 'done', label: l }; }, fail(l) { row.result = { status: 'error', label: l }; } };
    },
  };
  const { res, frames } = makeFakeRes();
  const result = await agenticStream.runAgenticChat({
    openai,
    model: 'deepseek-v4-pro',
    userQuery: 'explícame con detalle qué es el cobre y para qué se usa',
    history: [],
    res,
    maxSteps: 3,
    progress,
    toolsOverride: [],
  });
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(reviews, 1, 'the reviewer really ran');
  const verifyRow = rows.find((r) => r.tool === 'verify');
  assert.ok(verifyRow, 'the real check is a visible row');
  assert.deepEqual(verifyRow.result, { status: 'done', label: 'Verificación superada' });
  const verifyStep = lastSentinelState(frames()).steps.find((s) => /-verify-\d+$/.test(s.id));
  assert.equal(verifyStep.label, 'Verificación superada');
});

test('live progress off (stale tab / kill switch): the loop keeps the previous timeline', async () => {
  for (const progress of [null, { protocol: 1, enabled: true, begin: () => { throw new Error('no rows on protocol 1'); } }, { protocol: 1, enabled: false, begin: () => { throw new Error('killed'); } }]) {
    const openai = makeFakeOpenAI([
      toolCallMessage('read_url', { url: 'https://example.com/private/path?token=SECRET' }, 'call_r1'),
      finalizeMessage('Resumen breve de la página.'),
    ]);
    const { res, frames } = makeFakeRes();
    const result = await agenticStream.runAgenticChat({
      openai,
      model: 'deepseek-v4-pro',
      userQuery: 'lee https://example.com/private/path y resume',
      history: [],
      res,
      maxSteps: 4,
      progress,
      toolsOverride: [{
        name: 'read_url',
        description: 'Read a URL.',
        parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
        execute: async () => ({ text: 'contenido' }),
      }],
    });
    assert.ok(result.finalAnswer);
    const states = allSentinelStates(frames());
    assert.equal(states[0].steps[0].label, 'Analizando la pregunta', 'legacy first step');
    const final = lastSentinelState(frames());
    assert.equal(final.steps.some((s) => /-decide$|-verify-\d+$/.test(String(s.id))), false, 'no decide / verify steps');
    const stage = frames().find((f) => f.type === 'stage' && f.tool === 'read_url');
    assert.ok(stage);
    assert.equal(Object.prototype.hasOwnProperty.call(stage, 'phase'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(stage, 'detail'), false);
  }
});

test('live progress: a tool URL shows its domain only — never a path, token or OAuth code', async () => {
  const openai = makeFakeOpenAI([
    toolCallMessage('web_fetch', { url: 'https://docs.example.org/reset/abc123?token=SECRET&code=OAUTHCODE&state=S' }, 'call_w1'),
    toolCallMessage('web_search', { query: 'estado de https://intranet.example.com/private/doc?sig=SIGNED123 hoy' }, 'call_w2'),
    finalizeMessage('Listo.'),
  ]);
  const { res, frames } = makeFakeRes();
  await agenticStream.runAgenticChat({
    openai,
    model: 'deepseek-v4-pro',
    userQuery: 'revisa ese enlace y busca su estado',
    history: [],
    res,
    maxSteps: 5,
    progress: { protocol: 2, enabled: true, begin: () => ({ update() {}, done() {}, fail() {} }) },
    toolsOverride: [
      {
        name: 'web_fetch',
        description: 'Fetch a URL.',
        parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
        execute: async () => ({ text: 'ok' }),
      },
      {
        name: 'web_search',
        description: 'Search.',
        parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
        execute: async () => ({ results: [] }),
      },
    ],
  });
  const final = lastSentinelState(frames());
  const fetchStep = final.steps.find((s) => s.id === 'step-1-0');
  assert.equal(fetchStep.detail, 'docs.example.org');
  const stageFrames = frames().filter((f) => f.type === 'stage');
  assert.equal(stageFrames.find((f) => f.tool === 'web_fetch').detail, 'docs.example.org');
  const everything = JSON.stringify([stageFrames.map((f) => f.detail || ''), final.steps.map((s) => s.detail || '')]);
  assert.doesNotMatch(everything, /SECRET|OAUTHCODE|abc123|SIGNED123|\/reset\/|\/private\//);
});

test('live progress: a failed model call names the model and the exact cause', async () => {
  const openai = {
    chat: { completions: { create: async () => { throw Object.assign(new Error('Insufficient Balance org_secret_7'), { status: 402 }); } } },
  };
  const { res, frames } = makeFakeRes();
  const rows = [];
  try {
    await agenticStream.runAgenticChat({
      openai,
      model: 'deepseek-v4-pro',
      userQuery: 'explícame qué es el cobre en detalle',
      history: [],
      res,
      maxSteps: 3,
      recordProviderFailures: false,
      progress: {
        protocol: 2,
        enabled: true,
        begin(phase, label) {
          const row = { phase, label, result: null };
          rows.push(row);
          return { update() {}, done(l, o) { row.result = { status: 'done', ...(o || {}) }; }, fail(l, o) { row.result = { status: 'error', ...(o || {}) }; } };
        },
      },
    });
  } catch (_) { /* a dry provider may end the run: the timeline is what matters */ }
  const start = allSentinelStates(frames()).map((st) => st.steps.find((s) => s.id === 'agentic-start')).filter(Boolean).pop();
  assert.equal(start.status, 'error');
  assert.equal(start.detail, 'DeepSeek V4 Pro no tiene saldo en su proveedor');
  const failedRow = rows.find((r) => r.result && r.result.status === 'error');
  assert.equal(failedRow.result.detail, 'DeepSeek V4 Pro no tiene saldo en su proveedor');
  // The timeline (sentinel steps, stage frames, progress rows) never carries
  // the provider's own error text.
  const timeline = JSON.stringify([
    allSentinelStates(frames()).map((st) => st.steps),
    frames().filter((f) => f.type === 'stage'),
    rows,
  ]);
  assert.doesNotMatch(timeline, /org_secret_7|Insufficient/);
});

test('shouldUseAgenticChat routes image edit / reference turns with an attached picture into the loop', () => {
  const image = [{ mimeType: 'image/png' }];
  for (const prompt of [
    'quítale el fondo',
    'hazla vertical',
    'mejora la calidad',
    'genera una imagen como esta pero con fondo azul',
    'crea un banner con este logo',
  ]) {
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt, files: image }), true, prompt);
  }
  // Vision Q&A over the picture stays on the plain stream.
  for (const prompt of ['describe esta imagen', '¿qué ves en esta foto?', 'lee el texto de esta imagen', 'traduce esta foto']) {
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt, files: image }), false, prompt);
  }
  // A document attachment does not trip the image branch.
  for (const prompt of ['hazla vertical', 'mejora la calidad']) {
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt, files: [{ mimeType: 'application/pdf' }] }), false, prompt);
  }
});
