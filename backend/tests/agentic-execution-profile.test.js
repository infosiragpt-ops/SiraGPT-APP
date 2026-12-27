const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildExecutionProfile,
  buildExecutionProfilePrompt,
  classifyAttachmentKinds,
  validateFinalize,
} = require('../src/services/agents/agentic-execution-profile');

test('agentic execution profile: requires search and document verification for academic Excel tasks', () => {
  const profile = buildExecutionProfile({
    goal: 'Investiga 40 articulos cientificos reales con DOI y ponlos en Excel',
  });

  assert.equal(profile.capabilities.needsResearch, true);
  assert.equal(profile.capabilities.needsDocument, true);
  assert.equal(profile.capabilities.strictEvidence, true);
  assert.deepEqual(profile.requiredTools, ['web_search', 'create_document', 'verify_artifact']);
  assert.equal(profile.minimumToolCalls.web_search, 2);
});

test('agentic execution profile: requires document intelligence and RAG for uploaded private context', () => {
  const profile = buildExecutionProfile({
    goal: 'Dame un resumen de este documento cargado',
    fileIds: ['file_1'],
  });

  assert.equal(profile.capabilities.needsPrivateContext, true);
  assert.ok(profile.requiredTools.includes('docintel_analyze'));
  assert.ok(profile.requiredTools.includes('rag_retrieve'));

  const blocked = validateFinalize(profile, [
    { actions: [{ tool: 'docintel_analyze', observation: { ok: true } }] },
  ]);
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.missingTools, ['rag_retrieve']);
});

test('agentic execution profile: document source wording does not trigger web research', () => {
  const profile = buildExecutionProfile({
    goal: 'Usando los documentos adjuntos, calcula cifras y dame fuentes por documento.',
    fileIds: ['file_docx', 'file_pdf'],
    fileMetadata: [
      { id: 'file_docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'informe.docx' },
      { id: 'file_pdf', mimeType: 'application/pdf', name: 'riesgos.pdf' },
    ],
  });

  assert.equal(profile.capabilities.needsPrivateContext, true);
  assert.equal(profile.capabilities.needsResearch, false);
  assert.ok(profile.requiredTools.includes('docintel_analyze'));
  assert.ok(profile.requiredTools.includes('rag_retrieve'));
  assert.ok(!profile.requiredTools.includes('web_search'));
});

test('agentic execution profile: explicit external research with files keeps web gate', () => {
  const profile = buildExecutionProfile({
    goal: 'Resume el documento adjunto y busca fuentes externas recientes en la web.',
    fileIds: ['file_docx'],
    fileMetadata: [{ id: 'file_docx', mimeType: 'application/pdf', name: 'informe.pdf' }],
  });

  assert.equal(profile.capabilities.needsPrivateContext, true);
  assert.equal(profile.capabilities.needsResearch, true);
  assert.ok(profile.requiredTools.includes('web_search'));
});

test('agentic execution profile: plain transcription does not force document generation', () => {
  const profile = buildExecutionProfile({
    goal: 'transcribir este archivo',
    fileIds: ['file_1'],
  });

  assert.equal(profile.capabilities.plainTranscription, true);
  assert.equal(profile.capabilities.needsPrivateContext, true);
  assert.equal(profile.capabilities.needsDocument, false);
  assert.ok(profile.requiredTools.includes('docintel_analyze'));
  assert.ok(profile.requiredTools.includes('rag_retrieve'));
  assert.ok(!profile.requiredTools.includes('create_document'));
  assert.ok(!profile.requiredTools.includes('verify_artifact'));
});

test('agentic execution profile: video generation requires generate_video, not document gates', () => {
  const profile = buildExecutionProfile({ goal: 'crea un video' });

  assert.equal(profile.capabilities.needsMedia, true);
  assert.equal(profile.capabilities.mediaKind, 'video');
  assert.equal(profile.capabilities.needsDocument, false);
  assert.ok(profile.requiredTools.includes('generate_video'));
  assert.ok(!profile.requiredTools.includes('create_document'));
  assert.ok(!profile.requiredTools.includes('verify_artifact'));

  const blocked = validateFinalize(profile, [
    { actions: [{ tool: 'finalize', observation: { answer: 'Listo.' } }] },
  ]);
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.missingTools, ['generate_video']);

  const allowed = validateFinalize(profile, [
    { actions: [{ tool: 'generate_video', observation: { ok: true, downloadUrl: '/video.mp4' } }] },
  ]);
  assert.equal(allowed.ok, true);
});

