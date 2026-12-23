'use strict';

const SKILL_DIR = Object.freeze({
  information: 'information',
  document: 'document',
  generation: 'generation',
  analysis: 'analysis',
  agentic: 'agentic',
  conversational: 'conversational',
  code: 'code',
  research: 'research',
  data: 'data',
});

const registry = new Map();
const categoryIndex = new Map();
const tagIndex = new Map();

let nextOrder = 1;

function registerSkill(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') throw new Error('descriptor required');
  if (!descriptor.id || typeof descriptor.id !== 'string') throw new Error('descriptor.id required');

  const existing = registry.get(descriptor.id);
  if (existing && !descriptor.overwrite) {
    return existing;
  }

  const skill = {
    id: descriptor.id,
    label: descriptor.label || descriptor.id,
    category: descriptor.category || 'conversational',
    description: descriptor.description || '',
    tools: Array.isArray(descriptor.tools) ? [...descriptor.tools] : [],
    prerequisites: Array.isArray(descriptor.prerequisites) ? [...descriptor.prerequisites] : [],
    sideEffects: Array.isArray(descriptor.sideEffects) ? [...descriptor.sideEffects] : [],
    idempotent: descriptor.idempotent !== false,
    acceptance: descriptor.acceptance || '',
    estimatedCost: {
      llmCalls: descriptor.estimatedCost?.llmCalls ?? 1,
      toolCalls: descriptor.estimatedCost?.toolCalls ?? 0,
      latencyMsP95: descriptor.estimatedCost?.latencyMsP95 ?? 3000,
    },
    clearance: descriptor.clearance === undefined ? 'authenticated' : descriptor.clearance,
    failureRecovery: descriptor.failureRecovery || '',
    outputKind: descriptor.outputKind || 'text',
    tags: Array.isArray(descriptor.tags) ? [...descriptor.tags] : [],
    examples: Array.isArray(descriptor.examples) ? [...descriptor.examples] : [],
    version: descriptor.version || '1.0.0',
    author: descriptor.author || 'system',
    order: nextOrder++,
    registeredAt: Date.now(),
    metadata: descriptor.metadata || {},
  };

  if (existing) unregisterSkill(skill.id);
  registry.set(skill.id, skill);

  if (!categoryIndex.has(skill.category)) categoryIndex.set(skill.category, new Set());
  categoryIndex.get(skill.category).add(skill.id);

  for (const tag of skill.tags) {
    if (!tagIndex.has(tag)) tagIndex.set(tag, new Set());
    tagIndex.get(tag).add(skill.id);
  }

  return skill;
}

function unregisterSkill(id) {
  const skill = registry.get(id);
  if (!skill) return false;

  const catSet = categoryIndex.get(skill.category);
  if (catSet) {
    catSet.delete(id);
    if (catSet.size === 0) categoryIndex.delete(skill.category);
  }

  for (const tag of skill.tags) {
    const tagSet = tagIndex.get(tag);
    if (tagSet) {
      tagSet.delete(id);
      if (tagSet.size === 0) tagIndex.delete(tag);
    }
  }

  registry.delete(id);
  return true;
}

// Keep the catalog boundary independent of tool dispatch and billing. This
// method receives authenticated account data only, never request parameters.
const levels = ['public', 'authenticated', 'paid', 'enterprise', 'admin'];
function clearanceForUser(user) {
  if (!user?.id) return 'public';
  switch (typeof user.plan === 'string' && user.plan.toUpperCase()) {
    case 'PRO':
    case 'PRO_MAX': return 'paid';
    case 'ENTERPRISE': return 'enterprise';
    default: return 'authenticated';
  }
}

function allowed(skill, opts, fallback = 'authenticated') {
  if (!skill) return false;
  const provided = opts?.userClearance ?? opts?.clearance ?? fallback;
  const index = levels.indexOf(skill.clearance);
  return index >= 0 && index <= Math.max(0, levels.indexOf(provided));
}

