/**
 * agentic-execution-profile
 *
 * Deterministic operating model distilled from the local DOCSIRA corpus:
 * RAG, ReAct/Reflexion, code agents, tool use/MCP, prompt engineering,
 * document generation and evaluation benchmarks.
 *
 * The purpose is not to "prompt harder"; it is to make the backend enforce
 * minimum tool-use gates before an autonomous chat task may finalize.
 */

const PROFILE_VERSION = 'docsira-agentic-profile-2026-04';
const { detectMediaIntents } = require('./media-intent');
const { readNeeds } = require('./request-needs');
const { whatRan, claimOf, RUN_WITH } = require('./execution-proof');
const {
  buildCognitiveImprovementBundle,
  buildCognitiveImprovementPrompt,
} = require('./cognitive-improvements');
const {
  buildUniversalAgentFabric,
  buildUniversalAgentFabricPrompt,
} = require('./universal-agent-fabric');

const PATTERNS = {
  research: /\b(investiga(?:r|cion)?|research|busca(?:r)?|recopila(?:r)?|fuentes|citas|referencias|art[ií]culos?|papers?|literatura|acad[eé]mic[oa]s?|cient[ií]fic[oa]s?|mercado|benchmark|estado del arte|revision sistem[aá]tica|metaan[aá]lisis|scielo|redalyc|dialnet|openalex|crossref|pubmed|doi|semantic scholar|doaj|scopus|web of science|wos)\b/i,
  document: /\b(docx|xlsx|pptx?|word|excel|power\s*point|powerpoint|pdf\b|csv\b|markdown|html\b|informe|reporte|presentaci[oó]n|diapositivas|slides|hoja de c[aá]lculo|spreadsheet|archivo|documento|matriz|descargar|exporta(?:r|me)?)\b/i,
  privateFiles: /\b(adjunt[oa]s?|archivo(?:s)? cargad[oa]s?|documento(?:s)? cargad[oa]s?|seg[uú]n (mis|el) archivo|seg[uú]n (mis|el) documento|este documento|esta tesis|pdf cargado|word cargado|docx cargado|mis archivos|mi proyecto)\b/i,
  externalResearch: /\b(web|internet|online|extern[ao]s?|fuentes externas|buscar afuera|busca afuera|noticias?|actual(?:es)?|actualidad|reciente(?:s)?|hoy|ahora|latest|current|doi|scopus|web of science|wos|openalex|crossref|pubmed|doaj|scielo|semantic scholar|papers?|art[ií]culos?|cient[ií]fic[oa]s?|acad[eé]mic[oa]s?)\b/i,
  agentRuntime: /\b(agente(?:s)?|agent(?:s)?|agentic|aut[oó]nom[oa]s?|orquestador|orchestrator|planner|runner|workflow|agent-task|task\s+runner|tool\s+registry|capability\s+matrix|skill(?:s)?|checkpoint(?:s)?)\b/i,
  externalRepo: /\b(openclaw|github\.com\/openclaw\/openclaw|upstream|external repo|repo externo|repositorio externo|otro repositorio|del otro software)\b/i,
  autonomousSoftware: /\b(agente(?:s)?\s+aut[oó]nom[oa]s?|autonomous\s+agent|software\s+(?:muy\s+)?potente|sofware\s+(?:muy\s+)?potente|fusiona(?:r)?|fusi[oó]n|fusi[oó]nalo|integr[aá]lo|auto.?ejecut(?:a|able|or))\b/i,
  bulkSourceFusion: /\b(millones|millions|miles|thousands|much[ií]simas?)\b.{0,80}\b(l[ií]neas?|lines?|c[oó]digo|code|archivos?|files?)\b|\b(copiar|copia(?:r)?|copy)\b.{0,100}\b(millones|millions|miles|thousands|repositorio|repo|openclaw)\b|\b(fusiona(?:r)?|fusi[oó]n|fusi[oó]nalo|merge)\b.{0,100}\b(millones|millions|miles|thousands|repositorio|repo|openclaw|c[oó]digo|code)\b|\b(c[oó]digo|code)\b.{0,80}\b(copiar\s+y\s+fusionar|copy\s+and\s+merge|fusionar(?:lo)?)\b/i,
  strictEvidence: /\b(100%|extremadamente preciso|precisi[oó]n|verifica(?:r)?|validar|reales|doi|open access|acceso abierto|20|30|40|50|100|miles|202[0-9]|art[ií]culos cient[ií]ficos)\b/i,
  transcription: /\b(transcrib(?:e|ir|eme|irme|elo|elo|alo|al[oó]|irlo)?|transcripci[oó]n|transcript|transcribe)\b/i,
  explicitTranscriptionArtifact: /\b(?:en|como|a|formato)\s+(?:un|una|el|la)?\s*(?:word|docx|pdf|excel|xlsx|pptx?|power\s*point|powerpoint|csv|markdown|html|archivo|documento)\b|\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|exporta(?:r|me)?|descarga(?:r|me)?|prepara(?:r|me)?)\b.*\b(?:word|docx|pdf|excel|xlsx|pptx?|power\s*point|powerpoint|csv|markdown|html)\b/i,
  explicitDeliverable: /\b(?:en|como|a|formato)\s+(?:un|una|el|la)?\s*(?:word|docx|pdf|excel|xlsx|pptx?|power\s*point|powerpoint|csv|markdown|html)\b|\bdame\s+(?:un|una|el|la)?\s*(?:word|docx|pdf|excel|xlsx|pptx?|power\s*point|powerpoint|csv|markdown|html)\b|\b(?:genera(?:r|me)?|crea(?:r|me)?|haz(?:me)?|exporta(?:r|me)?|descarga(?:r|me)?|prepara(?:r|me)?|elabora(?:r|me)?|redacta(?:r|me)?|arma(?:r|me)?|construye(?:r|me)?)\b[^.?!]{0,140}\b(?:word|docx|pdf|excel|xlsx|pptx?|power\s*point|powerpoint|csv|markdown|html|archivo|documento|informe|reporte|presentaci[oó]n)\b/i,
};