test('agentic execution profile: video ideation does not require generate_video', () => {
  const profile = buildExecutionProfile({ goal: 'necesito ideas para un video' });

  assert.equal(profile.capabilities.needsMedia, false);
  assert.ok(!profile.requiredTools.includes('generate_video'));
});

test('agentic execution profile: voice (text-to-speech) goal is not gated on document tools', () => {
  // This is the exact prompt the composer's buildVoiceGenerationGoal sends.
  // It used to trip the document detector ("Genera un archivo MP3…") and
  // require create_document + verify_artifact alongside generate_speech, so a
  // weak model that only managed generate_speech (or nothing) could never
  // satisfy the finalize gate — the breaker tripped and the user got a
  // degraded "service unavailable" answer instead of audio.
  const goal = [
    'Genera un archivo MP3 de texto a voz. Debes usar la herramienta generate_speech; no finalices solo con texto.',
    'Texto exacto a narrar:\nHola',
    'Preferencias visibles del usuario: proveedor/modelo=ElevenLabs; idioma=Spanish; acento=Neutro; estabilidad=50%; efecto=None.',
    'Si una preferencia exacta no esta disponible en el proveedor, genera el mejor audio posible con la voz multilingue disponible y explica la limitacion brevemente junto al archivo.',
  ].join('\n\n');
  const profile = buildExecutionProfile({ goal });

  assert.equal(profile.capabilities.needsMedia, true);
  assert.equal(profile.capabilities.mediaKind, 'audio');
  assert.equal(profile.capabilities.needsDocument, false);
  assert.ok(profile.requiredTools.includes('generate_speech'));
  assert.ok(!profile.requiredTools.includes('create_document'));
  assert.ok(!profile.requiredTools.includes('verify_artifact'));
  assert.ok(profile.qualityGates.some((gate) => /speechSynthesis|Web Speech API/i.test(gate)));

  // A single successful generate_speech call satisfies the gate — no
  // verify_artifact required.
  const allowed = validateFinalize(profile, [
    { actions: [{ tool: 'generate_speech', observation: { ok: true, downloadUrl: '/audio.mp3' } }] },
  ]);
  assert.equal(allowed.ok, true);
});

test('agentic execution profile: blocks finalize until required tools have succeeded', () => {
  const profile = buildExecutionProfile({
    goal: 'Investiga fuentes y crea un Word validado',
  });

  const blocked = validateFinalize(profile, [
    { actions: [{ tool: 'web_search', observation: { ok: true } }] },
  ]);
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.requiredTools, ['web_search', 'create_document', 'verify_artifact']);
  assert.deepEqual(blocked.missingTools, ['create_document', 'verify_artifact']);

  const allowed = validateFinalize(profile, [
    { actions: [{ tool: 'web_search', observation: { ok: true } }] },
    { actions: [{ tool: 'create_document', observation: { ok: true, artifactId: 'a1' } }] },
    { actions: [{ tool: 'verify_artifact', observation: { ok: true, validation: { passed: true } } }] },
  ]);
  assert.equal(allowed.ok, true);
});

test('agentic execution profile: OpenClaw autonomous software fusion requires code verification gates', () => {
  const profile = buildExecutionProfile({
    goal: 'Quiero que mejores el sofware copiando ideas de https://github.com/openclaw/openclaw/tree/v2026.5.28 y fusionarlo como agente autonomo',
  });

  assert.equal(profile.capabilities.needsCodeOrRepair, true);
  assert.equal(profile.capabilities.needsExternalRepoAdaptation, true);
  assert.equal(profile.capabilities.needsAutonomousSoftware, true);
  assert.ok(profile.requiredTools.includes('run_tests'));
  assert.ok(profile.qualityGates.some((gate) => /external repository capabilities/i.test(gate)));
  assert.ok(profile.qualityGates.some((gate) => /plan-execute-verify/i.test(gate)));
});