function getSkill(id, opts) {
  // A bare lookup is used by the internal manifest/bridge loaders for all
  // published descriptors. Requests and execution always supply a scope.
  const skill = registry.get(id);
  return allowed(skill, opts, opts === undefined ? 'enterprise' : 'authenticated') ? skill : null;
}

function normalized(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const spanish = new Map([
  ['rag_grounded_qa', 'responder con citas de mi biblioteca'],
  ['web_research_citations', 'búsqueda web buscar en internet investigar fuentes referencias citas'],
  ['deep_document_analysis', 'análisis de documentos revisar archivos analizar documento'],
  ['cross_document_synthesis', 'comparar documentos síntesis de archivos'],
  ['code_generation_tests', 'programación pruebas de código programar depurar'],
  ['data_analysis_viz', 'analizar datos estadísticas gráficos tablas excel'],
  ['presentation_generation', 'crear presentación diapositivas powerpoint pptx'],
  ['long_running_task', 'tareas largas por etapas'],
  ['conversational_answer', 'conversar respuesta'],
  ['memory_enhanced_qa', 'memoria recordar preferencias'],
  ['session_orchestration', 'historial conversaciones coordinar agentes'],
  ['image_generation', 'generar imágenes imagen ilustración'],
  ['document_generation', 'crear documentos word docx pdf redactar informe'],
  ['biblioteca_deposit', 'guardar en biblioteca'],
]);

function searchable(skill) {
  return normalized([skill.id, skill.category, skill.label, skill.description, ...skill.tags, spanish.get(skill.id)].join(' '));
}

function searchSkills(query, opts = {}) {
  const text = normalized(query);
  if (!text) return [];
  return listSkills({ ...opts, query: text, limit: opts.limit ?? 20 });
}

function listSkills(opts = {}) {
  // Narrow by the requested category or tag before normalizing searchable
  // text. Visibility always precedes matching, ranking, and limiting.
  const candidates = opts.category ? categoryIndex.get(opts.category) : opts.tag ? tagIndex.get(opts.tag) : undefined;
  if ((opts.category || opts.tag) && !candidates) return [];
  const selected = candidates ? [...candidates].map(id => registry.get(id)) : [...registry.values()];
  let skills = selected.filter(skill => allowed(skill, opts));

  if (opts.category) {
    skills = skills.filter(s => s.category === opts.category);
  }

  if (opts.tag) {
    skills = skills.filter(s => s.tags.includes(opts.tag));
  }

  if (opts.outputKind) {
    skills = skills.filter(s => s.outputKind === opts.outputKind);
  }

  if (opts.query) {
    const q = normalized(opts.query);
    const terms = tokenizeIntent(q);
    skills = skills.filter(skill => {
      const fields = searchable(skill);
      return Boolean(q && (fields.includes(q) || (terms.length >= 2 && terms.every(term => fields.includes(term)))));
    });
  }

  skills.sort((a, b) => a.order - b.order);

  // Honour an explicit limit of 0 ("return none"): `if (opts.limit)` treated 0
  // as "no limit" and returned every skill.
  if (typeof opts.limit === 'number' && opts.limit >= 0) {
    skills = skills.slice(0, opts.limit);
  }

  return skills;
}

function recommendSkills(intent, signals = {}) {
  // Callers pass either a string or an object like { query, tags } (cowork-engine
  // passes the latter). Normalize to a string so computeRelevanceScore can't
  // throw on `.toLowerCase()` — that throw was swallowed upstream, leaving the
  // ENTIRE cowork skills path silently dead on every turn.
  const intentStr = typeof intent === 'string'
    ? intent
    : (intent && (intent.query || intent.text || intent.intent)) || '';
  const intentLower = normalized(typeof intentStr === 'string' ? intentStr.slice(0, 1000) : '');
  const terms = tokenizeIntent(intentLower);
  const candidates = [];

  for (const skill of registry.values()) {
    if (!allowed(skill, signals)) continue;
    const score = computeRelevanceScore(skill, intentLower, terms, signals);
    if (score > 0) {
      candidates.push({ skill, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const limit = Number.isInteger(signals.limit) && signals.limit >= 0 ? signals.limit : 5;
  return candidates.slice(0, limit).map(c => c.skill);
}

function computeRelevanceScore(skill, intentLower, terms, signals) {
  let score = 0;

  const alias = normalized(spanish.get(skill.id));
  const categoryLower = normalized(skill.category);
  const descLower = normalized(skill.description);
  const labelLower = normalized(skill.label);

  // Only credit whole-intent matches when the intent is non-empty —
  // String.includes('') is ALWAYS true, so a blank intent used to give every
  // skill +0.5 and return the first 5 as bogus "recommendations".
  if (intentLower) {
    if (normalized(skill.id) === intentLower) score += 1;
    if (alias.includes(intentLower)) score += 0.4;
    if (categoryLower === intentLower) score += 0.4;
    if (labelLower.includes(intentLower)) score += 0.3;
    if (descLower.includes(intentLower)) score += 0.2;
  }
  for (const term of terms) {
    if (alias.includes(term)) score += 0.15;
    if (labelLower.includes(term)) score += 0.15;
    if (descLower.includes(term)) score += 0.1;
    if (skill.tags.some(t => normalized(t).includes(term))) score += 0.12;
  }

  if (signals.hasDocuments && skill.category === 'document') score += 0.3;
  if (signals.hasCode && skill.category === 'code') score += 0.3;
  if (signals.needsResearch && skill.category === 'research') score += 0.3;
  if (signals.needsAnalysis && (skill.category === 'analysis' || skill.category === 'data')) score += 0.3;

  if (Array.isArray(signals.tags)) {
    for (const tag of new Set(signals.tags.slice(0, 50))) {
      if (skill.tags.includes(tag)) score += 0.1;
    }
  }

  return score;
}

function tokenizeIntent(input) {
  const stop = new Set(['the', 'and', 'for', 'with', 'from', 'para', 'con', 'los', 'las', 'que']);
  const terms = input.split(/[^a-z0-9_-]+/).filter(term => term.length >= 3 && !stop.has(term));
  return [...new Set(terms)].slice(0, 48);
}

function verifyPrerequisites(skillId, context = {}) {
  const skill = getSkill(skillId, context);
  if (!skill) return { ok: false, missing: ['skill_not_found'] };

  const have = new Set();
  if (context.hasDocuments) have.add('attached_document');
  if (context.documentCount >= 2) have.add('attached_documents_2plus');
  if (context.extractedText) have.add('extracted_text');
  if (context.query) have.add('query_text');
  if (context.language) have.add('language_known');
  if (context.topic) have.add('topic_or_brief');
  if (context.webAccess !== false) have.add('web_access_enabled');
  if (context.collectionIndexed) have.add('user_collection_indexed');
  if (context.dataset) have.add('dataset_attached');
  // Without this, 'acceptance_criteria_clear' could never be satisfied, leaving
  // the long_running_task skill permanently unverifiable.
  if (context.acceptanceCriteria || context.acceptance_criteria) have.add('acceptance_criteria_clear');

  const missing = skill.prerequisites.filter(p => !have.has(p));
  return { ok: missing.length === 0, missing };
}

function getStats(opts = {}) {
  const categories = new Map(), tags = new Map();
  let totalSkills = 0;
  // Filters need IDs, but visible counts must not use the global index sizes.
  for (const skill of registry.values()) {
    if (!allowed(skill, opts)) continue;
    totalSkills++;
    categories.set(skill.category, (categories.get(skill.category) || 0) + 1);
    for (const tag of new Set(skill.tags)) tags.set(tag, (tags.get(tag) || 0) + 1);
  }
  return { totalSkills, categories: Object.fromEntries(categories), tags: Object.fromEntries(tags) };
}

function getCategories(opts) {
  return getStats(opts).categories;
}

function getTags(opts) {
  return getStats(opts).tags;
}

function reset() {
  registry.clear();
  categoryIndex.clear();
  tagIndex.clear();
  nextOrder = 1;
}

function bootBuiltins() {
  const builtins = [
    {
      id: 'rag_grounded_qa',
      label: 'RAG-Grounded Answer',
      category: 'information',
      description: 'Answer questions using only retrieved passages with citations.',
      tools: ['rag_retrieve', 'llm_reranker', 'nli_faithfulness'],
      prerequisites: ['user_collection_indexed', 'query_text'],
      clearance: 'authenticated',
      outputKind: 'text',
      tags: ['rag', 'citations', 'grounded'],
    },
    {
      id: 'web_research_citations',
      label: 'Web Research with Citations',
      category: 'research',
      description: 'Gather web sources and produce cited answers.',
      tools: ['web_search', 'fetch_url', 'llm_reranker'],
      prerequisites: ['query_text', 'web_access_enabled'],
      sideEffects: ['outbound_http_requests'],
      clearance: 'authenticated',
      outputKind: 'text',
      tags: ['web', 'citations', 'research'],
    },
    {
      id: 'deep_document_analysis',
      label: 'Deep Document Analysis',
      category: 'document',
      description: 'Domain-aware professional analysis with risk assessment, entity extraction, quality scoring.',
      tools: ['deep_document_analyzer', 'document_intelligence', 'rag_retrieve'],
      prerequisites: ['attached_document', 'extracted_text'],
      clearance: 'authenticated',
      outputKind: 'pair',
      tags: ['document', 'analysis', 'professional', 'risk'],
    },
    {
      id: 'cross_document_synthesis',
      label: 'Cross-Document Synthesis',
      category: 'document',
      description: 'Compare and synthesize insights across multiple documents.',
      tools: ['document_intelligence', 'deep_document_analyzer', 'document_comparison'],
      prerequisites: ['attached_documents_2plus'],
      clearance: 'authenticated',
      outputKind: 'text',
      tags: ['document', 'comparison', 'synthesis'],
    },
    {
      id: 'auto_file_analysis',
      label: 'Auto-File Content Analysis',
      category: 'document',
      description: 'Automatically ingest pasted/dropped content as analyzable documents with deep analysis.',
      tools: ['auto_file_bridge', 'deep_document_analyzer'],
      prerequisites: ['query_text'],
      clearance: 'authenticated',
      outputKind: 'pair',
      tags: ['document', 'auto-file', 'paste', 'ingestion'],
    },
    {
      id: 'code_generation_tests',
      label: 'Code + Tests Generation',
      category: 'code',
      description: 'Generate implementation with unit tests and validation.',
      tools: ['code_sandbox', 'generate_code', 'generate_tests', 'static_check', 'test_runner'],
      prerequisites: ['language_known'],
      sideEffects: ['artifact_files'],
      idempotent: false,
      clearance: 'authenticated',
      outputKind: 'artifact',
      tags: ['code', 'tests', 'generation'],
    },
    {
      id: 'repo_delivery_ci',
      label: 'Repository Delivery + CI Watch',
      category: 'code',
      description: 'Adapt an existing repository from external references without copying, preserve protected UI surfaces when requested, run validation, prepare a minimal diff, push to the target branch, and watch the newest GitHub Actions run until green.',
      tools: ['git_clone', 'repo_inspect', 'static_check', 'secret_scan', 'dependency_audit', 'test_runner', 'github_actions_monitor'],
      prerequisites: ['query_text'],
      sideEffects: ['local_workspace_changes', 'remote_git_push', 'outbound_http_requests'],
      idempotent: false,
      clearance: 'enterprise',
      outputKind: 'pair',
      tags: ['repo', 'github', 'ci', 'main', 'actions', 'no-ui', 'rewrite-not-copy'],
      examples: [
        {
          when: 'user provides a GitHub repo and asks to push to main only after green checks',
          call: 'inspect repo, implement independently, run tests, push, monitor newest main workflow',
        },
      ],
    },
    {
      id: 'hermes_playbook_import',
      label: 'Hermes Agent Import + Adaptation',
      category: 'agentic',
      description: 'Copy MIT-licensed Hermes Agent playbooks into an inactive upstream snapshot, map each folder/capability to SiraGPT, and recommend rewritten active SiraGPT skills and toolsets.',
      tools: ['license_audit', 'skill_snapshot', 'skill_manifest_map', 'folder_capability_map', 'playbook_recommend', 'static_check'],
      prerequisites: ['query_text'],
      sideEffects: ['local_workspace_changes'],
      idempotent: false,
      clearance: 'enterprise',
      outputKind: 'pair',
      tags: ['hermes', 'nous', 'agents', 'skills', 'toolsets', 'mit-license', 'playbook-import'],
      examples: [
        {
          when: 'user asks to copy Hermes Agent code and integrate it professionally into SiraGPT',
          call: 'copy upstream snapshot, preserve MIT attribution, generate folder map, activate rewritten SiraGPT playbooks and toolset tiers',
        },
      ],
    },
    {
      id: 'openclaw_playbook_import',
      label: 'OpenClaw Native Rewrite + Adaptation',
      category: 'agentic',
      description: 'Audit OpenClaw as reference material, map each folder/capability to SiraGPT, and rewrite behavior into active SiraGPT skills/services without copying upstream runtime code.',
      tools: ['license_audit', 'upstream_reference_audit', 'skill_manifest_map', 'folder_capability_map', 'playbook_recommend', 'static_check'],
      prerequisites: ['query_text'],
      sideEffects: ['local_workspace_changes'],
      idempotent: false,
      clearance: 'enterprise',
      outputKind: 'pair',
      tags: ['openclaw', 'agents', 'skills', 'folder-map', 'mit-license', 'playbook-import', 'rewrite-not-copy'],
      examples: [
        {
          when: 'user asks to integrate OpenClaw without copying its code',
          call: 'audit OpenClaw as reference-only input, generate folder map, activate rewritten SiraGPT playbooks and backend contracts',
        },
      ],
    },
    {
      id: 'open_source_agent_radar',
      label: 'Open Source Agent Radar',
      category: 'agentic',
      description: 'Compare trusted open-source agent, chat, workflow, and document projects, then translate their strongest ideas into SiraGPT-native contracts, validation gates, and guarded implementation plans.',
      tools: ['source_research', 'license_audit', 'agent_capability_map', 'folder_capability_map', 'playbook_recommend', 'static_check'],
      prerequisites: ['query_text'],
      sideEffects: ['local_workspace_changes'],
      idempotent: false,
      clearance: 'enterprise',
      outputKind: 'pair',
      tags: ['opensource', 'open-source', 'agents', 'software-factory', 'benchmarks', 'architecture', 'rewrite-not-copy', 'no-vendoring'],
      examples: [
        {
          when: 'user asks to find open-source projects to make SiraGPT more advanced',
          call: 'build the OSS radar, recommend SiraGPT-native adaptations, enforce no-copy and validation gates',
        },
      ],
    },
    {
      id: 'data_analysis_viz',
      label: 'Data Analysis with Visualization',
      category: 'data',
      description: 'Infer schema, compute stats, generate charts and dashboards.',
      tools: ['code_sandbox', 'create_chart', 'create_dashboard_html'],
      prerequisites: ['dataset_attached'],
      clearance: 'authenticated',
      outputKind: 'pair',
      tags: ['data', 'visualization', 'charts', 'dashboard'],
    },
    {
      id: 'presentation_generation',
      label: 'Presentation Generation',
      category: 'generation',
      description: 'Generate structured slide decks from briefs.',
      tools: ['document_renderer', 'create_chart', 'create_mermaid_diagram'],
      prerequisites: ['topic_or_brief'],
      sideEffects: ['artifact_file'],
      idempotent: false,
      clearance: 'paid',
      outputKind: 'artifact',
      tags: ['presentation', 'pptx', 'generation'],
    },
    {
      id: 'long_running_task',
      label: 'Long Autonomous Task',
      category: 'agentic',
      description: 'Multi-step task with checkpoints and durable events.',
      tools: ['agent_task_runner', 'progress_stream', 'durable_execution_store'],
      prerequisites: ['acceptance_criteria_clear'],
      sideEffects: ['durable_state', 'sse_events'],
      idempotent: false,
      clearance: 'enterprise',
      outputKind: 'pair',
      tags: ['agentic', 'long-running', 'autonomous'],
    },
    {
      id: 'conversational_answer',
      label: 'Conversational Answer',
      category: 'conversational',
      description: 'Direct answer using memory + short context.',
      tools: [],
      prerequisites: ['query_text'],
      clearance: 'public',
      outputKind: 'text',
      tags: ['conversational', 'direct'],
    },
    {
      id: 'memory_enhanced_qa',
      label: 'Memory-Enhanced Q&A',
      category: 'conversational',
      description: 'Answer using active memory with long-term recall and context promotion.',
      tools: ['active_memory', 'rag_retrieve'],
      prerequisites: ['query_text'],
      clearance: 'authenticated',
      outputKind: 'text',
      tags: ['memory', 'conversational', 'recall'],
    },
    {
      id: 'session_orchestration',
      label: 'Multi-Session Orchestration',
      category: 'agentic',
      description: 'Search, resume, spawn and coordinate agent sessions for complex tasks.',
      tools: ['session_manager', 'session_search', 'agent_task_runner'],
      prerequisites: ['query_text'],
      clearance: 'authenticated',
      outputKind: 'pair',
      tags: ['session', 'search', 'history', 'orchestration', 'multi-agent'],
    },
    {
      id: 'image_generation',
      label: 'Image Generation',
      category: 'generation',
      description: 'Generate images from textual prompts.',
      tools: ['generate_image'],
      prerequisites: ['query_text'],
      sideEffects: ['artifact_file'],
      idempotent: false,
      clearance: 'paid',
      outputKind: 'artifact',
      tags: ['image', 'generation', 'visual'],
    },
    {
      id: 'document_generation',
      label: 'Professional Document Generation',
      category: 'generation',
      description: 'Generate formatted documents (DOCX, XLSX, PPTX, PDF) with professional quality.',
      tools: ['create_document', 'verify_artifact'],
      prerequisites: ['topic_or_brief'],
      sideEffects: ['artifact_file'],
      idempotent: false,
      clearance: 'authenticated',
      outputKind: 'artifact',
      tags: ['document', 'generation', 'professional'],
    },
    {
      id: 'biblioteca_deposit',
      label: 'Biblioteca Deposit',
      category: 'document',
      description: 'Land a skill report, plan, or markdown artifact in Biblioteca for the owning user only.',
      tools: ['skill_curator', 'save_artifact'],
      prerequisites: ['query_text'],
      sideEffects: ['artifact_file'],
      idempotent: true,
      clearance: 'authenticated',
      outputKind: 'artifact',
      tags: ['biblioteca', 'library', 'document', 'hermes', 'curator'],
    },
  ];

  for (const desc of builtins) {
    registerSkill(desc);
  }

  return builtins.length;
}

const booted = bootBuiltins();

module.exports = {
  registerSkill,
  unregisterSkill,
  getSkill,
  listSkills,
  searchSkills,
  clearanceForUser,
  recommendSkills,
  verifyPrerequisites,
  getCategories,
  getTags,
  getStats,
  reset,
  bootBuiltins,
  SKILL_DIR,
};