function normalize(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// An agent is also a person who sells houses, and «fusiona» joins two paragraphs.
const AGENT_SOFTWARE_RE = /\b(?:software|sofware|codigo|code|repo(?:sitorio)?|github|openclaw|backend|frontend|runtime|siragpt|sira|llm|ia|ai|agent-task|tool registry|task runner|capability matrix|agentic[oa]?|orquestador|orchestrator|planner|e2e)\b/;

function unique(items) {
  return Array.from(new Set(items.filter(Boolean)));
}

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i;

/**
 * Classify attachments into image vs document buckets from client/file
 * metadata. Used to decide whether the document-intelligence required-tool
 * gate applies: a chat image (photo/screenshot) is consumed by the
 * multimodal model directly and must NOT force docintel_analyze/rag_retrieve,
 * which fail on images and trap the agent in a retry loop.
 */
function classifyAttachmentKinds(fileMetadata = []) {
  let imageCount = 0;
  let documentCount = 0;
  for (const file of Array.isArray(fileMetadata) ? fileMetadata : []) {
    if (!file || typeof file !== 'object') continue;
    const mime = String(file.mimeType || file.type || file.contentType || '').toLowerCase();
    const name = String(file.name || file.originalName || file.filename || file.path || '');
    const isImage = mime.startsWith('image/') || (!mime.startsWith('application/') && IMAGE_FILE_EXT_RE.test(name));
    if (isImage) imageCount += 1;
    else documentCount += 1;
  }
  return { imageCount, documentCount, total: imageCount + documentCount };
}

function buildExecutionProfile({ goal, fileIds = [], fileMetadata = [], hasImageAttachment = false, hasRecentImage = false, picture = null } = {}) {
  const rawGoal = String(goal || '');
  const normalized = normalize(rawGoal);
  const hasFiles = Array.isArray(fileIds) && fileIds.length > 0;
  const attachmentKinds = classifyAttachmentKinds(fileMetadata);
  // We only relax the document gate when we POSITIVELY know every attachment
  // is an image. When metadata is missing (older callers), behaviour is
  // unchanged — hasFiles still drives needsPrivateContext.
  const onlyImageAttachments =
    attachmentKinds.total > 0 && attachmentKinds.documentCount === 0 && attachmentKinds.imageCount > 0;
  // Multi-intent detector: it knows 'image-edit', so an edit of an attached /
  // recent image gates on edit_image instead of a second generate_image.
  const mediaIntent = (detectMediaIntents(rawGoal, {
    hasImageAttachment: Boolean(hasImageAttachment) || onlyImageAttachments,
    hasRecentImage: Boolean(hasRecentImage),
    picture,
  }) || [])[0] || null;
  const cognitiveImprovements = buildCognitiveImprovementBundle({ goal: rawGoal });
  const universalAgents = buildUniversalAgentFabric({ goal: rawGoal });
  const needsMedia = !!(mediaIntent && mediaIntent.kind && mediaIntent.tool && mediaIntent.confidence === 'high');
  const plainTranscription =
    (PATTERNS.transcription.test(rawGoal) || PATTERNS.transcription.test(normalized))
    && !(PATTERNS.explicitTranscriptionArtifact.test(rawGoal) || PATTERNS.explicitTranscriptionArtifact.test(normalized));
  // The words say what the message is about; its orders, what has to be done.
  const needs = readNeeds(rawGoal, { hasFiles, fileMetadata });
  const mentionsPrivateFiles = PATTERNS.privateFiles.test(needs.own);
  const documentMentioned = needs.file && (PATTERNS.document.test(rawGoal) || PATTERNS.document.test(normalized));
  const ownSoftware = needs.works && AGENT_SOFTWARE_RE.test(normalized);
  const externalRepoAdaptation = ownSoftware && (PATTERNS.externalRepo.test(rawGoal) || PATTERNS.externalRepo.test(normalized));
  const autonomousSoftwareWork = ownSoftware && (PATTERNS.autonomousSoftware.test(rawGoal) || PATTERNS.autonomousSoftware.test(normalized));
  const bulkSourceFusion = ownSoftware && (PATTERNS.bulkSourceFusion.test(rawGoal) || PATTERNS.bulkSourceFusion.test(normalized));
  const agentRuntimeHardening = ownSoftware && (
    PATTERNS.agentRuntime.test(rawGoal)
    || PATTERNS.agentRuntime.test(normalized)
    || cognitiveImprovements.summary.backendBrainRequest);
  const explicitDeliverableRequested = PATTERNS.explicitDeliverable.test(rawGoal) || PATTERNS.explicitDeliverable.test(normalized);
  const mentionsAttachedPrivateFile = hasFiles && (
    PATTERNS.privateFiles.test(rawGoal)
    || PATTERNS.privateFiles.test(normalized)
    || /\b(?:este|esta|ese|esa|el|la|mi|mis|del|de\s+la)\s+(?:word|documento|archivo|adjunto|docx?|pdf|excel|xlsx|power\s*point|powerpoint|pptx?)\b/i.test(rawGoal)
    || /\b(?:word|documento|archivo|adjunto|docx?|pdf|excel|xlsx|pptx?)\s+(?:adjunto|subido|cargado|anterior)\b/i.test(rawGoal)
  );
  const documentRequested = documentMentioned && !(mentionsAttachedPrivateFile && !explicitDeliverableRequested);
  const rawNeedsResearch = needs.search;
  const explicitExternalResearch = PATTERNS.externalResearch.test(rawGoal) || PATTERNS.externalResearch.test(normalized);
  const needsPrivateContext = (hasFiles && !onlyImageAttachments) || mentionsPrivateFiles;
  const capabilities = {
    needsResearch: rawNeedsResearch && !(needsPrivateContext && !explicitExternalResearch),
    // High-confidence media generation (audio/image/video/music) IS the
    // deliverable for the turn. The media-generation prompt the composer
    // sends ("Genera un archivo MP3 de texto a voz…") incidentally trips the
    // document detector ("archivo"/"genera"), which would otherwise require
    // create_document + verify_artifact — neither of which a speech/image turn
    // can ever satisfy. That made the finalize gate block forever, the breaker
    // trip, and the user get a degraded "service unavailable" answer instead of
    // their audio. Media turns must not be gated on document tooling.
    needsDocument: documentRequested && !plainTranscription && !needsMedia,
    // Image-only attachments are answered by the multimodal model directly
    // (vision); they must NOT trigger the document-intelligence gate, which
    // fails on images and dead-ends the agent. Explicit private-file wording
    // ("según el documento adjunto") still forces the gate even with an image,
    // because the user may have photographed a document for OCR.
    needsPrivateContext,
    needsCodeOrRepair: needs.tests || needs.run === 'tests' || externalRepoAdaptation || autonomousSoftwareWork || bulkSourceFusion || agentRuntimeHardening,
    needsAgentRuntimeHardening: agentRuntimeHardening,
    needsUniversalAgentFabric: universalAgents.summary.universalAgentRequest || agentRuntimeHardening,
    needsExternalRepoAdaptation: externalRepoAdaptation,
    needsAutonomousSoftware: autonomousSoftwareWork,
    needsBulkSourceFusion: bulkSourceFusion,
    needsComputation: needs.calculation || needs.run === 'calculation' || needs.run === 'code',
    strictEvidence: PATTERNS.strictEvidence.test(rawGoal) || PATTERNS.strictEvidence.test(normalized),
    needsMedia,
    mediaKind: needsMedia ? mediaIntent?.kind : null,
    mediaTool: needsMedia ? mediaIntent?.tool : null,
    mediaConfidence: mediaIntent?.confidence || 'low',
    plainTranscription,
  };

  const requiredTools = [];
  const minimumToolCalls = {};
  const qualityGates = [];

  if (capabilities.needsPrivateContext) {
    requiredTools.push('docintel_analyze', 'rag_retrieve');
    qualityGates.push('Analyze uploaded files and retrieve private context before answering about private files.');
  }
  if (capabilities.needsResearch) {
    requiredTools.push('web_search');
    minimumToolCalls.web_search = capabilities.strictEvidence ? 2 : 1;
    qualityGates.push('Use live/source search and keep DOI/URL/year/source metadata intact.');
  }
  if (capabilities.needsComputation) {
    requiredTools.push('python_exec');
    qualityGates.push('Verify numeric/statistical/data-heavy work with executable computation.');
  }
  if (capabilities.needsMedia) {
    requiredTools.push(mediaIntent?.tool);
    // Once: a call makes as many pictures as it is asked for, and every extra
    // call draws, and charges, them all again.
    minimumToolCalls[mediaIntent?.tool] = 1;
    qualityGates.push(`Use the media generation tool ${mediaIntent?.tool} before claiming the ${mediaIntent?.kind} was created.`);
    if (mediaIntent?.kind === 'audio') {
      qualityGates.push('Deliver a real downloadable MP3/WAV via generate_speech. Never invent an HTML page that uses speechSynthesis or the Web Speech API.');
    }
  }
  if (capabilities.needsDocument) {
    requiredTools.push('create_document', 'verify_artifact');
    qualityGates.push('Generate a real artifact and verify it technically before delivery.');
  }
  if (capabilities.needsCodeOrRepair || capabilities.needsAgentRuntimeHardening) {
    requiredTools.push('run_tests');
    qualityGates.push('Run tests or invariant checks for generated or repaired code.');
  }
  if (capabilities.needsAgentRuntimeHardening) {
    qualityGates.push('Inspect agent runtime contracts, tool gates, durable state, and verification checkpoints before claiming agent improvements.');
    qualityGates.push(`Apply the 100-control cognitive upgrade catalog (${cognitiveImprovements.summary.activeControlCount}/100 active controls) for backend brain hardening.`);
  }
  if (capabilities.needsUniversalAgentFabric) {
    qualityGates.push(`Select from the universal 1000-agent fabric (${universalAgents.summary.activeAgentCount}/${universalAgents.summary.totalAgentCount} active profiles) and cover every agentic cycle phase before finalizing.`);
  }
  if (capabilities.needsExternalRepoAdaptation) {
    qualityGates.push('Audit external repository capabilities as reference-only input before integrating behavior.');
  }
  if (capabilities.needsAutonomousSoftware) {
    qualityGates.push('Preserve a plan-execute-verify loop for autonomous software work before finalizing.');
  }
  if (capabilities.needsBulkSourceFusion) {
    qualityGates.push('Inventory, attribute and rank bulk source before activating any copied or rewritten runtime slice.');
  }

  return {
    version: PROFILE_VERSION,
    capabilities,
    requiredTools: unique(requiredTools),
    minimumToolCalls,
    // «ejecuta las pruebas», «calcula…»: what the answer may not give as done unless a step shows it.
    ordersToRun: needs.run,
    // To run something makes a better answer; it is not the answer. It is asked
    // for once, and one that is honest about it then stands: three refusals in a
    // row threw a good analysis away.
    checks: { python_exec: needs.run === 'code' ? 'code' : 'calculation', run_tests: 'tests' },
    qualityGates,
    cognitiveImprovements,
    universalAgents,
  };
}

function successfulToolCalls(steps = []) {
  const counts = new Map();
  if (!Array.isArray(steps)) return counts;
  for (const step of steps) {
    const actions = step && Array.isArray(step.actions) ? step.actions : [];
    for (const action of actions) {
      const obs = action.observation;
      if (obs === null || obs === undefined) continue; // not finished, or lost: no proof
      // A tool that delegated the whole call (generate_image → edit_image
      // when a picture is attached) reports the tool that did the work, so
      // the gate on edit_image is satisfied without a second edit.
      const tool = (typeof obs.executedTool === 'string' && obs.executedTool) || action.tool;
      if (!tool) continue;
      const ok = !obs.error && obs.ok !== false;
      if (ok) counts.set(tool, (counts.get(tool) || 0) + 1);
    }
  }
  return counts;
}

// generate_image hands the turn over to edit_image when it finds a picture to
// start from, and only the tool that ran is credited. Not the other way round:
// a new banner without the attached logo is not the one that was asked for.
const timesDone = (counts, tool) => (counts.get(tool) || 0)
  + (tool === 'generate_image' ? counts.get('edit_image') || 0 : 0);

// Without credit, a connection, a model or a plan that includes it, calling the
// media tool again cannot help, and the words the person also asked for must
// not be lost with it.
const PICTURE_TOOLS = ['generate_image', 'edit_image'];
const CANNOT_MAKE_RE = /provider|credit|quota|unavailable|unsupported|upgrade/i;
const mediaToolRefused = (steps, tool) => (Array.isArray(steps) ? steps : []).some((step) => (step?.actions || [])
  .some(({ tool: called, observation }) => (called === tool || [called, tool].every((name) => PICTURE_TOOLS.includes(name)))
    && observation?.ok === false && CANNOT_MAKE_RE.test(String(observation.code || ''))));

const timesSentBack = (steps) => (Array.isArray(steps) ? steps : []).filter((step, index, all) => {
  const actions = Array.isArray(step?.actions) ? step.actions : [];
  return actions.some(({ tool, observation }) => tool === 'finalize' && observation?.error === 'finalize_guard_failed')
    || (!actions.length && index < all.length - 1); // a plain text that was refused
}).length;

/** What the model has to correct when what had to be run is not shown by the steps. */
function whatIsWrong(kind, { state, gave = [] }, tool) {
  if (state === 'written') return 'The code that ran only printed figures that were written in it: compute them from the data of the request.';
  if (state === 'figures') return `The last run gave ${gave.join(', ')} and the answer gives other figures: correct the answer, or the code if it is wrong.`;
  if (state === 'unsure') return `What a command prints does not show what ran nor how it ended: run it with ${tool}, which tells it by itself. If it can only be run as a command, say that its output says so, and that it is not checked.`;
  if (state === 'other') {
    if (kind === 'tests') return 'The tests that ran are not of the code of the answer: test exactly the code that you give, calling its functions.';
    if (kind === 'code') return 'The code that ran is not the one that was asked for: run that one, as it is.';
    return 'The code that ran does not use the data of the request: compute the result from them, in the code.';
  }
  return `It had to be run and ${state === 'not_run' ? 'no step ran it' : `the last run ended as «${state}»`}: run it with ${tool} and correct what fails.`;
}

/**
 * @param {{ unavailableTools?: string[], answer?: string, about?: object }} [options] `about`: the request, to
 *   tell whether what ran is what was asked (execution-proof.whatRan)
 */
function validateFinalize(profile, steps = [], options = {}) {
  const counts = successfulToolCalls(steps);
  // Tools the agent loop has declared unavailable (they exhausted their
  // consecutive-error budget). A required-but-unavailable tool must not block
  // finalize forever — otherwise the whole task dead-ends. We waive it and let
  // the agent answer with whatever it could gather. Backward-compatible: with
  // no options the set is empty and behaviour is identical to before.
  const unavailableTools = new Set(
    (Array.isArray(options?.unavailableTools) ? options.unavailableTools : []).map((tool) => String(tool))
  );
  const missingTools = [];
  const waivedTools = [];
  for (const tool of profile.requiredTools || []) {
    if (profile.checks?.[tool] || timesDone(counts, tool) >= (profile.minimumToolCalls?.[tool] || 1)) continue;
    if (unavailableTools.has(tool) || (tool === profile.capabilities?.mediaTool && mediaToolRefused(steps, tool))) waivedTools.push(tool);
    else missingTools.push(tool);
  }

  // What has to be run is told by how it ended, not by how many times a tool was called; what was
  // ordered, even when the turn has no tool for it.
  const toRun = new Map((profile.requiredTools || []).filter((tool) => profile.checks?.[tool]).map((tool) => [profile.checks[tool], tool]));
  const ordered = profile.checks && Object.keys(profile.checks).length ? profile.ordersToRun : null;
  if (ordered && !toRun.has(ordered)) toRun.set(ordered, RUN_WITH[ordered].find((tool) => options?.about?.offered?.has(tool)) || RUN_WITH[ordered][0]);
  const notShown = []; // the steps do not show it, or do not tie it to the request
  for (const [kind, tool] of toRun) {
    const outcome = whatRan(kind, steps, options?.about ? { ...options.about, answer: options.answer } : undefined);
    const claim = claimOf(options?.answer, outcome);
    const ranSomething = ['unsure', 'other', 'written', 'figures'].includes(outcome.state);
    if (outcome.state !== 'done' && (kind === ordered || !ranSomething || claim)) notShown.push({ tool, kind, outcome, claim });
  }

  const onlyChecks = missingTools.length === 0 && notShown.length > 0;
  const sentBack = timesSentBack(steps);
  for (const { tool, outcome, claim } of notShown) {
    // Asked for again it would be no use when it cannot run or was not allowed.
    const enough = sentBack > 0 || ['denied', 'unavailable'].includes(outcome.state) || unavailableTools.has(tool);
    // What says that it ran, or passed, when it did not, is asked to be corrected twice. If it still
    // says so, those sentences are cut from the answer (execution-proof), and the rest is not lost.
    if (enough && (claim !== 'false' || sentBack > 1)) waivedTools.push(tool);
    else missingTools.push(tool);
  }

  if (missingTools.length === 0) {
    return {
      ok: true,
      missingTools: [],
      waivedTools,
      requiredTools: profile.requiredTools || [],
      successfulTools: Object.fromEntries(counts.entries()),
    };
  }

  return {
    ok: false,
    missingTools,
    waivedTools,
    requiredTools: profile.requiredTools || [],
    successfulTools: Object.fromEntries(counts.entries()),
    message: `Finalization blocked by siraGPT execution gates. Missing required tools: ${missingTools.join(', ')}.`,
    repairInstructions: (onlyChecks ? [
      'Do not explain this internal gate to the user.',
      ...notShown.filter(({ tool }) => missingTools.includes(tool)).flatMap(({ tool, kind, outcome, claim }) => [
        whatIsWrong(kind, outcome, tool),
        ...(claim ? ['The answer gives it as run, passed or checked, and no step of this turn shows that: take it out and say plainly how it was.'] : []),
      ]),
      'Then call finalize again with what it gave. If it cannot be run, or there is nothing to run, call finalize again saying in one short sentence what was not run. Never say that it ran, passed or was checked when it did not.',
    ] : [
      'Do not explain this internal gate to the user.',
      'Call the missing tools, inspect their observations, repair any failures, then call finalize again.',
      'If evidence cannot satisfy the request, finalize only after using the required tools and state the verified gap clearly.',
    ]).join(' '),
  };
}

function buildExecutionProfilePrompt(profile) {
  const tools = profile.requiredTools.length ? profile.requiredTools.join(', ') : 'none';
  const gates = profile.qualityGates.length
    ? profile.qualityGates.map((gate, index) => `${index + 1}. ${gate}`).join('\n')
    : 'No mandatory tool gates inferred; still verify non-trivial claims.';

  return [
    `Deterministic execution profile: ${profile.version}`,
    `Required tools before finalize: ${tools}`,
    `Minimum tool calls: ${JSON.stringify(profile.minimumToolCalls || {})}`,
    `Cognitive brain upgrade: ${profile.cognitiveImprovements?.summary?.activeControlCount || 0}/100 controls active across ${profile.cognitiveImprovements?.summary?.activeCategoryCount || 0} categories`,
    `Universal agent fabric: ${profile.universalAgents?.summary?.activeAgentCount || 0}/${profile.universalAgents?.summary?.totalAgentCount || 0} active agents across ${profile.universalAgents?.summary?.activeFamilyCount || 0}/${profile.universalAgents?.summary?.familyCount || 0} families`,
    'Quality gates:',
    gates,
    profile.cognitiveImprovements ? buildCognitiveImprovementPrompt(profile.cognitiveImprovements) : '',
    profile.universalAgents ? buildUniversalAgentFabricPrompt(profile.universalAgents) : '',
    'If a finalize call is rejected, read the tool observation, execute the missing tools, then finalize again.',
  ].join('\n');
}

module.exports = {
  PROFILE_VERSION,
  buildExecutionProfile,
  buildExecutionProfilePrompt,
  classifyAttachmentKinds,
  successfulToolCalls,
  validateFinalize,
};