test('agentic execution profile: agent-runtime improvement requests trigger hardening gates', () => {
  const profile = buildExecutionProfile({
    goal: 'Sigamos mejorando los agentes del sofware para que trabajen de manera autonoma',
  });

  assert.equal(profile.capabilities.needsAgentRuntimeHardening, true);
  assert.equal(profile.capabilities.needsCodeOrRepair, true);
  assert.ok(profile.requiredTools.includes('run_tests'));
  assert.ok(profile.qualityGates.some((gate) => /agent runtime contracts/i.test(gate)));
});

test('agentic execution profile: bulk source fusion requires inventory before activation', () => {
  const profile = buildExecutionProfile({
    goal: 'Son millones de lineas de codigo que tenemos que copiar y fusionar desde OpenClaw',
  });

  assert.equal(profile.capabilities.needsBulkSourceFusion, true);
  assert.equal(profile.capabilities.needsCodeOrRepair, true);
  assert.ok(profile.requiredTools.includes('run_tests'));
  assert.ok(profile.qualityGates.some((gate) => /Inventory, attribute and rank bulk source/.test(gate)));
});

test('agentic execution profile: ordinary code copy does not require bulk source fusion', () => {
  const profile = buildExecutionProfile({
    goal: 'Copia este fragmento de codigo en la respuesta y explicalo breve',
  });

  assert.equal(profile.capabilities.needsCodeOrRepair, true);
  assert.equal(profile.capabilities.needsBulkSourceFusion, false);
  assert.ok(profile.requiredTools.includes('run_tests'));
  assert.equal(profile.qualityGates.some((gate) => /bulk source/i.test(gate)), false);
});

test('classifyAttachmentKinds: separates images from documents by mime and extension', () => {
  const kinds = classifyAttachmentKinds([
    { id: 'a', mimeType: 'image/png' },
    { id: 'b', name: 'photo.jpg' },
    { id: 'c', mimeType: 'application/pdf' },
    { id: 'd', type: 'image/webp' },
  ]);
  assert.equal(kinds.imageCount, 3);
  assert.equal(kinds.documentCount, 1);
  assert.equal(kinds.total, 4);
});

test('agentic execution profile: image-only attachment does NOT force the document-intelligence gate', () => {
  // The reported bug: a photo of a math problem + "resolver" in a thread that
  // earlier had a document was force-routed through docintel_retrieve, which
  // failed 5 times and dead-ended. Image attachments are vision content and
  // must not require docintel_analyze/rag_retrieve.
  const profile = buildExecutionProfile({
    goal: 'resolver',
    fileIds: ['file_img'],
    fileMetadata: [{ id: 'file_img', mimeType: 'image/png', name: 'math.png' }],
  });

  assert.equal(profile.capabilities.needsPrivateContext, false);
  assert.ok(!profile.requiredTools.includes('docintel_analyze'));
  assert.ok(!profile.requiredTools.includes('rag_retrieve'));

  // With no document gate, a plain finalize is allowed (vision answers it).
  const allowed = validateFinalize(profile, [
    { actions: [{ tool: 'finalize', observation: { answer: '10.375' } }] },
  ]);
  assert.equal(allowed.ok, true);
});

test('agentic execution profile: document attachment still forces docintel + rag (no regression)', () => {
  const profile = buildExecutionProfile({
    goal: 'resume esto',
    fileIds: ['file_doc'],
    fileMetadata: [{ id: 'file_doc', mimeType: 'application/pdf', name: 'tesis.pdf' }],
  });
  assert.equal(profile.capabilities.needsPrivateContext, true);
  assert.ok(profile.requiredTools.includes('docintel_analyze'));
  assert.ok(profile.requiredTools.includes('rag_retrieve'));
});

test('agentic execution profile: image + explicit private-file wording keeps the gate (photo of a doc)', () => {
  const profile = buildExecutionProfile({
    goal: 'segun el documento adjunto, que dice el primer parrafo',
    fileIds: ['file_img'],
    fileMetadata: [{ id: 'file_img', mimeType: 'image/jpeg', name: 'scan.jpg' }],
  });
  assert.equal(profile.capabilities.needsPrivateContext, true);
  assert.ok(profile.requiredTools.includes('docintel_analyze'));
});

test('agentic execution profile: missing metadata preserves legacy hasFiles behaviour', () => {
  const profile = buildExecutionProfile({ goal: 'resolver', fileIds: ['file_x'] });
  assert.equal(profile.capabilities.needsPrivateContext, true);
  assert.ok(profile.requiredTools.includes('docintel_analyze'));
});

test('validateFinalize: waives a required tool that the agent declared unavailable', () => {
  const profile = buildExecutionProfile({
    goal: 'resume este documento cargado',
    fileIds: ['file_1'],
  });
  assert.ok(profile.requiredTools.includes('docintel_analyze'));

  // No tools succeeded, but docintel_analyze is unavailable (exhausted its
  // error budget in the agent loop) → it must be waived so finalize is allowed
  // instead of dead-ending the task.
  const result = validateFinalize(profile, [], {
    unavailableTools: ['docintel_analyze', 'rag_retrieve'],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.waivedTools.sort(), ['docintel_analyze', 'rag_retrieve']);
});

test('validateFinalize: still blocks when a non-waived required tool is missing', () => {
  const profile = buildExecutionProfile({
    goal: 'resume este documento cargado',
    fileIds: ['file_1'],
  });
  const result = validateFinalize(profile, [], { unavailableTools: ['docintel_analyze'] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingTools, ['rag_retrieve']);
  assert.deepEqual(result.waivedTools, ['docintel_analyze']);
});

test('agentic execution profile: prompt exposes deterministic gates without user-specific content leakage', () => {
  const profile = buildExecutionProfile({ goal: 'Calcula Cronbach con esta tabla' });
  const prompt = buildExecutionProfilePrompt(profile);

  assert.match(prompt, /Required tools before finalize/);
  assert.match(prompt, /python_exec/);
  assert.doesNotMatch(prompt, /Calcula Cronbach/);
});

test('agentic execution profile: image edits gate on edit_image, never on a second generate_image', () => {
  const vertical = buildExecutionProfile({ goal: 'hazme la misma imagen pero en vertical' });
  assert.ok(vertical.requiredTools.includes('edit_image'));
  assert.ok(!vertical.requiredTools.includes('generate_image'));
  assert.equal(vertical.capabilities.mediaKind, 'image-edit');

  const withReference = buildExecutionProfile({ goal: 'genera una imagen como esta pero con fondo azul', hasImageAttachment: true });
  assert.ok(withReference.requiredTools.includes('edit_image'));
  assert.ok(!withReference.requiredTools.includes('generate_image'));
  const withoutReference = buildExecutionProfile({ goal: 'genera una imagen como esta pero con fondo azul' });
  assert.ok(withoutReference.requiredTools.includes('generate_image'));
  assert.ok(!withoutReference.requiredTools.includes('edit_image'));

  // Image-only attachment metadata counts as an attached image too.
  const metadataOnly = buildExecutionProfile({
    goal: 'genera una imagen como esta pero con fondo azul',
    fileIds: ['img1'],
    fileMetadata: [{ id: 'img1', mimeType: 'image/png' }],
  });
  assert.ok(metadataOnly.requiredTools.includes('edit_image'));

  const followup = buildExecutionProfile({ goal: 'ahora en azul', hasRecentImage: true });
  assert.ok(followup.requiredTools.includes('edit_image'));
  const noContext = buildExecutionProfile({ goal: 'ahora en azul' });
  assert.equal(noContext.capabilities.needsMedia, false);
  assert.ok(!noContext.requiredTools.includes('edit_image'));
  assert.ok(!noContext.requiredTools.includes('generate_image'));

  const video = buildExecutionProfile({ goal: 'crea un video de un gato' });
  assert.ok(video.requiredTools.includes('generate_video'));

  const edited = validateFinalize(vertical, [
    { actions: [{ tool: 'edit_image', observation: { ok: true, url: '/edited.png' } }] },
  ]);
  assert.equal(edited.ok, true);
});

test('validateFinalize credits the tool that actually ran when a call was delegated (generate_image → edit_image)', () => {
  const { successfulToolCalls } = require('../src/services/agents/agentic-execution-profile');
  const profile = buildExecutionProfile({ goal: 'genera un banner con este logo', hasImageAttachment: true });
  assert.deepEqual(profile.requiredTools, ['edit_image']);
  const redirected = [{ actions: [{ tool: 'generate_image', observation: { ok: true, url: '/edited.png', executedTool: 'edit_image' } }] }];
  assert.equal(validateFinalize(profile, redirected).ok, true, 'no second edit is demanded');
  assert.equal(successfulToolCalls(redirected).get('edit_image'), 1);
  // Without the marker the gate still asks for edit_image (unchanged).
  const plain = [{ actions: [{ tool: 'generate_image', observation: { ok: true, url: '/new.png' } }] }];
  assert.equal(validateFinalize(profile, plain).ok, false);
  // A failed delegated call credits nothing.
  const failed = [{ actions: [{ tool: 'generate_image', observation: { ok: false, executedTool: 'edit_image', error: 'x' } }] }];
  assert.equal(successfulToolCalls(failed).get('edit_image'), undefined);
});

test('a picture tool that cannot draw is not asked for again, so the words are delivered', () => {
  const refusedWith = (tool, code) => [{ actions: [{ tool, observation: { ok: false, code, error: 'x' } }] }];
  const profile = buildExecutionProfile({ goal: 'cuéntame la leyenda del sol y cómo se vería', picture: 'both' });
  assert.deepEqual(profile.requiredTools, ['generate_image']);
  for (const code of ['image_model_unavailable', 'UPGRADE_REQUIRED', 'image_edit_unsupported', 'PROVIDER_ERROR', 'insufficient_credit']) {
    assert.equal(validateFinalize(profile, refusedWith('generate_image', code)).ok, true, code);
  }
  // A mistake in the call can be corrected.
  assert.equal(validateFinalize(profile, refusedWith('generate_image', 'E_PARAMS')).ok, false);
  assert.equal(validateFinalize(profile, []).ok, false);
  // An edit is a picture of the turn too; the opposite would lose the attached logo.
  const edited = [{ actions: [{ tool: 'edit_image', observation: { ok: true, url: '/a.png' } }] }];
  assert.equal(validateFinalize(profile, edited).ok, true);
});

test('one call of the picture tool is enough: a second one would draw and charge them again', () => {
  const profile = buildExecutionProfile({ goal: 'escribe un cuento y haz tres imágenes de la historia', picture: 'both' });
  assert.equal(profile.minimumToolCalls.generate_image, 1);
  const once = [{ actions: [{ tool: 'generate_image', observation: { ok: true, count: 3 } }] }];
  assert.equal(validateFinalize(profile, once).ok, true);
});

test('a project of the person is only read when there is a file of it', () => {
  const needs = (goal, files = {}) => buildExecutionProfile({ goal, ...files }).capabilities.needsPrivateContext;
  assert.equal(needs('ayúdame con las ideas de mi proyecto de ciencias'), false);
  assert.equal(needs('resume el documento adjunto'), false);
  assert.equal(needs('ayúdame con las ideas de mi proyecto de ciencias', { fileIds: ['f1'], fileMetadata: [{ id: 'f1', name: 'proyecto.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }] }), true);
});

test('a search of papers, posts or repositories is the evidence of a search', () => {
  const profile = buildExecutionProfile({ goal: 'busca en internet artículos sobre el burnout en enfermeras' });
  assert.ok(profile.requiredTools.includes('web_search'));
  const step = (tool, observation) => [{ actions: [{ tool, observation }] }];
  assert.equal(validateFinalize(profile, step('scientific_search', { ok: true, results: [{ title: 'A' }] })).ok, true);
  assert.equal(validateFinalize(profile, step('scientific_search', { ok: false, error: 'x' })).ok, false);
  assert.equal(validateFinalize(profile, []).ok, false);
});
