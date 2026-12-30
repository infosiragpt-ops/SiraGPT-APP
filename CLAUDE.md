# CLAUDE.md — SiraGPT Agent Workspace

## Project Overview
SiraGPT es una plataforma AI full-stack (Next.js 14 + Express.js) con sistema multi-agente, generación de contenido visual, documentos, y orquestación tipo OpenClaw.

## Arquitectura
- **Frontend:** Next.js 14 (React), app/ directory, shadcn/ui, TailwindCSS, Zustand stores
- **Backend:** Express.js en `backend/`, Prisma ORM, PostgreSQL, Redis
- **Agentes:** Sistema multi-agente en `backend/src/services/agents/`
  - `agent-core.js` — núcleo del agente
  - `agent-task-runner.js` — ejecutor de tareas, error classifier, dynamic tool list from manifest
  - `agent-tools.js` — registro de herramientas + static checks (weak_crypto, unsafe_html, etc.)
  - `visual-media-tools.js` — 11+ tools: generate_image, create_chart, create_organigram, create_mermaid_diagram, create_infographic_svg, create_dashboard_html, generate_video, create_comparison_table, create_process_flow, create_timeline, create_kanban_board. Chart subtypes: funnel, gauge, waterfall, heatmap, treemap. Infographic section types: stat/list/quote/progress
  - `tool-manifest.js` — declarative tool registry with manifests, budgets, output format validation
  - `agentic-langgraph.js` — orquestación LangGraph
  - `task-tools.js` — artifact system with atomic save, MIME mappings
  - `task-store.js` — SQLite-based task store with fast user index, snapshot compression
  - `code-sandbox.js` — sandboxed code execution with size limits
- **Document Pipeline:** `backend/src/services/sira/document-pipeline-registry.js` — declarative registry with 20+ parsers/generators, contentQualityScore, formatAdvice
- **CI:** `.github/workflows/ci.yml` (frontend + backend + security + docker)

## Comandos importantes
```bash
npm run dev            # Next.js dev server (puerto 3000)
npm run build          # Next.js build
npm test               # Tests backend (Node --test) - ~2900 tests
npm run lint           # ESLint (ratchet: max-warnings 50)
npx tsc --noEmit --skipLibCheck   # TypeScript check
npm run type-check     # TSC completo
```

## Reglas para Claude
1. **No modificar la UI/componentes visuales** — solo funcionalidad interna. El UI lock
   (`scripts/verify-ui-lock.sh`, 270 archivos) lo verifica en CI; levantarlo es decisión de Luis.
2. **Trabajar en:** agentes, herramientas de generación, pipelines, sistema de archivos, backend
3. **Nunca push a `main`.** Todo cambio = rama + PR a `production-main` en
   `https://github.com/infosiragpt-ops/SiraGPT-APP`, esperar el check
   "CI · required checks passed", squash-merge (`gh pr merge <n> --squash`). Desde
   2026-09-26 la protección ya **no** exige la rama al día (el merge queue de GitHub no
   existe para repos de cuenta personal): no hace falta `gh pr update-branch` tras cada
   fusión ajena. La integración la valida el CI del push a `production-main`, que la
   publicación espera; si el PR estaba al día, la publicación reutiliza el CI del PR
   (árbol git idéntico) y arranca sin esperar. Un PR con cambios que dependan de otro
   recién fusionado sí conviene actualizarlo antes. No usar `--admin` con CI rojo.
4. **Cada cambio debe mantener CI verde** — correr los tests afectados (`node --test`),
   `git diff --check` y `bash scripts/verify-ui-lock.sh` antes de abrir el PR.
5. **Priorizar:** estabilidad, rendimiento, cobertura de errores, calidad de código.
6. **Producción es la Lenovo de oficina** (túnel Cloudflare → siragpt.com), no Hostinger ni
   un VPS nuevo. **Desde 2026-09-12 la publicación es automática**: cada squash-merge a
   `production-main` dispara el workflow "Publish production (Lenovo)"
   (`.github/workflows/publish-production.yml`) en el runner self-hosted de la Lenovo
   (`deploy/lenovo-runner`, contenedor `siragpt-github-runner`), que espera el CI del push
   y ejecuta el mismo `publish.sh` con todas sus barreras (fast-forward, sin diffs de
   schema, rollback). Cambios de schema/migraciones siguen siendo release manual por SSH.
   Nunca `compose down -v`, nunca `git reset --hard`, nunca mover DNS ni crear otro `.env`.
7. **Secretos:** jamás en el chat, en commits ni en docs. Viven en Replit Secrets y en el único
   `.env` de producción. Un secreto nuevo se pide a Luis por canal enmascarado.
8. **Producto:** `/agentes` es la superficie canónica (`/chat` y `/code` redirigen; no revivir
   `/code`). DeepSeek V4 Flash/Pro se muestran con sus nombres originales "DeepSeek V4 Flash" /
   "DeepSeek V4 Pro" (decisión de Luis, 2026-09-26; los alias "Sira Rápido" / "Sira Pro" solo se
   aceptan como entrada); nunca el model_id crudo; nada de OpenRouter en la UI. Una app cuenta como
   "Conectada" solo con token válido + health, nunca por abrir un navegador o un catálogo.

## Visual Tools Inventory (34 tools)
| Tool | File | Description |
|------|------|-------------|
| generate_image | visual-media-tools.js | SVG/PNG image generation |
| create_chart | visual-media-tools.js | 8 chart types + funnel/gauge/waterfall/heatmap/treemap |
| create_organigram | visual-media-tools.js | Org chart with SVG |
| create_mermaid_diagram | visual-media-tools.js | Mermaid diagram → HTML |
| create_infographic_svg | visual-media-tools.js | Infographic with stat/list/quote/progress sections |
| create_dashboard_html | visual-media-tools.js | HTML dashboard with KPIs |
| generate_video | visual-media-tools.js | Storyboard fallback SVG |
| create_comparison_table | visual-media-tools.js | Feature comparison table |
| create_process_flow | visual-media-tools.js | Process flow SVG (themes, icons, arrows/chevrons/circles) |
| create_timeline | visual-media-tools.js | Timeline visualization |
| create_kanban_board | visual-media-tools.js | Kanban board SVG |
| create_swot_analysis | visual-media-tools.js | SWOT 2x2 matrix SVG (Strengths/Weaknesses/Opportunities/Threats, 4 themes) |
| create_eisenhower_matrix | visual-media-tools.js | Eisenhower urgency×importance 2x2 SVG (Do/Schedule/Delegate/Eliminate, 4 themes, axis labels) |
| create_raci_matrix | visual-media-tools.js | RACI responsibility assignment matrix SVG (tasks × roles grid, R/A/C/I pills, legend, 4 themes) |
| create_business_model_canvas | visual-media-tools.js | Osterwalder 9-block BMC SVG (KP/KA/KR/VP/CR/Ch/CS top + Cost/Revenue bottom, 4 themes) |
| create_pyramid_diagram | visual-media-tools.js | Hierarchical pyramid SVG (2-8 levels, optional inverted, per-level descriptions + side labels, 4 themes) |
| create_porters_five_forces | visual-media-tools.js | Porter's Five Forces SVG (Rivalry centre + 4 surrounding forces, optional intensity pills, 4 themes) |
| create_risk_matrix | visual-media-tools.js | Probability × impact risk matrix SVG (3/4/5 grid, heatmap cells, plotted risk markers, side legend, 4 themes) |
| create_funnel_diagram | visual-media-tools.js | Conversion funnel SVG (2-8 stages, auto conversion %, drop-off arrows, per-stage colors, 4 themes) |
| create_value_proposition_canvas | visual-media-tools.js | Strategyzer VPC SVG (Customer Profile + Value Map halves, 6 sub-sections, FIT bridge, 4 themes) |
| create_pestel_analysis | visual-media-tools.js | PESTEL macro-environmental SVG (6 dimensions in 3×2 grid, letter badges, color-coded per axis, 4 themes) |
| create_radar_chart | visual-media-tools.js | Radar/spider chart SVG (3-8 axes, 1-4 polygon series, configurable rings, axis tick labels, 4 themes) |
| create_user_journey_map | visual-media-tools.js | UX customer journey map SVG (stages × 5 lanes, top emotion curve with emojis, 4 themes) |
| create_okr_dashboard | visual-media-tools.js | OKR dashboard SVG (objective cards with KR progress bars, red/amber/green status, 4 themes) |
| create_empathy_map | visual-media-tools.js | Design-thinking empathy map SVG (persona centre + Says/Thinks/Does/Feels quadrants + optional Pains/Gains strips, 4 themes) |
| create_lean_canvas | visual-media-tools.js | Ash Maurya Lean Canvas SVG (9 startup-focused blocks — Problem/UVP/UnfairAdvantage/Solution/Channels/Segments/Cost/Revenue/Metrics, 4 themes) |
| create_balanced_scorecard | visual-media-tools.js | Kaplan-Norton Balanced Scorecard SVG (4 perspective bands Financial/Customer/Internal/L&G + cause-effect arrow + status pills, 4 themes) |
| create_ansoff_matrix | visual-media-tools.js | Ansoff growth-strategy 2x2 SVG (Market × Product → Penetration/Development/Development/Diversification with risk pills, 4 themes) |
| create_bcg_matrix | visual-media-tools.js | BCG portfolio matrix SVG (Market Share × Growth with revenue-sized bubbles, Stars/Cash Cows/Question Marks/Dogs quadrants, 4 themes) |
| create_moscow_chart | visual-media-tools.js | MoSCoW prioritization SVG (4 columns Must/Should/Could/Won't Have with feature cards, 4 themes) |
| create_decision_tree | visual-media-tools.js | Decision tree SVG (top-down branching with up to 4 levels × 4 branches, decision/outcome nodes, labelled edges, 4 themes) |
| create_concept_map | visual-media-tools.js | Concept map SVG (2-12 nodes in radial layout + labelled edges + category color groups, 4 themes) |
| create_mindmap_radial | visual-media-tools.js | Radial hierarchical mindmap SVG (central topic + 2-8 main branches with 0-5 sub-topics fanned, 4 themes) |
| create_swimlane_diagram | visual-media-tools.js | BPM swimlane SVG (lanes × stages grid, tasks in cells, optional handoff arrows, 4 themes) |

## Backend Reliability Utilities

### `src/utils/async-guard.js`
**AsyncGuard** — Resource management with timeout, cleanup, and FinalizationRegistry.
- `guard.run(promise, opts)` — wraps a promise with timeout + abort signal
- `guard.route(fn, opts)` — Express middleware wrapper with per-route labels
- `GuardError` — thrown on timeout, enriched with `guardId`, `guardElapsedMs`
- `FinalizationRegistry` — GC safety net for abandoned guards
- `raceWithSignal(promise, signal)` — exported helper for AbortSignal integration
- Tests: 42/42 passing

### `src/utils/fetch-instrument.js`
**FetchInstrument** — Global fetch patching with OTel tracing, header sanitization, timeout.
- `install()` / `uninstall()` — replace `globalThis.fetch` with traced version
- `sanitizeFetchInit(init)` — strips forbidden headers (Connection, Keep-Alive, etc.)
- OTel spans per request with method, URL, status, duration attributes
- Request/response body size metrics (bytes read/written)
- Tests: 38/38 passing

### `src/utils/circuit-breaker.js`
**CircuitBreaker** — State machine (CLOSED/OPEN/HALF_OPEN) for external service resilience.
- Rolling-window failure counting with configurable threshold
- `call(fn, opts)` — guarded invocation with timeout (CircuitTimeoutError)
- External AbortSignal integration (not counted as failures)
- `CircuitOpenError` — fast-fail when breaker is OPEN
- `forceState()` / `reset()` — manual intervention
- `toJSON()` — metrics snapshot for monitoring
- Tests: 33/33 passing

### `src/utils/async-handler.js`
**enhanced asyncHandler** — Express async route wrapper with guard integration.
- Backward-compatible microtask-level error forwarding
- Optional per-route timeout (`{ timeoutMs: 30_000 }`) via AsyncGuard
- Headers-sent detection (`res.headersSent` / `res.writableEnded`) — no double-send
- Sync-throw propagation from non-async handlers preserved
- Tests: 12/12 passing

## Test Files (~2900 tests)
- `backend/tests/visual-media-tools.test.js` — 23+ tests for all visual tools
- `backend/tests/agent-task-store.test.js` — 13+ tests for task-store
- `backend/tests/agent-task-runner-classify.test.js` — 10 tests for error classifier
- `backend/tests/code-sandbox-extras.test.js` — code sandbox tests
- `backend/tests/document-pipeline-registry-formats.test.js` — format tests
- `backend/tests/agent-task-route-contract.test.js` — contract tests
- `backend/tests/tool-manifest-helpers.test.js` — budget + output format tests
- `backend/tests/agent-task-durable-events.test.js` — durable event tests
- `tests/agent-tools-improvements.test.ts` — agent tools hardening tests
- `backend/tests/async-guard.test.js` — 42 tests for AsyncGuard
- `backend/tests/fetch-instrument.test.js` — 38 tests for FetchInstrument
- `backend/tests/circuit-breaker.test.js` — 33 tests for CircuitBreaker
- `backend/tests/async-handler.test.js` — 12 tests for enhanced asyncHandler

## Tool Manifest Functions
- `authorizeToolCall()` — clearance-based authorization
- `checkToolUsageBudget()` — per-task call budget enforcement
- `checkOutputFormat()` — file format validation against manifest
- `validateManifest()` — schema validation
- `listManifests()` — get all registered tool manifests

## Backend Reliability Modules (completed ✅)
- `async-guard.js` — Guarded async execution with timeout, cleanup, GC safety
- `fetch-instrument.js` — OTel-instrumented fetch with header sanitization
- `circuit-breaker.js` — Circuit breaker for external service resilience
- `async-handler.js` — Enhanced Express error wrapper with guard integration
- `retry-with-backoff.js` — Retry wrapper with exponential backoff, jitter, circuit breaker delegation
- `error-telemetry.js` — Structured error reporter factory bridging to OTel spans
- `agent-collaboration.js` — Multi-agent coordination (fork-join, chain, vote, review) with guard, retry, circuit breaker
- `progress-stream.js` — Unified SSE progress reporter with stage transitions, heartbeat, elapsed tracking
- `document-intent-analyzer.js` — Multi-document intent analysis with heuristic and LLM-based detection

## Document Pipeline Improvements (completed ✅)
### Batch upload
- **Upload limit**: 10 → 50 files per batch (`upload.array('files', 50)`)
- **Default MAX_UPLOAD_FILES**: 10 → 50 (env `MAX_UPLOAD_FILES`, capped at 100)
- **Parallel processing**: files processed in batches of `MAX_CONCURRENT` (env `SIRAGPT_UPLOAD_CONCURRENCY`, default 5)
- **Cross-document context**: batch context stored, intent analysis auto-triggered for 2+ files

### Document size caps
- **MAX_DOC_CHARS**: 300KB → 1MB (env `SIRAGPT_RAG_MAX_DOC_CHARS`)
- **MAX_COLLECTION_CHUNKS**: 2000 → 10000 (env `SIRAGPT_RAG_MAX_CHUNKS`)
- **MAX_DATA_ROWS_PER_SHEET**: 50 → 5000 (spreadsheet extraction)

### Large file safety
- **Memory-safe PDF sampling**: files > 150MB skip to sampled mode (first/middle/last sections, each capped at 300KB)
- **MEMORY_SAFE_MAX_BYTES**: env `SIRAGPT_MEMORY_SAFE_MAX_BYTES`, default 150MB

### Files modified
- `backend/src/services/upload-security-policy.js` — default limits increased
- `backend/src/routes/files.js` — parallel batch processing + cross-doc analysis
- `backend/src/services/fileProcessor.js` — memory-safe PDF path + higher spreadsheet limit
- `backend/src/services/rag/operational-runtime.js` — MAX_DOC_CHARS 300K → 1M
- `backend/src/services/rag-service.js` — MAX_COLLECTION_CHUNKS 2000 → 10000 (env-configurable)
- `backend/src/services/document-intent-analyzer.js` — **NEW**: per-doc + cross-doc intent analysis
- `backend/tests/document-intent-analyzer.test.js` — **NEW**: 29 tests for intent analysis

## Cowork System (completed ✅)
### Auto-File Bridge
- **File**: `backend/src/services/auto-file-bridge.js`
- Auto-converts pasted/dropped content (≥200 chars) into analyzable document objects
- Detects format: JSON, CSV, XML, HTML, YAML, Markdown, SQL, Python, JS/TS, Shell, Log
- Ingests into Prisma DB + Document Intelligence + RAG indexing pipeline
- Cross-document intent analysis auto-triggered for batch uploads
- **API**: `POST /api/cowork/auto-file`, `POST /api/cowork/auto-file/batch`, `GET /api/cowork/auto-files`

### Deep Document Analyzer
- **File**: `backend/src/services/deep-document-analyzer.js`
- Domain detection: legal, financial, academic, medical, technical, business (keyword scoring)
- Entity extraction: email, phone, URL, date, money, percentage, IP, SSN, credit card, DOI, IBAN
- PII sensitivity levels: critical, high, medium, low (auto-redaction for critical)
- Structure extraction: markdown + numbered headings, TOC detection
- Risk assessment: domain-specific (data exposure, PII density, legal clauses, financial amounts, infrastructure exposure)
- Quality metrics: readability, completeness, coherence, domain relevance, risk score, information density → letter grade (A-F)
- Auto-tagging: domain + entity types + key phrases
- **API**: `POST /api/cowork/analyze-deep`, `POST /api/cowork/analyze-deep/file/:fileId`

### Active Memory
- **File**: `backend/src/services/active-memory.js`
- Two-tier memory: short-term + long-term
- Auto-promotion: short-term → long-term after 3+ accesses or strength ≥ 0.8
- Auto-demotion: long-term → short-term when access count = 0 and strength < 0.3
- Content-hash deduplication
- Semantic recall with weighted scoring (relevance, recency, strength, access, tier)
- Memory prompt builder for system prompt injection
- TTL-based expiration with stale entry cleanup
- **API**: `POST /api/cowork/memory`, `POST /api/cowork/memory/recall`, `GET /api/cowork/memory`, `DELETE /api/cowork/memory`, `POST /api/cowork/memory/promote/:entryId`

### Session Manager
- **File**: `backend/src/services/session-manager.js`
- In-memory multi-session management per user
- Session CRUD: create, get, list, archive, reset
- Message history with cursor-based pagination
- Session spawning (child inherits recent context from parent)
- Cross-session message forwarding
- Session compaction (keep head + tail, drop middle)
- Auto-cleanup of expired sessions (TTL 24h default)
- **API**: `POST /api/cowork/sessions`, `GET /api/cowork/sessions`, `GET /api/cowork/sessions/:id`, `POST /api/cowork/sessions/:id/messages`, `GET /api/cowork/sessions/:id/history`, `POST /api/cowork/sessions/:id/spawn`, `POST /api/cowork/sessions/:id/compact`, `POST /api/cowork/sessions/:id/reset`, `POST /api/cowork/sessions/:id/send`

### Skills Registry
- **File**: `backend/src/services/skills-registry.js`
- 14 built-in skills across 7 categories (information, document, generation, code, data, agentic, conversational)
- Declarative skill descriptors: tools, prerequisites, side effects, idempotency, acceptance, cost, clearance
- Intent-based skill recommendation with weighted scoring
- Prerequisite verification against runtime context
- Category + tag indexing with query search
- Dynamic registration/unregistration
- **API**: `GET /api/cowork/skills`, `GET /api/cowork/skills/recommend`

### Cowork Engine
- **File**: `backend/src/services/cowork-engine.js`
- Orchestrates all cowork subsystems into a unified experience
- Builds cowork system prompt with: auto-file instructions, deep analysis directives, active memory, skills catalog
- Processes incoming messages: auto-file detection, memory fact extraction, auto-promotion
- Enriches AI requests: auto-file ingestion + deep analysis + memory prompt injection
- **API**: `POST /api/cowork/enrich`
- **Integration**: Auto-injected into `/api/ai/generate` system prompt

### Integration in AI Generate Route
- `backend/src/routes/ai.js` — cowork system prompt + auto-file + deep analysis injected into every chat turn
- Structured content ≥200 chars without attached files auto-filed as virtual documents
- Deep analysis results (domain, quality, risk, PII) injected into system prompt
- Active memory facts included in every turn

### Test Files
- `backend/tests/cowork-system.test.js` — 83 tests for all cowork modules

## Scientific Search + Research Agent (Manus-like) — added 2026-05-18

### `src/services/scientific-search.js`
Unified search over 7 open scientific-paper APIs. arXiv / OpenAlex / CrossRef / Europe PMC work key-less; Semantic Scholar / PubMed (NCBI) / CORE accept optional free keys for higher rate limits. Each provider returns a canonical Paper shape `{ source, doi, title, abstract, authors, year, venue, citations, openAccess, pdfUrl, htmlUrl }`. The unified `search(query, opts)` fans out in parallel with per-provider timeouts, dedupes by DOI/title, and returns ranked papers + a `providers` list + per-provider `errors`. Polite User-Agent uses `SIRAGPT_RESEARCH_EMAIL` env var when set.
- Route: `POST /api/scientific-search` + `GET /api/scientific-search/providers`
- 24 unit tests with mocked fetch.

### `src/services/research-agent.js`
Autonomous "Manus-like" loop: given a topic, runs planner → searcher (scientific-search) → browser (Playwright headless) → vision (OpenAI gpt-4o-mini reading screenshots) → decision (continue/refine/finalise) → synthesiser cycle. Degrades to text-only when Playwright/chromium isn't installed. Emits SSE events `phase` / `paper` / `page` / `finding` / `decision` / `report` so the UI can stream progress in real time.
- Route: `POST /api/research-agent/run` (one-shot) + `POST /api/research-agent/stream` (SSE)
- Depth config: `quick` (3 steps, 2 pages) / `standard` (6 steps, 4 pages) / `deep` (9 steps, 6 pages)
- 15 unit tests.

### Free API keys (optional — `.env.local`)
- `SIRAGPT_RESEARCH_EMAIL` — any email; sets polite UA for OpenAlex/CrossRef/PubMed
- `SEMANTIC_SCHOLAR_API_KEY` — free at https://www.semanticscholar.org/product/api
- `NCBI_API_KEY` — free at https://www.ncbi.nlm.nih.gov/account/ → API Key Management
- `CORE_API_KEY` — free at https://core.ac.uk/services/api
- `RESEARCH_VISION_MODEL` — override the vision model (default `gpt-4o-mini`)

### Slash command `/goal` in chat
The chat composer (`components/chat-interface-enhanced.tsx`) detects a leading `/` and shows a `SlashCommandMenu` listing `/goal` (chain research-agent until findings converge), `/research` (one-shot scientific search), `/summarize` (placeholder). Typing the slash + Enter routes the message to the corresponding backend endpoint via SSE, with toast progress; the final report is copied to clipboard so the user can paste it back into the conversation.

## Context Intelligence System (completed ✅) — added 2026-05-25

Attribution-based context understanding inspired by Anthropic's *On the Biology of a Large Language Model* / attribution graphs research (transformer-circuits.pub/2025/attribution-graphs/biology.html). Six heuristic subsystems plus an orchestrator that explain WHICH user-context signals drove the system's interpretation, what is grounded vs invented, and what the user is likely to ask next.

### `src/services/context-attribution-graph.js`
Builds a 3-layer DAG (surface signals → mid-level abstractions → inferred intents) per turn. Each edge carries a contribution weight in [0,1]. 14 signal types (imperative, named entity, temporal cue, quantity, emotional cue, coreference, document ref, memory fact, history…), 13 intent kinds (analyze, generate, code, search, summarize, translate, compare, extract, explain, plan, visualize, review, converse). Bilingual EN/ES imperative recognition. Exports: `buildGraph(query, context)`, `topContributors(graph, limit)`, `buildAttributionPrompt(graph)`.

### `src/services/multi-hop-intent-reasoner.js`
Decomposes requests into ordered hops: literal → subject → constraint → prerequisite → output_kind → tool_mapping → user_goal. Surfaces missing prerequisites (e.g. "summarize this document" with no docs attached) and flips `needsClarification`. Maps output kinds (chart/table/code/document/etc.) to tool suggestions. Detects 6 constraint patterns (date_range, count_limit, language, format, audience, tone) and 5 user-goal inferences (troubleshoot, learn, decide, produce_deliverable, explore). Exports: `reason(query, context)`, `buildMultiHopPrompt(result)`.

### `src/services/lookahead-planner.js`
Predicts the next 1-3 user requests using 10 workflow archetypes (analyze→visualize, code→test, visualize→explain, search→synthesize, summarize→extract, translate→localize, compare→decide, plan→break_down, draft→review, troubleshoot→fix). Each next-step has a confidence score and an optional tool hint. History-aware scoring boosts steps that fit the recent direction. Exports: `planNextSteps(query, context)`, `buildLookaheadPrompt(plan)`.

### `src/services/knowledge-boundary-detector.js`
Classifies every claim (numbers, dates, named entities, URLs, quotations) in a query or draft answer as grounded / hedged_uncertain / ungrounded_assertion / low_confidence_mention by checking whether the value appears in the available context (docs, memory, history, system prompt). Returns a per-claim verdict, a `riskScore` and a `severity` (low/medium/high). Bilingual EN/ES assertion-verb dictionary. Exports: `extractClaims(text)`, `detectBoundaries(text, context)`, `buildKnowledgeBoundaryPrompt(result)`.

### `src/services/reasoning-faithfulness-check.js`
Compares a stated reasoning trace (list of steps with optional cited evidence) against the actual evidence pool (documents, memory, history, tool results, web results, user input). Each step gets a verdict (supported / weak_evidence / unsupported_claim / evidence_mismatch / unverifiable_opinion) and a faithfulness score. High severity when stated reasoning does not match available evidence. Exports: `normaliseEvidencePool(context)`, `checkFaithfulness(trace, context)`, `buildFaithfulnessPrompt(result)`.

### `src/services/entity-grounding-tracker.js`
Extracts 11 entity kinds (URL, email, phone, money, percent, date, year, proper_noun, acronym, hashtag, mention) and tags each as strongly_grounded / memory_grounded / history_grounded / newly_introduced based on where it appears in context. `groundingRate` and `severity` summarise the picture. Confabulation-suspect entities (newly_introduced) get a verify_before_asserting action. Exports: `extractEntities(text)`, `trackEntities(text, context)`, `buildEntityGroundingPrompt(result)`.

### `src/services/context-intelligence-engine.js`
Orchestrator that runs all six subsystems with isolated try/catch, computes an overall confidence in [0,1], and produces a recommendations list (severity-tagged: high/medium/low/info). Builds a single composite system-prompt block capped at `SIRAGPT_CONTEXT_INTELLIGENCE_BLOCK_MAX` chars (default 3500). Compact telemetry payload via `summariseForLog(report)`. Exports: `analyzeContext(userId, query, context)`, `buildSystemPromptBlock(report, opts)`, `summariseForLog(report)`.

### Integration in cowork-engine + AI generate route
- `backend/src/services/cowork-engine.js` — `enrichAIRequest` now runs `contextIntelligence.analyzeContext` after auto-file/deep-analysis/skills, then appends a Context Intelligence prompt block to `systemPromptAdditions`. Returns `contextIntelligence` field on the response for caller logging.
- Auto-injected into every `/api/ai/generate` turn via the existing cowork enrichment pipeline.

### API routes
Mounted at `/api/context-intelligence/*` in `backend/index.js` (CSRF-protected, optional auth, rate-limited):
- `POST /analyze` — full multi-module report for a query
- `POST /prompt-block` — same, returns the formatted system-prompt block + telemetry summary
- `POST /attribution` — attribution graph only
- `POST /multi-hop` — multi-hop reasoner only
- `POST /lookahead` — lookahead planner only
- `POST /knowledge-boundary` — claim grounding analysis
- `POST /faithfulness` — reasoning trace audit
- `POST /entity-grounding` — entity grounding analysis
- `GET /health` — module list and config

### Tests
- `backend/tests/context-intelligence.test.js` — 65 tests covering all 7 modules (signals, abstractions, hops, lookahead patterns, claim classification, faithfulness verdicts, entity grounding, orchestrator integration). Registered in `backend/package.json` test script.

### Env config
- `SIRAGPT_CONTEXT_INTELLIGENCE_BLOCK_MAX` — system-prompt block size cap (default 3500 chars)

## Context Intelligence — Round 2 (completed ✅)

Four additional attribution-graph-inspired subsystems extending the pipeline to multi-turn conversation analysis, hidden objectives, prompt provenance, and counterfactual robustness probing.

### `src/services/cross-turn-attribution-chain.js`
Sliding-window analysis over up to 20 prior turns. Computes per-turn fingerprints (entities, topic tokens, domain, references) and scores how much each prior turn influences the current request — combining Jaccard entity overlap, topic-token overlap, reference cues, domain continuity, and recency decay. Detects unresolved coreferences, topic-drift, and domain shifts across 7 domain dictionaries (code, finance, legal, product, data, research, writing). Exports: `buildChain(history, currentQuery, opts)`, `buildTurnFingerprint`, `buildCrossTurnPrompt`.

### `src/services/hidden-goal-extractor.js`
12 hidden-goal patterns (decide_whether_to_read, spot_risks, compare_against_peers, make_a_decision, understand_a_concept, troubleshoot_a_problem, persuade_or_pitch, extract_actionables, validate_a_belief, produce_deliverable, plan_a_workflow, learn_to_do_it_myself). Each has a surface regex, supporting signals, weight, and a bilingual clarifying question. 16 context-signal detectors (decision_pressure, audience_mention, deadline_pressure, beginner_phrasing, emotion_urgent, etc.). Flags `needsClarification` when top two candidates are within 0.15. Exports: `extractHiddenGoals(query, context)`, `buildHiddenGoalPrompt`.

### `src/services/prompt-provenance-tracker.js`
Per-turn tracker recording the origin of every block in the final system prompt (14 source kinds incl. system_base, cowork, memory, rag, deep_analysis, context_intelligence, cross_turn, hidden_goal, user_query). Builds concatenated prompt + a sidecar `map` of {offset, length, source, weight, summary}. `attributeText(needle)` returns which block introduced a substring; `summarize()` returns share-of-prompt per source; auto-trims lowest-weight blocks when over maxChars. Exports: `createTracker(opts)`, `ProvenanceTracker` class, `SOURCE_KINDS`, `DEFAULT_WEIGHTS`, `buildProvenancePrompt`.

### `src/services/counterfactual-query-rewriter.js`
Generates 3-12 small perturbations of a query (synonym swaps, formality shifts, scope tighteners/looseners, hedges; bilingual EN/ES). Runs each through a pluggable intent function and produces a `robustnessScore` in [0,1] plus verdict (highly_robust / mostly_robust / brittle / unstable). Used by the engine to flag brittle interpretations before the agent commits to an answer. Exports: `generateRewrites(query, opts)`, `probeRobustness(query, intentFn, opts)`, `buildCounterfactualPrompt`.

### Engine + API integration (Round 2)
- `context-intelligence-engine.analyzeContext` now runs all 10 subsystems and adds `crossTurn`, `hiddenGoal`, `counterfactual` to the report.
- Overall confidence factors in cross-turn continuity (coref-aware penalty) and counterfactual robustness.
- 4 new recommendation categories: `coreference`, `domain_shift`, `hidden_goal`, `robustness`.
- `buildSystemPromptBlock` appends the 4 new prompt sections.
- New routes: `POST /api/context-intelligence/cross-turn`, `POST /api/context-intelligence/hidden-goal`, `POST /api/context-intelligence/counterfactual`, `POST /api/context-intelligence/provenance`.

### Tests
- `backend/tests/context-intelligence-r2.test.js` — 37 tests covering the 4 new modules + engine integration. Combined with round-1, the context-intelligence subsystem has 102 tests, all green.

## Intent Attribution Graph (completed ✅ — 2026-05-25)
Inspirado en el paper de Anthropic [On the Biology of a Large Language Model](https://transformer-circuits.pub/2025/attribution-graphs/biology.html). Aplica los conceptos de attribution-graphs (decomposición en features atómicas, supernodes, circuits multi-hop, planning hacia adelante, intent oculto, calibración de confianza) al **entendimiento de la intención del usuario**.

### Módulos (`backend/src/services/intent-attribution-graph/`)
- `feature-extractor.js` — ~30 categorías de features atómicas (action/object/modifier/constraint/temporal/condition/persona/tone/language/reference/negation/emotion/implicit). Bilingüe ES/EN. Detecta features implícitas (`expect-tests`, `fetch-and-summarize-url`, `resume-prior-task`).
- `attribution-graph.js` — grafo dirigido con 9 tipos de arista (action-on / modifies / constrains / negates / gates / refers-to / implies / styles / targets). Nodo sintético `root` para anclar el grafo.
- `supernode-builder.js` — 15 themes (`build-software`, `fix-defect`, `analyze-document`, `generate-visual`, `deploy-or-run`, etc.) — análogo a los supernodes del paper.
- `circuit-tracer.js` — enumera reasoning circuits multi-hop `root → action → object → implicit/supernode` (análogo al Dallas→Texas→Austin del paper).
- `intent-planner.js` — forward planning con 8 reglas de pre-requisitos y 10 reglas de next-steps anticipados (análogo al "rabbit poetry planning").
- `hidden-intent-detector.js` — 11 patrones de surface-vs-true-goal divergence: frustración, dissatisfaction, time-pressure, open-ended-delegation, decision-help, implementation-not-discussion, etc.
- `confidence-calibrator.js` — score 0–1 + band (`high`/`medium-high`/`medium`/`medium-low`/`low`) + ambigüedades específicas con clarifying questions. Análogo al "known answer vs unknown name" del paper.
- `prompt-formatter.js` — renderiza el reporte en un bloque markdown listo para inyectar al system prompt (cap por defecto 3500 chars, env `SIRAGPT_INTENT_ATTR_BLOCK_MAX_CHARS`).
- `index.js` — orquestador `analyzeIntent(prompt, opts)` → `IntentReport`.

### Integración
- **Chat path**: inyectado automáticamente en `backend/src/routes/ai.js` después del `circuitAttributionBlock`. Disable via `SIRAGPT_INTENT_ATTRIBUTION_GRAPH_DISABLED=1`. Telemetría en log: `[intent-attr-graph] feats=N themes=N circuits=N conf=0.X lang=es dur=Nms`.
- **HTTP**: `POST /api/cowork/intent-attribution-graph` (body: `{ prompt, attachments?, includeBlock?, includeFeatures?, maxBlockChars? }`) → reporte completo + bloque inyectable.

### Tests
- `backend/tests/intent-attribution-graph.test.js` — 70 tests (10 suites) cubriendo cada módulo y 4 escenarios de integración. Registrado en `backend/package.json`.

### Trade-offs
- Pura local, sin llamadas LLM — ~5 ms por turno.
- Complementa (no reemplaza) los módulos previos `context-attribution-engine` y `intent-attribution.js` (que es más conservador). El reporte de IAG agrega supernodes + hidden intents + forward planning + confidence band que esos no proveen.

## Attribution Stack — added 2026-05-25 (round 3)

Comprehensive context-attribution + interpretability layer inspired by
Anthropic's "On the Biology of a Large Language Model"
(https://transformer-circuits.pub/2025/attribution-graphs/biology.html).

### Services
| Module | Purpose |
|---|---|
| `attribution-graph.js` | Causal graph (input → context → feature → intent → action) with weighted edges, ablation, path-finding |
| `intent-attribution-graph/` | Submodule: feature-extractor, supernode-builder, circuit-tracer, hidden-intent-detector, intent-planner, response-validator, multilingual-lexicon, counterfactual-analyzer, confidence-calibrator, prompt-formatter |
| `context-attribution-engine.js` | Meta-orchestrator over concept/graph/multi-hop/plan/suppression/faithfulness |
| `attribution-suite.js` | Higher-level runner that adds belief-state + refusal-safety + entity unifier |
| `concept-extractor.js` | Domain concepts + entity / property / goal extraction (multi-lang) |
| `attribution-supernode-merger.js` | Cluster similar features into themes (Jaccard + cosine) |
| `feature-decay-policy.js` | Per-kind half-lives (constraint=7d, urgency=5min, …) |
| `saliency-decay-tracker.js` | Live/fading/dead bucketing per chat |
| `attribution-anomaly-detector.js` | Per-user baseline + z-score outlier flagging |
| `attribution-rollup-aggregator.js` | Sliding-window telemetry rollup for dashboards |
| `conversational-momentum-tracker.js` | High/medium/low momentum classification |
| `attribution-cache.js` | Content-addressable LRU + memoize |
| `prompt-budget-allocator.js` | Tier-aware systemBlocks trimming |
| `ambiguity-flagger.js` | Borderline-intent detection + clarifying questions |
| `adversarial-prompt-detector.js` | 6 categories: instruction_override / role_swap / system_prompt_exfil / etc |
| `self-reflection-loop.js` | Post-gen faithfulness verdict + retry instructions |
| `attribution-graph-visualizer.js` | Mermaid / Cytoscape / JSON renderers |
| `attribution-graph-comparator.js` | A/B diff with topology + intent shift + centroid drift |
| `token-attribution-tracer.js` | Output-token → input-token mapping |
| `cross-modal-attribution.js` | Per-sentence file-region citations (pdf:p4 / xlsx:Sheet!Range / code:L42-50) |
| `domain-calibration.js` | Legal/medical/financial/code/creative/marketing per-domain thresholds |
| `attribution-natural-language-explainer.js` | Human-readable explanation strings (es/en) |
| `attribution-snapshot-store.js` | JSONL persistence + in-memory mirror |
| `attribution-debug-report.js` | Single-call markdown bundle for support tickets |
| `attribution-replay-engine.js` | Re-run snapshot, diff against today's pipeline |
| `attribution-config-validator.js` | 20+ env coherence checks |
| `attribution-performance-profiler.js` | Per-stage rolling p50/p95 latency aggregates |
| `attribution-prompt-fuzzer.js` | Variant generation + graph-stability probe |
| `attribution-metrics.js` | Per-turn telemetry counters |
| `concept-drift-monitor.js` | Topic-shift detection per chat |
| `cross-turn-entity-tracker.js` | Stable entity registry across turns |
| `cross-turn-attribution-chain.js` | Anaphora / reference resolution |
| `cross-language-entity-unifier.js` | Cluster en/es entity variants |
| `hidden-goal-extractor.js` | Implied-goal detection from soft phrasing |
| `counterfactual-query-rewriter.js` | Generate query variants to expose ambiguity |
| `faithfulness-postprocessor.js` | Score + auto-repair instruction |
| `refusal-safety-router.js` | allow / caution / route_to_human / refuse |
| `belief-state-tracker.js` | What the user thinks is fixed vs pending |

### Routes
- `/api/circuit-attribution/{analyze,concepts,multi-hop,plan,suppression,faithfulness,postprocess,drift,entities,metrics,health}`
- `/api/attribution-explainer/{explain,supernodes,budget,cache-stats,saliency/:chatId,health}`
- `/api/attribution-toolkit/{anomaly/*, rollup/*, fuzzer/*, cross-modal/*, domain/*, reflection, visualize/*, compare/*, perf/*, health}`

### Integration in `ai.js`
The chat route stacks these blocks into the system prompt (env-flag gated):
`circuitAttributionBlock`, `intentAttributionGraphBlock`, `saliencyBlock`,
`adversarialBlock` (gated by `SIRAGPT_ADVERSARIAL_DISABLED`; empty unless the
user text trips an injection/role-swap/exfil pattern). `ambiguityBlock` is
NOT stacked on the default chat path — the chat path's intent report
(intent-attribution-graph) has no `subIntents`, which `ambiguity-flagger`
requires; it is produced via the `attribution-stack-runner` path instead.
`prompt-budget-allocator` runs after assembly to trim overflow without
dropping tier-0 (master prompt, safety alerts, contract).

### Tests
~40 dedicated test files in `backend/tests/attribution-*.test.js` + companions.
End-to-end smoke test at `backend/tests/attribution-end-to-end.test.js`
exercises 20+ modules in 4 scenarios.

### Eval harness
`node backend/scripts/run-attribution-quality-eval.js [--dataset=path.json] [--baseline=snapshot.json --strict]`
runs a 20-case labeled corpus and reports intent precision/recall, topic
coverage, language accuracy, multi-hop accuracy, latency p50/p95. Designed
to gate CI on > 5 % regression vs a baseline snapshot.

### Key env flags
- Block gates: `SIRAGPT_CIRCUIT_ATTRIBUTION_DISABLED`, `SIRAGPT_INTENT_ATTRIBUTION_GRAPH_DISABLED`, `SIRAGPT_SALIENCY_DISABLED`, `SIRAGPT_AMBIGUITY_DISABLED`, `SIRAGPT_ADVERSARIAL_DISABLED`, `SIRAGPT_PROMPT_BUDGET_DISABLED`
- Budget: `SIRAGPT_PROMPT_BUDGET_TOKENS` (default 12000)
- Persistence: `SIRAGPT_ATTRIBUTION_PERSIST=1`
- Cache: `SIRAGPT_ATTR_CACHE_DISABLED`, `SIRAGPT_ATTR_CACHE_TTL_MS`, `SIRAGPT_ATTR_CACHE_MAX`
- Saliency: `SIRAGPT_SALIENCY_HALFLIFE_MS`, `_LIVE_THRESHOLD`, `_FADING_THRESHOLD`
- Anomaly: `SIRAGPT_ANOMALY_BUFFER_SIZE`, `_Z_THRESHOLD`, `_MIN_SAMPLES`
- Momentum: `SIRAGPT_MOMENTUM_BUFFER_SIZE`, `_HIGH_THRESHOLD`, `_LOW_THRESHOLD`
- Reflection: `SIRAGPT_REFLECTION_ACCEPT_THRESHOLD`, `_SOFT_THRESHOLD`, `_MAX_RETRIES`
- Run `attribution-config-validator.validate()` on boot to catch incoherent combinations.

## Document professionalism + Claude-style skills — added 2026-07-03

Calidad profesional de documentos generados y edición quirúrgica que preserva
formato, inspirado en la arquitectura de Agent Skills de Anthropic (docx/pptx
skills con contrato de preservación OOXML).

### PPTX design system (`backend/src/services/document-pipeline/pptx-design-system.js`)
- **5 temas profesionales** con tokens completos (palette 17 claves, fonts
  display/body, chartColors ramp, coverStyle, eyebrow): `aurora` (default
  slate/blue), `boardroom` (ejecutivo oscuro navy+ámbar), `minimal` (blanco,
  tinta casi negra, un acento vivo), `editorial` (crema+verde/terracota,
  Georgia display), `consulting` (blanco+navy estructurado).
- `pickPptxTheme({template, prompt, themeId})` — keywords del prompt del
  usuario ("oscuro/elegante"→boardroom, "minimalista"→minimal, "cálido/
  educativo"→editorial, "estrategia/corporativo"→consulting) ganan sobre el
  mapping por template (business→consulting, legal/premium→boardroom,
  education→editorial, academic→minimal).
- `pickChartType({labels, values})` — series temporales (meses/años/Q1-4)→
  line, partes-de-un-todo (≤6 categorías, suma≈100)→doughnut, default→bar.
- `buildPptx` consume el tema completo (portada, agenda, section dividers,
  bullets, stat, quote, charts con `addDataChart`, footer, takeaway) y
  `buildCoverAccentPng(theme)` cachea el PNG de acento por tema.

### DOCX professional cleanup (`advanced-document-pipeline.js`)
- **Eliminados de TODOS los entregables**: tabla QA "Criterio/Validación/
  Estado", imagen marcador TINY_PNG ("validation mark"), línea de branding
  "Documento generado por el pipeline documental multiagente", y el stub APA
  ("American Psychological Association (2020)…"). Ambos caminos: pandoc
  (`buildDocxMarkdown`) y docx-js (`buildDocx`).
- Referencias reales: sección "Referencias" solo cuando template académico Y
  hay `referenceBriefs` (adjuntos con excerpt) — lista los adjuntos reales.
- `expectedFor` docx: `requiresImage` solo si hay imágenes adjuntas
  (`referenceFiles.some(isImage)`), `minTables: 0` default (blueprint sigue
  en 4 — sus 6 tablas son contenido real). `validateDocx`: check `table`
  honra `minTables: 0` (`Number.isFinite`, no `|| 1`), quality `structured`
  ya no exige `<w:tbl>`.

### Surgical list preservation (`source-preserving-document-edit.js`)
- `sanitizeCapturedParagraphProperties(pPr, {keepNumbering})` — modo lista
  conserva `<w:numPr>` (sectPr siempre se elimina).
- `pickRepresentativeListParagraph(paragraphs)` — captura el primer item real
  de lista del documento; `buildFormattingTemplate` gana `listPPr`/`listRPr`.
- `paragraphXml` soporta `kind: 'bullet'`: con lista fuente clona su numPr
  (marcador real de Word, misma numeración/indentación); sin lista fuente cae
  a párrafo con sangría francesa + "• " visible heredando el rPr del cuerpo.
  Prefijos markdown (`- `, `• `) se deduplican del texto.
- `generateTargetSectionBlocks` emite `block('bullet', …)` en vez de texto
  plano "• …".

### Claude-style skills
- **NUEVO** `backend/src/services/sandbox/skills/pptx.md` (servida vía
  `GET /api/sandbox/skills/pptx`): contrato quirúrgico pptx (runs, layouts
  del propio deck, minimal diff) + reglas de diseño profesional.
- `sandbox/skills/docx.md` reforzada: contrato de preservación (nunca
  rebuild, minimal diff, analizar antes de editar, clonar formato vecino,
  numPr para list items, no tocar sectPr, needle split entre runs).
- `doc-agent/skills.js` (bloques inline del sandbox agent): mismos contratos
  añadidos a los skills docx y pptx + reglas de diseño para decks nuevos.

### Tests (registrados en backend/package.json)
- `backend/tests/pptx-design-system.test.js` — 9 tests (tokens completos por
  tema, pickTheme keywords/template/default, pickChartType, contraste).
- `backend/tests/document-pipeline-docx-professional.test.js` — 3 tests (sin
  artefactos internos + validación pasa; referencias reales solo con
  adjuntos; blueprint conserva minTables 4).
- `backend/tests/docx-list-preserving-edit.test.js` — 6 tests (numPr
  keep/strip, captura de lista, clonado con fuente del doc, fallback "• "
  con sangría, dedupe de marcadores, cuerpo nunca hereda numeración).
- Nota: `document-pipeline-100.test.js` NO está registrado en la suite y está
  roto desde antes (hace `fs.access(artifact.path)` pero el pipeline borra el
  working copy tras persistir en el artifact store — cleanup deliberado).

## Next Improvement Areas
1. **Document pipeline** — add more generator formats (EPUB, RTF, ODT)
2. **Service health probes** — endpoint health monitoring
3. **Rate limiting** — Redis-backed rate limiter for API endpoints
4. **Intent attribution learning** — feed back actual response-success signals into the lexicon/rule weights to self-improve over time.
5. **Front-end attribution panel** — UI that consumes /api/attribution-toolkit/visualize + /attribution-explainer/explain to render an explainability sidebar (UI work is out of scope for this branch per CLAUDE.md rules).
6. **PPTX theme gallery UI** — exponer `listPptxThemes()` para que el usuario elija tema; branding por usuario (logo/colores corporativos) en `pptx-design-system`.
7. **OMML math** — fórmulas Word nativas (hoy texto Cambria Math en el camino docx-js).

## Billing helpers — added 2026-05-26 (feature-cost-estimator.js)

Single source of truth for credit costs + USD labels + plan
recommendations, used by `/api/free-ia/info`, `/api/free-ia/digest`,
`/api/free-ia/plans`, `/api/free-ia/estimate`:

- `estimateCost(feature, {textLength})` — per-call credit cost + breakdown
- `estimateCostBatch(items)` — fan-out preview with usdLabel per item
- `estimateMonthlyCost(usage)` — monthly projection with totalMonthlyUsd
- `getRecommendedPlan(usage)` — cheapest plan fitting projected spend
- `getCostDelta(currentPlan, recommendedPlan)` — $ delta for upsell
- `formatCreditsAsUsd(credits)` — "≈ $0.05" label format
- `creditsToUsdCents(credits)` — integer-cent for financial reports
- `creditsForUsd(usd)` — inverse of creditsToUsdCents (top-up flows)
- `enrichPlanWithPricing(plan)` — full plan-card data + popular flag
- `validatePlanName(plan)` — cheap pre-Zod validator (case-insensitive)
- `pricingTable()` — all enriched plans sorted by price (UI grid + dropdowns)
- `quickEstimate(features[])` — minCost-only fan-out for marketing tables
- `monthlyBreakdownAsCsv(projection)` — RFC-4180 CSV export for Excel/Sheets
- `monthlyBreakdownAsMarkdown(projection)` — GFM table for chat answers
- `comparePlans(from, to)` — structured plan-vs-plan diff for upsell UI
- `recommendUpgradeFromUsage(usage, currentPlan)` — one-call upsell helper
- `findCheapestPlanForBudget(maxUsd)` — best plan within $/month budget
- `affordsFeature(plan, feature, usage)` — pre-flight budget check
- `explainBudgetVerdict(plan, feature, usage)` — human-readable banner text
- `pricingFAQEntries()` — chat-AI knowledge base (7 q/a pairs)

Pricing constants:
- `USD_PER_CREDIT = 5/100_000` (PRO ratio)
- `PLAN_PRICES_USD = { FREE:0, PRO:5, PRO_MAX:10, ENTERPRISE:2 }`
- `PLAN_BUDGETS    = { FREE:0, PRO:100k, PRO_MAX:300k, ENTERPRISE:null }`
- `POPULAR_PLAN    = 'PRO'`

Public endpoints exposing the helpers:
- `GET  /api/free-ia/plans`     — pricingTable
- `GET  /api/free-ia/budget`    — findCheapestPlanForBudget
- `GET  /api/free-ia/compare`   — comparePlans (?from=&to=)
- `GET  /api/free-ia/affords`   — affordsFeature + explainBudgetVerdict
- `GET  /api/free-ia/faq`       — pricingFAQEntries
- `POST /api/free-ia/estimate`  — estimateCostBatch + recommendUpgradeFromUsage (?format=csv|markdown supported)
- `GET  /api/free-ia/digest`    — userQuotaDigest with inlined planInfo + nextTier

100+ unit tests in `feature-cost-estimator.test.js`.

## Paraphrase route — public preview endpoints (no auth, no credits)

Local-compute endpoints the frontend uses to give users a
"try before you pay" experience:

- `POST /api/paraphrase/score`       — estimateAIScoreDetailed → score + components + verdict (likely_ai/mixed/likely_human) + topTells
- `POST /api/paraphrase/score/batch` — multi-text scorer with aggregate ({total, likely_ai, mixed, likely_human, avgScore})
- `POST /api/paraphrase/humanize`    — humanizeText / humanizeChunked (large inputs); no LLM call, just the AI-tell-pattern cleaner
- `GET  /api/paraphrase/surface`     — surfaceVersion + ENDPOINT_INVENTORY + FNV-1a apiFingerprint for cache invalidation

## ⚡ FlashGPT (Cerebras Llama 3.1 8B) — added 2026-05-25, rebranded to FlashGPT

Per the product brief (`/Users/luis/Downloads/SIraGPT.docx`) the free
tier and the cross-plan fallback model is Llama 3.1 8B via Cerebras.
Originally shipped under the brand name "Free IA", later rebranded to
"⚡ FlashGPT" (commit `89fa7f9b feat(free): make FlashGPT unlimited`).
The display name can be tuned per deployment via `FREE_IA_DISPLAY_NAME`.
Wiring:

- **Adapter**: `backend/src/services/ai/cerebras-client.js` — OpenAI-
  compatible wrapper for `api.cerebras.ai/v1`. Exports
  `getCerebrasConfig`, `isFreeIaConfigured`, `createCerebrasClient`,
  `buildFreeIaModelDescriptor`.
- **Env vars**: `CEREBRAS_API_KEY` (required in `.env.local`),
  `CEREBRAS_BASE_URL`, `FREE_IA_MODEL_ID`, `FREE_IA_DISPLAY_NAME`. Legacy
  `GEMA4_*` aliases still override (back-compat).
- **Catalog defaults** moved from `OpenAI/Gema4-31B` →
  `Cerebras/llama-3.1-8b/"Free IA"` in `model-quota-router.js`.
- **Auto-fallback** in `chargeCredits` middleware: on INSUFFICIENT
  balance, when Cerebras is configured, marks `req._fallbackToFreeIA`
  + sets response header `x-sira-fallback: free-ia` (with
  `x-sira-fallback-feature` + `x-sira-fallback-cost`) instead of
  returning 402. Routes opt out via `allowFreeIaFallback: false` (e.g.
  `images.js` — Free IA is text-only).
- **HTTP surface** (`/api/free-ia/*`):
    - `GET  /status`           — config + brand
    - `GET  /configured`       — boolean
    - `GET  /brand`            — brand constants (no Cerebras dep)
    - `GET  /health`           — k8s liveness/readiness (503 when degraded)
    - `GET  /metrics`          — redacted public JSON summary
    - `GET  /metrics/summary`  — one-line digest (`?format=text` for plain)
    - `GET  /metrics.prom`     — protected alias of the unified Prometheus exposition
    - `GET  /info`             — single-call aggregator for picker first paint
    - `POST /metrics/reset`    — admin-only counter reset
  Read endpoints are public except `/metrics.prom`, which uses the shared
  operational metrics policy (`METRICS_TOKEN`, validated super-admin session,
  or explicitly enabled direct loopback). API keys are NEVER leaked.
- **Provider routing** in `ai.js` `createProviderClient('Cerebras')` and
  helper `inferProviderFromModelId` so a `llama-3.1-*` model id always
  routes to Cerebras.
- **Tests** (107+ tests covering the feature, all deterministic):
  `cerebras-client.test.js` (19), `charge-credits-middleware.test.js` (15),
  `plan-credits-catalog.test.js` (8), `free-ia-route.test.js` (14),
  `free-ia-metrics.test.js` (22), `provider-inference.test.js` (11),
  `paraphrase-humanizer.test.js` (21), `paraphrase-engine.test.js` (9),
  `paraphrase-route.test.js` (14).
- **Observability**: `backend/src/services/free-ia-metrics.js` — tiny
  in-memory counter for fallback events (`recordFallback`, `snapshot`,
  `toPrometheusText`). Business attempt/success/error counters are emitted
  by the validated paraphrase handler; instrumented Cerebras calls keep
  provider outcomes separate. Per-feature labels are normalized and capped
  with `__other__`. Exposed via
  `GET /api/free-ia/metrics` (JSON); `GET /api/free-ia/metrics.prom` delegates
  to the protected unified Prometheus handler.
- **Provider routing helper**: `backend/src/services/ai/provider-inference.js`
  — extracted out of `routes/ai.js` for proper coverage. Adds bare-id
  mappings for Anthropic (`claude-*`), Groq (`-versatile`), Mistral
  (`mistral-*`, `codestral-*`); recognises more OpenRouter slug
  prefixes (`qwen/`, `mistralai/`, `cohere/`, `nousresearch/`).

## Paraphrase Humanizer (anti-AI-detection) — added 2026-05-25

Per the spec ("que no jale ia en turnitin"), the paraphrase route now
ships with a rule-based humanizer that runs after the LLM pass to
reduce AI-detector flagging.

- **Module**: `backend/src/services/paraphrase-humanizer.js` — zero-dep,
  deterministic. Replaces 30+ LLM-favourite tells in EN + ES
  ("furthermore", "moreover", "delve", "cabe destacar que",
  "sin embargo", "en conclusión", ...), collapses em-dash overuse,
  boosts burstiness by splitting long sentences. Exports `humanizeText`,
  `estimateAIScore`, `listAITellPatterns`.
- **Wiring**: `/api/paraphrase` applies it automatically for
  `mode === 'humanize'`; other modes opt in with `?humanize=1`. The
  response carries `stealth: { aiScoreBefore, aiScoreAfter, deltaScore,
  transformations, intensity }`.
- **Tunable text cap**: `PARAPHRASE_MAX_TEXT_LENGTH` env var caps
  per-request input length (default 20_000 chars, hard upper 100_000).
- **Per-mode similarity ceilings** (`paraphrase-engine.js`
  `MODE_SIMILARITY_CEILINGS`): humanize/creative 0.55, academic 0.60,
  formal 0.70, shorten 0.78, others 0.72. Caller-supplied
  `maxSimilarity` still wins.
- **Tests**: `paraphrase-humanizer.test.js` (18), `paraphrase-engine.test.js`
  (+6 new for per-mode ceilings).

## GitHub + worldwide research search agents — added 2026-06-04

Discovery layer that lets the chat agent mine open-source projects and
peer-reviewed literature on demand. No new npm deps — stdlib `fetch` + the
existing in-repo reliability utilities.

### `src/services/github-search.js`
Unified search over the GitHub REST API: repositories / code / issues+PRs /
users+orgs / topics, plus `getRepo` / `getReadme` (base64-decoded) and a
`rateLimit` snapshot. Canonical normalised shapes, deterministic star-ranking,
TTL+LRU cache (`github-search-cache.js`), polite User-Agent, optional
`SIRAGPT_GITHUB_TOKEN || GITHUB_TOKEN` (lifts rate limit 10→30/min and unlocks
the token-only code corpus). GitHub 403/429 surfaced as captured errors; degrades
gracefully (e.g. `searchAll` silently drops code search when unauthenticated).
- **Resilience**: outbound calls wrapped in `withRetry` (retry-with-backoff) —
  bounded retry on transient failures only (5xx / 429 / network / timeout),
  never on 4xx incl. 403 quota. Env: `GITHUB_SEARCH_MAX_RETRIES` (default 1),
  `GITHUB_SEARCH_RETRY_BASE_MS` (default 250), `GITHUB_SEARCH_RETRY_DISABLED`,
  `GITHUB_SEARCH_CACHE_TTL_MS` / `_MAX`.
- **Route**: `POST /api/github-search`, `POST /api/github-search/all`,
  `GET /api/github-search/readme`, `GET /api/github-search/health` (authenticated).
- **Tests**: `tests/github-search.test.js` — 22 offline tests (mocked fetch).

### Scientific search — worldwide sources
`scientific-search.js` extended from 7 → 10 providers, adding DOAJ (open-access
journals from ~130 countries), DBLP (global computer-science bibliography) and
DataCite (worldwide datasets/software/theses). All key-less + query-based.
- **Tests**: `tests/scientific-search.test.js` — 30 (was 24).

### Agentic chat tools
Both searches are now first-class tools the chat agent can invoke:
`github_search` and `scientific_search` (registered in `agents/agent-tools.js`
`ALL_TOOLS`; `scientific_search` powered by `scientific-search.js`).

## Academic providers — SciELO / Redalyc / Scopus / Web of Science — added 2026-06-07

`scientific-search.js` extended from 10 → **14 providers** so the chat agent's
`scientific_search` tool reaches Latin-American/Iberian + commercial indices.
No new npm deps (stdlib `fetch` + existing `safeJson`/`clampLimit` helpers).
Two shared mappers were factored to avoid duplication: `mapCrossrefWork`
(CrossRef + SciELO) and `mapOpenAlexWork` (OpenAlex + Redalyc) — both preserve
the exact prior CrossRef/OpenAlex output (existing tests unchanged & green).

- **SciELO** (`searchSciELO`, key-free) — queried via **Crossref member 530**
  (FapUNIFESP, the SciELO DOI agency), NOT `search.scielo.org` whose JSON
  endpoint is now behind a Bunny-Shield JS proof-of-work anti-bot gate (403s
  server-side `fetch`). `openAccess:true` by definition.
- **Redalyc** (`searchRedalyc`, key-free) — via **OpenAlex pinned to the Redalyc
  source** `primary_location.source.id:S4377196100` (works whose *primary* host
  is Redalyc; the looser `locations.source.id` over-matches co-hosted works).
  `htmlUrl` points at the real `redalyc.org/articulo.oa` page; `venue:'Redalyc'`.
  Redalyc-native records often lack DOIs and OpenAlex reports `is_oa:false`.
- **Scopus** (`searchScopus`, key-gated) — Elsevier Scopus Search API
  (`X-ELS-APIKey` header, optional `X-ELS-Insttoken`). `SCOPUS_API_KEY` /
  `SCOPUS_INSTTOKEN`. STANDARD view → no abstract/PDF, first author only,
  `count≤25`. Returns `[]` (no network call) when the key is absent.
- **Web of Science** (`searchWebOfScience`, key-gated) — Clarivate **Starter
  API** (`X-ApiKey` header, `q=TS=(…)` topic search, `db=WOS`, `limit≤50`).
  `WOS_API_KEY` / `CLARIVATE_API_KEY`. Metadata only: no abstract (surfaces
  `authorKeywords` as a snippet), no PDF, no OA flag. Returns `[]` without a key.

DuckDuckGo, Brave (cached, key-gated) and Browser Automation
(`browser_navigate`/`click`/`type`/`scroll`) were already wired (see the
`web_search` adapter and `agent-tools.js` browser tools) — this change only
filled the academic-DB gap requested.
- **Route**: `GET /api/scientific-search/providers` now reports `scopus`/`wos`
  in `keysConfigured`. `scientific_search` tool description lists the new sources.
- **Tests**: `tests/scientific-search.test.js` — +7 (SciELO, Redalyc, Scopus
  no-key/with-key/empty-entry, WoS no-key/with-key); 64 total, all offline.

## Scientific-search — diversity + preprints + OA backfill — added 2026-06-13

Three upgrades to `scientific-search.js` so results actually reflect the
"diverse sources" promise and surface free PDFs. All offline-tested, lint-clean.

- **Source diversification** (`diversifyBySource`, default-on): a soft,
  relevance-preserving post-rank interleave so the top of the list isn't
  monopolised by one provider (Semantic Scholar's precise title matches used to
  fill the whole first screenful). `maxRun=2` keeps the top-2 most-relevant
  hits, then breaks runs of 3+ from one source. Opt out with `diversify:false`
  (also on `POST /api/scientific-search`). No paper dropped/duplicated; no
  starvation when only one source remains. Verified live: top-10 went 1→3 sources.
- **bioRxiv + medRxiv** (14 → **16 providers**): Cold Spring Harbor preprint
  servers as distinct sources (`source: biorxiv`/`medrxiv`), queried like
  SciELO/Redalyc via OpenAlex pinned to each server's canonical
  `primary_location.source.id` (bioRxiv `S4306402567`, medRxiv `S3005729997` —
  the alternate medRxiv `S4306400573` holds 0 works). Key-free, abstracts via
  the OpenAlex inverted index, htmlUrl → the preprint landing page. Shared
  `searchPinnedOpenAlexSource` helper. They feed the diversification pass too.
- **Unpaywall OA PDF backfill** (`enrichWithUnpaywall`, opt-in via
  `opts.unpaywall`): closed-index hits (Scopus/WoS/CrossRef/PubMed/DBLP) often
  carry a DOI but no PDF; Unpaywall (key-free, REQUIRES a contact email) maps
  DOI → best legal OA copy. Bounded + best-effort: skipped without
  `SIRAGPT_RESEARCH_EMAIL`, capped at `maxEnrich` (default 8) parallel lookups
  with a tight timeout, never throws. Opt-in so default search latency is
  unchanged. Exposed on the route + the `scientific_search` agent tool.
- **Wiring**: `research-agent.js` inherits all three automatically (it calls
  `scientificSearch.search`). `scientific_search` tool description + provider
  hints updated. `tests/scientific-search.test.js` — 53 total (+12: diversify,
  biorxiv/medrxiv, unpaywall), all offline.

## Brave Search + X (Twitter) search — added 2026-06-07 (production-hardened)

Two more discovery providers/tools, both key-gated and degrading gracefully
to the existing free, key-less path when unconfigured. No new npm deps. Both
mirror the `github-search` resilience conventions (transient-only `withRetry`).

### Brave Search (web_search provider)
- **File**: `src/services/agents/web-search/providers/brave.js` — added to the
  `web_search` adapter chain (`web-search/index.js`) at **priority 8** (head of
  the general-web tier, before DuckDuckGo=10). Gated on `BRAVE_SEARCH_API_KEY`
  (alias `BRAVE_API_KEY`): the provider's `enabled` getter returns false with no
  key, so `sortProviders` skips it and the chain falls through to the free
  **DuckDuckGo → Wikipedia → SearXNG** providers. Header auth
  (`X-Subscription-Token`), locale → `search_lang`/`country`, HTML-tag stripping,
  dedupe. Returns `[]` (not a throw) on empty results.
- **Hardening**: transient-only `withRetry` (429/5xx/network/timeout retried,
  other 4xx never — `classifyBraveError` + `BraveHttpError`); env
  `BRAVE_SEARCH_RETRY_DISABLED` / `_MAX_RETRIES` / `_RETRY_BASE_MS` /
  `_TIMEOUT_MS`. `freshness` time filter (`pd|pw|pm|py` or `day|week|month|year`,
  bilingual, or an ISO date range) **threaded end-to-end** from the `web_search`
  tool → adapter → provider (cache bucket keeps fresh/non-fresh distinct).
  `extra_snippets` merged into snippets; optional `news` results folded in
  (`source:'brave-news'`, `age` field) when freshness/news requested. Internal
  abort timeout for direct (non-adapter) callers.
- **searchBrain**: the universal catalog's `brave-search` entry
  (`searchBrain/universal/providers/catalog.js`) flipped from `disabled(...)` to
  a real key-gated provider (reads `keys.brave` or env).
- **Tests**: `tests/web-search-brave.test.js` (19), `tests/web-search-adapter.test.js`,
  + 2 cases in `tests/searchbrain-economic-providers.test.js`.

### X (Twitter) search — `x_search` tool + `/api/x-search` route
- **File**: `src/services/x-search.js` — xAI **Live Search** wrapper. Forces
  `search_parameters: { mode:'on', sources:[{type:'x'}], return_citations:true }`
  on the OpenAI-compatible `/chat/completions` endpoint so Grok retrieves recent
  X posts; parses the summary + top-level `citations[]` into `{ url, source }`
  (host-aware `x` vs `web` tagging). Key-gated on `XAI_API_KEY` (base
  `https://api.x.ai/v1`, model `X_SEARCH_MODEL || XAI_GROK_MODEL || grok-4.3`).
  With no key `isConfigured()` is false and `search()` returns
  `{ configured:false, note }` WITHOUT any network call. Injectable `fetchImpl`;
  query-free errors.
- **Hardening**: transient-only `withRetry` (`classifyXSearchError` +
  `XSearchHttpError`; env `X_SEARCH_RETRY_DISABLED` / `_MAX_RETRIES` /
  `_RETRY_BASE_MS`); optional extra `sources` (web/news) alongside X + `mode`
  override; in-memory metrics (`x-search-metrics.js`: searches/posts/errors/
  unconfigured + Prometheus text).
- **Tool**: registered in `agents/agent-tools.js` (`x_search`, args
  `query`/`maxResults`/`handles`/`fromDate`/`toDate`), wired into
  `agentic-chat-stream.js` `baseWebTools`.
- **Route**: `src/routes/x-search.js` mounted `/api/x-search` (parity with
  github/scientific-search): `POST /` (auth + express-validator), `GET /health`,
  `GET /metrics`, `GET /metrics.prom`. API key never leaked in any payload.
- **Tests**: `tests/x-search.test.js` (25), `tests/x-search-metrics.test.js` (8),
  `tests/x-search-route.test.js` (5) — all offline.

## siraGPT Builder — constructor full-stack tipo Replit (added 2026-06-05)

Constructor de apps estilo Replit/Lovable/bolt dentro de SiraGPT: el usuario
describe una idea → un agente hace **seguimiento con preguntas** hasta tener
contexto total → genera plan + archivos → el usuario **ve el código** y una
**vista previa**. Roadmap completo (epics E1–E6 + desktop) en Notion:
"siraGPT Builder · Roadmap". **Excepción a la regla #1**: para esta feature el
usuario autorizó que Claude construya también la UI.

### Backend (`backend/src/services/builder/`)
- `contracts.js` — `COVERAGE_DIMENSIONS` (purpose/platform/coreFeatures/
  dataEntities/style/audience), `QuestionCardSchema`, `ProjectBriefSchema`.
  **`platform` ∈ web | mobile | landing | desktop** (desktop añadido 2026-06-05).
- `intake-engine.js` — entrevista pura/stateless: `coverage`, `nextQuestion`,
  `buildBrief`, `normalisePlatform` (detecta desktop *antes* que mobile para que
  "Electron app"/"escritorio" no caigan en la regla de "app").
- `questions.js` — banco estático de QuestionCards (chip `desktop` incluido).
- `blueprint.js` (E2) — plan determinista; `STACK_BY_PLATFORM.desktop` =
  Electron + React / Node main / SQLite·PostgreSQL / GitHub Releases.
- `scaffold.js` (E3) — archivos starter (preview.html, README, .env.example,
  prisma/schema.prisma).
- `preview.js` (semilla E5) — `buildPreviewHtml(brief)`: HTML autocontenido,
  determinista, **escapado anti-inyección**, temado (oscuro/minimalista/
  corporativo/colorido/moderno) y con marco por plataforma (teléfono / ventana
  desktop / web). Seguro para `<iframe srcdoc>` sandbox (sin JS).
- `llm.js` — adapter LLM por tiers sobre `ai/cerebras-client.js` (FlashGPT/
  Cerebras gratis). **Fail-open a determinismo**: devuelve `null` si no hay key/
  error/timeout/JSON inválido → el caller usa el banco estático. Inyectable
  (`createClient`, `env`) para tests sin red. `extractJson` tolera fences/prosa.
- `question-generator.js` — `generateNextQuestion(session, dimension)`: pide al
  LLM una QuestionCard **contextual** (seguimiento), la valida contra el schema
  y **fuerza la dimensión**; cualquier fallo → fallback al banco estático.
- `codegen.js` (E3+) — **codegen real**: `codegenFromBrief(brief, blueprint?)`
  genera un proyecto **Next.js 14 ejecutable** (App Router, TS) — no solo docs.
  Corre con `npm install && npm run dev` **sin DB**: cada entidad obtiene una
  API route CRUD en memoria (`lib/store.ts`) + página lista/alta. Emite
  `package.json`/`tsconfig.json`/`next.config.mjs`/`app/layout.tsx`/
  `app/page.tsx` (hero+features) /`components/site-nav.tsx` y, por entidad,
  `app/api/<slug>/route.ts` + `app/<slug>/page.tsx`. Slice vertical: solo
  plataformas Next.js (**web/landing**); mobile/desktop → `generated:false` y
  el caller conserva los starters. Puro/determinista, **escapado anti-inyección**
  (jsStr/jsxText) en todo texto del brief. Cableado aditivamente en
  `scaffold.js` (sin colisión de paths).

### Rutas (`backend/src/routes/builder.js`, montado `/api/builder`)
- `GET /intake/questions` — catálogo de cards.
- `POST /intake/step` — `{ session?, answer?, integrations?, constraints?,
  dynamic? }` → `{ session, coverage, nextQuestion, complete, dynamic }`.
  Con `dynamic:true` la próxima pregunta se genera con LLM (auto-fallback).
- `POST /intake/brief` → `{ brief }` (cuando la cobertura está completa).
- `POST /blueprint` → `{ blueprint }` (E2). `POST /scaffold` → `{ blueprint, files }` (E3).

### Frontend (UI — regla #1 levantada para esta feature)
- `lib/builder/intake-service.ts` — cliente tipado (patrón `projects-service`:
  `localStorage "auth-token"` Bearer, `credentials:include`).
- `lib/builder/useIntake.ts` — hook dueño del `session` (round-trip), orquesta
  entrevista → `generate()` (brief → scaffold). `lib/builder/dimensions.ts` —
  meta (label/ícono) por dimensión.
- `components/builder/` — `QuestionCard` (chips/select/multiselect/text),
  `CoverageRail` (stepper %), `ResultPanel` (tabs **Preview** [iframe] / Plan /
  Código con visor + copiar), `BuilderIntake` (shell del chat).
- `app/builder/page.tsx` — página "build studio" oscura, acento violeta
  (`--accent-violet`), Geist Sans/Mono.

### Tests (registrados en `backend/package.json`)
`builder-contracts` · `builder-intake` · `builder-route` · `builder-preview` (7)
· `builder-llm` (7) · `builder-question-generator` (8). Todos verdes; el banco
estático mantiene el camino sin red.

### Env
- `CEREBRAS_API_KEY` — activa el intake dinámico (sin ella, todo cae al banco
  estático). Modelo/baseURL via `FREE_IA_MODEL_ID` / `CEREBRAS_BASE_URL`.

### Pendiente
Codegen real para mobile/desktop (hoy solo web/landing) · ejecutar el proyecto
generado en vivo / WebContainers (E5) · persistencia de builds (T2 schema + T8
repo) · brief-synthesizer LLM (T6) · orquestación multi-agente con
ProjectContext compartido (E6). **Hecho:** intake agéntico (LLM + dynamic) ·
codegen real Next.js web/landing (E3+, `codegen.js`).

## /code · Generador de Landing Pages Vite 7 + React 18 + TS — added 2026-06-11

El generador del módulo `/code` (http://localhost:3000/code, modo App) emite un
**proyecto Vite 7 + React 18 + TypeScript real** para AMBOS goals (`landing` y
`app`), ejecutable con ▶ Ejecutar (runner Bun, `bun install` + `bunx vite
--port 5173`). Spec: `docs/code/landing-generator-prompt.md` · plan + decisiones:
`docs/code/plan.md`.

- **Contrato** (`VITE_LANDING_CONTRACT_PATHS` en `lib/code-agent/vite-scaffold.ts`,
  única fuente de verdad, importada por `prompts.ts`): package.json ·
  vite.config.ts · tsconfig.json · index.html · src/main.tsx · src/index.css ·
  src/App.tsx. Stack: Tailwind **v4 vía `@tailwindcss/vite`** (sin
  tailwind.config.js/postcss.config.js — `@import "tailwindcss"` + paleta CSS
  vars en :root + `@theme inline`), framer-motion ^11 (`useInView`, once),
  lucide-react, Syne + Space Grotesk. Componente OBLIGATORIO «Invitar al
  proyecto» (enlace privado readOnly + subtexto exacto «Cualquier persona con el
  enlace tendrá acceso de edición» + Copiar con «¡Copiado!» + invitar por email).
- **Tiers de generación** (`dispatch` en `components/code/ai-code-chat-panel.tsx`):
  motor OpenCode (write/edit, `engineTransportInstructions()`) → streaming LLM
  (bloques fenced `streamOutputFormat()`: un bloque por archivo, ruta SOLO en el
  encabezado ` ```json package.json ` — NUNCA `// path:` dentro del contenido,
  rompe package.json) → determinista.
- **Fallback determinista sin LLM/red**: `lib/code-agent/vite-scaffold.ts` +
  `vite-app-template.ts` + `escape.ts` (jsStr/jsxText/escapeHtml/pickAccentHex,
  anti-inyección con whitelist de paleta/iconos; mismo ctx → bytes idénticos).
  Goal `app` determinista sigue usando `/api/builder/generate` (Next.js CRUD)
  con fallback offline a la landing local.
- **Preview**: `lib/code-preview-build.ts` detecta proyectos Vite/Next
  (package.json con vite/next) y muestra el placeholder «pulsa ▶ Ejecutar» en
  vez de un srcdoc en blanco; `preview-pane.tsx` espera ~3 min (instalación
  fría); el runner (scripts/code-runner.js) mata el dev server zombie al agotar
  los 90s y docker-compose monta `runner_bun_cache` para reinstalaciones tibias.
- **Tests**: `tests/code-agent-vite-scaffold.test.ts` (contrato, determinismo,
  strings de Invitar, resistencia a inyección con parse TSX vía
  `ts.createSourceFile`, theming) + casos Vite en `tests/code-preview-build.test.ts`.
  Tier node --test del root (`npm test`); `tests/lib/` es solo-vitest.

## Agent-first chat + prompted tool-calling — added 2026-06-09

Todo chat nuevo ES un agente (SWE-agent ACI, arXiv:2405.15793 + harness
engineering 2025-26: fallback ladder de tool-calling, budgets en código,
capability gating). Tres cambios:

### 1. Agent-first routing (`agentic-chat-stream.js shouldUseAgenticChat`)
Default invertido: TODA conversación entra al loop agéntico (web_search,
artefactos, documentos, media) excepto smalltalk trivial (`SIMPLE_CHAT_PROMPT`)
y Q&A simple sobre documento adjunto (texto ya inyectado; stream plano es
mejor). La ruta sigue cayendo al stream plano en cualquier run degradado, así
que agent-first nunca cuesta una respuesta. `SIRAGPT_AGENT_FIRST=0` restaura
el routing heurístico legacy.

### 2. Prompted tool-calling (`agents/prompted-tool-calling.js`)
Escalera de fallback para que CUALQUIER modelo maneje el loop:
- `resolveToolCallMode(provider, model)` → `native` (allowlist OpenAI-style) |
  `prompted` (el resto) | `none` (solo si `SIRAGPT_PROMPTED_TOOLS=0`).
- En modo prompted, react-agent (`toolCallMode: 'prompted'`): describe el
  registry en el system prompt (protocolo de bloque ```tool_call JSON +
  worked example), convierte la traza canónica a transcript provider-safe
  (sin `tools`/`tool_choice`/`role:"tool"` — observaciones como mensajes user
  `[TOOL_RESULT <tool>]`), parsea los bloques fenced (o JSON bare con clave
  `tool`, validado contra el registry) de vuelta a `tool_calls`. tool_choice
  forzado (finalize/initial) se emula con instrucción explícita.
- Budgets en código para modelos débiles: cap de herramientas ordenado
  (`capToolsForPrompted`, `SIRAGPT_PROMPTED_MAX_TOOLS` default 10, pinnea
  intent media + RAG) y `SIRAGPT_PROMPTED_MAX_STEPS` (default 10).
- El gate duro `modelSupportsFunctionCalling` en `ai.js` fue reemplazado por
  `resolveToolCallMode`; el modo viaja a `runAgenticChat` y queda en
  `state.meta.runtime.toolCallMode`.

### 3. Creation tools siempre disponibles (`buildDefaultTools`)
Las herramientas de creación (generate_image/video/speech/music + las 30+
diagram/chart tools) se cargan en CADA turno agéntico (un "ahora hazme un
diagrama de eso" a mitad de conversación funciona sin intent inicial). El
tool-selector per-turn mantiene el set efectivo pequeño.
`SIRAGPT_MEDIA_TOOLS_ALWAYS=0` restaura la carga intent-gated.

### Tests
`tests/prompted-tool-calling.test.js` (13) · `tests/react-agent-prompted.test.js`
(5, e2e con cliente fake que verifica payload provider-safe) ·
`tests/agentic-chat-stream.test.js` actualizado (agent-first default + env-off
legacy + resolveToolCallMode + media-always). Registrados en `backend/package.json`.

## Agent harness multi-modelo — Fase 1 (added 2026-06-09)

Convierte cada turno agéntico del chat en un agente estilo Claude con eventos
tipados, gate de permisos y MCP externo, sobre el loop existente
(react-agent + agentic-chat-stream) y el protocolo SSE de razonamiento.

### Backend (`backend/src/services/agent-harness/`)
- `model-capabilities.js` — registry de capacidades por modelo (familias
  OpenRouter: Claude/GPT/Gemini/DeepSeek/Llama/Qwen/Mistral/Kimi/Grok/gpt-oss):
  supportsNativeTools/ParallelToolCalls/Reasoning(+estilo)/contextWindow/
  maxOutputTokens/supportsImages/supportsPromptCaching; defaults conservadores;
  overrides por env `SIRAGPT_MODEL_CAPS_OVERRIDES` (JSON) o settings, AUTORITATIVOS
  en ambos sentidos. `supportsNativeToolTransport` distingue capacidad del modelo
  vs transporte del provider (Anthropic/Mistral directos → prompted).
  `resolveToolCallMode` delega aquí (legacy allowlist solo como fallback de carga).
- `tool-registry.js` — tools declarativas {name, description con cuándo-usar/
  cuándo-no, inputSchema Zod, permissionTier auto|confirm, humanDescription(args),
  execute}; proyección a formato OpenAI (zod-to-json-schema) y a react-agent;
  overlay de metadata (tier/labels) para las ~80 tools existentes y MCP.
- `tools/` — `web_fetch` (open-world con denylist: IP privadas/loopback/metadata
  bloqueadas en URL+DNS anti-rebinding, redirects manuales re-validados ≤5,
  Readability→Turndown→cheerio, cap 50k con marcador), `run_javascript`
  (quickjs-emscripten WASM: 5s interrupt, 64MB, sin require/fs/net/timers,
  console capturada, promesas pump-eadas), `create_artifact` (integra
  task-tools saveArtifact + evento file_artifact existente), `web_search`
  (solo si el toolset no trae uno; delega en agents/web-search).
- `event-stream.js` — eventos SSE tipados con blockIndex+seq monotónicos:
  tool_call_start/tool_executing/tool_result/permission_request/
  permission_resolved/agent_done(steps,toolCalls,durationMs,tokensEstimate);
  graba steps para persistencia (result cap 30k con marcador); wrapTools()
  envuelve cada execute (errores → is_error sin abortar loop).
- `permission-manager.js` — tier 'confirm' pausa el loop (promesa pendiente,
  TTL 2min → deny); POST `/api/agent/permission` {permissionId, decision:
  allow|always_allow_in_chat|deny} (mismo usuario); always_allow cachea por chat.
- `mcp-client.js` — servidores MCP EXTERNOS por usuario (tabla `mcp_servers`,
  headers AES-256 via utils/encryption): discovery por turno (timeout 8s),
  namespacing `mcp__<srv>__<tool>`, tier confirm, llamadas con timeout 30s,
  caché de conexión con TTL, fallos por servidor NUNCA tumban el chat;
  transportes Streamable HTTP → SSE fallback. CRUD `/api/agent/mcp-servers`.
- `run-agent-turn.js` — `attachHarness` (merge + wrap + events) llamado por
  `runAgenticChat` (exportado también como `runAgentTurn`); kill switch
  `SIRAGPT_AGENT_HARNESS=0`; en prompted no se cargan MCP y aplica el cap.
- `agent-steps-store.js` + migración `20260609190000`: tabla `agent_steps`
  (FK message_id CASCADE, full fidelity) + `messages.agent_metadata` JSONB
  (proyección compacta para hidratar historia sin join).

### Frontend
- `components/agent-trace.tsx` — AgentTrace: evolución de ThinkingTrace (mismo
  shimmer/markdown) + timeline de tools (rail conector, iconos por familia,
  spinner dotm-circular-15 en ejecución, check/error, chip args/result con
  CustomCodeBlock y tinte rojo en error), tarjeta de permiso inline (Permitir /
  Permitir siempre en este chat / Denegar), colapso automático en agent_done a
  "Pensó Xs · usó N herramientas". Mensajes históricos hidratan desde
  `agentMetadata` (extractAgentTrace en message-component).
- `lib/api.ts` — tipos AgentStreamEvent + dispatch onAgentEvent +
  `apiClient.resolveAgentPermission`. `lib/chat-context-integrated.tsx` —
  createAgentTraceHandlers (orden blockIndex/seq, dedupe por seq ante
  reconexión). `agentic-steps.tsx` acepta `hideSteps` (cuando AgentTrace está
  activo el sentinel solo aporta artifacts — una sola timeline).
- i18n: namespace `agent` en los 59 locales (16 traducciones a mano + EN
  fallback) vía `scripts/add-agent-locale-keys.js`.

### Tests
`tests/agent-harness-core.test.js` (capacidades+paridad legacy, registry,
eventos, permisos) · `tests/agent-harness-tools.test.js` (SSRF matrix,
redirects, sandbox límites/aislamiento, create_artifact e2e) ·
`tests/agent-harness-mcp.test.js`. Registrados en `backend/package.json`.

### Gotchas
- El cliente directo Anthropic/Mistral NO habla tool_calls OpenAI → prompted
  (los slugs `anthropic/...`/`mistralai/...` vía OpenRouter sí son native).
- `OPENROUTER_API_KEY` está VACÍA en el .env local — los modelos OpenRouter
  caen al failover local; probar OpenRouter real solo en prod.
- E2E local: JWT debe tener fila en `sessions`; backend de pruebas:
  `PORT=5151 node index.js` con la BD localhost.

### Fase 1b (added 2026-06-09, mismo día)
- **UI de ajustes para MCP**: `components/settings/McpServersCard.tsx`
  (patrón MemorySettingsCard, montada al inicio de la sección Apps de
  `app/settings/page.tsx`): lista con toggle enabled + borrar, alta con
  nombre/URL/transporte/headers key-value (se cifran y NUNCA se vuelven a
  mostrar — la lista solo trae `hasHeaders`). Métodos en `lib/api.ts`:
  `listMcpServers/createMcpServer/updateMcpServer/deleteMcpServer` + tipo
  `McpServerInfo`.
- **`parallel_tool_calls` por capacidad**: `react-agent.run` acepta
  `parallelToolCalls` y lo incluye en el payload nativo SOLO cuando es true
  (omitido en negativo — la o-series y varios hosts OSS rechazan el
  parámetro); `runAgenticChat` lo resuelve del capability registry y la ruta
  pasa `provider: actualProvider`.
- **`costUsdEstimate` real** en `agent_done`/`agent_metadata`:
  `estimateCostUsd(provider, tokens)` en event-stream.js con los precios del
  litellm-gateway (blend 75/25 input-heavy); null si el proveedor no tiene
  tarifa (Cerebras). Fix de higiene: los separadores de `plannedKey` en event-stream.js
  llevaban bytes NUL literales (grep trataba el archivo como binario);
  reemplazados por la secuencia escapada backslash-u0000 en el fuente.

## Codex Agent V2 — experiencia agéntica tipo Replit en `/code` (added 2026-06-13)

Subsistema server-driven detrás del flag `CODEX_AGENT_V2` (off ⇒ `/api/codex/*`
→ 404 salvo `/health`; worker no registrado; `/code` idéntico a hoy). Spec:
`docs/codex-agent-ux.md`. Features trazables: `plans/codex-agent-v2/`.

### Backend (`backend/src/services/codex/`)
- `flags.js` — `isCodexV2Enabled(env)` (1/true/on).
- Modelos Prisma `codex_*` (schema.prisma): CodexProject/Run/Event/Action/Checkpoint/RunMetric
  + `CodexRun.prompt`. Migraciones `20260612120000_add_codex_tables`, `20260613100000_add_codex_run_prompt`.
- `runner-client.js` — cliente HTTP del runner (init/write/read/exec/dev); `starter-files.js`
  starter Vite determinista; `workspace.js` provisioning + `gitCommitAll`.
- `project-service.js` — CRUD de proyectos scoped por userId; enriquece el error de provisioning con remediación.
- `event-types.js` — catálogo SSE §5 + `isValidEvent`; `event-store.js` — append-only seq monotónico
  (serializado por run + retry de colisión) + `listEvents` + `createSeqGate`; `redis-pubsub.js` pub/sub
  `codex:run:<id>` best-effort; `run-access.js` ownership.
- `run-queue.js` — cola `codex-runs` + worker flag-gated; `run-processor.js` lifecycle del job
  (run_status, hard timeout, cancel cooperativo, transición terminal status-guarded); `run-service.js`
  createRun/cancelRun/get/list (gates mode/ownership/planRunId/single-active-409); `boot-recovery.js`.
- `agent-loop.js` — loop LLM↔herramientas (narrative/reasoning/action_* por groupId, budgets, cancelación,
  closeBuild = checkpoint→diffstat→métrica→run_summary); `plan-mode.js`; `build-tools.js` (5 tools);
  `llm-turn.js` (Cerebras + prompted-tool-calling); `action-store.js`.
- `checkpoint-service.js` — commit/rollback/diff git real; `run-metrics.js` + `cost-resolver.js`
  (provider_exact/openrouter_generation/estimated) + `pricing-policy.js` (multiplicador por plan);
  `error-patterns.js` clasificador (bloqueante→action_required, benigno→anotación); `config-validator.js`.

### Rutas (`backend/src/routes/codex.js`, montado `/api/codex` tras codex-runs legacy)
`GET /health` (público) · `POST/GET /projects` · `GET /projects/:id` · `*/preview/{start,status,stop}` ·
`POST/GET /projects/:id/runs` · `GET /projects/:id/runs/:runId` · `POST /runs/:id/cancel` ·
`GET /runs/:id/stream` (SSE replay+live) · `POST /checkpoints/:id/rollback` · `GET /checkpoints/:id/diff` ·
`GET /projects/:id/checkpoints`. Creación/lectura de runs scoped por proyecto para no sombrear el codex-runs legacy.

### Frontend (`lib/codex/`, `components/codex/`)
- `timeline-reducer.ts` (puro, dedup por seq, IDs idempotentes) · `run-stream.ts` (SSE fetch, reconexión
  con backoff, corta en 4xx) · `use-codex-run.ts` · `use-stick-to-bottom.ts` · `codex-api.ts` ·
  `use-codex-health.ts` · `model-tiers.ts` · `format.ts` · `workspace-tabs.ts`.
- `run-timeline.tsx` + action-chips-row/reasoning-block · cards plan/checkpoint/run-summary/action-required ·
  `composer.tsx` (+ plan-toggle/power-selector/dictation-button) · bottom-tab-bar/web-tab/checklist-tab ·
  `codex-agent-panel.tsx`. Montado en `app/code/page.tsx` solo si `health.enabled`.

### Tests
~30 archivos `backend/tests/codex-*.test.js` (node --test) + `tests/lib/codex/*` y
`tests/components/codex-*` (vitest, **`--pool=threads`** — el pool forks cuelga en esta máquina).
E2E con git real en tmpdir: `codex-e2e-flow.test.js`. Golden replay: `tests/lib/codex/golden-replay.test.ts`.

### Envs
`CODEX_AGENT_V2` · `CODE_RUNNER_URL`/`CODE_RUNNER_DEV_URL` · `REDIS_URL` (cola+pubsub) ·
`CODEX_WORKER_CONCURRENCY` (2) · `CODEX_RUN_TIMEOUT_MS` (15min) · `CODEX_MAX_STEPS` (24) ·
`CODEX_MAX_TOOLS_PER_TURN` (4) · `CODEX_COST_PROMO_MULTIPLIER` · `CEREBRAS_API_KEY` (LLM).
`logCodexConfig()` valida coherencia al boot.
Autoscaling en caliente del worker: `CODEX_WORKER_MAX_CONCURRENCY` (8; techo, si ≤ floor
desactiva) · `CODEX_AUTOSCALE_QUEUE_DEPTH` (3) · `CODEX_AUTOSCALE_STEP` (2) ·
`CODEX_AUTOSCALE_SCALE_DOWN_MS` (120s) · `CODEX_AUTOSCALE_INTERVAL_MS` (15s).

### Gotchas
- vitest forks pool cuelga aquí → usar `--pool=threads`.
- Tests e2e/integración deben `delete process.env.REDIS_URL` o el publish abre una conexión ioredis
  que mantiene vivo el proceso (cuelga node --test).
- git-real tests: `git config core.autocrlf false` en el repo temporal (Windows CRLF rompe la comparación byte-a-byte).

## Paridad con Claude Code web — etapas publicadas (2026-09-11)

Diagnóstico completo (14 dimensiones, brechas P0/P1/P2 con evidencia) en la página
"Paridad con Claude Code" del 11-sep-2026. Cinco etapas backend, sin UI, ya en `production-main`:

| PR | Etapa | Qué cambia |
|---|---|---|
| #690 | Base segura + modelo | `codex/deepseek-turn.js`: DeepSeek V4 con tool-calling NATIVO para todos los tiers (power → v4-pro, resto → v4-flash); ladder `deepseek → anthropic → openrouter → cerebras` con `exclude`. Runner heredado `github/workspace-runner.service.js` OFF en producción (`SIRAGPT_WORKSPACE_RUN_ENABLED=1` opt-in). |
| #691 | Sesión = repo | `POST /api/codex/projects/clone` clona repos PRIVADOS con el OAuth GitHub del usuario (`-c http.<github>.extraheader`, remote limpio), rama por defecto real, 404 sin acceso; `github/plan` y `github/publish` usan el OAuth guardado si no llega `githubToken`. |
| #692 | Aviso al terminar | `agents/task-store` publica `agent.task.{completed\|failed\|cancelled}` una vez por tarea; `user-notifications` crea la fila de bandeja con `metadata.actionUrl → /agentes/<chatId>`. `SIRAGPT_AGENT_TASK_NOTIFY`. |
| #693 | CI del PR | Tool `github_checks` (`codex/github-checks.js`): checks de la rama `run/<id>`, una `ref` o un `pr`, pasos fallidos de Actions, con la cuenta del usuario. |
| #694 | Memoria y Biblioteca | `codex/user-memory.js` inyecta la memoria Hermes del usuario en el system prompt de codex (`CODEX_USER_MEMORY*`); `use_skill` alcanza los skills de la Biblioteca del usuario. |
| #697 | Repo vinculado al chat | `POST /api/codex/projects/clone` acepta `chatId` (brief.chatId, 409 `chat_already_bound`); `GET /api/github/repos/:owner/:repo/branches`; `publicProject` expone `sourceControl` + `chatId`. UI: `components/agentes/coding-repo-picker.tsx` («Vincular repositorio» → repo + rama → «Abrir en este chat», chip `owner/repo · rama`) montado en `coding-ide-shell.tsx`. Primer levantamiento parcial del UI lock para `/agentes` (re-baseline solo de los archivos tocados). Visible con `AGENTES_CODING_V2=1`. |
| #700 | Cambios y Crear PR | `codex/workspace-changes.js` (cambios del workspace vs rama base, untracked inline, cap; `prepareWorkspaceBranch` → `run/agentes-<proyecto>-<fecha>` + commit). `GET /api/codex/projects/:id/changes` y `POST /api/codex/projects/:id/github/publish-workspace` (428 plan → `confirm` → PR con el OAuth del usuario; repo/base del brief; exige allowlist `CODEX_SELF_HOST_GIT_HOSTS`). UI: pestaña «Cambios» (`components/agentes/coding-changes-pane.tsx`) en el shell: lista de archivos, diff por archivo, «Crear PR» → «Confirmar y abrir PR». |

Pendiente que requiere a Luis: GitHub App (claves en `.env` prod + Replit), cierre del catálogo
de modelos por código, runner aislado gVisor en la Lenovo, `MCP_ALLOWED_HOSTS`, encender
`AGENTES_CODING_V2=1` en producción para exponer el shell de IDE. El UI lock se levanta por
etapas para `/agentes` (Luis lo autorizó el 2026-09-12): cada PR re-baselinea solo los archivos
que toca. Siguiente etapa: montar el flujo de codex (selector de repo, Cambios, PR) en el chat cuando codex esté encendido, no solo bajo `AGENTES_CODING_V2`; sesiones paralelas visibles. Envs nuevas documentadas en
`docs/ENV_VARIABLES.md`.

## Codex Agent — Claude Code parity + Agent SDK (added 2026-07-02)

El loop de APPS (/code) ahora se comporta como Claude Code: modelo fuerte con
failover, verificación real y subagentes especializados. Todo backend (cero
cambios de UI — el timeline ya tolera los kinds nuevos).

### `codex/llm-provider.js` — escalera multi-proveedor
`chatComplete()` provider-agnóstico: **Anthropic (Claude) → OpenRouter →
Cerebras**, primero configurado gana; override con `CODEX_LLM_PROVIDER`.
Modelos: `CODEX_ANTHROPIC_MODEL` (default `claude-sonnet-4-6`),
`CODEX_OPENROUTER_MODEL` (default `anthropic/claude-sonnet-4.6`). Un proveedor
que lanza se pone en cuarentena 5 min y se intenta el siguiente peldaño (la
cuarentena solo re-ordena, nunca descarta). El protocolo prompted de tools es
model-agnóstico, así que subir el modelo sube todo el agente. Claude recibe
maxTokens 8192 (Cerebras conserva 2048). `llm-turn.js` usa la escalera cuando
NO se inyecta `createClient` (los tests conservan el camino legacy Cerebras).

### Tools nuevas en `build-tools.js` (10 total)
- `list_files` — `git ls-files --cached --others --exclude-standard`.
- `type_check` — `bunx tsc --noEmit` vía runner; devuelve los diagnósticos
  REALES al modelo (runner caído = informacional, no error).
- `dev_server_check` — arranca/consulta el dev server y devuelve ready/error +
  tail de logs en vivo (module not found, overlay de Vite…).
- `run_subagent` — delegación al Agent SDK (kind `agent`; `database` y `agent`
  añadidos a `ACTION_KINDS` en event-types.js — `database` faltaba).

### `codex/agent-sdk/` — subagentes especializados
Registro declarativo + mini-loop propio (presupuesto `CODEX_SUBAGENT_MAX_STEPS`,
default 8; sin delegación recursiva; solo su set de tools): `planner`,
`frontend_builder`, `backend_engineer`, `db_architect`, `qa_reviewer` y
`enterprise_analyst` (pedido de negocio → módulos, entidades, roles, flujos,
KPIs — CRM/ERP/inventario/facturación/RRHH/POS). El system prompt del loop
instruye delegar PRIMERO en enterprise_analyst para software de empresa.
Catálogo por HTTP: `GET /api/codex/agents` (auth, flag-gated) → agents + LLM
activo (`describeActiveProvider`).

### `codex/verify-loop.js` — auto-verificación al cierre del build
En `closeBuild`, ANTES del checkpoint (los fixes quedan dentro): `tsc --noEmit`
→ si hay errores, mini-loop reparador (tools read/write/edit/list, prompt de
fixer, `CODEX_VERIFY_FIX_STEPS`=4) → re-check (`CODEX_VERIFY_ROUNDS`=2).
Best-effort por contrato: nunca convierte un build exitoso en error. Se salta
workspaces sin package.json/tsconfig.json. Off con `CODEX_AUTO_VERIFY=0`.

### Tests
`codex-llm-provider.test.js` (13) · `codex-agent-sdk.test.js` (12) ·
`codex-verify-loop.test.js` (8) · `codex-build-tools-v3.test.js` (12) —
registrados en backend/package.json. Los tests del agent-loop fijan
`CODEX_AUTO_VERIFY:'0'` en su env fake para seguir enfocados al loop.

### Envs nuevos (todos opcionales)
`ANTHROPIC_API_KEY` (activa Claude en el loop) · `CODEX_LLM_PROVIDER` ·
`CODEX_ANTHROPIC_MODEL` · `CODEX_OPENROUTER_MODEL` · `CODEX_AUTO_VERIFY` ·
`CODEX_VERIFY_ROUNDS` · `CODEX_VERIFY_FIX_STEPS` · `CODEX_SUBAGENT_MAX_STEPS`.
En prod: pasar `ANTHROPIC_API_KEY`/`OPENROUTER_API_KEY` al contenedor backend
vía el override (allowlist `environment:`).

### Agent SDK v2 (added 2026-07-02, misma noche)
- **Visibilidad en vivo**: cada tool call de un subagente emite action_start/
  action_end reales en el timeline (`↳ <agente> · <cmd>`, mismo groupId que la
  delegación) vía el callback `emitAction` que agent-loop inyecta en el ctx y
  el SDK invoca alrededor de cada ejecución. Crash del callback nunca rompe la
  delegación.
- **Delegación paralela**: un turno compuesto SOLO de run_subagent (≥2) corre
  los especialistas con Promise.all (turnos mixtos siguen secuenciales para
  preservar read-after-write). El system prompt lo anuncia. El seq-gate del
  event-store hace seguros los appends concurrentes.
- **Agentes custom por proyecto**: `.sira/agents.json` en el workspace define
  especialistas propios `[{ name, description, prompt, tools?, maxSteps? }]` —
  validación estricta (nombre ^[a-z][a-z0-9_-]{1,29}$, sin colisión builtin,
  tools ⊆ TOOLS sin run_subagent, maxSteps ≤ 12, prompt ≤ 4000 chars, máx 10).
  run_subagent los carga best-effort en cada delegación; `GET /api/codex/agents`
  expone `custom.{supported,path,allowedTools}`.
- **Contexto automático**: el subagente recibe el árbol de archivos fresco
  (git ls-files) en su primer mensaje — no gasta un paso en orientarse.
- **Nuevo especialista `debugger`** (diagnóstico de causa raíz + fix mínimo,
  con grep_search/type_check/dev_server_check) — 7 builtin en total.
- **Informe con métricas**: durationMs + tokens acumulados en el outcome y en
  el encabezado del reporte.
- Tests: codex-agent-sdk (23) + caso de paralelismo con barrera en
  codex-agent-loop (si el loop fuera secuencial, el primer subagente esperaría
  para siempre → timeout).

## Deployments / Publishing — clon del tab de Replit (flag DEPLOYMENTS_V2, added 2026-06-18)

Clon **de gestión** (no provisiona VMs reales) del tab "Deployments/Publishing" de
Replit: lifecycle de estados, historial de versiones inmutables con hash corto,
dominios propios (registros A+TXT) y un security scan sintético. Patrón
server-driven calcado de Codex V2. Flag off ⇒ `/api/deployments/*` responde 404
salvo `/health`; el módulo `/deployments` muestra empty-state. Opcionalmente
ligado a un `Project` (`webapp`) vía `projectId`.

### Backend (`backend/src/services/deployments/` + `routes/deployments.js`)
- `flags.js` — `isDeploymentsEnabled(env)` (`DEPLOYMENTS_V2` = 1/true/on).
- `pipeline.js` — PURO/determinista (sin reloj ni random): pipeline de 5 fases
  (provision→security_scan→build→bundle→promote), `generateShortHash` (FNV-1a,
  8 hex), `slugifySubdomain`, `machineSpec` (tiers Reserved VM 0.5/2GB…4/16GB con
  USD/mes), `dnsRecordsFor` (A + TXT `sira-verify=`), `securityScanReport`.
- `deployment-service.js` — Prisma **inyectable** (default: cliente compartido),
  todo scoped por `userId`: create/list/get(+versions+domains)/update(geography
  inmutable)/publish (versión inmutable + demote de la previa live)/rollback
  (re-promociona una versión previa como build `isRollback`)/pause·resume·shutdown
  (soft-delete)/securityScan/addDomain·removeDomain/getLogs. `DeploymentError{status,code}`.
- `routes/deployments.js` — montado `/api/deployments` en `index.js` (sin CSRF,
  Bearer como codex). `GET /health` público SIEMPRE 200; resto flag-gated 404.
  CRUD + `/publish` + `/rollback` + `/pause|resume|shutdown` + `/security-scan` +
  `/domains` + `GET /:id/logs` + `GET /:id/logs/stream` (SSE replay + heartbeat,
  `?token=` fallback).
- Prisma: modelos `Deployment` / `DeploymentVersion` / `DeploymentDomain`
  (`@@map deployments|deployment_versions|deployment_domains`) + relación en
  `User`. Migración `20260618200000_add_deployment_tables` (aditiva).

### Frontend (`app/deployments/page.tsx` + `components/deployments/*`)
- `lib/deployments/deployments-api.ts` — cliente tipado (clon de codex-api):
  Bearer `localStorage("auth-token")` + `credentials:include`; el contrato.
- `page.tsx` — auth-gated, `health()` → empty-state si `enabled:false`, si no
  lazy-load `DeploymentsModule` (`ssr:false`).
- `components/deployments/`: `deployments-module` (selector + detalle),
  `deployment-detail` (banner suspended + Reanudar/Ajustar/Escaneo + tabs
  Overview/Logs/Dominios/Gestionar), `overview-tab` (card Production estilo
  Replit + Publicar + timeline), `publish-pipeline` (5 pasos animados),
  `version-timeline`, `logs-tab` (EventSource sobre `logsStreamUrl`),
  `domains-tab` (A+TXT + verificación/TLS), `manage-tab` (settings + Apagar),
  `create-deployment-dialog`, `shared.tsx` (helpers visuales + `timeAgo`).

### Tests
`backend/tests/deployment-pipeline.test.js` (8) + `deployment-service.test.js`
(10, Prisma falso en memoria) — registrados en `backend/package.json`. Verificado
e2e real (servicio+BD y HTTP+auth) + UI en navegador (create→publish→running).

### Gotchas
- El backend ignora `backend/.env PORT=5050` y liga a **5000** (gana `PORT=5000`
  del `.env.local` raíz); el proxy de Next apunta ahí, así que coinciden.
- Un seeder de arranque reescribe la password de `admin@example.com` a `password`
  en cada reinicio del backend (credencial local estable: `admin@example.com` / `password`).

## Planes y pagos — solo dos planes (added 2026-09-12)

Decisión de producto de Luis: la página de planes es **`/planes`** (pantalla
completa, botón «Atrás» arriba a la izquierda, estilo Claude) y ofrece SOLO dos
planes. No revivir tiers ni el plan de $5 en la UI.

| Plan | Precio | Código backend | Acción |
|---|---|---|---|
| **Pro** | $10 USD/mes | `PRO_MAX` (ya costaba $10 en stripe.js / payments.js / proration / feature-cost-estimator; `PRO` $5 queda como tier legado para suscriptores existentes) | `POST /api/payments/stripe` → Stripe Checkout → `/payment/success` (`verify-session` activa el plan aunque no haya webhook) |
| **Hablemos** | a medida | `ENTERPRISE` | Abre WhatsApp con mensaje prellenado (`wa.me/<SIRAGPT_WHATSAPP_NUMBER>`), fallback `/support` |

- **Fuente única de verdad**: `lib/plans-catalog.ts` (copy, precios, `PLAN_DISPLAY_NAMES`
  —`PRO_MAX` se muestra como «Pro»—, `buildWhatsAppHref`, `describeCheckoutError`).
  La consumen `app/planes/page.tsx`, `components/landing/PricingSection.tsx`,
  `components/subscription-manager.tsx` (billing) y `components/UpgradeModal.tsx`,
  que ahora es un shim: cualquier `open=true` (sidebar, error de cuota en el chat,
  evento `open-upgrade-modal`) navega a `/planes`.
- **Backend**: `GET /api/payments/config` (público) → `{ stripeConfigured,
  checkoutAvailable, whatsappNumber, paidPlan, contactPlan }`; la página lo lee en
  runtime, así que habilitar ventas en prod solo requiere el `.env` del backend.
  `stripe-setup.getPriceIdForPlan` **auto-provisiona** producto + precio en Stripe
  (`stripeService.ensurePriceForPlan`, idempotente por `metadata.plan`) cuando solo
  hay `STRIPE_SECRET_KEY`, y lo cachea en `systemSettings`. Sin clave, `POST /stripe`
  responde 503 en español con `code: STRIPE_NOT_CONFIGURED` + número de WhatsApp.
- **Env de producción (Luis)**: `STRIPE_SECRET_KEY` (obligatoria para cobrar),
  `STRIPE_WEBHOOK_SECRET` (renovaciones/cancelaciones; endpoint
  `/api/payments/stripe/webhook`), `SIRAGPT_WHATSAPP_NUMBER` (dígitos con código de
  país), opcional `NEXT_PUBLIC_WHATSAPP_NUMBER` en el build del frontend, y
  `FRONTEND_URL=https://siragpt.com`. Detalle en `docs/ENV_VARIABLES.md`.
- **Tests**: `backend/tests/payments-public-config.test.js`,
  `backend/tests/stripe-setup.test.js` (auto-provisión), `tests/plans-catalog.test.ts`.

## Jev tier steering — escalación flash↔pro (added 2026-09-18)

Consumidor del veredicto `model_family` del juez de turno RLCD × Jev
(PR #744 lo calculaba — incl. el bit `actions.modelFamily.steer` — pero nadie
lo aplicaba). Jev sigue sin ir al picker como modelo de conversación; aquí
dirige el tier del turno.

- **Módulo**: `backend/src/services/ai/jev-router.js` — PURO y síncrono, cero
  llamadas de red (reusa el fan-out único por turno de
  `rlcd/jev-turn-judge.js`). `refineRoutingWithJevJudgement(routing, judged,
  ctx)`: familia `reasoning`/`coding` ⇒ escala flash→pro (preservando la forma
  del id: `deepseek-v4-flash`→`deepseek-v4-pro`, slug openrouter ídem);
  `fast_cheap` ⇒ veta una escalación heurística al tier pro; `balanced`/
  `vision` ⇒ sin opinión. Nunca toca escalaciones a modelos ajenos a los
  tiers Sira. Fail-open por forma (judgement ausente/deforme ⇒ no-op).
- **Cableado**: `routes/ai.js`, tras el juez RLCD y justo antes del bloque que
  aplica el re-ruteo inteligente. Las guardas existentes no cambian: el picker
  siempre gana, plan gate y provider inference deciden el modelo final.
  Telemetría: `routing.jev_tier_steering {family, applied, reasonCode, steer,
  probability}`.
- **Activación**: el bit `steer` ya gobierna todo — requiere el juez RLCD
  activo (`TYPESAFE_API_KEY` + `SIRAGPT_RLCD_JEV`) y
  `SIRAGPT_RLCD_JEV_MODEL_STEERING=1` con confianza ≥
  `SIRAGPT_RLCD_JEV_MODEL_CONFIDENCE` (0.7) y usuario sin modelo elegido.
  Con steering apagado el veredicto se loguea como advisory (shadow natural).
  Override opcional del target: `SIRAGPT_JEV_PRO_TARGET`.
- **Tests**: `backend/tests/jev-router.test.js` — 16 tests offline (tiers,
  mapeo de familias, escalación/veto/advisory/guardas/no-op ante judgement
  deforme). Registrado en `backend/package.json`.

## Skills en el compositor (claude.ai style) — added 2026-09-29

Pedido de Luis: «+ → Skills» justo bajo «Subir documento» y sin «Modo de voz» en ese menú.
- **Catálogo** (`backend/src/services/chat-skills.js`): skills integradas de documentos
  (`services/sandbox/skills/*.md` → Word/docx, PowerPoint/pptx, Excel/xlsx, PDF, CSV) + las
  del usuario en su Biblioteca (`skills-persist`, SKILL.md por usuario). Una del usuario nunca
  sombrea una integrada. `GET /api/skills` (catálogo sin cuerpos) y `GET /api/skills/:name`.
- **Explícita**: la skill elegida viaja como `skills: [name]` (máx. 3) en `/api/ai/generate`,
  `/api/doc/generate` (→ agent-runner `systemAppend`, también por la cola) y `/api/agent/task`
  (→ runner). El cuerpo entra como bloque `selected-skills` (nunca podado por el kernel, tier 0
  del allocator; tope 8k/skill, 16k total). Las chips se limpian al enviar.
- **Automática**: herramienta de harness `use_skill` (catálogo sin nombre, cuerpo con nombre)
  + línea de política en el prompt del loop agéntico — progressive disclosure como Claude.
- **UI**: `components/chat/skills-menu.tsx` (submenú desktop / panel móvil, buscador >6),
  `components/chat/skill-chips.tsx`, `lib/chat/use-composer-skills.ts` (carga perezosa).
- **Tests**: `backend/tests/chat-skills.test.js`, `tests/lib/composer-skills.test.ts`,
  `tests/chat-skills-composer-source.test.ts`, `e2e/chat-skills-menu.spec.ts` (menú, chat, doc).

### Ajustes → Skills, «Descubrir», «/» y memoria (added 2026-09-30)
Paridad con claude.ai (pedido de Luis con capturas):
- **Menú «+ → Skills»**: lista plana alfabética (ícono de pergamino + nombre) de las skills
  ACTIVAS, y abajo «Gestionar habilidades» (Ajustes → Skills · Tuyos) y «Explorar habilidades»
  (Descubrir). `openSettingsSection("skills", { skillsTab })` en `lib/chat/open-settings.ts`.
- **«/» en el compositor**: `SlashCommandMenu` lista primero las skills («Skills») y luego los
  comandos; elegir una la pone como chip. Escribir `/nombre ` también la convierte en chip.
- **Ajustes → Skills** (`components/settings/skills-settings.tsx`, sección `skills` del panel):
  pestañas **Tuyos** («Creado por ti» + «De SiraGPT»: integradas e instaladas; menú ⋮ con
  Probar en un chat / Ver instrucciones / Editar / Desactivar / Eliminar o Quitar) y
  **Descubrir** (destacada, «Para ti», «Nuevas habilidades», categorías con conteos reales).
  «Añadir»: Crear con SiraGPT (chat nuevo con `skill-creator`), Escribir instrucciones,
  Subir una skill (.md / .zip / .skill con SKILL.md, vía JSZip).
- **Catálogo**: `backend/src/services/skills-catalog/*.md` (21 skills en español con
  frontmatter name/title/description/category/added/featured) cargado por
  `services/skills-catalog.js`. `skill-creator` viene instalada por defecto.
- **Estado por usuario**: `.skills-state.json` junto a los SKILL.md del usuario
  (`skills-persist` `readSkillState`/`writeSkillState`, escritura atómica): instaladas,
  desactivadas y quitadas. Las desactivadas salen del menú, de «/» y de `use_skill`.
- **Dónde viven** (2026-12-26): `<UPLOAD_DIR>/.user-skills/<usuario>` (`skillsRoot`), en el disco de los
  archivos, que dura más que el contenedor de cada publicación, y nunca se sirven por URL. Lo que hubiera en
  `/app/data/user-skills` se trae una sola vez (`bringFrom`); lo que se borra, se borra en las dos. Al borrar
  una cuenta se borran (`eraseUserSkills` en `scrub-deleted-user-content`).
- **API** (`routes/chat-skills.js`, CSRF): `GET /library`, `GET /discover`, `POST /`
  (crear o subir), `GET|PUT|PATCH|DELETE /:name`, `POST /:name/install`, `GET /:name/download`.
- **Memoria**: «Para ti» ordena el catálogo con lo que el usuario tiene en Ajustes → Memoria
  (`memory/vault`); la herramienta `save_skill` (tier confirm) guarda skills creadas en el
  chat (memoria procedimental) y la skill `importar-memoria` importa memorias de otro
  asistente con `memory_search`/`memory_write`.
- **Probar**: `startChatWithSkill` (`lib/chat/skills-events.ts`) cierra Ajustes, abre un chat
  nuevo y deja la skill como chip (sessionStorage + evento en vivo).
- **Tests**: `backend/tests/chat-skills-library.test.js`, `tests/components/skills-settings.test.tsx`,
  `tests/components/slash-skills-menu.test.tsx`, casos nuevos en `e2e/chat-skills-menu.spec.ts`.

## Imágenes con el modelo elegido (added 2026-09-29)

Pedido de Luis: un turno con imagen usa SOLO el modelo que el usuario eligió.
- `ai/vision-runtime.js` `modelSupportsVision` reconoce GPT-6 Sol/Luna (`gpt-[5-9]`,
  directo y vía OpenRouter); antes caían como «no ve imágenes» y la imagen se
  desviaba a Gemini → Meta Muse Spark → xAI (fallos «sin saldo»/«no responde»).
- `agent-harness/model-capabilities.js`: familia `openai-gpt6` (`supportsImages`,
  contexto 200k; transporte de tools y razonamiento siguen conservadores).
- `ai-service.generateStream`: un modelo elegido que ve imágenes no recorre otros
  runtimes de visión, ni siquiera ante un rechazo del formato de imagen; el turno
  termina con su error transparente. Solo un modelo elegido que NO ve imágenes
  (p. ej. DeepSeek V4) usa un runtime de visión para leerlas.
- Modelo elegido sin visión + imagen: los runtimes de visión con memo «sin saldo»/clave
  rechazada se saltan (antes se re-llamaban en cada turno, ~40 s de fallos); el log y el
  reporte nombran el proveedor que falló de verdad (`siraProvider`/`siraModel`), y el
  cierre dice «No pude leer la imagen…» en vez de culpar al modelo elegido.
- Tests: `ai-service-provider-failure` (GPT-6 Sol lee la imagen sin cambio de
  modelo; rechazo de imagen no llama a otro runtime), `ai-service-vision-runtime`,
  `agent-harness-core`.

## Sistema visual monocromo + copia en Logs (added 2026-09-29)

Pedido de Luis: interfaz solo en blanco y negro, con acabados más finos, y una
selección/copia de registros consistente en los cuatro tabs de Admin → Logs.

### Monocromo (UI lock re-baselineado para los archivos tocados)
- **Tokens** (`app/globals.css`): `:root`, `.dark` y `.dark.midnight` en grises
  puros (hue 0, sat 0%). Tinta `--foreground` #0A0A0A / #F5F5F5; `--brand`,
  `--accent-violet` (nombre histórico, ahora tinta), `--sidebar-*`, `--chart-*`
  y `--ring` neutros. **El color queda reservado a un solo significado:**
  `--destructive` (errores y acciones irreversibles) — `red`/`rose` no se
  remapean. `--radius` 0.625rem. Escala de sombras en capas `--shadow-{xs,sm,
  md,lg,xl,hairline}` por tema (en oscuro, hairline claro en vez de sombra).
- **Tailwind** (`tailwind.config.js`): `MONOCHROME_PALETTES` remapea
  emerald/green/lime/teal/cyan/sky/blue/indigo/violet/purple/fuchsia/pink/
  amber/yellow/orange/slate/gray/zinc/stone a `neutral` tono a tono → las ~2.400
  clases cromáticas fijas siguen el sistema sin editar cada componente.
  `fontFamily.sans/mono` apuntan a Geist (`var(--font-sans|mono)`); antes
  `font-sans` caía en la fuente del sistema y `font-mono` en JetBrains Mono.
  `boxShadow` usa los tokens de sombra.
- **Acabado global**: selección de texto invertida, anillo de foco nítido,
  scrollbars finas neutras, cifras tabulares en tablas (bloque «Monochrome
  finish» al final de globals.css). Primitivos refinados: button (sombra sm,
  press 0.985), card (rounded-xl), tabs, input, badge, overlays de dialog/
  sheet/alert/drawer (negro 55% + blur 3px).
- **Literales**: los hex/rgb/hsl cromáticos de globals.css y de las clases
  arbitrarias `-[#hex]` de app/ y components/ se convirtieron a su gris de igual
  luminancia; el verde trébol del login/logo/marca pasó a tinta. **No** se
  tocaron colores de contenido o funcionales: plantillas HTML generadas
  (message-component), celdas de Excel, gráficos de datos, logos de terceros
  (Google, fal), ni el icono PWA/manifest/emails/documentos (siguen trébol).
- **Excepción:** los logos de modelos del selector (`.model-logo-chip[data-model-brand]`)
  conservan sus colores de marca (pedido de Luis, 2026-09-29); sin filtro de grises.
- `lib/settings-context.tsx` ya no inyecta `--primary` inline (pisaba `.dark` y
  pintaba botones casi negros sobre el lienzo negro); el selector «Color de
  acento» se quitó de Ajustes.
- Tests fijados actualizados: `brand-clover-source`, `claude-thinking-surface-
  source`, `chat-composer-professional-surface-source` (grises puros, botón de
  parar y rayo «rápido» en tinta). El e2e del compositor (fondo blanco, radio
  20px) sigue intacto.

### Admin → Logs: selección y copia comunes
- `lib/admin/log-copy.ts` (puro): `formatRecords(records, formato)` con
  formatos **Texto · Solo mensaje · Markdown · JSON · Tabla (Excel/TSV)** sobre
  un `CopyRecord` común; `toggleSelection` (Mayús+clic = rango);
  `copyText` con respaldo `execCommand("copy")` si el Clipboard API falla;
  `hasTextSelection` (resaltar texto con el mouse ya no abre el detalle).
- `lib/admin/use-log-selection.ts`: hook por tab — poda la selección cuando las
  filas salen (filtros, en vivo, paginación), **Ctrl/⌘+C** copia la selección
  (salvo que haya texto resaltado o se esté escribiendo), **Esc** la quita, el
  formato se recuerda por navegador.
- `components/admin/log-selection-bar.tsx`: barra + casillas nativas
  compartidas, usadas por «Fallos de respuesta», «Errores del sistema»,
  «Registros en vivo» (conserva sus testids y su formato de texto exacto) y
  «Auditoría». Los diálogos de detalle usan `copyText`.
- Tests: `tests/lib/admin-log-copy.test.ts` (formatos, rango, respaldo) +
  casos nuevos en los tests de componente de los paneles +
  `tests/admin-live-logs-source.test.ts` (los 4 tabs usan la barra común).

## Pulido del chat /agentes — 107 hallazgos auditados (added 2026-09-30)

Auditoría en 10 dimensiones (render, markdown en streaming, a11y, acabado visual,
compositor, estados, móvil, lógica, superficies, carga) con verificación adversarial;
107 hallazgos confirmados (≈91 distintos) aplicados y re-baselineados en el UI lock.
- **Lista de mensajes**: la respuesta en vivo vive en la misma lista con key (sin remontar
  al terminar); auto-seguimiento con intención (rueda/toque/PageUp lo sueltan); el foco no
  sale del compositor al terminar una respuesta; el efecto de foco de imagen corre una vez.
- **Streaming**: `lib/markdown/repair-streaming-tail.ts` repara la cola viva (`**` sin
  cerrar, enlaces a medias, tablas sin fila delimitadora); `$10 y $20` ya no es KaTeX; el
  caret no aparece en cada celda/ítem.
- **Compositor**: borrador por chat sin fugas, ↑ con compositor vacío recupera el último
  mensaje (o el de la cola), Enter del menú «/» no envía «/», quitar un adjunto en subida
  aborta el XHR, autosize sin saltos, pegar desde Excel ya no adjunta una imagen.
- **Detener**: no marca el chat como fallido ni añade texto en inglés.
- **Carga**: WordConnector, ArtifactPanel/Sources/Voz/DocumentPreview perezosos; `docx`
  perezoso en descargas; sin destello blanco en tema oscuro; la lista de chats no espera a
  los modelos.
- Tests: `tests/*-source.test.ts` nuevos (continuidad del stream, robustez del compositor,
  resiliencia del contexto, popovers a11y, sidebar/ajustes, pulido del shell, estabilidad
  del render), `tests/markdown-repair-streaming-tail.test.ts`, `tests/lib/markdown-block-split.test.ts`,
  `tests/components/message-markdown-render.test.tsx`.

## Acabado premium de /agentes — título, visor, memoria y Apps (added 2026-09-30)

Pedido de Luis con capturas de claude.ai. UI lock re-baselineado para los archivos tocados.
- **Título del chat** (`components/chat/chat-title-menu.tsx`): clic en el TÍTULO → renombrado
  en línea con borde celeste fino (`.chat-title-input--celeste`); clic en la FLECHA → menú
  claude.ai: Programar · Convertir en habilidad · Copiar ID de sesión · Fijar (P) · Cambiar
  nombre (R) · Añadir al proyecto › (carpetas del sidebar) · Archivar (A) · Eliminar (D).
  «Compartir» queda en la píldora del header. Carpetas/archivar/programar viven en el sidebar:
  el menú los pide por evento (`lib/chat/chat-actions.ts` `requestChatAction`); «Convertir en
  habilidad» abre un chat nuevo con `skill-creator` y un brief prellenado
  (`setComposerPrefill` → `COMPOSER_PREFILL_EVENT`, consumido en `chat-interface-enhanced`).
  `requestNavigation(href)` navega vía el router del sidebar (`NAVIGATE_EVENT`).
- **Imágenes**: una imagen clicada en la conversación abre un lightbox plano (fondo oscuro,
  cerrar/zoom/descargar/compartir) — `ImageWorkspace viewOnly` → `ImageModal viewOnly`. La
  barra Anotar/Comentar/Quitar fondo/Borrar/Tamaño y «Describir ediciones» solo aparecen con la
  herramienta Imágenes activa (`viewOnly={!isImageGenerationActive}`).
- **Acabado**: «Ir al final» es una píldora *liquid glass* (`.liquid-pill`, acento al hacer
  streaming); la barra de acciones (copiar, regenerar, me gusta…) respira bajo la respuesta
  (`mt-3`, `gap-1`; acciones del usuario `mt-2`).
- **Memoria**: `lib/chat/use-memory-status.ts` (una carga por página, `setMemoryStatusCount`
  tras editar) → check celeste «Activa · N recuerdos» en «+ → Memoria» y píldora «Memoria
  activa» en Ajustes → Memoria.
- **Apps**: al pie de la lista de apps del «+» hay «Más apps · Conecta las aplicaciones que
  SiraGPT puede usar» → `/conexiones`; en Apps, una app conectada muestra «Conectada» en VERDE
  en su propio botón (`.sira-connected-btn`; clic = reconectar).
- **Excepciones al monocromo (decisión de Luis)**: tokens `--celeste` (borde de edición y
  check de memoria) y `--success-green` (app conectada) en `globals.css`; son CSS propio,
  fuera del remapeo de paletas de Tailwind.
- Tests: `tests/agentes-premium-finish-source.test.ts`, `tests/chat-header-title-menu-source.test.ts`.

## Errores de Admin → Logs — cuarto volcado (added 2026-09-30)

Del volcado del 27–30 sep, la mayoría ya tenía corrección en `production-main`
posterior a la línea de log (#835 watchdog, #836 goal-events, #838 claves ilegibles,
#842 slug DeepSeek, #875 abortos y P2034, #884 `[models-dbg]`, #915/#916/#924/#925
saldo, transcripción, visión y atribución). Lo que seguía abierto:
- **Sin saldo ≠ clave rechazada**: xAI responde 403 «used all available credits / monthly
  spending limit», OpenAI 429 «no credits remaining», Anthropic 400 «credit balance is too
  low», Meta 402. `litellm-gateway.classifyProviderError` mira ese texto ANTES del estado
  (antes 403 ⇒ `auth`), y `task-error-classifier` lo clasifica `quota-exhausted` sin
  reintentos antes de la regla de rate-limit (antes 429 ⇒ `rate-limited` reintentable).
- **Telemetría vacía**: `POST /api/telemetry/error` sin mensaje/acción/stack/turno
  (sondas, beacons sin cuerpo) responde 202 y no alerta, audita ni agrupa
  (`isEmptyClientEvent`). Era el issue «client event · unknown» de Errores del sistema.
- **Copia del timeout del chat**: «El modelo cortó la respuesta después de pensar…» —
  sin la frase «no es un fallo de GitHub» heredada de codex.
- **coworkRun.create**: pausa con jitter entre reintentos de P2034 (antes reintentaba en
  el mismo tick y volvía a chocar).
- Solo Luis: saldo/claves de OpenAI (incl. 401 en Files), xAI, Anthropic, Meta; volver a
  guardar en Admin → Conexiones las claves marcadas «ilegible».
- Test: `backend/tests/provider-credit-classification.test.js`.

## Word con la gráfica anterior + burbuja del pedido (added 2026-09-30)

Reporte de Luis: «crea un word con esta información e incorpora esta gráfica en un word en
una página» desapareció del chat mientras «Agente de documentos trabajando» y terminó en «el
agente agotó sus pasos sin producir un archivo verificado».
- **Contexto del turno anterior** (`backend/src/services/previous-turn-document-context.js`,
  `collectPreviousTurnContext`): cuando el pedido apunta al turno previo (deícticos «esta/esa/
  anterior/que generaste» + información/gráfica, o formas pronominales «ponlo/insértala/
  expórtalo»), el runner recibe (1) la respuesta anterior y la descripción de la última
  visualización (título, explicación, tabla de datos) dentro de `<SIRAGPT_SOURCE_CONTENT>`
  (`buildPreviousContentDocumentPrompt`), y (2) la gráfica como PNG real: matplotlib (data URL),
  `type:'chart'` (upload local) o recharts/chartjs/plotly dibujados en servidor
  (`document-visual-embed.buildChartSvg` + `sharp`; líneas multi-serie con `buildMultiLineSvg`),
  guardada como `File` del usuario en `uploads/images` y añadida a los `fileIds` del turno →
  aparece en `/workspace/uploads` y la instrucción ordena insertarla. Sin gráfica renderizable
  (d3/mermaid) viaja la tabla/código y se pide recrearla. Nunca lanza; sin referencia al turno
  previo devuelve `applied:false`.
- **Cableado**: `agents/agent-task-runner.js` (`resolveAgentRunnerTurnContext`, una vez por
  claim, paso visible «Recuperando el contenido y la gráfica del mensaje anterior») y
  `routes/doc.js` (stage + `routingPrompt`). El ruteo (claim/runner-only) sigue clasificando las
  palabras originales; solo el runner ve la instrucción enriquecida
  (`runAgentRunnerForDocRoute({ prompt, routingPrompt })`). Funciona también por la cola async.
- **Burbuja**: `handleAgentTask` (`chat-interface-enhanced.tsx`) solo omitía la burbuja del
  usuario si el chat ya tenía *cualquier* turno del usuario, así que en un chat con historial el
  pedido no se veía hasta que el servidor lo persistía. Ahora `hasUserTurnForGoal`
  (`lib/chat/agent-task-turn.ts`) comprueba que ESE texto sea el último turno del usuario.
- **«Ir al final»**: el viewport del ScrollArea se re-resuelve tras cada render (antes solo al
  cambiar de chat; un remontaje de la lista dejaba el elemento obsoleto sin eventos de scroll y la
  píldora nunca aparecía).
- Tests: `backend/tests/previous-turn-document-context.test.js` (11), `tests/lib/agent-task-turn.test.ts`,
  `tests/chat-agent-task-user-bubble-source.test.ts`.
- Gotcha de entorno: `next dev` con una caché `.next/cache/webpack` vieja sirvió `globals.css`
  SIN el bloque «Premium chat finish» (borde celeste, memoria, liquid-pill) aunque el archivo lo
  tenía; `rm -rf .next/cache/webpack` lo arregla. Producción compila desde cero en Docker.

## Marca: nudo de cinco bucles + «SiraGPT» en el sidebar (added 2026-10-01)

Pedido de Luis con el logo (nudo celta de cinco bucles). UI lock re-baselineado para los
archivos tocados.
- **`components/brand/knot-mark.tsx` (`KnotMark`)**: la marca es geometría vectorial generada
  (nudo tórico T(3,5): 5 bucles exteriores + pentagrama, 10 cruces entrelazados), NO un raster
  calcado. Tubo con bordes en `currentColor` e interior/huecos en `--knot-gap` (blanco /
  `#0d0d0d` por tema en `globals.css`; prop `gap` para paneles tintados, p. ej. el sidebar usa
  `hsl(var(--sidebar-background))`). El entrelazado se dibuja con «parches» del tramo superior
  sobre el trazo completo (mismos vértices → sin muescas). Mismo dibujo en `public/brand/knot.svg`.
  `CloverMark` sigue existiendo para el icono PWA, correos y documentos.
- **Sidebar** (`app-sidebar.tsx`): la cabecera abre con el lockup `data-testid="sidebar-brand"`
  (nudo 22 px + wordmark «SiraGPT» `.sidebar-brand__wordmark`) y el botón de contraer al lado;
  y, en el extremo derecho, SOLO el botón de contraer (`HEADER_TOGGLE_BTN`: 32 px, glifo 20 px).
  Segundo pedido de Luis el mismo día: la campanita (`NotificationCenter`) y el disco
  «Nuevo agente» salieron de la cabecera; «Nuevo agente» sigue como primera fila del nav y ⌘N
  funciona. La bandeja de notificaciones ya no tiene entrada en `/agentes` (queda solo en
  `components/code/workspace-top-bar.tsx`). Los botones Atrás/Adelante salieron antes de la
  tira (el rail de 16 rem no daba para el wordmark; el navegador ya los tiene). El rail
  colapsado muestra el nudo.
- Todos los renders in-app de la marca (BrandLogo, login/registro/recuperación, PWA prompt,
  BrandCycle) usan `KnotMark`.
- Tests: `tests/brand-clover-source.test.ts` (actualizado), `tests/sidebar-brand-header-source.test.ts`,
  `tests/app-sidebar-chat-groups-source.test.ts` (actualizado).

## Video que «desaparece» al enviarlo + guardia de gráficas (added 2026-10-01)

Reporte de Luis: al subir un video, su mensaje desaparecía durante «pensando» y
volvía a aparecer con la respuesta; el día anterior «no podía graficar».
- **Causa del video**: un envío solo con archivo usa el texto automático del compositor
  («Analiza los archivos adjuntos y responde según el contexto del hilo»). El paso B de
  `dedupeMessages` (`lib/message-preservation.ts`) tomaba la burbuja optimista nueva
  (`msg-user-…`) como gemela de CUALQUIER fila estable del mismo rol y texto, aunque fuera
  del turno anterior con otro video, y la descartaba (injertando el video nuevo en el
  mensaje viejo) hasta que el servidor persistía el turno (en la cola, al reclamar la tarea).
  Ahora una gemela por contenido exige adjuntos compatibles (mismo id de subida, o un lado
  sin archivos) y que no haya una respuesta ya terminada entre ambas (texto plano o
  `agent-task-state` con `done`). Las gemelas por `idempotencyKey` no cambian.
  Invariante **I16** en AGENTS.md; tests nuevos en `tests/message-dedupe.test.ts`
  (fallan en pre-fix).
- **Gráficas**: el fallo de ayer era `sira_charts.py` no importable desde `execute_python`
  (helpers en `/workspace/tmp`, scripts en `/workspace`); Luis lo corrigió en #953
  (bootstrap con `sys.path.insert(0, '/workspace/tmp')`). Guardia sin Python ni sandbox:
  `backend/tests/agent-runner-python-helper-staging.test.js` (staging del helper en
  `agent-runner/index.js`, bootstrap del wrapper, instrucción de import en el prompt).
  Invariante **I17** en AGENTS.md.

## Densidad compacta del chat en móvil — paridad claude.ai (added 2026-10-02)

Pedido de Luis con capturas de siragpt.com y claude.ai en iPhone («todo se ve más compacto,
más profesional»). UI lock re-baselineado para los archivos tocados.
- **Causa**: la regla global #78 de `globals.css` (`@media (pointer: coarse)` → `min-height/
  min-width: 2.75rem` en todo botón) inflaba a 44 px cada control del chat en teléfonos:
  cabecera, fila copiar/editar bajo la burbuja, barra de acciones de la respuesta y los
  botones del compositor (su lista de excepciones `pre button, .composer-toolbar button…`
  nunca ganaba por especificidad). Eso separaba y agrandaba todo frente a claude.ai.
- **Fix** (bloque «Compact chat density on phones» al FINAL de `globals.css`): `:is(.chat-
  mobile-header, .composer-input-row, .msg--user, .chat-assistant-message) button:not(…)`
  recupera su geometría propia; el pseudo `::after` de 44 px (≤767px, botones con aria-label
  h-7/h-8/h-9) conserva el área táctil. En ≤767px: cabecera con menos aire arriba, `+`/mic/
  enviar/parar a 36 px, pill del modelo y chips (escudo, anillo, ⚡) a 36 px, fila del
  compositor 3rem, presupuesto del pill 14.9rem (antes 16.1), disclaimer 11px.
- **Mensajes**: la fila bajo la burbuja del usuario es `msg-user-actions` (`mt-1.5`, tiles
  `h-7 w-7` con glifo 14 px) y abre con «hace N min» (`formatRelativeTimeEs` de
  `MessageActionRail`), como claude.ai. El rail de la respuesta no cambia (ya era 28 px).
- Escritorio intacto salvo esa fila (28 px en vez de 24). Verificado en navegador (390×844
  claro/oscuro, 1280 escritorio) y con `e2e/chat-composer-stable-size.spec.ts` (8/8).
- Tests: `tests/chat-mobile-compact-density-source.test.ts` (nuevo),
  `tests/agentes-premium-finish-source.test.ts` (clase de la fila actualizada).
- Gotcha repetido: `next dev` sirvió `globals.css` viejo hasta `rm -rf .next/cache/webpack`.

## Marca: átomo de tres órbitas + «Pensando» como átomo en movimiento (added 2026-10-02)

Pedido de Luis con el SVG del logo («logo de Sira de átomo») y el símbolo de pensar de la
plataforma (canvas «ia-estelas»: «tres puntos de color giran con estela alrededor del punto
central»). Sustituye al nudo de cinco bucles del día anterior. UI lock re-baselineado.
- **`components/brand/atom-mark.tsx` (`AtomMark`)**: la marca es el SVG de Luis tal cual
  (viewBox 400, tres órbitas elípticas 170×62 rotadas −90°/30°/150°, un electrón r=13 en el
  ápice de cada una, núcleo r=24, trazo 9), todo en `currentColor` («tinta»); cada anillo
  lleva el hueco centrado en su electrón (`stroke-dasharray`/`dashoffset`). A ≤32 px aplica
  un tamaño óptico (trazo 16, electrón 19, núcleo 32; prop `weight`) para que el sidebar
  (20–22 px) y las tarjetas de auth (28 px) no queden en hilos de 0,5 px. Mismo dibujo en
  `public/brand/atom.svg`. **`KnotMark`, `public/brand/knot.svg` y `--knot-gap` se eliminaron**
  (sin prop `gap`). `CloverMark` sigue para el icono PWA, correos y documentos.
- **Todos los renders in-app** (sidebar abierto y rail colapsado, BrandLogo, login/registro/
  recuperación/reset, PWA prompt, BrandCycle) usan `AtomMark`.
- **`components/brand/thinking-core.tsx` (`ThinkingCore`, el único glifo «Pensando»)**: ahora es
  el mismo átomo en movimiento. Órbitas y núcleo en la tinta (`--think-accent`); los tres
  electrones recorren su elipse exacta con SMIL `animateMotion` (velocidad constante, fases con
  `begin` negativo, 2.6/3.1/3.6 s) y dejan estela: dos dashes (16 % y 7 % de la órbita) sobre una
  copia del anillo con `pathLength="100"` cuyo `stroke-dashoffset` se anima en sincronía, así la
  cola se curva con la elipse a cualquier tamaño (12 px rail → 48 px). Idle = el logo estático
  (electrón en el ápice, sin estela). CSS (`.claude-asterisk*`, históricos): latido del núcleo
  (`thinking-core-pulse`), y con `prefers-reduced-motion` se ocultan electrones móviles y
  estelas, se muestran los estáticos y el núcleo solo pulsa en opacidad. Sin ripple.
- **Excepción al monocromo (decisión de Luis)**: los electrones son los únicos puntos de color
  de una superficie de pensamiento: tokens `--think-electron-a|b|c` en `globals.css` (celeste
  #38BDF8 / violeta #A78BFA / ámbar #FBBF24; variantes más claras en `.dark`). Los valores son
  una propuesta ajustable en un solo sitio; el canvas original no viajó con sus colores.
- Tests actualizados: `tests/brand-clover-source.test.ts` (átomo, sin nudo, tokens),
  `tests/sidebar-brand-header-source.test.ts`, `tests/claude-thinking-surface-source.test.ts`
  (SMIL + reduced motion), `tests/claude-trace-rail-source.test.ts`.
- **Segunda pasada (mismo día)**: «solo quiero los puntitos sin las líneas» → ThinkingCore no
  dibuja los anillos de órbita (solo electrones + estela + núcleo; idle = tres puntos + núcleo).
  **Favicon y PWA en átomo**: `public/icon.svg`, `favicon.ico` (16/32/48 PNG-in-ICO con trazo
  grueso), `sira-gpt-{180,192,512}.png`, `sira-gpt.png`, `apple-touch-icon.png` y
  `brand/atom-maskable-512.png` se generan con sharp desde el átomo en tinta sobre tile blanco
  (script de sesión, no está en el repo); los `brand/clover-*.png` y `clover-mono.svg` se
  eliminaron (`clover.svg` + `CloverMark` siguen para correos y documentos). Manifest
  `theme_color` #ffffff y maskable al átomo; `layout.tsx` añade `?v=atom` a los iconos para
  que el navegador suelte el favicon trébol cacheado; `sw.js` precachea `/brand/atom.svg`.

## Chats largos: por qué se volvía lento y qué se hizo (added 2026-10-02)

Reporte de Luis: «cuando ya llevo un buen rato hablando se empieza a hacer lento».
Diagnóstico en dos frentes, con las mitigaciones ya existentes respetadas (buffer rAF,
memo de `ChatMessageList`/`MessageComponent`, Virtuoso >40, compactación de contexto).
- **Navegador (por frame mientras llega la respuesta)**: `dedupeMessages` corría dos veces
  por flush (~60 Hz) sobre TODO el chat y el paso B hacía `JSON.parse` de la metadata y una
  regex de normalización sobre cada respuesta histórica por comparación; `shouldRenderChatMessage`
  parseaba `files` de cada mensaje por frame; el efecto de recuperación de tareas del agente
  (`findRecoverableAgentTaskMessage`) recorría todo el historial por frame; y el comparador
  `areMessagePropsEqual` reconstruía firmas/`JSON.stringify(files)` sin atajo cuando el objeto
  era el mismo, y re-renderizaba cada burbuja de agente tras cada turno porque el merge
  recrea `agentMetadata`. Fix: memos por objeto (`WeakMap`, invalidadas por referencia de
  `metadata`/`content`/`files`) en `lib/message-preservation.ts` y
  `lib/chat/message-rendering.ts`; atajo `a === b` y `agentMetadata` por valor en el
  comparador; el efecto de recuperación espera a que termine el stream.
- **Backend (por turno)**: ver «Chats largos — topes del historial por turno» en
  `docs/ENV_VARIABLES.md` (imágenes históricas solo de las 3 filas más recientes, texto de
  adjuntos históricos a 8k, filas de la pila de entendimiento a 6k/1.5k) y
  `GET /api/chats/:id` ya no envía `reasoningDetails` (cadena de razonamiento firmada que el
  cliente nunca lee y que la UI descargaba tras cada turno).
- **Pendiente (decisión de Luis)**: bajar `SIRAGPT_COMPACT_MAX_HISTORY_TOKENS` (80k) /
  ratio de compactación anticipada; mover los bloques volátiles del system prompt detrás del
  historial para que el prefix-caching de OpenAI/DeepSeek/Gemini reutilice el historial;
  umbral de Virtuoso 40 → ~16; `?after=` incremental en `GET /api/chats/:id`.
- Tests: `tests/long-chat-perf.test.ts`, `backend/tests/long-chat-history-caps.test.js`.

## Brief del pedido — entendimiento de lo que pide el usuario (added 2026-10-03)

Pedido de Luis: «mejoras de gran impacto en el entendimiento de lo que pide el usuario» en
`/agentes`. Antes, el ruteo del chat decidía «¿editar archivo o responder?», «¿crear o
modificar?», «¿sobre qué?» con 30+ regex independientes que solo miraban el prompt crudo; los
bloques de entendimiento (conversation-understanding, circuit, IAG, saliency) solo alimentaban
el prompt y nunca el ruteo, y el usuario no veía la interpretación hasta recibir la respuesta.
- **`backend/src/services/request-brief.js`** (puro, ~1 ms): UNA lectura estructurada por turno
  `{ action, deliverable:{kind,format}, target:{kind: attachment|generated_artifact|previous_answer|none,
  name, format}, constraints, references, repair, ambiguity:{score, ask, question, options, note},
  confidence, summary }` a partir del prompt + últimos turnos + adjuntos del turno + ÚLTIMO
  artefacto generado del chat (`agent-runner/artifacts.getLatestConversationArtifact`, una
  query indexada solo si `needsPriorArtifactLookup`) + correferencias + repair. Bilingüe
  ES/EN sin acentos. Refinado opcional fail-open con el tier gratuito (`builder/llm.complete`,
  900 ms) solo para briefs de baja confianza con historial.
- **Cableado en `routes/ai.js`** (tras la fase de entendimiento, antes del triage): cierra la fila
  «Analizando tu mensaje» con «Entendí: Editar el archivo generado «informe.pptx» · azul»
  (detalle = supuesto o «Te pregunto antes de seguir»); emite el frame SSE `request_brief`;
  bloque de sistema `request-brief` tier 0 (`prompt-budget-allocator`) y nunca podado
  (`prompt-kernel` ALWAYS_KEEP), primero tras el master prompt; viaja al loop agéntico
  (`requestBrief`, `requestBriefBlock` en `runAgenticChat`); se persiste en
  `metadata.requestBrief` del mensaje del asistente.
- **Ruteo**: `routingHints(brief)` corrige los dos fallos documentados: «ahora en azul» /
  «ponlas todas rosadas» con un Office generado ⇒ reclamo del AgentRunner aunque no haya
  sustantivo de documento (`editsGeneratedOfficeFile`); «agrega 2 ejemplos más a tu
  explicación» ⇒ NUNCA editor de documentos ni runner (`editsPreviousAnswer`), ni en la ruta ni
  en los reclamos internos de `agentic-chat-stream`. «Crea un word con esta información» sigue
  siendo trabajo del runner (la respuesta anterior es la FUENTE, no el objeto).
- **Aclaración temprana con opciones**: sin fuente («tradúcelo» sin adjunto ni historial, «resume»
  a secas) o conflicto de formato («en word o pdf») ⇒ `intentTriageDecision` `ask` con
  `source:'request_brief'` (inmune al veto de Jev) antes de gastar modelo; la web search se
  salta en cualquier turno que termina en pregunta. El short-circuit ahora SIEMPRE emite
  `intent.clarify_options` y persiste `{ kind:'clarification', question, options }`, que
  `lib/chat-work-status` convierte en el panel de decisión sobre el compositor (chips + respuesta
  libre), en vivo y tras recargar.
- **Material propio (2026-10-10)**: la pregunta `missing_source` («¿Qué quieres que traduzca? No
  veo un archivo adjunto ni un texto») solo salta si el objeto falta o es material que nadie dio:
  vacío («resume», «traduce al inglés»), pronombre o deíctico aunque lleve relleno («tradúcelo»,
  «traduce esto pls», «lo que te mandé»), demostrativo («resume esta clase»), archivo («el
  documento sobre X»), texto con artículo («el texto», «el último párrafo»), obra o parte genérica
  («el libro», «la tarea de matemáticas», «el ensayo que hice», «los errores») o posesivo de
  material («mi tesis», «mi marco teórico»; con traducir/resumir/parafrasear, cualquier
  posesivo). `carriesOwnMaterial` cuenta como fuente el texto tras «:», entre comillas o en las
  líneas siguientes, el texto pegado ANTES de la orden («<texto>⏎tradúcelo»), un tema u obra con
  nombre, una comparación, un valor y las preguntas de cómo hacer algo o de capacidad («¿cómo
  eliminar mi cuenta?», «¿puedes hacer gráficos?» ⇒ acción `answer`; la de capacidad SOLO sin
  respuesta ni archivo previos: a mitad de chat «¿puedes cambiar a azul?» es una orden, y un enlace,
  un dato o «esto» la vuelven orden también en el primer mensaje). «dibuja un gato» es `create` +
  imagen solo con un VERBO de dibujo al inicio de la orden (nunca «la Ilustración», «dibujante»,
  «drawbacks»). Lo que sigue a «:» o al salto de línea se juzga: instrucción, alcance («el segundo
  párrafo», «lo último»), corrección («no es X»), emoticono, otra referencia o una nota corta sobre
  una obra larga o propia («corrige mi ensayo: tiene errores», «Traduce el pdf⏎Es urgente») no son
  material; tras una obra genérica, una segunda cláusula o un propósito («corrige el ensayo y dime
  los errores», «resume el informe para mi jefe») siguen pidiendo el material.
  Antes, TODO primer mensaje así recibía la pregunta (solo contaba un pegado de ≥ 45 palabras).
  A mitad de chat, solo con verbos de texto (traduce/corrige/parafrasea/revisa/mejora/resume) y
  solo un sustantivo de texto (o nada) antes del delimitador, el texto pegado es el objeto
  (target `none`, source `inline`, `publicRequestBrief.target.source`; también si el pegado ocupa
  varias líneas; nunca si se pide un archivo, «pásalo a word: …»), con el mismo veto que la
  respuesta anterior: `routingHints().editsInlineText` en `ai.js` y `briefTargetsPreviousAnswer`
  en `agentic-chat-stream` ⇒ nunca runner ni editor de documentos. Valores, alcances e
  instrucciones («cambia el título a: X», «traduce al inglés: solo el primer párrafo», «agrega
  ejemplos: 2 por punto») siguen en la respuesta, y con un archivo generado nombrado en el mensaje
  decide el archivo. La línea Objeto del texto pegado dice «probablemente» y manda aplicar a la
  respuesta lo que sea una parte, instrucción o corrección. En un primer mensaje sin pregunta, el
  bloque tier 0 pide al modelo solicitar el material que falte en vez de inventarlo. Los sustantivos se comparan POR TOKEN (Sets, regex de
  una palabra, bucles acotados): un grupo cuantificado de alternativas solapadas («más
  importantes» y «más» + «importantes») bloqueaba el event loop de forma exponencial; test de
  tiempo lineal en la suite. Tercera revisión (regresiones contra producción, todas cerradas): un
  «¿puedes …?» con verbo de crear/programar/buscar y un tema o una cantidad es una ORDEN
  («¿Puedes hacer diapositivas sobre la célula?», «¿puedes buscar vuelos…?»; solo «¿puedes crear
  presentaciones?» a secas es de capacidad); «el informe de ventas», «la carta de motivación» (de +
  palabra en minúscula) y «la ortografía y la gramática» siguen preguntando, «el libro de
  Cervantes» (mayúscula) no; léxico ampliado (estudios médicos, pasaporte, podcast, chat de
  whatsapp, csv/json/srt, plantilla, mp3, ficha, boleta, plan, guía, «arhivo»/«cvs» a una errata) y
  «analiza mis ventas» / «grafica las ventas del mes» / «cambia el color a azul» piden el material;
  una nota corta tras «:» o Enter («⏎pero deja los nombres», «: eso no es cierto», «: lo del
  estroma») rehace la respuesta y en un primer mensaje pregunta; a mitad de chat un how-to sobre
  la respuesta o el archivo generado («¿cómo agregar 3 diapositivas más?», «¿cómo resumir esto para
  mi examen?», «¿cómo traducir tu respuesta?») sigue siendo orden, igual que un how-to con enlace
  («¿cómo transcribo https://…?» ⇒ `transcribe_url`) y una pregunta seguida de una orden («¿Para
  qué sirve un KPI? Agrega 3 a la presentación»); «dibuja» sobre datos (Excel/CSV adjunto,
  «dibújalo» tras una respuesta con cifras o junto a un documento, «la curva de oferta y demanda»,
  «las ventas del excel») es gráfica; un `answer` sobre el archivo generado dice «Responde sobre
  él», nunca «Modifícalo»; con un enlace no se pide el material.
- **Frontend**: `lib/api.ts` parsea `request_brief` / `intent.clarify_options`
  (`RequestBriefPayload`, `ClarifyOptionsPayload`); `chat-context-integrated` guarda
  `message.requestBrief` y convierte el frame de aclaración en `metadata.kind='clarification'`;
  `components/chat/request-brief-line.tsx` muestra «Entendí: … · supuesto» bajo la respuesta con
  «Corregir» (prefill del compositor «No era eso. Lo que quiero es: »); se oculta en small talk.
  UI lock re-baselineado para los 4 archivos tocados.
- Tests: `backend/tests/request-brief.test.js` (42), `request-brief-routing-source.test.js` (7),
  `tests/request-brief-frontend-source.test.ts` (4), `tests/components/request-brief-line.test.tsx` (3).
  Envs en `docs/ENV_VARIABLES.md` (`SIRAGPT_REQUEST_BRIEF*`).

## Acabado profesional v3 — CSS de sistema (added 2026-10-03)

Pedido de Luis: «aplica CSS de forma masiva, más profesional, para que la interfaz se vea más
bonita de manera muy avanzada». UN bloque aditivo al FINAL de `app/globals.css` («Professional
finish v3»), sin color nuevo ni código de componentes, todo con tokens (`--shadow-*`, `--ease-*`,
alfa de `--foreground`) para que claro / oscuro / medianoche compartan un lenguaje.
1. **Tipografía** (`@layer base`, las utilidades siguen ganando): `optimizeLegibility` +
   antialiasing, `text-wrap: balance` en títulos y `pretty` en párrafos, tracking óptico por
   tamaño, `kbd` como tecla, placeholders en `--text-tertiary`, una sola curva de movimiento
   para botones/enlaces/ítems que no traen la suya.
2. **Lectura de la respuesta** (`.chat-assistant-message .prose`): títulos en sans 600 con
   escala y h2 subrayado, enlaces con subrayado fino que se intensifica al hover, código inline
   como pastilla sin backticks, marcadores de lista atenuados, cita con barra de tinta sin
   cursiva, tablas como tarjeta (borde, cabecera, zebra suave, cifras tabulares), hr/img.
3. **Profundidad**: burbuja del usuario con brillo superior de 1px + contorno hairline; menús,
   listbox, popovers y diálogos con `--shadow-lg/xl` + brillo superior (tooltips excluidos por
   `data-state`).
4. **Interacción**: filas del sidebar con hover calmado y activa contorneada
   (`[data-sidebar="menu-button"][data-active="true"]`), etiquetas de grupo en terciario,
   tabs activas con `--shadow-sm`, campos de texto con contorno oscuro + lavado de 3px en vez
   del outline (excluye el compositor, el campo celeste de renombrado, `.no-default-focus-ring`
   y `[data-sidebar="input"]`).
5. **Carga**: el `Skeleton` («animate-pulse rounded-md bg-muted») barre con luz en vez de
   pulsar; `prefers-reduced-motion` lo apaga.
- Intactos: superficie del compositor (contrato + e2e), marcas, toasts, paleta del bloque de
  código, botones liquid. Verificado: los 18 tests fuente que fijan `globals.css`, compilación
  Tailwind completa, UI lock re-baselineado solo para `globals.css`.
- Test: `tests/ui-professional-finish-source.test.ts` (único bloque, monocromo sin literales
  cromáticos, exclusiones del compositor, reduced motion).

## Reconocer lo que pega el usuario + transcribir enlaces por minuto (added 2026-10-03)

Pedido de Luis con captura de un chat: un enlace de grabación (upn.class.com) pegado por el
usuario se veía como texto plano, y «transcribir del minuto 1.5 al 10» terminó en «no pude»
sin intentar nada. Tres frentes, todos obligatorios:
- **Burbuja del usuario rica** (`lib/chat/user-text-tokens.ts` puro + `components/chat/
  rich-user-text.tsx`): links (http/https y `www.`) como anclas celestes con la URL completa en
  el title y vista acotada (`host/ruta…`), puntuación final fuera del enlace (paréntesis
  balanceado se conserva), correos `mailto:`, nombres de archivo con extensión como chip mono
  (sin espacios: «informe final.docx» chipea «final.docx»), timecodes `1:30` / `01:02:03` en
  cifras tabulares y `` `código` ``. Texto plano se renderiza idéntico. Montado dentro de
  `<p className="chat-user-bubble-inner">` (invariante del test de wrap). CSS al final de
  `globals.css` («Rich user text»): los links del usuario Y de la respuesta
  (`.chat-assistant-message .prose a`) usan la excepción `--celeste`.
- **`transcribe_url`** (`backend/src/services/agent-harness/tools/transcribe-url-tool.js`):
  herramienta del harness, tier `auto`. URL con la misma postura SSRF que `web_fetch` →
  sondeo `yt-dlp --dump-single-json` (título, duración; login/privado ⇒ `media_login_required`)
  → descarga solo la sección (`--download-sections *start-end`) como mejor audio → ffmpeg
  recorta y codifica mono 16 kHz AAC → `audio-transcriber.transcribe` (escalera + whisper.cpp
  local) → segmentos desplazados al reloj de la grabación, texto `[mm:ss] …` acotado a 60k
  para el modelo y `.txt` completo (y `.srt` si `subtitles`) como tarjeta de descarga
  (`file_artifact`). Errores estructurados con `userMessage` en español
  (`media_login_required` ofrece adjuntar el audio o abrir la grabación en la computadora del
  chat; `media_too_long` pide un rango; `ytdlp_missing`). `start`/`end` aceptan segundos,
  `mm:ss`, `hh:mm:ss`, «1.5 min». Inyectable (`runCommand`, `transcribe`, `saveArtifact`,
  `dnsCheck`) — tests sin red ni binarios. Registrada en `run-agent-turn.buildHarnessTools`,
  etiqueta en `LIVE_DECISION_VERBS`, línea de política en el prompt del loop, y el
  `tool-selector` la conserva en turnos con «transcri/subtít/minuto» o la señal
  `transcribeUrl` (que la ruta deriva del brief). **`backend/Dockerfile` instala `yt-dlp`**.
- **Brief del pedido**: detecta la transcripción (tolerante a «transcirbir», «trascribir»),
  el enlace como objeto (`target.kind='url'`, solo el host en el payload público) y el rango
  `del minuto 1.5 al 10` → restricción `time_range` «01:30 → 10:00»; el bloque de sistema
  ordena usar `transcribe_url` y no decir «no puedo» sin haberla llamado; un enlace nunca
  dispara la pregunta de «¿qué quieres que transcriba?».
- Tests: `backend/tests/transcribe-url-tool.test.js` (10: rango/sección/offset/artefactos,
  login, clasificación de fallos, validación de rangos, URLs inseguras, cap, registro),
  +2 en `request-brief.test.js`, `tests/lib/user-text-tokens.test.ts` (6),
  `tests/components/rich-user-text.test.tsx` (3). Envs en `docs/ENV_VARIABLES.md`.

## OCR local con GLM-OCR — `ollama run glm-ocr` en la Lenovo (added 2026-10-03)

Pedido de Luis: incorporar GLM-OCR (Z.ai, 0,9B, nº 1 OmniDocBench v1.5) a la plataforma.
- **`backend/src/services/ollama-ocr.js`**: cliente de la API nativa de Ollama
  (`POST /api/chat` con `images` base64 y el prompt de tarea del modelo `Text Recognition:` /
  `Table Recognition:` / `Figure Recognition:`; salida Markdown). Sondeo de disponibilidad con
  `GET /api/tags` memoizado (`OLLAMA_OCR_PROBE_TTL_MS`, 5 min): sin Ollama o sin el modelo
  descargado responde `{available:false, reason}` en < 3 s y NUNCA lanza. `createOllamaOcrClient`
  inyectable (`env`, `fetchImpl`, `now`, `sharpImpl`) para tests sin red. Default ON salvo
  `NODE_ENV=test`; kill switch `SIRAGPT_OLLAMA_OCR=0`.
- **Escalera** (`ocr-engine.js`): Tesseract → **`runOllamaOcrFallback`** → OpenAI
  (`runVisionFallback`). Una lectura local válida termina ahí (status `vision_fallback`,
  provider `ollama:glm-ocr`, confianza 95 como la del modelo de nube); cualquier otro resultado
  sigue al peldaño de pago y, sin `OPENAI_API_KEY`, el fallo expone `ocr.ollamaOcr` con la razón
  local. `runVisionPdfFallback` etiqueta el proveedor con los que realmente leyeron páginas.
  Cubre imágenes adjuntas, PDFs escaneados, imágenes dentro de Office y `OCR_MODE=vision`.
- **Producción**: `docker-compose.prod.yml` pasa `SIRAGPT_OLLAMA_OCR` / `OLLAMA_OCR_BASE_URL`
  (`http://siragpt-ollama:11434`, la misma Ollama de SiraGPT Mini en la red `iliagpt-app`) /
  `OLLAMA_OCR_MODEL` (`glm-ocr`) al backend. **El modelo se instala solo**: si el sondeo ve la
  Ollama viva sin `glm-ocr`, el cliente lanza `POST /api/pull` una vez en segundo plano (~1,9 GB,
  `model_pulling` mientras tanto, reintento tras `OLLAMA_OCR_PULL_RETRY_MS` si falla) y re-sondea
  al terminar — Luis no necesita shell en la Lenovo. `OLLAMA_OCR_AUTO_PULL=0` lo apaga. Envs en
  `docs/ENV_VARIABLES.md` y `docs/operations/ENVIRONMENT.md`.
- Tests: `backend/tests/ollama-ocr.test.js` (12: config/alias `/v1`, listado de tags, sondeo y
  memo, auto-pull único + reintento parqueado, request/respuesta, fallos HTTP/timeout/caída,
  integración con el motor y PDF).

## Pulido móvil: sin tooltips táctiles + átomo «Pensando» monocromo (added 2026-10-03)

Pedido de Luis con captura de iPhone: al tocar el botón de contraer el sidebar aparecía la
burbuja negra «Contraer barra lateral ⌘B»; y el indicador de pensar debe ser «simplemente
puntitos dando vueltas, en blanco y negro», rojo solo si el sistema falla. UI lock
re-baselineado para los archivos tocados.
- **Tooltips en táctil**: `components/ui/tooltip.tsx` añade la clase `ui-tooltip` a todo
  `TooltipContent`; bloque «Touch devices: no hover tooltips» al final de `globals.css`:
  `@media (hover: none)` oculta `.ui-tooltip` y su wrapper Radix (`:has`). Radix abre el
  tooltip al enfocar y un toque enfoca el botón; en un dispositivo sin hover solo sobra. Los
  `aria-label` siguen (lector de pantalla).
- **ThinkingCore monocromo** (`components/brand/thinking-core.tsx`): sin estela (`Trail` y el
  dash `stroke-dashoffset` eliminados) y sin color por electrón (tokens `--think-electron-a|b|c`
  eliminados de `globals.css`): núcleo y los tres electrones en `currentColor` (`--think-accent`,
  la tinta), SMIL `animateMotion` por la elipse exacta con fases distintas (0 / −1.1 / −2.3 s).
  Prop `tone: "default" | "error"` (también en `ClaudeAsterisk`): `error` pinta el átomo entero
  en `hsl(var(--destructive))` y añade `claude-asterisk--error` + `data-thinking-tone`.
  `thinking-status-loader` usa el átomo estático en rojo como glifo terminal de error (el check
  de «completado» no cambia).
- **Sin núcleo (2026-10-05)**: «el puntito del medio no, solo los 3 puntitos dando vueltas» →
  ThinkingCore ya no dibuja `thinking-core__core`; se eliminaron `thinking-core-pulse`/`-soft`.
  Activo: tres electrones orbitando; idle y reduced motion: los tres puntos quietos.
- Tests: `tests/mobile-thinking-polish-source.test.ts` (nuevo); actualizados
  `thinking-core-source`, `claude-thinking-surface-source`, `brand-clover-source` y el snapshot
  de `long-operation-indicator`.

## Transcribir CUALQUIER enlace: navegador headless + cookies del usuario (added 2026-10-03)

Reporte de Luis: «el sistema todavía no puede transcribir el video que le di en el link… tiene
que entrar al video y sacar el audio sí o sí» (grabaciones de clase en upn.class.com, YouTube,
cualquier enlace). Diagnóstico: (1) YouTube exige desde 2025-11 un runtime JS + el solucionador
`yt-dlp-ejs`, y el `yt-dlp` de apk no lo trae; (2) los reproductores institucionales son SPAs sin
medios en el HTML (yt-dlp: «Unsupported URL»); (3) una grabación privada solo baja con la sesión
del usuario. Tres piezas, todas en `backend/src/services/agent-harness/tools/`:
- **`media-discovery.js`**: abre la página en el Chromium de la imagen (Playwright,
  `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`) con las cookies del usuario, pulsa play y registra las
  peticiones de medios (HLS/DASH/MP4/M4A, no segmentos) + `<video>/<source>`/og:video/JSON-LD;
  ranking (master m3u8 > mpd > mp4 > audio), detección de muro de login (redirección a /login,
  `input[type=password]` sin medios), exporta las cookies del contexto en formato Netscape.
  Postura SSRF de web_fetch en CADA petición de la página (route interception: sin IP literales ni
  localhost/.internal, DNS verificado por host). `discoverMedia(url, {cookies, timeoutMs, dnsCheck,
  launch})`; degrada a `browser_unavailable` sin Chromium.
- **`cookie-jar-store.js`**: `cookies.txt` (Netscape) por usuario, cifrado con `utils/encryption`
  (AES-256, `ENCRYPTION_KEY`) en `SIRAGPT_COOKIE_JAR_DIR` (`<UPLOAD_DIR>/cookie-jars`). Nunca se
  loguean ni devuelven valores: solo hosts. `isNetscapeCookieText`, `saveUserCookies`,
  `loadUserCookies`, `mergeNetscapeCookies`.
- **`transcribe-url-tool.js`** (escalera): yt-dlp (con `--no-js-runtimes --js-runtimes
  node:<process.execPath>`, `--cookies` del jar) → si no conoce la página (`DISCOVERY_ELIGIBLE`)
  → `media-discovery` → candidato seguro a yt-dlp con `--referer` + UA + cookies del navegador →
  si yt-dlp lo rechaza, **ffmpeg directo** (`-headers Referer/User-Agent/Cookie` solo del host, `-ss`,
  `-t`). Un `cookies.txt` adjunto en el turno (`loadAttachedCookies`: `ctx.fileIds` + ownership) se
  usa y se guarda para los próximos enlaces; sin adjunto se carga el jar guardado. Muro de login
  sin medios ⇒ `media_login_required` con los dos caminos (adjuntar archivo / adjuntar cookies.txt
  una vez). Resultado: `via` (`yt-dlp` | `browser+yt-dlp` | `browser+ffmpeg`), `discovery`,
  `cookies {source, hosts, saved}`.
- **`backend/Dockerfile`**: `pip3 install "yt-dlp[default]>=2026.8"` (trae `yt-dlp-ejs`) en vez
  del apk; el runtime JS es el Node 22 de la imagen.
- **Verificación real (sin red externa en este sandbox)**: `backend/tests/media-discovery.test.js`
  (9, incluye un caso con Chromium real: SPA que carga el HLS por JS → descubierto; redirección a
  /login → muro) + e2e manual con yt-dlp 2026.08 y ffmpeg reales contra un servidor local
  (archivo directo, reproductor SPA con HLS, reproductor privado sin/con cookies). YouTube y
  upn.class.com NO se pudieron probar desde el sandbox (el proxy de egreso los bloquea): la
  prueba final es en producción con un enlace real.
- Envs en `docs/ENV_VARIABLES.md` (`TRANSCRIBE_URL_JS_RUNTIME`, `_REMOTE_COMPONENTS`,
  `_BROWSER_DISCOVERY`, `_DISCOVERY_TIMEOUT_MS`, `SIRAGPT_COOKIE_JAR_DIR`).

## Transcribir grabaciones con login desde la computadora del chat (added 2026-10-04)

Reporte: «del minuto 60 al minuto 1:20» de una grabación de upn.class.com terminó en «el reproductor
de Class no respondió a tiempo». Dos causas: el rango se leía 1:00:00 → 01:20 y la grabación exige la
sesión UPN del usuario, que el Chromium headless del backend no tiene.
- **Rango**: pasada la hora, un fin «a:bb» anterior al inicio es horas:minutos («1:20» → 1:20:00):
  `transcribe-url-tool.resolveRangeEnd` y `request-brief.resolveRangeEndLabel`. Antes de la hora no cambia.
- **Peldaño «computadora»** (`transcribe_url`, tras yt-dlp y el headless): `media-discovery.discoverMedia`
  acepta `attach()` y trabaja en una pestaña NUEVA del Chrome de la computadora del chat
  (`live-page.connectLiveBrowser`, perfil persistente por usuario, ahí ya está logueado): mismo guard SSRF
  por pestaña, cierra solo su pestaña, desconecta CDP y exporta solo las cookies de la página y de los
  hosts de medios (nunca se guardan en el jar). Encontrado ⇒ `via: computer+yt-dlp|ffmpeg`. Sin medios
  (login) ⇒ abre la página en la pestaña visible (`navigatePage`), emite `computer_navigate` (SSE → el
  panel de la computadora se abre solo, `lib/api.ts`) y devuelve `media_login_in_computer`: «inicia sesión
  ahí y escribe «listo»»; el modelo reintenta la misma URL y rango. Sin computadora para el usuario ⇒
  `media_login_required` de siempre. Kill switch `TRANSCRIBE_URL_COMPUTER=0`; tope 60 s.
- Tests: `backend/tests/media-discovery.test.js` (+4: peldaño computadora, handoff de login, rangos,
  Chromium real en modo adjunto con cookies de otro sitio y pestaña del usuario intactas).

## Transcribir cualquier enlace: tope de 2 min y «rastrear el audio» (added 2026-10-04)

«podes transcribir y rastrear el audio de cualquier link, obligatorio». Causa real del «no respondió a
tiempo»: el harness cortaba `transcribe_url` a los **120 s** (tope global de `event-stream.wrapTools`)
porque `tool-registry.toAgentTool` descartaba el `timeoutMs` de la definición, y el turno agéntico
tenía 5 min. Bajar + transcribir un tramo de 20 min nunca cabía.
- `toAgentTool` conserva `timeoutMs` (afecta a todo tool del harness que lo declare; sandbox-doc-tools
  pasa de 120 s a su propio 65 s). `transcribe_url` declara `toolTimeoutMs(env)` (30 min por defecto,
  `TRANSCRIBE_URL_TOOL_TIMEOUT_MS`), y `agentic-chat-stream` da a un turno «enlace + transcribe» ese
  tope + 5 min (`isLinkTranscription`).
- **`media-capture.js`** (último peldaño): reproduce la grabación en una pestaña (computadora del chat
  por `attach()`, si no headless con las cookies) y graba el audio que suena (`captureStream` +
  `MediaRecorder` opus, elemento silenciado, busca el reproductor también en iframes, pulsa play,
  `seek` al inicio, corta en el fin). Cubre MSE/blob, segmentos con token, iframes. DRM (MediaKeys) ⇒
  `drm_protected`, no se graba. Velocidad `pickCaptureRate` (tiempo real si cabe, hasta
  `TRANSCRIBE_URL_CAPTURE_MAX_RATE`=2, luego `atempo` lo devuelve al reloj real). Rango abierto de
  duración desconocida ⇒ graba lo que quepa y marca `partial: time_budget`.
- `transcribe_url`: `captureOr()` intenta la captura (una sola por llamada) en cada punto donde antes se
  rendía (sin stream, yt-dlp sin descarga, ffmpeg no lee el stream, sin stream en la computadora);
  yt-dlp ausente / 429 / timeout también pasan por el navegador. `via: computer|browser+capture`.
  Kill switch `TRANSCRIBE_URL_CAPTURE=0`.
- Tests: `backend/tests/media-capture.test.js` (6, incluye Chromium real: `<audio>`, MSE/blob e iframe,
  solo el rango, audio real medido con ffmpeg volumedetect).

## Volcado de producción 2026-10-03 — pegado, OCR, cierre HTTP, computadora (added 2026-10-03)

Del log del 3-oct (09:20Z → 16:51Z) que pegó Luis, «corregir y dejarlo en producción». Dos
PR en paralelo: **#990** (pegado + importación de artefactos) y **#992** (OCR, cierre HTTP,
pase correctivo); #992 se fusionó con la base de #990 conservando la versión de #990.
- **Pegado de texto roto desde siempre** (#990): `auto-file-bridge.ingestPastedContent` pasaba
  `source:'paste'` y `metadata:{…}` a `prisma.file.create` — el modelo `File` no tiene esas
  columnas («Unknown argument `source`», cada pegado ≥200 chars) — y llamaba
  `documentIntelligence.analyzeFile(fileRecord, content)` con la firma equivocada. La
  procedencia vive ahora en `DocumentAnalysis.metadata` (columna Json), `getAutoFilesForChat`
  filtra por el prefijo `auto/` del `path`, y los fallos se registran como `E_FILE_INGESTION` /
  `E_FILE_INDEXING` (el mensaje de Prisma podía contener el documento entero). Test de #992
  `auto-file-bridge-prisma-fields` valida cada `data`/`where`/`select` contra las columnas
  reales de `schema.prisma`.
- **OCR local acotado** (#992, `ocr-engine.js`): una foto de WhatsApp tuvo a Tesseract 371 s
  (cientos de «Image too small to scale!!») antes de que GLM-OCR/visión vieran la imagen.
  `recognizeBestVariant` acepta `deadlineAt`; `runLocalImageOcr` fija UN presupuesto para
  ambas pasadas (`SIRAGPT_OCR_LOCAL_IMAGE_BUDGET_MS`, 20 s), `recognizeWithin` carrera el
  `recognize()` contra el plazo y **termina el worker** si se pasa (único modo de parar el job
  WASM); con `timedOut` no hay pase por mosaicos y el fallo se etiqueta `local_ocr_timeout`.
  Todo `createWorker` recibe `tesseractWorkerOptions()` (errorHandler que silencia el ruido del
  core; los errores reales del worker siguen en WARN). Seams en `ocrEngine._internals`.
- **`http_server_close` siempre vencía** (#992, 5 s): `keepAliveTimeout` es 120 s y los SSE
  siguen abiertos, así que `server.close()` nunca terminaba. `utils/http-server-close.js`
  `closeHttpServer(server, {graceMs, onCut})`: cierra el listener, suelta los sockets ociosos
  (`closeIdleConnections`), espera la gracia (`SIRAGPT_HTTP_CLOSE_GRACE_MS`, 3.5 s) y corta el
  resto (`closeAllConnections`); nunca rechaza. El orden de pasos no cambia.
- **Computadora: 502 en `GET /api/agent-computer/activity?sessionId=ac_luis&browser=1`** (346
  líneas en una tarde, más `/action` y `/navigate`): es el sondeo del navegador integrado
  (#981/#988/#989) fallando en `connectLiveBrowser` → `/sessions/<id>/cdp/json/version`.
  **Causa de código (PR posterior a #992)**: el escritorio arranca Chrome con
  `--remote-debugging-port=9222` (`start-desktop.sh`), pero toda relanzada desde el backend
  (`chromeMaximizeOrLaunch`, `chromeOpenUrlCommand`) arrancaba Chrome SIN el puerto: en cuanto
  el usuario cerraba Chrome en el escritorio, CDP quedaba muerto hasta reiniciar el contenedor y
  cada sondeo de 4 s respondía 502. Arreglo: `CHROME_CDP_FLAGS` dentro de `CHROME_DOCKER_FLAGS`
  (`chrome-desktop-flags.js`); `live-page.connectLiveBrowser` con CDP inalcanzable relanza Chrome
  en el MISMO escritorio (`persistent.dockerExec` + `chromeMaximizeOrLaunch`, una vez por
  `CHROME_RECOVERY_COOLDOWN_MS` = 20 s por sesión) y espera hasta 8 s el puerto; contenedor
  ausente ⇒ `desktop_unavailable` (503, «Vuelve a abrir la computadora»), lo demás ⇒
  `browser_observation_unavailable` (502). `agent-computer.js`: `failComputer` registra UNA línea
  WARN por código cada 30 s (`[agent-computer] <code> status= route= session= cause=`, causa
  saneada con `looksLikeSecretOrStack`, repeticiones contadas en `suppressed=`); el sondeo
  `browser=1` responde `200 {ok:false, browser:null, error, message}` cuando el escritorio o su
  Chrome no están (nunca `ok:true`; el panel muestra el error y «Reintentar» igual), en vez de un
  5xx por tick; `browser_viewport_failed` y los demás conservan su estado. Acciones y navegación
  siguen en 5xx con el código real. Tests: `chrome-desktop-flags` (+2),
  `computer-browser-controls` (+3: relanzada, cooldown, contenedor ausente),
  `computer-browser-poll-unavailable` (4).
- **Importación de artefactos a cowork** (#990): leía primero R2 (objeto aún no subido) y luego
  el local (ya borrado por el espejo) → «Artifact content is not available». Ahora local
  primero (handle acotado, realpath dentro de `ARTIFACT_DIR`) y solo con ENOENT una lectura
  remota.
- **Pase correctivo** (#992): «corrective pass failed: Request was aborted.» era nuestro propio
  tope de 8 s (el SDK de OpenAI lanza `APIUserAbortError`, no `AbortError`). Se clasifica por
  señales: tope → «abandoned», Stop del usuario → silencio, otro → fallo real.
- Sin arreglo en código (upstream): turnos degradados `step_timeout` a 60 s con xAI grok-4.7
  + 16 tools (CONVERSAR), `feedback-exemplars > 900ms` (consulta lenta), sondas CVE a
  `/metabase`, y el 502 de `/action` tras un reinicio (escritorio reiniciando).
- Tests (#992): `auto-file-bridge-prisma-fields` (3), `ocr-engine-local-budget` (7),
  `http-server-close` (5, servidor real con SSE + keep-alive), `ai-service-corrective-abort-source` (1).

## Plantilla PPT obligatoria + edición quirúrgica de láminas (added 2026-10-03)

Pedido de Luis: «si le doy un formato de ppt quiero que el software lo siga obligatorio y hacer
cambios quirúrgicos en documentos». Auditoría con agentes (12 lectores + recorrido de escenarios +
verificación adversarial) sobre el pipeline de documentos: todo turno «crea una ppt con este
formato» + Plantilla.pptx terminaba en un deck aurora de pptxgenjs y la plantilla se reducía a un
excerpt de «material de referencia»; no existía ninguna operación para añadir/duplicar/borrar/mover
láminas ni para pintar el fondo de UNA sola. Solo backend; UI lock intacto.
- **`backend/src/services/document-template-intent.js`** (puro): `detectTemplateIntent({prompt,
  fileNames, priorArtifactNames})` → `{isTemplateFill, templateFile, contentFiles, outputFormat}`.
  `.potx/.dotx/.xltx` son plantilla siempre; `.pptx/.docx/.xlsx` solo con cue («con este formato»,
  «usa/usando esta plantilla», «siguiendo el diseño», «como esta», «pasa mi informe al formato de la
  plantilla», par contenido+plantilla) y una intención de crear/convertir/usar-para. Una edición
  acotada («cambia el título de la lámina 3 manteniendo el formato») NUNCA es relleno de plantilla.
- **`backend/src/services/document-template-lineage.js`** (puro, pizzip): `summarizeTemplate`
  (layouts con placeholders, masters, láminas de muestra, fuentes/paleta del tema →
  `describeTemplateForPrompt`) y `verifyTemplateLineage({templateBuffer, outputBuffer})`: el
  entregable debe compartir esquema de color+fuentes del tema, masters (spTree), layouts (por
  nombre), cada lámina referencia un layout y no quedan láminas de muestra ni texto «Haga clic…».
  Para docx: estilos, tema, encabezados/pies, geometría de página, sin XXXX/lorem.
- **Runner** (`agent-runner/index.js`): el turno con plantilla fuerza `creatingNewFile`, no es
  `isEdit` (la barrera de delta no aplica), emite el paso «Leyendo la plantilla adjunta» con el
  inventario, y `buildAgentRunnerPrompt({templateFill})` sustituye el OFFICE_WORKFLOW quirúrgico y
  la regla «NEW PPTX ⇒ create_presentation» por **TEMPLATE WORKFLOW** (`prompt.js
  templateWorkflow`): construir SOBRE `uploads/<plantilla>`; nunca pptxgenjs/sira_design/tema.
  `collectValidOutputs` corre `verifyTemplateLineage` sobre cada salida del formato de la plantilla:
  fallo ⇒ `output_invalid template_not_followed`, el archivo no se entrega y el reintento le dice
  al modelo por qué. Kill switch `SIRAGPT_TEMPLATE_LINEAGE=0`. `shouldRunAgentRunner` reclama
  «haz una presentación como esta» / «usa esta plantilla para una ppt» (cue + sustantivo + adjunto).
- **`create_presentation` con `template`** (`tools.js`): llama a `sira_office.py build_from_template`
  (abre la plantilla, convierte .potx a presentación, elimina las láminas de muestra, crea cada
  lámina desde un layout PROPIO elegido por `layout`/`role` o por placeholders —cover/content/
  section/closing— y rellena título/subtítulo/viñetas; masters/layouts/tema byte-idénticos).
  Entradas del outline aceptan `layout`, `role`, `subtitle`. Reporta `leftover_placeholder_text_on`
  y `warnings` (gráficas: python-pptx sobre la MISMA salida).
- **Ops de lámina en `office_edit`** (`sira_office.py pptx_apply_slide_op`): `add_slide{layout?,
  role?, title?, subtitle?, bullets?, body?, position?}`, `duplicate_slide{slide, position?, title?,
  bullets?}` (clona la lámina y sus partes propias —gráficos, incrustados—, descarta sus notas),
  `delete_slide{slide}`, `move_slide{slide, position}`, `set_slide_background{slide|slides|"all",
  color}` (SOLO esas láminas; `<p:bg>` en la lámina, nunca el master) y `list_layouts{}`.
  Comandos CLI `build_from_template` y `layouts`.
- **Fast path del fondo** (`extractSlideScope`): «solo en la 2» / «la segunda lámina» ⇒ `slide_number`
  escalado a esa lámina; «2, 3 y 5», «de la 2 a la 4», «la última» ⇒ sin fast path (el loop usa
  `set_slide_background{slides}`); «todas» ⇒ todo el deck como antes. Nunca en un turno con plantilla.
- **Brief del pedido** (`request-brief.js`): restricción `template` (primera, con `file`/`format`),
  acción `create`, entregable por formato de la plantilla, resumen «Crear una presentación con el
  formato de «X.pptx» · 8 láminas», línea PLANTILLA OBLIGATORIA en el bloque tier 0 (sin la línea
  «Objeto: … trabaja sobre SU contenido»), `routingHints().templateFile/templateFormat`. El refinado
  LLM no puede inventar una plantilla.
- **doc-agent**: `EXT_TO_SKILL` mapea `.potx/.pptm/.odp→pptx`, `.dotx/.docm/.odt→docx`,
  `.xltx/.xlsm/.ods→xlsx`; `surgical-rules.buildSurgicalPromptAddition({fileNames})` añade
  `TEMPLATE_FILL_RULES` cuando el turno es relleno de plantilla; `validate.validateEditedFile({
  templateFill:true})` tolera la eliminación de láminas/notas de muestra y los cambios de
  `presentation.xml`/rels/`[Content_Types].xml`, nunca de masters/layouts/tema.
- Tests: `document-template-intent` (7), `document-template-lineage` (5), `agent-runner-template-fill`
  (6: reclamo, prompt, create_presentation template=, ops expuestas, barrera de linaje + kill switch,
  scope de láminas), `pptx-slide-ops-engine` (2, motor real con lxml sobre `defensa_demo.pptx`;
  skip honesto sin lxml). Verificado a mano: `build_from_template` y las 5 ops sobre el fixture
  producen paquetes coherentes (content types, rels, sldIdLst) que pasan el linaje. En este sandbox
  `soffice` no carga ni el fixture original (fallo de entorno), así que el render queda para CI.
- Pre-existentes en este entorno (idénticos en el árbol limpio): `agent-runner-scenario-bank`
  («scripted client exhausted», 37) y `agent-runner.test.js` «runAgentRunnerForDocRoute … file shape».

## Presentaciones profesionales en el chat — generación y mejora iterativa (added 2026-10-06)

Pedido: que cualquier «hazme una ppt» salga con diseño de consultor y que cada instrucción
posterior la mejore sin perder ese diseño. Todo backend (sin UI). El camino por defecto en
producción es el AgentRunner (`create_presentation` → pptxgenjs); el pipeline avanzado solo
corre cuando el runner no reclama el turno.
- **Un solo motor** (`agent-runner/index.js` `isCreateDocumentRequest`): para PRESENTACIONES el
  reclamo del runner cubre «haz / genérame / elabora / prepara / draft / build una presentación»
  (`CREATE_DECK_VERB_RE` × `DECK_NOUN_RE`) + «quiero / necesito una (nueva) ppt…» / «quiero 10
  diapositivas…» (`CREATE_DECK_PHRASE_RE`; artículo indefinido o conteo: «quiero la presentación
  en azul» sigue siendo edición) y los plurales «diapositivas / láminas / presentaciones / deck».
  Word / Excel / PDF conservan el reclamo original («crea / genera / hazme + sustantivo»):
  «prepara el informe en Word y PDF» o «prepara un SPSS y un Excel» siguen en el loop agéntico
  (sus tests lo fijan). Antes los pedidos de deck con esos verbos caían en el pipeline genérico
  con otro diseño. El orquestador usa el mismo clasificador.
- **Layouts** (`agent-runner/deck-builder.js`): además de cards / KPI / lista, cada entrada de la
  outline acepta `layout` (agenda · columns · timeline · table · quote · section · closing),
  `subtitle`, `notes` (notas del orador), `columns [{title,bullets}]` (2-3), `steps
  [{title,description}]` (2-6), `table {headers,rows}` (≤14×8; si no cabe → `E_PARAMS`, nunca se
  recorta), `quote {text,author}`. La agenda sin viñetas lista los títulos reales del deck; el
  cierre admite hasta 3 líneas de llamado a la acción; el divisor lleva número; todo texto usa
  `fit:'shrink'`. `resolveLayout` / `planLayouts` son puros.
- **Auditoría de diseño** (`tools.js` `auditDeckPlan`): el resultado de `create_presentation` trae
  `layouts`, `notesSlides` y `designWarnings` (título >70 chars, >6 viñetas, viñeta >160 chars,
  títulos repetidos o de relleno, >3 láminas seguidas de viñetas, sin cierre, sin notas); el
  prompt ordena corregirlas con una segunda llamada al mismo `filename`.
- **Tema según las palabras del usuario**: `makeToolExecutors(sandbox, { deck: { prompt } })` →
  `resolveDesignTheme({ prompt })` cuando el modelo no pasa `theme` ni hay color. Regla nueva en
  `pptx-design-system.js`: «ejecutiva / directorio / inversionistas» → boardroom (los adjetivos
  visuales siguen ganando: «ejecutiva y minimalista» → minimal).
- **Mejora iterativa**:
  - `add_slide` (tool nueva, `agent-runner/deck-append.js` `appendDesignedSlide`): añade UNA
    diapositiva diseñada a un deck de SiraGPT (tema detectado por `SiraDeco[<id>]`, color
    bloqueado incluido), la inserta en `position` (por defecto antes del cierre), renumera todos
    los pies «NN / TT», lleva notas y escribe `<stem>-v2.pptx` (`nextVersionName`). Rechaza
    gráficas (`E_UNSUPPORTED`) y decks ajenos (`E_NOT_SIRA_DECK`): ahí el modelo usa python-pptx.
  - Color sobre un deck de SiraGPT («ahora en azul», «ponlas todas rosadas»,
    `isDeckColorRestyleRequest`): fast path determinista `restyleSiraDeckWithColor` →
    `sira_design.restyle` con `themeFromColor` bloqueado (tarjetas, chips, KPI, pies y gráficas
    con contraste WCAG), sin llamada al LLM; si falla cae a los caminos previos. Un deck ajeno
    conserva `set_slide_background`. Elementos («el título en rojo»), una sola lámina («la
    portada azul») y preguntas quedan fuera.
  - «Agrega una lámina de gracias» sobre un deck de SiraGPT → cierre temado vía
    `appendDesignedSlide`; en decks ajenos el clon (`office-helpers.appendTextSlide`) ya no
    repite las viñetas de la última lámina ni comparte su parte de notas.
- **Prompt** (`prompt.js`): bloque «DECK DESIGN RULES» (estructura cover → agenda (6+) → bloques
  → cierre, una idea por lámina, título ≤ 8 palabras como conclusión, 3-5 viñetas ≤ 14 palabras,
  nunca más de 2 láminas seguidas de viñetas, notas en todas, tema por audiencia, corregir
  `designWarnings`, `add_slide` / restyle para los follow-ups).
- **Nombres de forma**: `SiraDeco[...]` solo para decoraciones que `sira_design` redibuja (barras,
  reglas, pie); lo nuevo usa `SiraChip` (bandas de columnas, pasos), `SiraKpi quote value`,
  `SiraSection number`, `SiraRail`, `SiraAgenda`, `SiraStep`, `SiraQuote`, `SiraColumn`,
  `SiraTable`, de modo que un rediseño posterior los recolorea en vez de borrarlos.
- Tests (registrados en `backend/package.json`): `backend/tests/deck-builder-layouts.test.js`
  (layouts, notas, shrink, auditoría, tema por prompt, add_slide, clon),
  `backend/tests/agent-runner-create-routing.test.js` (reclamo ampliado, clasificador de color,
  prompt y tools; wiring real con python-pptx + LibreOffice) y un caso nuevo en
  `pptx-design-system.test.js`.
- Gotcha de entorno: sin `node_modules` (pizzip/pptxgenjs) solo corren los tests puros
  (`pptx-design-system`); los de pptxgenjs los valida el CI.

## Volcado de producción 2026-10-07 — bloqueo de 2 s por minuto, navegador y ruido (added 2026-10-07)

Del log del 7-oct (15:10 → 18:45 UTC) que pegó Luis. Diagnóstico: el visor Admin → Logs
solo muestra lecturas ≥1,5 s (`live-logs/classify.js` `QUIET_MAX_MS`), así que los 104
`304` de 2 s de `/api/agent-computer/activity` (sondeo cada 4 s), `/login-handoff` y
`/api/credits/me` eran UN sondeo por minuto estancado, siempre el que arranca en :48 y
termina en :50.2, con `stripe_webhook_recovery_completed` cerrando en :50.5 (víctima, no
causa). El único trabajo pesado con esa cadencia era el barrido de recuperación de
transcripciones.
- **`media-transcription-queue.reconcilePendingMedia`**: cargaba filas COMPLETAS (con
  `extractedText`) de todo archivo en etapa pendiente, de cualquier tipo, y filtraba
  `isMediaFile` en Node. Ahora `pendingMediaWhere()` filtra en PostgreSQL por MIME de
  medios, `RECONCILE_SELECT` trae columnas estrechas, el pase es acotado
  (`SIRAGPT_MEDIA_RECONCILE_MAX_ROWS`, 500) y un cursor por servicio continúa el backlog en
  el pase siguiente (sin releer la cabeza ni matar de hambre la cola). Cadencia
  `SIRAGPT_MEDIA_RECONCILE_INTERVAL_MS` (60 s, mín. 15 s). Sin migración (no hay índice
  sobre `processingStage`; el seq scan ya existía, lo caro era el volumen transferido y
  parseado).
- **Navegador integrado** (`computer/navigate-url.js` + gemelo `lib/computer-navigate.ts`):
  «google» → búsqueda (`SIRAGPT_COMPUTER_SEARCH_URL`, default Google) en vez de
  `https://google/`; `localhost:3000` es host:puerto, no esquema.
  `classifyNavigationFailure(cause, url)` en `navigateMemberDesktop`: dirección
  irresoluble/inválida ⇒ 422 (`navigate_host_unresolved` / `navigate_url_invalid`, mensaje
  con el host; sin línea ERROR), sitio caído ⇒ 502 `navigate_site_unreachable`, certificado
  ⇒ 502 `navigate_tls_failed`, lento ⇒ 504 `navigate_timeout`; lo demás sigue
  `navigate_failed`.
- **Ruido**: latido idle de Stripe a `debug` (campo `idle`), `goal_cleanup_*_completed` a
  INFO, sin `console.log` en el callback de Google OAuth.
- **`/admin` error boundary**: `lib/client-bundle-recovery.ts` compartido con
  `app/error.tsx` (recarga única por build+error con cooldown de 10 min, detector ampliado a
  chunks con nombre y módulos dinámicos); el admin reporta a telemetría y muestra «Hay una
  versión nueva de SiraGPT · Recargar». UI lock re-baselineado para esos 4 archivos.
- **Sin arreglo en código**: `POST /api/doc/generate` → `turn_wall` tras 395 s con
  `edits:0 verifyAttempts:1 visionDisagreements:1` (el loop de edición Office agotó los 6 min
  de `documentTurnWallMs()` sin producir un cambio verificado; hace falta la traza del turno,
  no hay defecto evidente en el código del muro). `/api/admin/models` 6,5 s (sondas de salud
  de modelos). `GET /api/codex/projects/by-chat/:id` 404 es la respuesta normal de un chat
  sin proyecto codex.
- Tests: `backend/tests/navigate-url.test.js` (+8), `computer-browser-route.test.js` (+1),
  `media-transcription-queue.test.js` (+2, fixture honra el filtro MIME y `select`),
  `stripe-webhook-recovery.test.js` (+1), `production-log-hygiene.test.js` (5, nuevo),
  `tests/client-bundle-recovery.test.ts` (4, nuevo), `tests/admin-error-boundary-source.test.ts`
  (3, nuevo), `tests/computer-navigate.test.ts` (+1).

## Volcado de producción 2026-10-07 (2.º) — tormenta de refresh, Claude→DeepSeek, trazas Office (added 2026-10-07)

Del log del 7-oct (14:36 → 22:39 UTC, build nuevo desde 19:43) que pegó Luis. Lo del primer
volcado ya no aparece tras el despliegue; lo nuevo:
- **Tormenta de `POST /api/auth/refresh → 401`** (20:15 → 22:37, ~20 peticiones fallidas por
  minuto de UNA pestaña ya deslogueada, siempre en :47–:49 porque Chrome despierta los
  timers de una pestaña en segundo plano una vez por minuto): `lib/authenticated-fetch.ts`
  reintentaba el refresh en CADA 401 aunque el propio endpoint de refresh acabara de
  responder 401, y los sondeos (`CreditsBadge` cada 30 s → `/api/credits/me`,
  `/agent-computer/activity`, `/login-handoff`) seguían vivos. Ahora el transporte tiene un
  **session guard** (`authenticatedFetch.sessionGuard`): un 401/403 del refresh es
  definitivo y bloquea el refresh automático 5 min (`AUTH_REFRESH_FAILURE_COOLDOWN_MS`) para
  ese bearer; se levanta si cambia el token (login en otra pestaña), si un handshake
  (`/auth/me|login|register|refresh`) responde 2xx, con `apiClient.setToken(token)` o al
  expirar. La petición original SIEMPRE se envía (su 401 es la respuesta al llamador); solo
  se omite el refresh. Emite `siragpt:session-expired` una vez por bloqueo (el auth context
  ya lo escucha). `ApiClient._tryRefresh` arma el mismo guard tras su escalera (bearer +
  cookie) y `getMyCredits` devuelve `null` sin petición mientras el guard esté armado.
  Exports: `isAuthRefreshBlocked`, `blockAuthRefresh`, `clearAuthRefreshBlock`. 5xx/red no
  bloquean. UI lock re-baselineado para `lib/api.ts`, `lib/authenticated-fetch.ts`,
  `lib/credits-service.ts` (solo lógica interna, sin cambio visual).
- **`E_PROVIDER candidate_unavailable` con Claude elegido** (22:39, tarea de documento falló a
  los 7 s): el worker no tiene runtime para un id `claude-*` pelado, remapeó la tarea a
  DeepSeek (`runtimeModel=deepseek-v4-flash modelRemapped=true`) pero le pasaba al
  AgentRunner `runnerModelSpec(detected?.provider /* null */, 'deepseek-v4-flash')` =
  «Unresolved:deepseek-v4-flash», que el preflight rechaza. `agent-task-runner.js`
  `runnerPickedModelSpec(profile)`: tras un remap el runner sigue el runtime real
  (`DeepSeek:deepseek-v4-flash`); sin remap, el proveedor y modelo del picker; sin cliente,
  honesto (`Unresolved:…`). `applyAgentRuntimeResolution` factoriza la mutación del perfil.
  Pendiente de decisión de Luis: dar al worker de tareas un runtime Anthropic nativo para
  que «Claude» no corra en DeepSeek (hoy el chat sí usa el SDK de Anthropic).
- **`POST /api/doc/generate` → `edits:0` con `turn_wall` (×3, 395–408 s) y
  `subtask_no_progress` (×1, 113 s)**: sin traza en el log no hay causa. El loop corta
  `subtask_no_progress` tras 3 tool calls seguidas con `ok:false` (`cutSubtaskIfNoProgress`,
  por diseño); el muro de 6 min (`SIRAGPT_AGENT_RUNNER_TURN_WALL_MS`) cae en turnos de
  creación con investigación (5 `web_search` en 20 s) + construcción + render + verificación
  con veto de visión. La línea `[office-edit]` lleva ahora `steps`, `failedCalls`,
  `iterations`, `visionVetoes` / `checksFailVisionOk` (dirección del desacuerdo),
  `toolTrace` («web_search✓1.9s→…→verify_visual✗35s», últimos 24 pasos, ≤700 chars) y
  `lastError` (160 chars del último tool fallido). El evento de error del muro dice el tope
  real («tope de 360 s») y no el «120 s» de la tabla 3H64 (`describeWallCut` en `loop.js`).
  Subir el muro es decisión de Luis (env, hasta 20 min).
- **Solo Luis (entorno)**: `STRIPE_SECRET_KEY` ausente/malformada (pagos deshabilitados),
  `SENTRY_DSN`, endpoint OTEL, `MCP_ALLOWED_HOSTS`, SMTP, claves Groq/Kimi/Meta. Sin arreglo
  en código: `/api/admin/models` 6,5 s (sondas), `codex/projects/by-chat` 404 (normal),
  `/uploads/gpt-icons/…jpeg` 404 (archivo ausente), 401 anónimos del navegador in-app de
  Facebook.
- **CI**: el shard 1 del gate `E2E · critical UI gate` instala por `apt` Chromium con deps y
  las herramientas de escritorio (xvfb, xdotool…) y gastaba ~15,5 de sus 18 min en un run
  normal; en el run de este PR `apt` tardó 12 min y el tope canceló el job con 50/59 specs en
  verde (la app de GitHub de Claude no puede relanzar jobs: 403). `timeout-minutes` 18 → 25
  en `.github/workflows/ci.yml` (ningún test fija ese valor).
- Tests: `tests/lib/authenticated-fetch-session-guard.test.ts` (7, nuevo),
  `tests/lib/credits-service-session-guard.test.ts` (3, nuevo), `api.test.tsx` /
  `refresh-token.test.ts` resetean el guard; `backend/tests/agent-task-runner-remapped-runner-spec.test.js`
  (4, nuevo), `agent-runner-turn-wall-copy.test.js` (1, nuevo), `agent-runner-office-metrics.test.js`
  (traza), `agent-runner-turn-honesty.test.js` (contrato del spec actualizado).

## «Generar una PPT no lo hace» — presupuesto de tiempo y revisor de visión para documentos nuevos (added 2026-10-08)

Reporte de Jorge tras #1007. El log del 7-oct tiene CINCO generaciones de documento y las cinco
fallaron: cuatro por `/api/doc/generate` (tres `turn_wall` a 395–408 s y un `subtask_no_progress`
a 113 s, todas con `edits:0`) y una tarea con Claude elegido (`E_PROVIDER`, arreglada en #1007).
El deck sí se construye (`deck-builder-layouts` 14/14 verdes aquí); lo que fallaba era el ciclo
crear → render → revisión de visión → veto → regenerar → muro, sin entregar nada.
- **El loop no sabía cuánto tiempo le quedaba** (`agent-runner/time-budget.js`, cableado en
  `loop.js`): con ≤ 30 % del muro restante (tope 90 s; 108 s en un muro de 6 min, 144 s en uno de
  8) inyecta UNA vez el mensaje `TIME BUDGET: about N s remain…` (no empezar otra regeneración;
  `inspect_document` + `verify_visual` sobre lo que ya existe o corregir solo los ✗; si no alcanza,
  cerrar y decir en español qué quedó sin verificar) y emite `time_budget` (fila
  «Queda poco tiempo: cerrando el turno» en el timeline de `/api/doc/generate`; la ruta de tareas
  ignora tipos desconocidos). Solo turnos con `turnWallMs` (documentos); el chat no cambia.
- **Muro por tipo de turno** (`documentTurnWallMs(env, { creatingNewFile })`): ediciones 6 min;
  CREACIÓN de un documento nuevo (incluye relleno de plantilla) 8 min
  (`SIRAGPT_AGENT_RUNNER_CREATE_TURN_WALL_MS`), bajo el tope de 10 min del job de la cola.
  `SIRAGPT_AGENT_RUNNER_TURN_WALL_MS` explícito sigue mandando para ambos. Ambas llamadas a
  `runAgentLoop` (loop principal y reintentos de salida) pasan `{ creatingNewFile }`.
- **Revisor de visión para documentos NUEVOS** (`multimodal/visual-verifier.js`
  `NEW_DOCUMENT_REVIEW_SYSTEM_PROMPT`, `mode:'new'|'edit'`): el prompt de ANTES/DESPUÉS pedía
  buscar «elementos movidos o borrados» y «cambios fuera de lo pedido» en un deck recién creado y
  juzgar notas del orador o conteos que una hoja de contacto de miniaturas de 300 px no muestra.
  En modo `new`: `cumple: true|false|null` (null = no comprobable en la imagen, nunca falla), solo
  defectos VISIBLES en `problemas` (texto cortado/desbordado, láminas vacías, marcadores, solapes,
  contraste), sin juicio de gusto; un «fallo» sin requisito fallido ni problema visible NO veta
  (se anota en el texto). El modo `edit` conserva el contrato anterior. `verify_visual` pasa
  `mode` según haya `before`, y para documentos nuevos adjunta hasta dos páginas a tamaño
  completo (`visual.page_images` del motor) junto a la hoja de contacto; `sira_office.py` genera
  esa hoja con 3 columnas de 480 px (antes 4 de 300) y expone `page_images`.
- **Copia de fallo**: `turn_wall` / `wall_clock` → «agotó el tiempo máximo del turno antes de
  terminar y verificar el archivo; si ya había generado uno, no se entregó sin verificar»;
  `subtask_no_progress` → «encadenó tres pasos fallidos seguidos y se detuvo». La política de no
  entregar un archivo sin verificar NO cambia (decisión de producto); lo que cambia es que el turno
  tiene tiempo y criterio para verificarlo.
- Tests: `backend/tests/agent-runner-time-budget.test.js` (5: umbral, disparo único, texto, loop
  real con muro de 2 s y control sin muro, copia), `agent-runner-vision-new-document.test.js`
  (4: prompt por modo, null y «fallo» sin motivo, defecto visible y requisito fallido,
  plumbing de `verify_visual` con páginas completas), `agent-runner-turn-honesty.test.js`
  (muros por tipo + contrato de las llamadas). Envs en `docs/ENV_VARIABLES.md`.

## «No puede generar ppt» (2.ª) — describe_image sin visión + aviso antes del corte (added 2026-10-08)

Captura de Jorge con #1009 ya publicado: el deck se construyó («Próximos pasos» renderizada en el
timeline), luego «Revisando la línea de tiempo · falló» ×2 (icono de imagen) y «Recortando la línea
de tiempo para revisar bordes · falló» (terminal), y el turno terminó con la copia nueva «encadenó tres
pasos fallidos seguidos» sin entregar nada.
- **Causa**: `describe_image` (herramienta F7 para mirar una imagen) se construía con el cliente y el
  modelo del LOOP (`prepareF7Extras({ client: llm, model: resolvedModel })`): con DeepSeek V4 Flash
  elegido, que no ve imágenes, cada llamada era un 400 y la herramienta fallaba SIEMPRE. El agente la
  llamó dos veces sobre la lámina de línea de tiempo, intentó recortar el PNG con Python (tercer
  fallo) y el guardia 3H59/3H61 `cutSubtaskIfNoProgress` (tres tool calls seguidas con `ok:false`,
  `tokensDelta/artifactsDelta` siempre 0) cortó el turno. `verify_visual` nunca tuvo ese problema: su
  revisor usa la escalera de visión (`multimodal/vision-ladder.js`: deepseek-flash → grok → gemini → gpt).
- **Fix 1 — una sola escalera de visión por turno** (`agent-runner/index.js`
  `buildVisionLadderClient({ pickedModel, env, onFailover })`, exportada): `verify_visual` y
  `describe_image` comparten el mismo cliente (`visionLadder`); `prepareF7Extras` recibe
  `client: visionLadder, model: null` (la fachada elige el modelo por llamada) y NUNCA `llm`. Sin
  escalera (sin claves con visión, o `NODE_ENV=test`) `describe_image` no se ofrece: `multimodal/index.js`
  `extraToolDefinitions({ env, vision })` + `extraExecutors` exigen `hasVisionClient(client)`. Seam
  `visionClient` en `runAgentRunner` para tests. La descripción de la herramienta manda a
  `verify_visual`/`render_preview` para Office.
- **Fix 2 — el guardia de «sin progreso» avisa UNA vez antes de cortar** (`agent-runner/no-progress-nudge.js`,
  cableado en `loop.js`): tras tres fallos seguidos inyecta `RECOVERY REQUIRED: …` con cada llamada
  fallida (`tool: error`, ≤160 chars), prohíbe repetir el enfoque, ordena verificar lo que ya existe en
  `outputs/` (`inspect_document` + `verify_visual` sin `before`) o cerrar con honestidad, y emite
  `no_progress_recovery` («Tres pasos fallidos seguidos: cambiando de estrategia»). Tras el aviso el
  guardia mira solo los pasos posteriores: tres fallos seguidos MÁS cortan igual (`subtask_no_progress`).
  El dead letter del mismo tool (3 fallos → la siguiente llamada se rechaza, `tool_dead_letter`) no cambia:
  tres fallos de `execute_python` ahora son aviso → el modelo insiste → dead letter antes de la 4.ª ejecución.
- Tests: `backend/tests/agent-runner-no-progress-recovery.test.js` (6: texto del aviso, forma exacta de
  producción → aviso y recuperación, tres fallos más → corte sin segundo aviso, gate de `describe_image`,
  escalera sin el modelo de texto, contrato de cableado en `index.js`); actualizados
  `ola-3h61-invariants` (M-001: 3+3 fallos), `agent-runner-tool-failure-recovery`,
  `agent-runner-python-api-recovery` (aviso → dead letter) y `agent-runner-f7-multimodal` (seam
  `visionClient`; sin visión no hay `describe_image`).

## Parche de dependencias — audits del 6-oct-2026 (added 2026-10-07)

Los audits de producción (`npm audit --omit=dev` raíz + `scripts/audit-backend-production.cjs`)
bloqueaban todo PR que tocara `package.json`. Parche en el PR de presentaciones (#1002):
- Raíz: `sharp` 0.35.5 (pin exacto + `overrides` `$sharp`), `@capacitor/{android,core,ios,cli}`
  8.5.2, `source-map-js` 1.2.2 (transitivo, `npm update --package-lock-only`).
- Backend: `sharp` 0.35.5, `@modelcontextprotocol/sdk` 1.32.1, `simple-git` ^4.0.2,
  `compression` 1.8.2 y `proxy-addr` 2.0.8 (transitivos). `image-size` sigue en alto pero el
  gate lo acepta con el parche verificado (`backend/scripts/image-size-security-patch.cjs`).
- **simple-git v4** (`github/git.service.js`): el export por defecto desapareció (`{ simpleGit }`)
  y hay un guard de entorno: toda variable `GIT_*` / EDITOR / VISUAL / PAGER / PREFIX /
  SSH_ASKPASS pasada por `.env()` cuenta como explícita y LANZA si no está en
  `allowEnvironment` (las ambientales se descartan en silencio). `hardenedGit` copia
  `process.env` sin esas claves (`ambientGitEnv`) y allowlista `GIT_TERMINAL_PROMPT`.
  Nunca `.env({ ...process.env, ... })` a secas con v4.
- `THIRD_PARTY_LICENSES.md` se editó a mano (sin `node_modules` aquí); si el job Licenses
  marca drift, aplicar el diff que imprime y ya.

## Parche de dependencias — audits del 26-oct-2026 + excepción temporal de zod (added 2026-10-26; excepción retirada 2026-10-27)

Avisos nuevos (multer, undici, body-parser, zod) bloqueaban todo PR que tocara dependencias.
- Raíz: `multer` ^2.5.0, `zod` ^4.6.7 (único uso en el front: `lib/attachments/registry.ts`,
  compatible) y `undici` 7.30.1 / 6.29.1 (transitivos). zod 4 exige dos argumentos en
  `z.record` → `z.record(z.string(), …)` en `server/intelligence/ports/common.ts` y
  `server/schemas/{orchestration.ts,ai.ts,ai-schemas.js}`.
- Backend: `multer` ^2.5.0, `undici` ^7.30.1, `puppeteer` 25.16.0 (pin exacto; su
  `chromium-bidi` ya no arrastra el zod vulnerable; el contenedor sigue usando el Chromium del
  sistema), `body-parser` 1.20.9 (express 4) y 2.4.0 (express 5 del MCP SDK), y las copias
  anidadas de zod 4 (openai, MCP SDK, llamaindex) deduplicadas a 4.6.7.
- **Excepción temporal aprobada por Luis** (ya retirada: ver «Backend en zod 4» abajo) —
  GHSA-mrhx-c7xc-m3w5 (zod < 4.6.6, agotamiento de memoria) solo tiene arreglo en zod 4 (el
  subpath `zod/v3` NO está parcheado). El mecanismo queda: `scripts/audit-backend-exceptions.json` registra URL exacta +
  paquete + copias instaladas exactas (`nodes`) + quién aprobó + motivo + `createdOn`/`expiresOn`:
  máximo 14 días, nunca critical; una copia vulnerable nueva (otro `nodes`) bloquea. Solo la lee
  `scripts/audit-backend-production.cjs`; el gate raíz llama `classifyAuditReport(report)` sin
  opciones y nunca hereda excepciones. Una excepción inválida (fecha futura, más de 14 días, sin
  `nodes`, JSON roto) hace fallar el gate en vez de ignorarse, y un cambio al JSON vuelve a correr
  la auditoría en el PR (filtro `deps` de `ci.yml`).
- La entrada de zod vencía el 2026-11-09; la migración la borró el 2026-10-27 (lista vacía). Una
  excepción nueva necesita la aprobación explícita de Luis.
- `THIRD_PARTY_LICENSES.md` regenerado como el job: worktree limpio + `npm ci` (raíz y backend)
  + `npm run licenses:report`.
- Pendiente (moderado, por debajo del gate): `qs` 6.15.2 (override `^6.15.2`) tiene
  GHSA-x5fp-wj9c-mxmx y GHSA-4mjr-xmp4-gh2g; body-parser 1.20.9 declara `qs ~6.16.0`.
- Tests: `tests/audit-backend-production.test.ts` (+4: alcance exacto, vencimiento, fallo
  cerrado, gate raíz sin excepciones) y `tests/ci-speed-gates.test.ts` (filtro de CI).

### Backend en zod 4 (added 2026-10-27)
- `backend/package.json`: `zod` ^4.6.7, una sola copia para todo el backend. `openai@5` (directo y
  vía `@llamaindex/openai`) declara un peer opcional `zod ^3.23.8` y npm entraba en un bucle de
  `ERESOLVE`: `overrides.openai.zod = "$zod"` lo resuelve. Nadie usa `openai/helpers/zod`, lo único
  de openai 5 que toca zod. `zod-to-json-schema` salió de las dependencias directas (sigue como
  transitiva de langgraph y del MCP SDK, que ya manejan zod 4).
- **JSON Schema** (`src/utils/zod-json-schema.js`, `zodToLegacyJsonSchema`): zod-to-json-schema
  devuelve un esquema vacío para zod 4, así que las 32 herramientas del harness fallaban al
  registrarse y `runAgentTurn` (que las registra sin try) rompía todo turno agéntico.
  `z.toJSONSchema` (`io: 'input'`) se normaliza a la forma de zod 3. Lo usan `tool-registry.js`
  (parámetros que ve el LLM), `contracts/schema-registry.js` (contratos MCP/rutas, OpenAPI; target
  `openApi3`) y `scripts/generate-api-types.js` (`lib/api-types.ts` queda byte a byte igual).
  Verificado: las 32 herramientas, los 7 contratos MCP, el registro y el OpenAPI son idénticos al
  de zod 3 salvo la metadata `protocol` (`jsonSchemaGenerator`, `zodMajor: 4`).
- Reglas de la normalización:
  - Una clave que acepta `undefined` no es requerida.
  - Objetos strip/strict llevan `additionalProperties:false` y passthrough `true`.
  - Sin cotas de entero seguro, `propertyNames`, regex de formato, `items: {}`, `additionalItems`
    ni `default` de `.catch()`.
  - Las uniones discriminadas van como `anyOf` (no `oneOf`).
  - `null` va como `{type:'null'}` y las fechas como `format: date-time`.
- Esquemas: `z.record` con dos argumentos (`schemas/{chats,files,index}.js`,
  `contracts/schema-registry.js`, `skills/types.ts`). `.uuid()` → `.guid()` en `schemas/index.js`:
  zod 3 aceptaba cualquier id 8-4-4-4-12 hexadecimal, y el `uuid()` de zod 4 exige los bits RFC.
- Cambios de v4 aceptados porque nadie depende de ellos (el front no usa códigos de zod):
  - Los mensajes por defecto y algunos códigos de issue cambian (`invalid_string` →
    `invalid_format`, `invalid_enum_value` → `invalid_value`).
  - `ZodError.errors` ya no existe: `validate-body.js` ya caía a `.issues`.
  - `name` sigue siendo `ZodError` y `.flatten()` existe.
- Tests: `backend/tests/zod4-migration.test.js` (6; 5 fallan con el código anterior y zod 4
  instalado): una sola zod ≥ 4.6.6, todas las herramientas registran con la forma de zod 3,
  normalización exacta, contratos openApi3, ids `guid()`, sin excepción de zod.

## Diez mejoras de alto impacto — backend + frontend (added 2026-10-08)

Pedido de Jorge: «Aplica 10 mejoras de alto impacto en frontend y backend». Auditoría con
5 agentes (rendimiento, seguridad, resiliencia, observabilidad, frontend) sobre el árbol de
producción; cada hallazgo verificado en código antes de elegirlo. Un solo PR, sin UI nueva
(UI lock re-baselineado solo para `hooks/use-file-processing-status.ts`, `lib/api.ts`,
`lib/authenticated-fetch.ts`, `lib/message-preservation.ts`: lógica interna, sin cambio visual).

### Backend
1. **Catálogo de modelos memoizado** (`model-sync-service.js`): `ensureStaticCatalogModels({ maxAgeMs })`
   reutiliza un pase terminado hace menos de `STATIC_CATALOG_MEMO_MS` (10 min) para el mismo set de
   tipos. `GET /api/admin/models` tardaba 6,5 s porque cada lectura re-ejecutaba ~280 UPDATEs
   secuenciales; el picker IMAGE/VIDEO y cada generación de video hacían lo mismo. Las rutas de
   lectura (`admin.js` GET /models y /models/stats, `ai.js` ×3) pasan `maxAgeMs`; «Sync models»
   (POST) sigue ejecutando siempre. Los fallos nunca se memoizan.
2. **API de chats más ligera** (`routes/chats.js`): `GET /:id` ya no lee `extractedText` de los
   knowledgeFiles del GPT (gpts.js prohíbe exponerlo y ningún cliente lo leía — MBs por turno) ni
   `reasoningDetails` (`omit` en la query; el `delete` posterior sigue como contrato). `GET /` omite
   `contextSummary`/`contextSummaryMeta`/`googleCalendarContext`/`draftText`, el mensaje de preview
   lleva `select` estrecho y el índice de tareas se lee UNA vez por página
   (`task-store.listActiveTasksForChats`) en vez de una por chat.
3. **Streams sin crash** (`utils/pipe-stream-to-response.js` en 6 rutas): `Readable.fromWeb(body).pipe(res)`
   y `createReadStream().pipe(res)` sin listener de `error` convertían un reset upstream en
   `uncaughtException` → `process.exit(1)`. `code-runner.js`, `github.js` (proxies: además destruyen el
   body si el cliente cierra), `thesis.js` ×2, `rlhf.js` ×2, `agent-task.js`, `voice-studio.js`.
4. **SSRF en `/api/link-preview`**: `isBlockedAddress` delega en `isPrivateOrReservedAddress`
   (web-fetch) para lo que los matchers locales no veían: la forma hex de IPv4-mapped que produce WHATWG
   URL (`[::ffff:127.0.0.1]` → `::ffff:7f00:1`), NAT64 `64:ff9b::`, CGNAT 100.64/10 (metadata de
   Alibaba), Azure WireServer, rangos de benchmarking/TEST-NET. Tras la respuesta, el host final de una
   redirección se re-valida también por DNS (`resolvesToBlockedAddress`): un destino público que resuelve
   a 10.x devolvía su página.
5. **Share links respetan el borrado** (`routes/public.js`): `/share/:shareId` exige `deletedAt: null`
   en el chat y en sus mensajes; `/share/message/:shareId` responde 404 si el chat padre está borrado y
   lee los mensajes con `findFirst({ deletedAt: null })`. Antes un chat borrado seguía legible por su
   enlace hasta el purgado de 30 días.
6. **Abuso y cuenta**: `SlidingWindowRateLimiter` honra `max` (apps-ai/apps-kv lo pasaban y corrían con
   el default 60/min); `POST /api/telemetry/error` limitado por usuario/IP
   (`SIRAGPT_TELEMETRY_RATE_LIMIT_PER_MIN`, 20) — beacons anónimos con `page` distinto saltaban el
   dedupe de alertas; `PUT /api/users/profile` rechaza cambiar el email (400 `email_change_unsupported`):
   re-vinculaba Google sign-in y el reset de contraseña sin verificación.
7. **Observabilidad**: `react-agent.js` requería `../codex/model-telemetry` (ruta inexistente → la
   telemetría de cada turno del react agent se saltaba en silencio); el request logger se monta ANTES
   de los rate limiters (una tormenta de 429 no dejaba líneas en Admin → Logs); un cliente que cierra a
   mitad de respuesta se loguea con `aborted: true` y Admin → Logs lo resume «· cliente cerró»;
   `unhandledRejection` usa `utils/error-chain.describeErrorChain` (cadena `cause` con code/status/req id,
   nunca `[object Object]`).

### Frontend
8. **Estado de archivos: un poll por archivo** (`hooks/use-file-processing-status.ts` +
   `ProcessingStatusMemo` en `lib/file-processing-status-client.ts`): cada chip del mismo archivo
   (compositor, burbuja, sync) abría su propio GET cada 2 s y un re-render remontaba todos; ahora
   comparten UN loop por fileId, una respuesta terminal (`ready`/`failed`) se reutiliza 10 min entre
   remontajes y el loop se pausa con la pestaña oculta (`visibilitychange`). Los estados de abandono
   (401/403/410, techo) no se cachean.
9. **Transporte**: `lib/api.ts` lee/escribe `auth-token` con try/catch (Safari privado y webviews con
   storage bloqueado lanzaban en el constructor → la app no cargaba); `request()` pasa
   `retryTransient: false` a `authenticatedFetch` (el transporte repetía cada GET 429/502/503/504 además
   del propio reintento del ApiClient: el doble de peticiones contra un servidor que pidió alivio);
   el transporte honra `Retry-After` también en 503 (`parseRetryAfterMs`, delta o HTTP-date, tope 2 s) y
   nunca re-pide si la señal del llamador ya abortó.
10. **Chats largos**: `isAnsweredAssistant` memoizado por objeto (`WeakMap`, invalidado por `content`) —
    el Pass B del dedupe re-parseaba el sobre JSON `agent-task-state` de cada fila intermedia por frame;
    el Pass D calcula el gap de tiempo solo tras las comprobaciones baratas.

### Tests
Backend (registrados en `backend/package.json`): `model-sync-catalog-memo` (7), `chats-api-slim` (3),
`pipe-stream-guards` (3), `public-share-soft-delete` (5), `abuse-and-account-guards` (6),
`observability-hygiene` (9), +3 en `link-preview-route`. Frontend: `tests/lib/file-processing-status-hook.test.tsx`
(5), `tests/lib/authenticated-fetch-transient-retry.test.ts` (6), `tests/lib/api-token-storage.test.tsx` (3),
`tests/message-dedupe-answered-memo.test.ts` (3), +2 en `tests/file-processing-status-client.test.ts`.

### Pendientes detectados (no en este PR)
Caché de créditos con pestaña oculta. Los otros ocho se cerraron el 2026-10-15 (ver «Robustez — ocho
pendientes de la auditoría del 2026-10-08»). Nuevo: `routes/thesis.js` aún escribe el id de su propia
sesión en ~19 líneas de log (creación, búsqueda, `/screenshots`), y ese id es la única credencial de
`GET /api/thesis/screenshots/:sessionId/:file`.

### Robustez — ocho pendientes de la auditoría del 2026-10-08 (added 2026-10-15)
Cada arreglo pasó por un verificador adversarial; sin migración ni UI.
- **Apps con tiempo máximo**: `services/apps/gateway.js` da a cada herramienta un plazo total
  (`SIRAGPT_APPS_TOOL_TIMEOUT_MS`, 30 s, máx. 120 s) con `AbortSignal.timeout` en cada fetch,
  incluida la lectura del cuerpo → `tool_timeout`; en una escritura avisa que pudo completarse.
  `executors.readJson` ya no convierte un cuerpo cortado en un éxito vacío. `routes/apps-ai.js`
  (público): plazo `APPS_AI_TIMEOUT_MS` (30 s) → `504 ai_timeout` o evento SSE `ai_timeout`, y
  cancela al proveedor si la app cierra. Gotcha: el SDK de OpenAI TERMINA el iterador en silencio
  al abortar (no lanza), por eso se revisa `upstream.signal.aborted` antes de `[DONE]`.
- **Modelos de admin**: `toAdminModelView` quita `apiKey` de GET/POST/PUT/PATCH `/api/admin/models`
  y expone `apiKeySet`; `normalizeModelApiKeyInput`: `''` conserva, `null` borra (como Conexiones).
- **Adjuntos del chat**: `hydrateChatMessageAttachments` hace UNA consulta por chat (en trozos de
  `MAX_SIMULTANEOUS_DOCUMENTS`) con un select de 7 columnas, en vez de una por mensaje con
  `documentAnalysis`.
- **Ejemplos de feedback**: `feedback-ledger.ensureHydrated` memoiza la lectura de Message.feedback
  por usuario (`SIRAGPT_RLHF_HYDRATE_TTL_MS`, 10 min; `0` = solo dedupe en vuelo), un embed por lotes
  de 64 y sin reescribir filas ya durables. `preference-store.recordEvent` hidrata al usuario antes
  de buscar el evento existente y, si no está en memoria, lo busca en la BD por (userId, runId)
  (`findDurableEvent`; el pase de arranque `hydrateRecent` marca como hidratados a los usuarios
  activos con solo parte de su historial): el backfill diario y un re-thumb tras reinicio ya no
  duplican filas.
- **Cursor SSE**: vive en la entrada de `activeResumeStreams` (se libera con el turno); la reanudación
  usa un cursor local (manda el Last-Event-ID del cliente: antes saltaba los trozos perdidos); el
  archivo del cursor se escribe solo al terminar el turno.
- **Tesis**: `thesisSessions` olvida sesiones terminadas (`SIRAGPT_THESIS_SESSION_TTL_MS` 24 h,
  tope `SIRAGPT_THESIS_SESSION_MAX` 500), las compacta al terminar, y el sondeo de estado ya no
  imprime los ids de TODAS las sesiones en cada consulta (son la credencial de `/screenshots`).
- **Subidas por trozos**: `chunked-upload-store` serializa chunk/complete/abort por subida
  (`createKeyMutex`), tmp con UUID y el barrido limpia `.tmp` huérfanos.
- **Consultas lentas**: `db/slow-query-observer.js` recibe el `onQuery` de `pool-instrumentation`
  y escribe `[slow-query] Model.action Nms threshold=… site=src/…:línea` (WARN, una por
  Model.action por minuto). Nunca args, SQL ni mensaje de error; un P2034 sale como
  `failed write_conflict`, y `system-errors` solo convierte en issue una línea `[slow-query]` con
  `failed code=P####` (una lenta exitosa no, aunque su ruta diga «prisma»). `SIRAGPT_SLOW_QUERY_MS` (500,
  `0` apaga). `slow-query-logger.js` y `/internal/db` siguen sin montar (código muerto).
- Tests: `slow-query-observer`, `admin-models-apikey`, `message-attachments-hydrate-batch`,
  `feedback-exemplars-hydrate-memo`, `ai-sse-cursor-lifecycle`, `thesis-session-retention` (+
  `thesis-file-auth` registrado), y casos nuevos en `apps-connections`, `apps-ai-route` y
  `chunked-upload-store`.

## Automatizaciones + marketplace de skills (OpenClaw nativo) — added 2026-10-09

Pedido de Jorge: «los clientes piden que incorporemos funcionalidad de alto impacto de
https://github.com/openclaw/openclaw». OpenClaw es MIT; según `docs/code/openclaw-port-charter.md`
se REESCRIBE en nativo (nunca se copia código). Las dos brechas de mayor impacto que SiraGPT no
cubría: (A) automatizaciones creadas por el agente desde el chat (recordatorios, cron, `/loop`,
heartbeat) entregadas en el MISMO chat, y (B) instalar skills de la comunidad por referencia
(ClawHub / GitHub / URL) con verdicto de seguridad. Todo backend + `lib/api.ts` (zona horaria);
sin migración de Prisma; sin UI nueva.

### A · Automatizaciones (`backend/src/services/automations/`)
- `schedule.js` (puro): `parseNaturalSchedule(texto, {now, tz})` ES/EN → `{ kind: at|every|cron,
  cronExpr, tz, at, everyMs, adjusted, description }`: «en 20 minutos», «mañana a las 9», «el
  viernes a las 10», «cada lunes a las 9», «todos los días a las 8:30», «lunes a viernes a las 9»,
  «cada fin de semana», «cada mes el día 1», «cada 15 minutos» (minutos/horas se ajustan a divisores
  cron y lo informa en `adjusted`), «15/10 a las 18», cron de 5 campos. Intervalos ≥ 1 día son
  `cron`. Errores: `schedule_in_past` / `schedule_too_far` (1 año) / `schedule_too_frequent` (1 min);
  texto irreconocible ⇒ `null` (la herramienta pregunta, no adivina). `describeSchedule`,
  `nextRunFor`, `formatLocal`, `normalizeTimeZone` (Intl).
- `origin.js`: una automatización es una fila de `ScheduledAgentTask` (tabla del scheduler Cowork) con
  `createdFrom = agent:<once|recurring|loop|heartbeat>;chat=<chatId>` (≤ 60 chars). Las filas `ui`
  conservan el comportamiento Cowork anterior.
- `index.js`: `createAutomation` (tope `SIRAGPT_AUTOMATIONS_MAX_PER_USER` = 25, pasos/coste del plan
  vía `controlPlane.loadUserLimits`, `deliver: 'chat'`), `listAutomations` (`?chatId`), `get/remove/
  setAutomationEnabled` (reanudar recalcula `nextRunAt` y borra la racha de fallos; un recordatorio
  vencido no se reanuda) / `runAutomationNow` (encola al próximo tick del worker), heartbeat por
  usuario (`ensureHeartbeat`: cron `*/30 8-21 * * *` codifica cadencia 15/20/30/60 min + horas
  activas, con cruce de medianoche; `disableHeartbeat`), `buildAutomationSystemPrompt` (hora local
  del usuario + contrato `NO_REPLY`), `nextStateAfterRun` (one-shot se BORRA tras éxito; fallo ⇒
  `lastStatus: failed:N` + backoff 30 s / 1 min / 5 / 15 / 60 min; 10 fallos seguidos ⇒
  `enabled:false` + `lastStatus: disabled:failures` + notificación; recordatorios se rinden a los 3).
- **Scheduler** (`cowork/scheduler.js`): `ensureDeliveryChat` entrega en el chat de origen (chat
  borrado ⇒ chat nuevo «Automatización: …», nunca se pierde el resultado); `executeTask` usa
  `kind: automation:<kind>`, pasa el system prompt de automatización al headless runner
  (`headless-runner.runCoworkHeadless({ extraSystem })`), respuesta exactamente `NO_REPLY` ⇒ sin
  mensaje, sin notificación, `lastStatus: quiet`; con respuesta ⇒ fila USER (el prompt; en heartbeat
  una línea fija) + fila ASSISTANT con `metadata.automation {id, kind, cronExpr, tz}` + `automated:
  true`, toca `chat.updatedAt`, notificación in_app + web_push («Recordatorio de SiraGPT» /
  «SiraGPT tiene algo para ti» / «Automatización ejecutada») con `actionUrl → /agentes?id=<chat>`.
  Fallos de automatización no notifican por intento (solo al pausarse). Modelo por defecto del chat
  de entrega: `native-llm.FLASH` (invariante 3H6; antes `gpt-4o-mini`).
- **Tool del harness `automations`** (`agent-harness/tools/automations-tool.js`, tier `auto`):
  `create` (prompt + `schedule` con las palabras del usuario) / `list` / `remove` / `pause` /
  `resume` / `run_now` / `heartbeat_on` / `heartbeat_off`; responde un `summary` en español con la
  hora local exacta que el modelo repite tal cual. Zona horaria: `lib/api.ts` envía `timeZone`
  (Intl, con try/catch) en cada `/api/ai/generate`; `routes/ai.js` la valida y la pone en
  `toolContext.timeZone` (`normalizeTimeZone`, UTC si falta). Línea de política en el prompt del loop
  agéntico, `LIVE_DECISION_VERBS.automations`, y `tool-selector` la conserva ante señales de
  programación (`automations/cues.js` `mentionsAutomation`, también como `selection.signals.automations`).
- **Rutas** `/api/automations` (`routes/automations.js`, CSRF): `GET /health` (público), `GET /`
  (`?chatId`), `POST /` ({prompt, schedule, chatId, tz}), `GET|DELETE /:id`, `POST /:id/pause|resume|run`,
  `GET|PUT|DELETE /heartbeat`.

### B · Marketplace de skills (`backend/src/services/skills-import.js`)
- Fuentes: ClawHub (`clawhub:<slug>`, slug a secas, `https://clawhub.ai/skills/<slug>`), GitHub
  (`github:owner/repo[/ruta][@ref]`, `owner/repo`, URLs tree/blob), URL directa a un `SKILL.md` o
  `.zip/.skill`. Flujo ClawHub: `GET /api/v1/skills/:slug/verify` (verdicto `fail`/bloqueada ⇒
  `skill_blocked` 409 con motivos, sin descargar nada) → `/install` (archive `downloadUrl` o GitHub
  fijado a commit; `ok:false` ⇒ bloqueada) → zip en memoria (pizzip, sin extraer a disco) →
  `SKILL.md`. `CLAWHUB_TOKEN` solo viaja al origen del hub, nunca a un CDN ajeno.
- Postura SSRF de `web_fetch`: `assertSafeUrl` por salto, DNS anti-rebinding (`connectors/web-fetch`
  `resolveAndAssertSafe`), redirecciones manuales ≤ 3 re-validadas (sin reenviar `authorization`),
  topes 256 KB (SKILL.md) / `SIRAGPT_SKILL_IMPORT_MAX_BYTES` (zip, 2 MB), HTML rechazado
  (`skill_not_markdown`). Guarda con `chatSkills.createUserSkill` (misma validación que subir un
  archivo); un nombre de skill integrada se guarda como `<nombre>-importada`; reimportar actualiza en
  sitio; una skill propia con ese nombre exige `overwrite`. Procedencia en `.skills-state.json`
  (`imports[name] = {source, ref, url, version, sha256, importedAt}`; `skills-persist.normalizeSkillState`
  la conserva acotada y solo escribe la clave cuando hay algo). `searchMarketplace(q)` normaliza
  `/api/v1/search`. Kill switch `SIRAGPT_SKILL_IMPORT_DISABLED=1`.
- **Tools del harness**: `search_skills_marketplace` (auto) e `install_skill` (confirm), en
  `agent-harness/tools/skills-marketplace-tools.js`; política añadida a la línea de Skills del prompt;
  `tool-selector` las conserva (y `use_skill`) cuando el turno menciona skill/habilidad/clawhub/marketplace.
- **Rutas** (`routes/chat-skills.js`): `GET /api/skills/marketplace/search?q=` (límite por usuario
  `SIRAGPT_SKILL_SEARCH_RATE_LIMIT_PER_MIN` = 30, 429 `rate_limited`), `POST /api/skills/import`
  ({source, name?, overwrite?} → 201 {skill, provenance}); `GET /api/skills/:name` expone
  `provenance`; `DELETE` olvida la procedencia. `chat-skills` exporta `saveSkillState` y `reservedSkillName`.

### Tests (todos offline)
`automations-schedule` (10) · `automations-service` (11) · `automations-scheduler` (8) ·
`automations-tool` (7) · `automations-routes` (5) · `skills-import` (10) · `skills-marketplace-tools`
(6) · `tests/automations-timezone-source.test.ts` (2). Envs en `docs/ENV_VARIABLES.md`.
Pendiente (decisión de Luis): canales de negocio entrantes (WhatsApp/Telegram → chat) — requieren
tokens de proveedor; y una vista de «Automatizaciones» en Ajustes (UI lock).

## Marca oficial: el mark de ocho brazos + animación «Pensando» (added 2026-10-09)

Pedido de Jorge con el logo (disco central, ocho brazos rectos —N, NE, E, SE, S, SO, O, NO— con
un punto en cada extremo, una sola tinta) y la página «SiraGPT · Animación en blanco y negro»
(canvas: los ocho brazos se abren y se cierran en un ciclo continuo de 2 s). Sustituye al átomo
de tres órbitas (2026-10-02). UI lock re-baselineado para los archivos tocados.
- **`lib/brand/sira-motion.ts`** (puro, testeado): el modelo del mark y de su movimiento.
  `LOGO_GEOMETRY` (caja 400: alcance 163, centro 48, semilla 38, punta 37, trazo 17 — proporciones
  medidas sobre el logo entregado, el mark abierto toca la caja; **los ocho brazos son iguales a
  propósito**: la imagen entregada tiene las diagonales ≈ 10,6 % más largas, la animación entregada
  no, y Jorge eligió los brazos iguales el 2026-10-09 —simetría perfecta y extensión circular para
  los iconos maskable/adaptativos—; no «corregirlo» re-midiendo el logo), `LOGO_GEOMETRY_SMALL` (tamaño
  óptico para ≤ 32 px), `SHOWCASE_GEOMETRY` (los números exactos del canvas entregado, 720),
  `SIRA_TIMING` (pedido de Jorge el mismo día: «abrirse y cerrarse en 1–1,5 s, profesional» → ciclo
  1500 ms, apertura 720 ms, cierre desde 750 ms, escalonado 10 ms por rango; `duration = close −
  3·stagger` para que el frame en `close` sea el logo abierto; `SHOWCASE_TIMING` conserva los 2 s
  del canvas entregado; el ciclo de 1 s es cambiar esa constante),
  `ARM_RANKS` [0,2,1,3,0,2,1,3] (brazos opuestos comparten rango), `smooth` (smoothstep quíntico:
  velocidad y aceleración nulas en los extremos), `progressAt`, `frameAt(t)` (distancias de los
  brazos, radio de cada punta —florecen tras salir del centro— y radio del centro, que respira
  entre semilla y tamaño completo), `openFrame` (= el logo estático), `logoGeometryFor(size)`,
  `siraMarkSvg()` (SVG del mark para assets y tests).
- **`components/brand/sira-mark.tsx` (`SiraMark`)**: la marca estática, misma API que tenía
  `AtomMark` (`size`, `title`, `weight`, `className`), `currentColor`, `data-brand="sira"`.
  Renders: sidebar (lockup 22 px + rail 20 px), `BrandLogo`, `BrandCycle`, `PWAInstallPrompt`,
  auth (login/registro/recuperar/reset). **`AtomMark`, `public/brand/atom.svg` y
  `brand/atom-maskable-512.png` se eliminaron.** `CloverMark` sigue solo como componente de
  documentos (sin consumidores en la app).
- **`components/brand/thinking-core.tsx` (`ThinkingCore`, el único glifo «Pensando»)**: ahora es
  el mark en movimiento. SVG con ocho `line` (`thinking-core__arm`), ocho `circle`
  (`thinking-core__tip`) y el centro (`thinking-core__core`); un `requestAnimationFrame` mueve los
  atributos con `frameAt` (sin SMIL ni canvas: nítido a 12–48 px y `currentColor`). El render del
  servidor, `active={false}` y `prefers-reduced-motion` dibujan el frame abierto (el logo); se
  pausa con la pestaña oculta o fuera de vista (`IntersectionObserver`) y conserva la fase al
  reanudar; el reloj arranca en el frame abierto (sin salto al estado cerrado); los brazos cerrados
  se ocultan con `display` (nunca `visibility`, que atravesaría un ancestro oculto); el flag de
  `prefers-reduced-motion` se sigue en vivo (un cambio de pestaña nunca reanuda el loop con la
  reducción activa). `tone="error"` pinta el mark entero en `--destructive`. El bloque CSS
  `.claude-asterisk` de `globals.css` ya no tiene reglas de electrones. Tests de comportamiento:
  `tests/components/thinking-core.test.tsx` (frames controlados).
- **Assets — `npm run brand:assets`** (`scripts/generate-brand-assets.cjs`, en el repo; transpila
  `sira-motion.ts` en memoria y renderiza con sharp; `--only=web|social|android|ios|desktop|extension`):
  `public/brand/sira-mark.svg` (precacheado por `sw.js`, `SCHEMA_VERSION` → `sira-v4`),
  `public/icon.svg` (mark en tinta sobre tile blanco rx 96), `favicon.ico` (16/32/48 PNG-in-ICO con
  la geometría pesada), `sira-gpt-{192,512}.png` / `sira-gpt.png` (tile redondeado con alfa),
  `sira-gpt-180.png` = `apple-touch-icon.png` (OPACOS a sangre: iOS compone el alfa sobre negro y
  aplica su propia máscara), `brand/sira-maskable-512.png` (zona segura 80 %); manifest `purpose: maskable` → ese archivo;
  `layout.tsx` usa `?v=sira` para soltar el favicon átomo cacheado. **Fuera de la web** (eran el
  trébol, el nudo o el default de Capacitor): `opengraph-image.png` / `twitter-image.png` (mark +
  «SiraGPT» en Liberation Sans), Android `mipmap-*/ic_launcher{,_round,_foreground}.png` + los 11
  `splash.png`, iOS `AppIcon-512@2x.png` (1024, opaco) + `Splash.imageset`, escritorio
  `apps/desktop/assets/icon.{png,icns,ico}` (tile redondeado estilo macOS; ICNS con 11 entradas PNG,
  ICO con DIB 16–128 + PNG 256; el mínimo del readiness para el `.icns` bajó a 60 kB porque el mark
  plano comprime mucho mejor que el raster anterior) + tiles appx (vía
  `generate-windows-appx-assets.js`, su `--check` sigue verde), el icono de ficha de Google Play
  `docs/store-submission/assets/android/play-icon-512.png` (opaco a sangre, Play aplica su máscara;
  `native-store-assets.json` apunta ahí) y `extension/icons/icon-{16,48,128}.png`. Las tarjetas
  sociales rotulan «SiraGPT» en Liberation Sans vía fontconfig: el PNG commiteado es el artefacto
  (CI nunca lo renderiza); regenerar con `fonts-liberation` instalada. Las capturas de ficha de
  tienda `docs/store-submission/assets/**` (14 PNG) se regeneraron con
  `npm run native:store:assets:generate` (Playwright + Chromium; en un sandbox sin el build fijado,
  un preload que fuerce `executablePath` al Chromium del sistema basta). La copia heredada
  `siraGPT/` (no se compilaba ni se servía) se retiró el 2026-10-21.
- Tests: `tests/lib/sira-motion.test.ts` (8, vitest), `brand-clover-source`,
  `thinking-core-source`, `sidebar-brand-header-source`, `claude-thinking-surface-source`,
  `claude-trace-rail-source`, `mobile-thinking-polish-source` actualizados; snapshot de
  `long-operation-indicator` regenerado. El job «Visual regression» no bloquea (`|| warning`) y
  no tiene PNG en el repo.

## Sandbox profesional: entorno completo para generar cualquier archivo (added 2026-10-19)

Pedido de Jorge en dos pasos: (1) ampliar la imagen del sandbox con más librerías y decirle al modelo que tiene un entorno Python completo; (2) «activar todas las librerías que existen», con pruebas internas escritas en Python que cubran todos los campos.

- **Catálogo único** (`services/sandbox/runner/capabilities.json`, versión 4): `python[]` (`pip`, `import`, `area`, `use`, y `proof` en las de `smoke_precision.py`; 258 librerías: las 84 que ya tenía producción con sus pines exactos + 174 nuevas, en 22 áreas: office, pdf, charts, cad, 3d, geo, data, science, ml, optimization, finance, image, text, nlp, media, security, dates, validation, dev, files, precision, bibliography), `python_sdist_ok[]` (las únicas sin wheel, Python puro: odfpy, ta, PyLaTeX, langdetect, MIDIUtil, srt) + `python_sdist_ok_deps{}` (docopt, dependencia de num2words), `python_data` (corpus NLTK + modelos spaCy `es_core_news_sm`/`en_core_web_sm`), `cli[]` (40 binarios), `node[]` (docx, exceljs, pptxgenjs, pdf-lib, jszip, markdown-it; CommonJS, porque `require()` desde NODE_PATH no resuelve módulos ESM como marked ≥ 5) y `recipes[]` (31 recetas por tipo de entregable).
  - `build_manifests.py` convierte el catálogo en `requirements.txt`, la lista `--no-binary`, los datos NLTK y las URL de los modelos spaCy (misma versión menor que el spaCy instalado). El Dockerfile no lista paquetes a mano.
  - **`constraints.txt`** fija la versión exacta de cada paquete y dependencia que probó el CI (`pip -c`), para que la Lenovo construya la misma imagen. Tras cambiar el catálogo: `python3 services/sandbox/runner/build_manifests.py --lock` (necesita `uv`; solo resuelve, no instala; versiones con ≥ 7 días). `pip` queda fuera a propósito: el instalador bajo demanda usa el de la distribución.
  - `backend/src/services/agent-runner/sandbox-capabilities.json` es una copia byte a byte; un test lo exige. Cambiar el catálogo = editar ambos.
  - Fuera por tamaño o por no tener wheel Linux: PyTorch/TensorFlow, CatBoost, Java (plantuml/tabula), Chromium (kaleido/mermaid), moviepy (exige Pillow < 12 y choca con pdfplumber/ocrmypdf: el video se hace con ffmpeg-python + imageio-ffmpeg), svglib (pycairo compilado), pyvista/cadquery/open3d, prophet, factor_analyzer (roto con scikit-learn ≥ 1.8; sklearn.decomposition.FactorAnalysis lo cubre). numba sí entra (librosa, umap, hdbscan). ortools y highspy no pueden importarse en el mismo proceso (cada uno trae su libhighs): la receta lo advierte. **Wheels abi3 compilados con Cython (cftime ≥ 1.6.6, netCDF4 ≥ 1.7.3, astropy ≥ 7.2) registran un tipo compartido de Cython de otro tamaño y rompen CUALQUIER import posterior («Shared Cython type cython_function_or_method has the wrong size»)**: sus pines quedan por debajo, y numpy < 2.4 porque astropy 7.1 usa `np.in1d` (eliminado en 2.4). Los wheels abi3 en C puro (cryptography, pymupdf, opencv…) no tienen ese problema.
- **Herramientas del sistema:** LibreOffice, TeX Live (latex-recommended + español + XeTeX + latexmk + bibtex), pandoc, Graphviz, librsvg, ImageMagick (`convert`, con la política de PDF/PS abierta en `policy.xml`), MuPDF, qpdf, Ghostscript, poppler, exiftool, potrace, qrencode, Tesseract (eng/spa/por/fra/deu/ita) + unpaper + pngquant, FFmpeg, sox, mediainfo, espeak-ng (texto a voz sin red), sqlite3, jq, ripgrep, tree, bc, gnupg, 7-Zip; Noto + emoji; libmagic, libgomp. Via pip: ocrmypdf, img2pdf, csvkit, yq, ruff, jupyter. `NODE_PATH` resuelve los módulos npm globales; `NLTK_DATA=/usr/share/nltk_data`; kernelspec `python3` en `/usr/local` para nbclient/nbconvert.
- **La imagen se prueba sola** (`RUN` como usuario `sandbox`, al final del Dockerfile):
  - `verify_env.py`: importa cada librería, encuentra cada binario, resuelve cada módulo Node, encuentra cada paquete NLTK (`nltk.data.find`) y carga cada modelo spaCy. Los imports van en lotes de 20, cada lote en su proceso: la verificación en vivo corre en una sesión de 1 GB, 1 CPU y 100 procesos (CI la repite con esos mismos límites) y su tope son 300 s. La línea `SIRA_ENV_OK` se compara literalmente en el publish: no añadirle campos (lo demás va a stderr).
  - `smoke_formats.py`, `smoke_precision.py` y las pruebas de documentos se conservan y corren en el mismo build.
  - **Suite pytest `services/sandbox/runner/tests/`** (se suma a los `smoke_*.py`): un módulo por campo (`test_office`, `test_pdf`, `test_latex`, `test_charts`, `test_image`, `test_cad_3d`, `test_data`, `test_science`, `test_ml_optimization`, `test_geo`, `test_text`, `test_nlp`, `test_media`, `test_security_dates_validation`, `test_dev_files_node`). Cada test produce un archivo real y lo reabre con un lector independiente (regresión con pendiente conocida, óptimo de un LP, IRR, peso molecular del etanol, página PDF con el texto, DXF con sus capas, malla hermética…). Cada test lleva `@pytest.mark.covers("<import>|<bin>|<módulo node>")` y `test_zz_catalog_coverage.py` falla si CUALQUIER entrada del catálogo queda sin prueba (las que tienen `proof` las cubre `smoke_precision.py`) o si un marcador nombra algo que no está en el catálogo. `conftest.py` imprime `SIRA_TESTS_OK passed=N`; con `SIRA_TESTS_SKIP_MISSING=1` (solo en una estación de trabajo) salta lo que no esté instalado. Imports pesados solo dentro de las funciones (la colección funciona en cualquier máquina; un test del backend lo fija).

  CI (`docker-build.yml`, filtro `services/sandbox/runner/**`, `timeout-minutes: 50`) repite `verify_env.py` y la suite completa con `--network none --cap-drop ALL --read-only` y `/workspace` en tmpfs del uid 10001. `publish-production.yml` reconstruye la imagen si cambia ese directorio, exige antes 15 GiB libres en el disco de Docker, corre `verify_env.py` en la candidata y `verify-agent-sandbox-runtime.cjs` contra el sandbox vivo (que además informa `fields`: un archivo real de LaTeX, GIS, estadística, ML, NLP y voz; nunca bloquea), con rollback. El test de cobertura no se corre suelto: solo ve los marcadores si se recolecta la suite entera; la suite tarda ≈ 100 s (umap es el test más lento, 26 s).
- **Hilos acotados en la imagen** (`ENV OMP/OPENBLAS/MKL/NUMEXPR/NUMBA/RAYON/POLARS… = 2`): la sesión viva tiene 1 CPU y 100 procesos, y ese límite cuenta hilos, mientras las librerías dimensionan sus pools a los núcleos del HOST. El primer publish de las 258 librerías (2026-12-24) falló por eso en `functional_proof_failed` y se revirtió solo. CI repite las verificaciones vivas simulando 32 núcleos (`LD_PRELOAD`), y el log del publish ahora dice qué prueba falló y con qué clase de error.
- **Caché de matplotlib:** el rootfs es de solo lectura en producción. La caché de fuentes queda en `/workspace/.cache` (la ubicación por defecto con `HOME=/workspace`); Docker la copia a cada volumen de conversación nuevo. No usar `MPLCONFIGDIR` fuera de `/workspace`.
- **Prompt** (`agent-runner/sandbox-environment.js`): el bloque SANDBOX ENVIRONMENT (librerías por área con etiqueta por campo, CLI, Node, datos NLTK/spaCy ya instalados, «NO internet: never download» y, si falta un import, seguir las reglas de recuperación (sin nombrar la herramienta de instalación, que puede no estar ofrecida), recetas, «BUILD the real file», verificar antes de anunciar) va antes de TOOLS; `execute_python` / `execute_bash` describen el entorno completo. Pesa ~16 KB.
- **Ruteo:** `isSandboxFileRequest` = verbo de creación/compilación/firma + formato que solo produce el sandbox: DXF/AutoCAD, STL/OBJ/GLB/3D, EPUB, KML/KMZ/GPX/GPKG/GeoJSON/shapefile/GeoTIFF, MIDI/MusicXML/partitura, ODT/ODS/ODP/RTF, QR/código de barras, ICS, Parquet/Feather/Avro/HDF5/NetCDF, SQLite, notebook Jupyter/ipynb, LaTeX/TeX/BibTeX, GIF animado, PDF firmado, 7z. Entra en `isCreateDocumentRequest`. Una petición de software («app que exporte a dxf») sigue en el modo código; «¿qué es latex?» / «resume este notebook» no entran.
- **MIME:** `EXTENSION_TO_MIME` (`agents/task-tools.js`) cubre los formatos nuevos (ipynb, gpkg/shp, h5/nc/avro/feather, musicxml, vtk/gltf, fuentes, archivos comprimidos, firmas PGP, etc.).
- Tests del backend: `backend/tests/sandbox-capabilities.test.js` (contrato del catálogo, Dockerfile, manifiestos, suite ⊇ catálogo por análisis estático de los marcadores, prompt, ruteo, MIME, workflows) y `sandbox-runner-image-contract.test.js`.
- Validación local: venv de referencia + construcción real de la imagen con la suite (ver el PR). Gotcha: pip no puede mezclar `--only-binary=:all:` con sdists en un `--dry-run` multiplataforma; la resolución se hizo excluyendo las `python_sdist_ok`.

## Código del modelo en el chat corre en el sandbox aislado (added 2026-10-20)

`python_exec`, `bash_exec` y `create_document` (herramientas del chat agéntico, `agents/task-tools.js`) ejecutaban el código del modelo en el contenedor del BACKEND (`agents/code-sandbox.js`): misma red, mismo `/proc` del proceso con las claves (el `stripEnv` no es una frontera) y un Python Alpine solo con openpyxl, aunque las descripciones prometían pandas/matplotlib/python-docx/pptx.

- **`agents/isolated-code-runner.js`** (`runIsolated`): un contenedor nuevo por ejecución vía `doc-agent/sandbox.js` `createSandbox` (siempre: contenedor aparte, `--network none`, no-root, no-new-privileges, límites de CPU/memoria/pids; el driver docker suma gVisor, rootfs de solo lectura y cap-drop ALL. **Producción usa el driver remoto** — microservicio `services/sandbox` — que no suma esos tres: la verificación de publicación reporta `codeRunner {status:'ok', driver:'remote', gvisor:false}`) con el catálogo completo; escribe `main.py`/`main.js` + `.stdin` en `/workspace/tmp/run-<hex>/`, corre `timeout -k 2 <s>` dentro del contenedor (exit 124 → `timedOut`), coloca `inputs` y relee `collect`; `destroy()` siempre. Con `persistKey` = chatId monta el volumen de la conversación que ya usa el agente de documentos (cachés de fuentes/matplotlib sembradas por la imagen siguen calientes; en tmpfs se recalcularían en cada contenedor) y borra el directorio del run al terminar. Semáforo FIFO (`SIRAGPT_CODE_SANDBOX_MAX_CONCURRENT`, 4). Sandbox caído → `unavailable` + mensaje honesto, **nunca** cae al host.
- **Modo** `SIRAGPT_CODE_SANDBOX` (`auto` = aislado en producción, host en dev/CI; `isolated`; `host` = reversión), leído en cada llamada.
- **task-tools:** `python_exec` copia los artefactos del chat a `inputs/archivo_N.ext` y `ARTIFACT_FILES` apunta a esas copias (rutas absolutas dentro del contenedor); `create_document` fija `OUT_PATH` en `out/<nombre>` del run y relee el archivo a `tmpOut`, así validación/registro no cambian; el sondeo y la inspección SPSS (`pyreadstat`) también van al contenedor. Descripción de `python_exec` veraz por modo (en aislado lista librerías del catálogo). `verify_artifact` (script propio) sigue en el host. Error `E_SANDBOX_UNAVAILABLE`.
- Tests: `backend/tests/isolated-code-runner.test.js` (14, incluye ejecución real con el driver local) y `task-tools-isolated-exec.test.js` (10, incluye E2E real con artefactos del chat). Variables en `docs/ENV_VARIABLES.md`.

## Auto-instalación de capacidades — nivel 1: librerías Python del sandbox (added 2026-10-11)

Pedido de Luis: «que el software, si algo no puede hacer, se auto-instale cosas en sí mismo
y pueda ayudar al ser humano», empezando por la edición de documentos en Python. Auditoría
previa con 7 lectores (lo que ya se instalaba solo: el modelo GLM-OCR, skills de ClawHub,
npm en proyectos del usuario) y diseño por niveles: la decisión humana pasa de «aprobar
cada instalación» a «aprobar la lista». Solo backend; sin migraciones (el libro mayor son
filas de `AuditLog`); UI lock intacto.
- **Política** (`backend/src/services/agent-runner/sandbox-packages/policy.js`, pura): allowlist
  curada de distribuciones PyPI (datos, documentos, imágenes, texto, con dependencias
  transitivas), mapa import→distribución (`cv2`→`opencv-python-headless`, `PIL`→`pillow`,
  `sklearn`→`scikit-learn`, `fitz`→`pymupdf`…), `parseRequirement` estricto (nombre[extras]
  [==versión]; nunca URLs, rutas, `git+`, opciones ni marcadores), `resolvePolicy(env)` con
  `SIRAGPT_SANDBOX_PIP*` (on por defecto, off en `NODE_ENV=test`).
- **Instalador** (`backend/src/services/doc-agent/sandbox-pip.js`, solo builtins; copia
  byte-idéntica en `services/sandbox/lib/sandbox-pip.js` fijada por test): contenedor
  instalador desechable (misma imagen, `--network <política>`, mismos límites, `--read-only`,
  tmpfs, seccomp del sandbox, SIN volumen del workspace, sin secretos; nunca red `host`) →
  `pip install --user --only-binary=:all: -c <versiones de la imagen congeladas> --report`
  (nunca sombrea numpy/lxml/python-pptx de la imagen; si lo exigiría → `conflict`) →
  validación de CADA wheel resuelto contra `SIRA_PIP_ALLOW` en un intérprete aislado
  (`PYTHONNOUSERSITE=1 python3 -I -s`: un `.pth` del wheel no puede falsificar `SIRA_PIP_OK`;
  un paquete no aprobado rechaza el lote entero, exit 3) → `tar` por stdout → `docker exec -i
  <sandbox> tar -x` a un staging → `cp -alf` (enlaces duros; respaldo `cp -af`) al árbol final
  `/workspace/.sira-packages`. Si el extractor muere primero, se mata al productor
  (`extract_failed`, no timeout).
  Tope de bytes, timeout, abort y rollback del staging; `docker rm -f` del instalador si
  algo falla. Drivers: docker (`installPythonPackages` en `doc-agent/sandbox.js`), local
  (pip directo en `<root>/.sira-packages`), remoto (`POST /v1/sessions/:id/install` en
  `services/sandbox/server.js`, con la misma validación del lado servidor; su
  `SANDBOX_PIP_NETWORK` manda sobre el cliente). El sandbox de ejecución sigue
  `--network none`. `glob`/`grep`/`listFiles` podan `.sira-packages*` salvo que se pida.
- **Runner** (`agent-runner/tools.js`): tool `install_sandbox_package` (solo si la política
  está activa; validación → tope `maxPerTurn` → instalador → manifest
  `.sira-packages/.sira/manifest.json`; mensajes honestos por código: `not_allowed`,
  `not_found` (sin wheel), `network`, `timeout`, `too_large`, `disk`, `conflict`,
  `commit_failed`); la herramienta se ofrece solo si está en la lista de tools Y la política
  está activa (prompt, lista y ejecutor siguen la misma decisión); `execute_python` y
  `execute_bash` exportan `PYTHONUSERBASE=/workspace/.sira-packages` y `PATH`;
  `capability-recovery.js` dice «aprobada → llama a install_sandbox_package una vez y
  reintenta» o «no aprobada → reportada al administrador» (`detectMissingDependency`
  también para binarios en bash, y un traceback de `python3 x.py` en bash se lee como
  Python); un submódulo inexistente (`pptx.util2` → `missing_submodule`) o un helper de
  SiraGPT (`sira_charts` → `missing_helper`) NO es un gap ni algo que instalar; en raíces
  *namespace* (`google.protobuf` → `protobuf`) la distribución es el segundo componente;
  callbacks `capability.onGap/onInstall` (una señal por
  distribución por turno). `index.js` emite `stage` `capability_gap` /
  `capability_install` al timeline y escribe el libro mayor; `prompt.js` recibe
  `packageInstaller.enabled`; etiqueta en `trace.js`.
- **Libro mayor** (`backend/src/services/capability-ledger.js`): filas `AuditLog`
  `agent.capability_gap` / `agent.capability_install` / `agent.host_bash` (tags
  `capability`), nunca lanza, nada en test sin prisma inyectado; `GET /api/admin/capabilities`
  (eventos, `gaps` agregados por paquete para decidir qué aprobar, política viva).
- **`host_bash` gobernado** (`agents/host-bash-tool.js`): `npx` fuera; npm/pip solo con
  subcomandos de una lista EXACTA (npm acepta alias y abreviaturas: `npm exe`, `npm isntall`,
  `npm cre` → `npm_subcommand`); opciones antes del subcomando → `npm_option_first` /
  `pip_option_first`; todas las formas de `python3 … -m pip` (`-mpip`, `-u -m pip`, `-m pip3`)
  pasan por el guard de pip; `npm install…`/`pip3 install…` solo con nombres del registro
  (`packageInstallGuard`: sin URLs, git+, file:, `user/repo`, rutas, nombres-archivo
  `.tgz`/`.tar.gz`/`.whl`/`.zip`, índices, `-r/-e`, `--target`, `-g`); un `.npmrc` del
  proyecto que cambia el registro o lleva credenciales bloquea `npm install`
  (`npm_project_registry`) y `host_file` no escribe `.npmrc`/`.yarnrc*`/`pip.conf`/`pip.ini`/
  `.pypirc`; fila de auditoría por ejecución y por rechazo. `permission-manager`: las
  herramientas de adquisición (`host_bash`, `clone_project`, `install_skill`, `save_skill`,
  `install_sandbox_package`) nunca entran en «Permitir siempre en este chat» (la respuesta
  devuelve `decision: 'allow', scope: 'once'`). El libro mayor no toca la BD desde un
  proceso de test (`NODE_ENV=test` o `NODE_TEST_CONTEXT`).
- Tests: `sandbox-package-policy` (5), `sandbox-pip-installer` (11: script, args del
  contenedor, parser, tubería con tope/timeout/abort, driver local y docker end-to-end
  con `docker`/`python3` falsos de `tests/helpers/`, wheel con `.pth` hostil, restricciones
  `-c`, extractor que muere primero, drivers, remoto, paridad del espejo),
  `agent-runner-install-sandbox-package` (8), `host-bash-install-guard` (9: evasiones por
  alias/opciones/`-m pip`/archivos, `.npmrc`, `host_file`, permiso único),
  `capability-ledger` (4), `sandbox-service-install-route` (2: la ruta del microservicio en
  CI, autoridad de `SANDBOX_PIP_NETWORK`, `host` rechazada) + `services/sandbox/server.test.js`
  (fuera de CI). Envs en `docs/ENV_VARIABLES.md`.
- **Pendiente (decisión de Luis)**: red interna + devpi/verdaccio con hashes fijados
  (`SIRAGPT_SANDBOX_PIP_NETWORK` / `_INDEX_URL`); paquetes npm en el sandbox; registro de
  MCP desde el chat; puente «capability_gap → PR de Dockerfile»; desinstalación.

## Transcripción profesional y grabaciones de 5 h (added 2026-10-15)

Pedido de Jorge: «la transcripción debe ser profesional y muy avanzada… videos de 5 horas sin problema». Auditoría previa: profesional 22/100, 5 h 30/100 (`-nt` cortaba cada 30 s, idioma forzado a `es`, un tramo fallido tiraba el archivo, el turno del chat moría en un despliegue y el resultado nunca se publicaba, enlaces > 3 h rechazados, el compositor mandaba «quiero la transcripción de este video» a generar video). Sin migración de Prisma.

- **Motor** (`audio-transcriber.js`, `local-whisper-engine.js`, `xai-audio.js`): whisper.cpp sin `-nt` (tiempos reales), `-l auto` + `normalizeLanguage` + detección en el primer tramo con voz y bloqueo, `--prompt` con términos del nombre del archivo, beam por duración. Archivos largos o de duración desconocida: `prepareSegments` corta UNA vez por trabajo (FLAC 16 kHz, cortes en silencios, cola < 2 s fusionada) en `<checkpoint>/audio` con manifest reutilizable tras reinicios. Escalera por tramo: 429 espera Retry-After y reintenta el mismo proveedor (ya no activa la cuarentena de «sin saldo»); 5xx/timeouts 2 reintentos y luego solo ESE tramo baja de peldaño; nube 3 tramos en paralelo. Tramo ilegible ⇒ hueco `{start,end,reason}` con marcador en el texto; cobertura < `TRANSCRIBE_MIN_COVERAGE` (0.8) ⇒ `low_coverage` (reintentable). Resultado (contrato A): `segments` absolutos, `language`, `durationSec`, `partial`, `gaps`, `coverage`, `providers`, `engine`.
- **Cola** (`media-transcription-queue.js`): resultado parcial = `ready` + `processingError «Parcial: …»` y conserva checkpoints; «reintenta» en un parcial (`enqueuePartialRetry`, `force`) re-corre solo los huecos sin borrar el texto y lo restaura si falla (`isReprocessingPartial`). Escribe el sidecar ANTES del `ready` y el puntero en `DocumentAnalysis.metadata` (`media-transcript-store`); `extractedText` de grabaciones ≥ 2 min = párrafos `[hh:mm:ss]` sin cabecera. Cada terminal (ready/partial/failed) llama a `media-delivery.onMediaTerminal`; el barrido de 60 s también corre `sweepPendingDeliveries`. Borrar el archivo aborta el trabajo (`SIRAGPT_MEDIA_OWNERSHIP_CHECK_MS`) y borra sus checkpoints. Una línea `[media-transcription] file=… outcome=… durationSec coverage engine providers gaps` por trabajo (sin texto).
- **Formatos** (`media-transcript-format.js`, puro; `media-transcript-store.js`): cabecera en español, párrafos por pausa ≥ 1,5 s / cambio de hablante / ~75 s, limpieza de alucinaciones (Amara.org, «Gracias por ver», bucles) sin borrar repeticiones legítimas, SRT/VTT ≤ 42×2 y ≤ 7 s, Markdown para Word, `sliceResult`/`parseTimeRange` (rangos con hora, abiertos «desde el minuto 30»). Sidecar `<UPLOAD_DIR>/.transcripts/<fileId>.json.gz`, owner-scoped. `upload-static-access` bloquea TODO segmento que empiece por `.` (antes `express.static` servía `/uploads/.transcripts/…`).
- **Entregables** (`media-transcript-artifacts.js`, compartido por el turno y la entrega): TXT siempre; Word ≥ 10 min o pedido; PDF pedido; SRT/VTT para videos / ≥ 10 min / pedido; lotes = un TXT combinado; rango y reloj del clip (`timeOffsetSec`); vista previa acotada en el chat. Traducción completa («tradúcelo al inglés», `detectTranslationTarget` + `translateMediaBatch`, nunca resumen) con `buildTranslationArtifacts`.
- **Entrega durable** (`media-delivery-store.js` + `media-delivery.js` + `media-handoff.js`): el turno espera como mucho `TRANSCRIBE_CHAT_INLINE_WAIT_MS` (240 s) o menos si el ETA ya lo supera, crea un registro en `<UPLOAD_DIR>/.transcription-deliveries/` (claim con `wx`, reintentos 1/5/15/60 min, 5 intentos) y termina con `handOffMessage` (`stoppedReason media_delivery_handoff`, sin la notificación genérica «Tarea terminada»: `task-store.deferredNotification`). Al terminar, publica en el chat de origen (o uno nuevo si se borró), con archivos, análisis/traducción pedidos y notificación in-app + push; idempotente por `metadata.mediaDelivery`. Kill switch `SIRAGPT_MEDIA_DELIVERY=0`.
- **Análisis**: `analyzeMediaBatch` en paralelo acotado (`MEDIA_ANALYSIS_PARALLEL`, 3) con cortes en párrafos y citas `[hh:mm:ss]`; acta/minuta/capítulos/puntos clave/apuntes cuentan como análisis.
- **Enlaces** (`transcribe-url-tool.js`): tramos ≥ 20 min (hasta 12 h) se guardan como archivo del usuario, entran a la cola y se entregan en el chat (`deferred:true`); los cortos siguen en el turno.
- **Seguimiento**: el historial recarga transcripciones de medios anteriores (`loadHistoryMediaTranscripts`, owner-scoped); `resolveChatMediaFileIds` también encuentra grabaciones entregadas por enlace.
- **Compositor** (`lib/chat/composer-files.ts`, `composer-auto-mode.ts`, `chat-interface-enhanced.tsx`, solo lógica): `isMediaUnderstandingTurn` manda transcribir/resumir/subtítulos/rangos/«qué dijo» con audio o video a `handleAgentTask` antes de `classifyIntent`; nunca a generar video, Voz o el aviso «Solo se permiten archivos de imagen». Confirmación del navegador al salir con una subida en curso.
- **Subidas** (`chunked-upload-store.js`, `routes/files.js`, `lib/composer/resumable-upload.ts`): estado `GET /api/files/upload/chunked/:id`, complete idempotente, 507 por espacio, 3 partes en paralelo, pausa/reanudación ante cortes (~45 min), reanudación tras recargar por huella del archivo, medios ≥ 32 MB por partes; el estado de un medio nunca se da por «listo» a los 30 min. Multer: medios hasta 10 GB, documentos con su tope; GPT (conocimiento/íconos) usa `upload.documentsOnly`.
- **Revisión adversarial (29 hallazgos, todos corregidos con prueba)**:
  - **Entrega e idioma:**
    - El aviso «te aviso aquí» guarda el id en `metadata.mediaDeliveryHandoff`, y `findDeliveredMessage` solo cuenta mensajes con `metadata.source = 'media-delivery'`. Antes, el aviso se tomaba por la entrega ya hecha y la transcripción nunca llegaba.
    - Un fallo puntual de whisper.cpp solo degrada ESE tramo; el motor local solo se descarta si falta el binario o el modelo.
    - Un idioma detectado que contradice `WHISPER_LANGUAGE` necesita un segundo tramo que coincida para fijarse.
    - En tramos segmentados, el vacío de xAI cuenta como silencio, no como fallo.
  - **Traducción:**
    - Cada trozo usa el presupuesto grande del runtime (6000 tokens) y se divide si llega cortado. Antes había un tope de 1000 tokens.
    - CJK va en trozos de 4000.
    - `detectTranslationTarget` ignora negaciones y el sustantivo como tema («curso de traducción»).
  - **Traducir y transcribir a la vez:** el registro guarda `output.includeTranscript` / `output.alsoAnalysis`, así que «transcribe y tradúcelo» entrega ambos, y si la traducción falla igual se adjunta la transcripción.
  - **Enlaces:**
    - El offset de un clip va al reloj de la grabación en la cola: `recordMediaClipOffset` → `<UPLOAD_DIR>/.transcripts/<id>.clip.json`. Vista previa, huecos, seguimientos y archivos usan el mismo reloj.
    - Un stream sin duración ni fin no se toma por 12 h.
    - Una entrega fallida no deja un archivo en cola.
  - **Limpieza:**
    - `purgeMediaTranscript` borra el sidecar al eliminar el archivo y en el barrido de cuentas borradas.
    - La fila `DocumentAnalysis` de medios nace `pending`, así document-intelligence sí la indexa.
  - **Cola:**
    - `forced` se deriva de la fila, no del job.
    - El aparcado por despliegue conserva la marca de reintento.
    - La recuperación de 60 s no espera al barrido de entregas (`createRecoveryTick`), y el barrido salta las entregas en curso.
- **Pendiente (decisión de Luis)**: financiar un STT de nube de formato largo (ElevenLabs Scribe v2 —clave ya en prod— / Groq / xAI) y aprobar el envío de audio; presupuesto de CPU/RAM y egress a HuggingFace para el modelo turbo local; confirmar que el compose vivo usa `env_file`; mostrar velocidad/ETA de subida en el chip (UI lock).
- Tests (registrados): `media-transcription-partial`, `media-followup-context`, `transcribe-url-durable`, `media-delivery-store`, `media-delivery`, `media-delivery-integration`, `media-transcript-format`, `media-transcript-store`, `media-transcript-cleanup`, `media-transcript-artifacts`, `local-whisper-args`, `audio-transcriber-{language,segmentation,segment-ladder,rate-limit}`, `xai-audio-multipart`, más casos en `media-batch`, `chunked-upload-store`, `files-chunked-upload-route`, `upload-static-access`; frontend `tests/lib/composer-media-understanding.test.ts`, `chunked-upload-resumable`, `file-processing-status-media`, `chat-media-understanding-routing-source`, `draft-files`. Envs en `docs/ENV_VARIABLES.md`.

## Transcripción que nunca falla — audio, video y texto borroso (added 2026-10-16)

Pedido de Jorge: «la transcripción nunca debe fallar… cualquier tipo de audio, video o texto borroso». Encima de #1032, con spec C1–C9 y crítica previa. Reglas que la crítica dejó fijas (no deshacerlas): nada de una segunda decodificación completa de un archivo de 5 h; `MANIFEST_VERSION` y el hash del plan de cortes no cambian (campos nuevos opcionales); nunca comparar logprobs entre motores distintos; las variantes de audio realzado son hipótesis alternativas, no reemplazos; los subtítulos de plataforma solo reemplazan el ASR verificados; la salida de GLM/visión pasa por la puerta de calidad; la pista de audio se elige por disposición, idioma y título, nunca por volumen. Sin migración de Prisma; sin UI nueva.

- **Calidad por tramo** (`audio-quality.js`, puro; `audio-transcriber.js`): léxico de alucinaciones compartido con el formateador, eco del prompt, bucles (compresión > 2.4), caracteres por segundo con voz (< 2.5 sub-transcrito, > 45 sobre-generado), huecos con voz, vacío con energía. `agnosticScore` decide entre motores sin señales de confianza; la confianza (avg_logprob, token p, no_speech_prob) solo marca para revisar y desempata hipótesis del MISMO motor. Segunda opinión antes de «sin voz», escalada opt-in en tramos marcados (`TRANSCRIBE_ESCALATION_PROVIDERS`, presupuesto por trabajo). Reporte C4 `{score, level alta|media|baja, lowConfidence[], escalations, enginesUsed, notes}` en el sidecar. Silencio adaptativo al ruido de fondo solo para planes nuevos. Master FLAC mono 16 kHz para clips cortos que van a la nube (nunca se sube un contenedor de video).
- **Admisión**: carriles `short` (≤ 15 min, `TRANSCRIBE_SHORT_LANE_CONCURRENCY`) e `interactive` (`TRANSCRIBE_INTERACTIVE_LANE_CONCURRENCY`, 1) además del pool compartido; la cola nunca toma la plaza interactiva. Usan `interactive`: dictado (`routes/elevenlabs.js`), clips en línea de `transcribe_url` y su verificación de subtítulos, y `transcribe_audio` del runner (`multimodal/voice.js`). La cola tiene una segunda BullMQ `siragpt-media-transcription-short` para grabaciones estimadas ≤ 900 s.
- **Video** (`media-probe.js`, `video-onscreen-text.js`, `media-transcription-queue.js`): un `ffprobe` por archivo → `chooseAudioStream` (idioma → default → no comentario/audiodescripción/música → canales → índice). Si el audio no tiene voz o no se decodifica (`no_speech`, `no_audio_track`, `audio_decode_failed`, `truncated_container`, `drm_protected`, `unsupported_media`, `invalid_media`): subtítulos incrustados (texto, nunca PGS), luego texto en pantalla (cambio de escena + relleno por intervalo, Tesseract por cuadro, GLM local para cuadros débiles, nube opt-in), y para enlaces durables los subtítulos de la plataforma (`linkCaptionsTranscription`, reloj de la grabación → reloj del archivo). Sidecar `source: asr|subtitles|onscreen` + `subtitleOrigin: 'platform'`; la entrega y los archivos dicen de dónde salió el texto.
- **Pistas del usuario** (`media-batch.extractTranscriptionHints`, `message-attachments.forwardTranscriptionHints`): idioma y nombres (ES/EN, ignora negaciones y destinos de traducción) viajan al job y a una copia durable en `DocumentAnalysis.metadata.mediaHints`; el job usa la más nueva. `document-intelligence` conserva la metadata ajena a su análisis al re-analizar (`readForeignMetadata`).
- **Reparación desde el chat** (`agent-harness/tools/transcript-tools.js`): `transcript_lookup`, `retranscribe_range` (encola `enqueueRefine`, solo un tramo; textos por tramo conservados con `SIRAGPT_MEDIA_KEEP_REFINE_PARTS`), `rename_speaker`.
- **ZIP** (`archive-media-expander.js`): «Exportar chat» de WhatsApp → archivos hijos por audio/video/imagen con topes anti-bomba (comparte las guardas de `zip-parser`: nombres inseguros, tamaño total y razón de compresión).
- **OCR** (`ocr-input.js`, `ocr-quality.js`, `ocr-ensemble.js`, `ocr-engine.js`, `ollama-ocr.js`): normalización C8 (magic bytes, EXIF una vez, HEIC con `heif-dec`, BMP/ICO/JP2/JXL con ffmpeg, todas las páginas TIFF con `truncatedPages`, SVG, JPEG/PNG truncados), OSD, desenfoque por varianza de Laplaciano, franjas para páginas grandes. Escalera Tesseract → GLM-OCR (streaming, corta bucles, una lectura a la vez, pausa tras timeouts) → visión multi-runtime con clave. Reconciliación con diff de Myers: `[¿palabra?]` cuando los motores discrepan, `[ilegible]`; confianza calibrada alta/media/baja. PDF escaneados: la misma escalera por página débil; capa de texto puntuada. Tessdata local (`/usr/share/tessdata`, + por/fra/ita/deu).
- **Dictado**: misma escalera para todos los planes con detección de idioma; Scribe solo en planes pagos con clave (sub-presupuesto, cooldown por rechazo); gratis en el servidor salvo `SIRAGPT_DICTATION_FREE_CLOUD=1`; 408 antes de los 30 s del cliente; nunca texto de «éxito» falso ni la transcripción en logs.
- **Imagen Docker**: `libheif-tools`, tesseract por/fra/ita/deu, modelo Silero VAD con sha256 fijo (`--vad` solo si whisper.cpp ≥ 1.7.6 lo lista; la imagen fija 1.7.5). `GET /api/admin/transcription-capabilities` (superadmin) + una línea al arrancar.
- **Segunda revisión adversarial (21 hallazgos + seguimiento, dos rondas de arreglo con verificación)**:
  - **Corregir un tramo** (`audio-transcriber.js` + `media-transcription-queue.js`): con ventana, una pieza fuera de ella sin parte reutilizable se salta (`refineSkipped`; nunca hueco ni cobertura); el motor devuelve `refineSpans` (piezas re-leídas, reloj del archivo) y `spliceRefinedRange` corta donde ningún segmento de ambas transcripciones cruza (comparación en la rejilla de ms del sidecar). Una transcripción no cortable por tiempo se refina entera (`refineSkipUnusable: isSpliceable(previous)`). Un tramo sin voz o perdido falla (`no_speech` / `refine_incomplete`) sin tocar fila, sidecar ni checkpoint: el refine escribe en `createStagedCheckpoint` y solo confirma las partes tras guardar el sidecar. Nunca corre los respaldos de subtítulos/texto en pantalla. El idioma de un refine queda en su job (nunca `mediaHints.language`), salvo que la ventana cubra toda la grabación.
  - **Silencio**: `reviewPiece` no adopta texto sobre una primera lectura vacía medida en silencio si dos alternativas no coinciden.
  - **Pistas** (`media-batch.js`): el idioma se toma solo de la palabra completa (`SOURCE_LANGUAGE_WORDS`: «Alemania» no es alemán); «fue/fueron» y «was/were/are» solo tras el propio audio; «speak» exige una palabra previa que no sea imperativo; en el chat sin grabación nombrada, solo frases sin sujeto o con sujeto de grabación; el marco «en el audio, …» solo cruza una coma; el sujeto «la transcripción…» nunca da el idioma.
  - **Minuto + transcripción** (`agent-task-runner.js`, `media-delivery.js`): la ventana de una pregunta por un momento va en `output.analysisRange` (solo análisis); `delivery.range` es solo el rango que pidió el usuario; la traducción usa ese rango o toda la grabación (`translatesTheMoment` corta en `¿`, `¡` y una nueva orden tras coma).
  - **Dictado**: el orden `local`/`voicestudio` se respeta en clips cortos; Sira Voz con sub-presupuesto (60 % del tope); con `SIRAGPT_DICTATION_PROVIDERS` los planes gratis no heredan la escalada.
  - **OCR**: `_cloudVisionCandidates` filtra (sin clave, Anthropic, clave rechazada/sin saldo, `exclude`) ANTES del tope y conserva OpenAI; GLM deja tiempo a la nube; `visionLadder.attempted` solo con una petición real; páginas no leídas por presupuesto → «sin OCR». `ocr-input`: dimensiones (`ffprobe`/`ispe`) y `-max_pixels` antes de decodificar. PDF: medición de capa acotada y asíncrona; mail-merge conserva su capa (`isStampOnlyText` por página para los ítems, por ocurrencia para el sello); un OCR parcial conserva la capa de las páginas que no leyó; capas de solo glifos no se pegan.
  - **ZIP**: miembros en `<userDir>/.parts` hasta tener fila; `startArchiveExpansionResume` (`SIRAGPT_ARCHIVE_MEDIA_RESUME`) retoma expansiones cortadas. `document-intelligence` nunca arrastra `llmSummary` al re-analizar.
- **Límites conocidos**: PGS no se lee; el mixed-PDF no es durable; no se fusiona la línea de tiempo del chat de WhatsApp; umbrales de calidad sin calibrar con datos reales; VAD espera el salto de whisper.cpp; una frase con la grabación en otra oración («el audio nuevo. Mi profesor habla en inglés») aún fija el idioma en el turno de medios (camino liberal); en un video multipista, un refine con idioma puede elegir otra pista (fijarla cambiaría el hash del plan).
- **Pendiente (decisión de Luis)**: rungs pagados (`TRANSCRIBE_ESCALATION_PROVIDERS=elevenlabs`, `OCR_ENSEMBLE_VERIFY_GLM`, `SIRAGPT_OCR_PDF_VISION_CLOUD`, `SIRAGPT_VIDEO_OCR_CLOUD`, `SIRAGPT_DICTATION_FREE_CLOUD`), confirmar saldo de Gemini/xAI, salto de whisper.cpp + modelo turbo/GPU, presupuesto de minutos de nube por usuario, timeout/reintentos del dictado en `lib/api.ts` (UI lock).
- Tests (registrados): `archive-media-expander`, `audio-quality`, `audio-transcriber-{admission-lanes,intake,quality-loop}`, `elevenlabs-dictation`, `media-delivery-quality`, `media-probe`, `media-queue-lanes`, `media-video-fallback`, `ocr-engine-input`, `ocr-input`, `ocr-ladder`, `ocr-quality`, `ocr-scanned-pdf`, `transcribe-url-captions`, `transcript-tools`, `transcription-capabilities`, `transcription-hints`, `video-onscreen-text`; frontend `tests/chat-voice-studio-source.test.ts` (contrato nuevo del dictado). Envs en `docs/ENV_VARIABLES.md`.

## Editor de imágenes que no pierde el hilo (added 2026-12-19)

Reporte de Luis: «quiero que sea rectángulo par aportada de Facebook» tras una imagen creó un anuncio de autos ajeno y, al responder o usar el visor, devolvió dos veces el mismo cuadrado.
- **Continuación o imagen nueva** (`backend/src/services/media/image-turn-intent.js`, puro): `continuesRecentImage` invierte el criterio del compositor de Imágenes (`resolveImageOperation({ imageComposer: true })`): con una imagen en el chat, el mensaje la EDITA salvo que describa otra («crea un logo de una cafetería», «un gato astronauta»). Los demás llamadores conservan el criterio anterior.
- **Formato pedido**: ver «Imágenes en todos los formatos». El formato dicho gana al del origen por las tres vías (compositor, responder, visor) y en `edit_image`; `adaptationPrompt` pide recomponer el MISMO diseño con todos sus textos.
- **Quitar fondo** (`image-background-key.js`): si la API rechaza `background: transparent` (400), el MISMO modelo pinta un fondo plano y el color se vuelve alfa aquí. Un resultado opaco nunca se entrega.
- **Visor**: Tamaño con formato predefinido completa la imagen con IA (`reframe`); con píxeles exactos sigue local. «Portada de Facebook» en un clic. Anotar con texto edita lo marcado; sin texto guarda los trazos. Comentar → «Aplicar comentarios». El lightbox plano sigue (decisión del 2026-09-30) y suma «Editar».
- **Chat sin herramienta** (`lib/chat/image-followup.ts`): un pedido claro de edición justo después de una respuesta con imagen va a esa imagen; lo demás sigue en el chat.
- Tests: `backend/tests/image-turn-intent.test.js`, `image-generation-workflow.test.js` (la frase literal por las tres vías), `tests/lib/image-followup.test.ts`, `tests/components/image-{viewer,workspace}.test.tsx`.

### Una edición del visor se ve en el chat al instante (added 2026-12-24)
Reporte de Luis: envió «las zapatillas de color morado» desde el visor y nada mostró su pedido ni la imagen en camino.
- El visor no genera: `ImageWorkspace` entrega un `PictureEdit` a `onDraw`, y el chat (`drawEdit`) cierra el visor y
  muestra al instante el pedido y la tarjeta «Editando» sobre la imagen de origen, con Detener y reintento. Solo
  comentar, anotar sin texto y cambiar píxeles exactos se guardan dentro del visor.
- `words` es lo que la persona pidió («Quita el fondo», «Aplica mi comentario: «…».»); el prompt lleva además la zona
  marcada. Viaja como `userText`, y es lo que queda guardado en el chat.
- Desde la Biblioteca se abre el chat de la imagen y la edición empieza cuando ya se ven sus mensajes
  (`lib/chat/pending-picture-edit.ts`); antes quedaría en medio de la conversación.
- Test de navegador en el gate, con todas las herramientas: `e2e/chat-picture-editor.spec.ts`.

## Imágenes solo por texto (added 2026-12-24)

Pedido de Luis tras «de la imagen qie te di cual es la respuesta correcta?» y «crea un excelente que pueda medir mis
ingresos y gatos», que crearon una imagen: sin selector de herramienta de imagen, todo por texto.
- **Quién decide**: `media/media-request.js` (pura; el navegador importa el mismo archivo) resuelve lo obvio y
  `pictureDoubt` dice cuándo hay duda. En la duda se pregunta al modelo que el usuario eligió, con una palabra
  (`media/picture-judge.js` + `ai/short-answer.js`: un intento, sin razonar, 6 s): `draw | edit | both | about | words`.
  Sin respuesta decide la regla, y un modelo que falló o tardó descansa 10 min. Un «no» nunca dibuja: dibujar cuesta.
- **Navegador**: `handleSend` lee el turno con `lib/chat/picture-intent.ts` (`POST /api/ai/intent/picture`; Detener ya
  funciona y se ve la señal de pensar). `draw`/`edit` → `/api/ai/generate-image`; `about`/`both`/`words` → `/generate`
  con `pictureIntent`. `Regenerar` y un mensaje en cola de un chat cerrado (`pictureIntent: 'ask'`) los pregunta el
  servidor. Solo dibuja lo que se leyó ahí, como una tarea del chat (ver «Las imágenes, también en la nube»). Un mensaje
  que no llegó a salir vuelve al compositor. Una respuesta a una imagen en cola recuerda a cuál y espera a que se abra
  su chat.
- **La imagen de la que se habla** (`media/chat-pictures.js`): la respondida, la adjunta o la última de los 6 mensajes
  anteriores, enviada o dibujada (también dentro de una respuesta: `artifact:<id>`), solo del dueño del chat. Viaja con
  el mensaje para que el modelo la vea y nunca se guarda como adjunto de la pregunta; a un modelo que no ve imágenes se
  la lee otro. «¿El muro de la foto cumple este contrato?» lleva la foto y el documento.
- **¿Cambia la foto o el Word?** (`lib/document-sandbox-routing.ts`): con una foto adjunta o más nueva que el documento
  del chat, el cambio va a la foto, salvo que el mensaje nombre el documento («el título del word», «el párrafo 3») o
  la ponga dentro («pon mi logo en el encabezado»).
- **Palabras de programación junto a una imagen** («agrega la web abajo», «cambia el nombre de la app»): si el chat no
  tiene proyecto, las lee el modelo elegido (`codeWordsMeanPicture`) y el servidor no las rechaza
  (`chat-coding-workspace.isAboutPicture`). Con proyecto, repositorio o código pegado siguen en programación.
- **En el chat**: «crea un cuento y dibújalo» lo hace la herramienta de imagen del bucle (`agents/image-directive.js`),
  una vez por turno y solo con plan de pago. Dibuja una NUEVA salvo que el mensaje parta de la que hay a la vista
  (`startsFromPicture`). Si no sale, el texto se entrega con el motivo en palabras (`pictureFailure`; el error del
  proveedor queda en el log). Un gráfico hecho con código se puede preguntar, no editar con la IA.
- **Todas las formas de pedir** (2026-12-26): el juez dice además `join`, `again` y `move`, y cuáles («EDIT ALL», «JOIN 2 1»).
  `media/picture-which.js` (pura, la usa también el navegador) lo lee de las palabras cuando ningún modelo respondió.
  - **Series**: «los 12 signos del zodiaco» son doce imágenes con su nombre (`media/picture-set.js`, 20 por mensaje, 4 a la
    vez). La tarjeta las muestra según salen (`state.pictures` de la tarea) y «Detener» conserva las listas. «todas en
    blanco y negro» cambia cada una (`eachFileIds`).
  - **Juntar y partir** (`media/picture-sheet.js`): lado a lado, collage, antes y después y PDF se componen aquí, sin
    modelo ni costo; también cortar una imagen en partes. Se hacen aunque no haya un modelo de imagen activo o solo haya
    uno que crea: `whyNotPaint` (`routes/ai.js`) se dice únicamente cuando hay que pintar.
  - **Volver a una anterior** (`operation: 'again'`): se muestra tal cual, sin dibujar ni cobrar.
  - **«anímala»**: un video desde esa imagen, con su forma, y su tarjeta en el chat desde el envío. Si no puede empezar,
    el mensaje y su foto vuelven al compositor. La herramienta de video queda como estaba: lo que se pide después se lee
    otra vez. «Detener» antes de que el servidor responda no corta la petición: espera su respuesta aparte y cancela allí
    el video que empezó (`addVideoMessage`, `onSent`).
  - **GIF** (`media/gif-request.js` pura, `media/video-gif.js`): «conviértela en gif» termina como un GIF animado de verdad, una
    imagen más del chat; si no se puede hacer, queda el video pagado. «pásalo a gif» tras un video sale de ese mismo, sin
    render ni costo. Hasta 15 s y 480 px por lado. «haz un gif de los primeros 3 segundos» con un
    video adjunto sale del archivo de la persona (`gifOfFile`, sin modelo ni costo), y «mejor del 5 al 8» es otra parte del
    mismo (`ownVideo`). «crea un gif de un perro corriendo», desde cero, es un video que termina
    en GIF (`media-request.videoRequest`, también en la herramienta `generate_video`). «haz un gif con estas fotos» las pone
    una tras otra, gratis (`picture-sheet.slideShow`): `picture-which.oneByOne` gana aunque el modelo diga MOVE.
- **Con Video, Música o Voz encendidos deciden las palabras** (`picture-intent.readToolTurn`, `judgePicture({ tool })`): cada
  uno se paga, y «gracias» o «¿qué raza es?» tras un video pedían otro. Lo que es claro no se pregunta («crea un video…»,
  una foto adjunta; «gracias», «crea un Word…» se responden); lo dudoso («más lento», «hazme un chiste») lo lee el modelo
  elegido. Con Voz encendida a mano, el texto escrito es lo que se lee. La conversación conserva SU modelo mientras el modo
  está encendido (`catalogType` en `chat-context-integrated`): el video tiene el suyo. Adjuntar un documento apaga Video.
- **Cualquier tipo de foto** (`media/picture-for-model.js`): los modelos leen PNG, JPEG y WebP. Un GIF, AVIF, HEIC, BMP,
  TIFF o SVG les llega como copia en uno de ellos (una animación, como su primer cuadro), tanto para mirarla
  (`ai-service.prepareImageForVision`) como para editarla o usarla de referencia (`image-source.js`).
- **Modelo de imagen**: nadie lo elige. `active-image-model.js` toma el primero activo en Admin → Modelos que esté
  conectado, con saldo y, para editar, que sepa editar; sin saldo, sin saldo para una imagen o retirado por su
  proveedor, sigue el siguiente. Un modelo nombrado no cambia, y una negativa por contenido no pasa a otro.
  Sin ninguno: 503 `image_model_unavailable`. Plan gratuito: 402 `UPGRADE_REQUIRED` → `/planes`.
- **Palabras mal escritas** (`services/meant-words.js`): «crea un excelente que mida mis gastos» es un Excel; una
  palabra bien usada no se toca. La cantidad («3 logos») se lee en un solo sitio (`pictureCount`).
- **Matrices con fracciones** (`lib/markdown/roomy-matrices.ts`): KaTeX no deja espacio entre filas; esas matrices
  usan filas más altas, y más aún con `\dfrac`.
- Tests: `backend/tests/{media-request,picture-judge,picture-which,picture-set,picture-sheet,short-answer,chat-pictures,
  chat-picture-tools,active-image-model,chat-earlier-picture-http,chat-picture-in-answer-http,react-agent-turn-pictures,meant-words}.test.js`, casos en
  `image-generation-workflow` e `image-chat-routing`, `tests/lib/{picture-intent,image-followup}.test.ts`,
  `tests/{direct-image-and-clarify,document-sandbox-client}.test.ts`.

## Un video sigue en la nube (added 2026-12-24)

Pedido de Luis: «absolutamente todas las tareas se deben trabajar en la nube». Un video se creaba y se cobraba, pero su
chat solo se enteraba si alguien tenía la página abierta; un reinicio (cada publicación) lo perdía y la página lo
cancelaba a los 8 minutos.
- **`backend/src/services/media/video-operations.js`**: los videos que el servidor está haciendo y su línea en el chat.
  `saveVideoLine` la pone al día (el pedido del proveedor mientras se hace, y cómo terminó) y puede llamarla cualquiera:
  no hace nada si la línea aún no existe, ya dice lo mismo o ya terminó. El primer final es el que queda. Ningún texto
  final es más corto que «Creando video: «…»»: la página conserva su copia de un chat si tiene más texto que la del
  servidor.
- **`routes/video.js`**: `endVideo` es el único que termina un video (listo, fallido, detenido) y lo escribe en el chat,
  haya o no una página abierta. Tras un reinicio, `findOperation` lo recupera de su línea: si el archivo está, lo muestra;
  si el proveedor lo tiene, `resumeVideo` sigue el MISMO pedido, sin pagar otro; si no, lo dice. Un video largo (varias
  escenas) no se retoma. «Detener» pide también al proveedor que lo descarte. Un chat copiado muestra el video del
  original cuando está listo; nunca lo sigue ni lo detiene.
- `routes/ai.js` `/video-status` y `/video-cancel` solo preguntan al servicio de video (`?chatId=` para encontrarlo tras un
  reinicio).
- **Página** (`lib/chat/running-videos.ts`, `pollVideoStatus`): al volver a un chat se sigue su video; un corte de red o una
  espera larga nunca lo marcan como fallido; el final no saca a la persona de otro chat, y «Detener» sigue disponible.
- Tests: `backend/tests/video-ends-in-chat.test.js`, `tests/lib/chat-video-cloud.test.tsx`.

## Mensajes normales después de un archivo (added 2026-12-24)

Tras generar un archivo, o con un documento adjunto, 78 de 79 mensajes normales («hazme un chiste», «crea una
contraseña segura», «qué cambió en la ley») los tomaba el agente de documentos. `agent-runner/file-work.js` lee la
primera orden del mensaje:
- Un cambio («corrige», «agrega», «quita») trabaja sobre el archivo; con un archivo solo generado antes, no si habla
  de una cuenta, una reunión o la memoria.
- Algo nuevo es para el archivo solo si es parte de él, otro igual o va dentro. Un resumen, preguntas o ideas se
  responden en el chat aunque salgan del documento. Un verbo contado («qué cambió», «quién crea») no es una orden.
- Tests: `backend/tests/agent-runner-file-work.test.js`.

### Un pedido sobre una imagen se cumple entero (added 2026-12-24)

Captura de Luis: «quiero que estas zapatillas estén en 3d» devolvió casi la misma foto. El modelo de imagen recibía esas
palabras solas.
- **Quién redacta el cambio** (`media/picture-instruction.js`): el modelo del chat mira la imagen, el pedido, la zona
  marcada, el formato nuevo y los pedidos anteriores, y escribe qué se tiene que ver. Una petición al modelo elegido (15 s,
  sin razonar); si solo lee texto, mira otro que vea (`pictureReader` en `routes/ai.js`). El navegador manda ese modelo en
  `chatProvider`/`chatModel`; el que dibuja sigue sin elegirse. Las palabras de la persona van siempre al final.
- **Comprobación**: ese modelo compara el original con el resultado, también en una zona marcada, y lo que no quedó como se pidió
  se corrige (ver «Cada imagen se revisa y se corrige antes de entregarla»). No se miran un cambio de formato solo ni «quita el
  fondo».
- **Sin respuesta** deciden las reglas: `wholeLook` (`agents/image-directive.js`) describe un estilo pedido para toda la
  imagen (3D, anime, acuarela, realista…), nunca una parte, lo que la imagen ya es ni lo que no se quiere.
- **Formato y algo más** («hazla vertical y en 3d»): solo el formato solo (`detectFrameOnly`) protege cada píxel; con otro
  cambio se dibuja de nuevo en el lienzo pedido. «Quita el fondo y ponlas en una playa» es otro fondo, no uno
  transparente (`media/image-cutout.js`).
- Tests: `backend/tests/picture-instruction.test.js`, casos en `image-generation-workflow`, `image-reframe`,
  `image-cutout`, `image-directive`.

### Imágenes en todos los formatos y con dirección de arte (added 2026-12-25)

Luis: «le pedí en miniatura y no me dio, debería darme en todos los formatos que le pido» (llegó un cuadrado) y «que con
las instrucciones nada más podamos generar imágenes muy buenas».
- **Un lector para todos** (`media/picture-format.js`, puro; el navegador importa el mismo archivo): redes, papel con sus
  píxeles a 300 ppp, medidas (px y cm), proporciones, «vertical», «en 4K», varios a la vez («historia, post y portada de
  Facebook», «todos los formatos») y tipos de archivo. Un formato es `{ name, width, height, exact, dpi?, note?,
  redesign? }`; `note` dice al modelo lo propio del lugar (la hora de YouTube tapa la esquina). «Ponle un banner atrás»
  o «una chica con un afiche» son la escena, no el formato. Para un lugar nuevo, se añade una fila ahí y nada más.
- **Lo que se entrega** (`media/picture-file.js`): los píxeles exactos del formato, con nombre propio, y además PDF, TIFF,
  ICO o SVG cuando se piden. El SVG se traza de verdad (`@neplex/vectorizer`, MIT); `fileNote` pide un diseño de colores
  planos. AI, EPS y PSD no se hacen aquí: va el que abren esos programas y el pie de la imagen lo dice.
- **Cada proveedor recibe su forma más cercana** (`image-engine.js` `paintedShape`); si no puede pintar esa proporción,
  `keepInside` le dice qué franja se entrega. Lo que sobra se recorta, nunca se aplasta.
- **La ruta trabaja por lienzos** (`canvases` en `/generate-image`): uno por formato. De una imagen, cada formato sale de
  ella; de cero, el primero es el diseño y los demás se hacen desde él. El mismo dibujo en otro archivo o tamaño
  (`onlyConverts`) se hace aquí, sin modelo ni cobro.
- **Dirección de arte** (`media/picture-prompt.js`): el modelo que eligió la persona escribe el encargo como lo haría un
  estudio (tema, luz, cámara, materiales, textos), con la conversación y el documento de los que habla. Varias imágenes son
  varias ideas. Si nadie dijo el formato, lo elige él (`CANVAS w:h`). Antes de entregar mira el resultado (`lookAtPicture`)
  y dibuja otra vez lo que salió mal, si queda tiempo. Sin respuesta, lo redactan las reglas de siempre.
- **En el chat**: la tarjeta de carga ya tiene la forma y el nombre de cada formato, y la imagen ocupa ese mismo lugar.
- Tests: `backend/tests/{picture-format,picture-file,picture-prompt,image-engine-shapes}.test.js`, casos en
  `image-generation-workflow` y `visual-media-tools`, `tests/lib/cloud-picture.test.ts`.

### El chat recuerda las imágenes de la persona (added 2026-12-25)

Luis: «sería como skill de imágenes o memoria, algo así». Funciona solo, sin botón ni ajuste nuevo: «ponle mi logo a la
foto que te mandé ayer», «muéstrame las zapatillas que hicimos», «¿qué decía la pizarra del lunes?», «crea una
presentación con mi logo».
- **Leer** (`media/picture-recall.js`, puro; el navegador importa el mismo archivo): qué imágenes de antes nombra un
  mensaje, hasta tres, y para qué es cada una: la que cambia, una parte (`part`) o el estilo (`look`). `show` es solo
  volver a verlas; «busca la foto que te mandé y ponle un marco» es un cambio (`more`). «dame el afiche» puede ser uno por
  hacer (`known: false`): lo decide el modelo elegido, que lee la conversación, y nunca sale uno de otro chat.
- **Encontrar** (`media/picture-memory.js`): no se guarda nada aparte. Lo que se dijo donde se mandó o se dibujó, y las
  fechas, dan hasta 10 candidatas; un modelo que ve dice cuál es. Sin él solo vale una coincidencia clara. Con la memoria
  apagada en Ajustes busca solo en el chat abierto. Los días son los del reloj de la persona (`timeZone`).
- **Usar**: en la respuesta (`picturesForAnswer`: evento SSE `answer_pictures`, y se guardan con ella), en la imagen
  (`placeInPicture`, en `/generate-image`) y en el documento (`picturesForDocument`, en `/api/doc/generate` y en las
  tareas). Un logo es material: la imagen se pinta a partir de él, nunca de una descripción. Si falta algo imprescindible
  se pide adjuntarlo en vez de inventarlo.
- La imagen propia de otro chat se puede seguir cambiando en este (`anyChat` en `image-source.js`): el dueño siempre se
  comprueba.
- Tests: `backend/tests/{picture-recall,picture-memory,picture-memory-http}.test.js`, casos en `image-generation-workflow`,
  `media-request`, `picture-judge` y `document-chat-http`, y `e2e/chat-picture-editor.spec.ts`.

### Lo siguiente que se va a pedir, y la imagen en el teléfono (added 2026-12-26)

Luis: «debemos predecir todo lo que el usuario le pedirá» y, con el menú abierto en su iPhone, «se sobrepone en la imagen».
- **Siguientes pedidos** (`media/picture-review.js`): quien mira la imagen antes de entregarla dice, en la misma respuesta,
  si está bien y los tres pedidos que vendrán («Quita el texto», «Hazla para estado de WhatsApp»). Sin nadie que la mire,
  los habituales de su tipo (`usuallyNext`). Van en `files[0].next` y salen bajo la última imagen; un toque los envía como
  un cambio de esa imagen, por el mismo camino que el visor (`drawEdit`), sin tocar lo que se está escribiendo. Los de una
  serie («Júntalas en una sola imagen», `usuallyNextOfSeveral`) van a todas.
- **Teléfono**: la imagen creada llega a 440 px de alto y las de un conjunto van de dos en dos (`imageFrame`). Nada la tapa
  salvo su flecha: «Descargar» está en la fila de acciones, donde una respuesta que es solo imagen no ofrece copiar, leer
  ni crear documento.
- Tests: `backend/tests/picture-review.test.js`, `tests/components/{picture-answer-actions,image-generation-effect}.test.tsx`,
  casos en `image-generation-workflow` y `e2e/chat-picture-editor.spec.ts`.

### Acabado del chat: menú de la imagen, tablas, título y apertura (added 2026-12-25)

Capturas de Luis en su iPhone: el menú de la imagen salía cortado y transparente, y el chat seguía llamándose «Hola».
- **Menú de la imagen** (`components/chat/image-action-menu.tsx`): ventana en computadora y hoja inferior en el teléfono,
  siempre opaca y dentro de la pantalla. La tarjeta de carga es una figura con pie, sin franjas.
- **Opacidades** (`tailwind.config.js`): existe cada paso de 0 a 100. Antes `bg-white/72` y otras 111 clases no pintaban
  nada; de ahí salían los menús transparentes.
- **Tablas** (`AnswerTable` en `message-component.tsx`): hasta tres columnas caben en el teléfono; con más, se desliza y
  lo dice.
- **Título** (`backend/src/services/chat-title.js`, que también usa el navegador): un chat que empezó con un saludo toma
  el nombre del primer pedido (`chatTitleAfter`, `titleFromFirstRequest`).
- **Abrir un chat**: queda al final aunque sus imágenes carguen después, y un enlace `&message=` abre en ese mensaje.
  Enfocar o agrandar el cuadro no mueve a quien lee más arriba.
- Un documento (`type: 'document'`) nunca se trata como imagen. El nombre del modelo se escribe igual en la respuesta y
  en el selector («GPT 6 Luna»).

## Corrector de escritura en el cuadro de mensaje (added 2026-12-25)

Pedido de Luis («corrector de escritura también automático», tras escribir «peor agrégale una Pepsi parada»): corrige la
palabra recién terminada, como el teclado de un teléfono, en español e inglés y sin salir del navegador.
- **Motor** (`lib/writing/correct.ts`, puro, ~0,2 ms por palabra): erratas de teclado, letras que suenan igual, acentos,
  palabras pegadas y las que se confunden según lo que las rodea (pero/peor, esta/está, hecho/echo, your/you're). Cambia
  solo lo que está claro. No toca nombres, enlaces, archivos, código, comillas, texto pegado, otro idioma, el voseo ni las
  palabras que ya usa la conversación. Las reglas de cada confusión están en `misplaced`; los errores de siempre, en
  `common-mistakes.ts`.
- **En el cuadro** (`lib/writing/live-corrector.ts`): corrige al terminar la palabra, y la última al enviar. Lo dice en la
  línea de abajo («Corregí «cuabdo» → «cuando» · Deshacer»). Deshacer, Retroceso justo después o Ctrl+Z devuelven lo
  escrito, y esa palabra no se vuelve a corregir. Se apaga en Ajustes → General → «Corrector automático» (`autocorrect`).
- **Diccionario** (`lib/writing/lexicon.bin`, 0,9 MB): se baja al tocar el cuadro, no con la página, y se carga por
  partes para no frenar la escritura. Lo construye `scripts/writing/build-lexicon.mjs` con frases CC0 de Common Voice,
  formas verbales y listas propias (`vocabulary.*.txt`, `accented-e.es.txt`: esas frases no traen ninguna «é»). Una
  palabra que falte se añade a esas listas y se vuelve a construir.
- **Medir** antes de cambiar umbrales: `node scripts/writing/measure.mjs <common-voice>/server/data` usa frases que el
  motor no leyó. Hoy: un cambio indebido cada 200 a 4.000 palabras limpias (casi todos corrigen errores del propio
  texto), 80 a 88 % de las erratas corregidas y 94 a 98 % de precisión.
- Tests: `tests/lib/writing-corrector.test.ts` (115 frases reales) y `e2e/chat-writing-corrector.spec.ts`.

## Escribir sin demora en un chat largo (added 2026-12-24)

Cada tecla volvía a calcular el estilo de toda la conversación: 9,3 s en el motor de Safari y 0,7 s en Chrome lento con
159 fórmulas; ahora 29 y 94 ms. Las causas, para no repetirlas al tocar `/agentes`:
- `body:has(…)` o `:has()` en un contenedor de la conversación: la barra lateral lleva sus propias clases.
- `:not(:where(.not-prose *))` busca hacia arriba desde cada elemento de una respuesta. La app no usa `not-prose`;
  `tailwind.config.js` genera la tipografía sin esa búsqueda.
- Una variable heredada que cambia al escribir. `--chat-composer-height` se escribe en su único lector y se declara con
  `@property … inherits: false`.
- Volver a renderizar el área de mensajes: Radix reescribe su `<style>` y eso recalcula la página. `ChatTranscript` y
  `ScrollArea` reciben props estables, y un menú cerrado no fija estado en cada tecla.
- Tests: `tests/composer-typing-restyle-source.test.ts`, `tests/components/{scroll-area-stable-viewport,
  syncfusion-banner-remover}.test.tsx`.

## Documentos con GPT 6 Luna y portada en un Word (added 2026-12-23)

Capturas de Luis: con GPT 6 Luna y un Word adjunto, «dame un resumen…» daba «El modelo elegido no pudo
responder…» y «agrega la portada en este docuemto word porfavor», «No pude completar la edición del
documento con el modelo seleccionado…».
- **Herramientas con GPT-6**: OpenAI las acepta en Chat Completions solo con `reasoning_effort: 'none'`
  (`ai/openai-sampling-params.js`, que también pasa `max_tokens` a `max_completion_tokens`); el fallo nombra
  el modelo (`namePinnedModel`, `resolvePickedModelLabel`), el guard de cierre pide leer el adjunto una vez y
  respeta la respuesta solo si el prompt trae TODOS los adjuntos enteros (`onCoverage`) o si ya leyó uno.
- **Documento nuevo o cambio** (`agent-runner/create-intent.js`): «crear una ppt…» en infinitivo o a secas
  llega al creador. No son creaciones «hacer la ppt con fondo azul», «dame ideas para…», un programa que lee
  un Excel ni «la ppt no abre». El formato es el del documento que se pide hacer (`requestedCreateFormat`):
  «crea una carta de presentación en word» entrega el Word.
- **Portada** (`docx-engine/cover-request.js` `coverAddRequest`, `cover-add.js`): «agrega / ponle / hazle /
  crea una portada…» (también con erratas; la misma regla en el navegador, `lib/document-sandbox-routing.ts`,
  solo con un Word). El modelo elegido solo dice los DATOS (`set_cover`), y cada uno debe constar
  en el documento o en el mensaje: lo inventado se descarta, las etiquetas del propio archivo («Tesista: …»)
  completan y mandan sobre un nombre de la bibliografía, y lo que falta queda entre corchetes y en el resumen.
  Aquí se compone (fuente del documento, sección propia, sin encabezados, página 0) y se prueba en la copia
  reabierta: cada byte posterior es el original, una página más y las demás iguales. Si ya hay portada no se
  duplica: «reemplaza la portada» la rehace. «… y corrige la ortografía» sigue en el editor sobre la copia con
  portada; si esa parte falla se entrega la portada y se dice. Otras formas de pedirla: herramienta `insert_cover`.
  Un autor citado no pasa por autor del documento, un informe de empresa no recibe campos de tesis y los
  números de página siguen iguales. Con dos Word adjuntos se dice en cuál se puso.
- **Modelos sin herramientas nativas** (`document-editor/prompted-tool-client.js`): el editor de Word cierra
  con `finish` y nunca se le ofrece `finalize`; cambios y cierre en un mismo mensaje ya no pierden los cambios;
  JSON con saltos de línea o coma final se lee, y un bloque ilegible se pide otra vez. Un cambio que no se
  aplicó devuelve el cierre una vez en lugar de anunciarse como hecho.
- **Motor de Word** (`docx-engine/agent.js`): lo que el modelo pregunta o explica llega al usuario
  (`explainsItself`; un «listo» sin cambios, no); el número de páginas puede variar si lo explica el texto
  añadido o quitado (`pagesFollowText`) o una letra más grande, nunca hojas vacías; borrar un párrafo, una
  fila o una tabla que el usuario pidió quitar se entrega; un documento largo se revisa por las zonas que
  cambiaron (`intent-review.changedRegions`, con su capítulo y su tabla) en vez de rechazarse por tamaño.
- Tests: `backend/tests/{agent-task-gpt6-tools,docx-engine-cover-add,docx-engine-cover-review,docx-engine-text-tools-review,docx-engine-chat-models}.test.js`,
  casos en `openai-sampling-params`, `agent-runner-create-routing`, `agent-runner-office-delivery` y
  `tests/document-sandbox-client.test.ts`.

## Ningún código ajeno corre en el servidor (added 2026-12-24)

El contenedor de la API guarda las claves de los proveedores, la base de datos y los archivos de todos. El código que
escribe una persona o un modelo corre en el sandbox aislado o no corre:
- `agents/code-sandbox.js` `run()` es la única puerta (gráficas, cálculos, tests, agentes de código): en producción va a
  `runIsolated`; el runner del host queda para desarrollo. Mismo interruptor de siempre (`SIRAGPT_CODE_SANDBOX`). No
  lanzar `python`/`node`/`bash` con código ajeno por otra vía.
- `host_bash`, `host_file`, `clone_project`, `list_dir`, `glob_files` y `code_grep` no se ofrecen en producción a nadie
  (chat, subagentes, tareas programadas): `chat-tool-policy.offeredTools`. Un repositorio se trabaja con `project_*`.
- La compilación de un proyecto (`hosting/build.service.js`), el shell de `sira-code` y el backend `local` del router de
  sandbox responden con un error claro en producción. `/api/compute`, que nadie usaba, se retiró.
- **Gráficas con Python** (`viz-generator.js`): la figura se lee del archivo que guardó el script. Si falla, el mismo
  modelo lo corrige una vez con el error; si vuelve a fallar, el turno lo dice (`E_RENDER`), nunca una tarjeta vacía.
- Tests: `backend/tests/{server-runs-no-foreign-code,viz-figure}.test.js`.

## Modelos de texto que su proveedor retira (added 2026-12-26)

OpenAI apaga GPT-4o, GPT-4o mini y GPT-4.1 el 14 de enero de 2027; Google apagó Gemini 2.5 el 1 de diciembre. Unos cien
archivos y el `.env` los nombran para trabajos propios de SiraGPT: leer qué pide un mensaje, un título, una memoria.
- `backend/src/services/ai/model-versions.js` dice quién responde por cada uno, en la misma API y con la misma clave.
  Todo cliente del SDK de OpenAI pasa por ahí (`installModelVersions`, al arrancar): responde la versión nueva y,
  mientras viva, la nombrada queda detrás. El pedido se adapta (`acceptedPayload`, y sin razonar cuando el retirado no
  razonaba: el límite de una respuesta corta también cuenta lo que piensa). La clave, el saldo o Detener no pasan a la
  otra, y antes de enviar otra vez lo que escribió la persona se vuelve a pedir el permiso que llevaba el pedido
  (`request-retry-check`). Una llamada con `fetch` usa `askVersion(modelo, host, trabajo)`.
- **El modelo que eligió la persona nunca se cambia** (`asPicked`: el `model` de cada pedido y el de su tarea en la
  nube). Si su proveedor lo retiró, el mensaje lo dice («ya no está disponible: su proveedor lo retiró») y un día no
  sale en el selector. «No existe o no tienes acceso» solo cuenta como retirado si está en la tabla; si no, el proveedor
  no lo permite a esta cuenta y sigue en el selector. Una clave nueva en Admin → Conexiones lo vuelve a preguntar todo.
- Al retirarse otro: una línea en la tabla. No decidas por la fecha: solo cuenta lo que contesta el proveedor.
- Pendiente: `whisper-1` y `gpt-4o-transcribe` terminan el 26 de febrero de 2027 (la escalera de voz sigue con las demás).
- Tests: `backend/tests/model-versions.test.js` (con el cliente real de OpenAI).

## Pedidos de imagen leídos como se quisieron decir (added 2026-12-29)

Cada imagen se paga, y las reglas que leen el pedido pintaban de más o en otra forma. Las reglas deciden lo seguro, el modelo
que eligió la persona lo dudoso y, sin su respuesta, queda lo que ya se leía. Las palabras de la persona nunca se corrigen: son
también el contenido de sus carteles.
- **En qué formatos** (`media/picture-format.js` lee, `media/format-doubts.js` duda, `media/format-judge.js` pregunta): «un flyer con
  foto, logo, precio y teléfono» pintaba y cobraba tres. Si la frase puede decir otra cosa, `/generate-image` pregunta antes de
  pintar y de guardar la tarjeta (una petición corta, 6 s): numera los lienzos posibles y el modelo contesta «1», «1 3» o «0». Un
  pedido claro no espera: se pregunta en uno de cada diez.
- **Una palabra de formato puede ser de otra cosa**: «vendo puertas de 90x210, hazme un anuncio», «covers para iPhone 13»,
  «cartel 2x1 en copas». Ninguna lista de cosas estaría completa, así que `format-doubts.js` (solo en el
  servidor) quita lo que se dice donde nadie pide un lienzo, vuelve a leer y, si cambia, pregunta con las dos lecturas. Nunca cambia
  lo que se pinta sin respuesta. Una duda nueva va ahí; un lienzo que falte en la lista, en `namedAnywhere`, que solo ofrece.
- **Lo que añadas a las reglas tiene que ser seguro.** Hoy no son otra imagen: lo que describe la pieza o cómo va («portada de
  Facebook, con fondo azul», «un flyer, horizontal»), lo que muestra («con mi foto, mi logo y mis redes», `withoutShown`; «…, para
  Facebook y TikTok» sí dice dónde va), cómo encontrar o escribir a quien vende («Instagram @mibar», «síguenos en…»,
  «para enviar por WhatsApp y Facebook», `withoutCalls`), una promoción («happy hour 2x1», `OFFER_RE`), un versículo, un precio en miles
  («almuerzos a 8k») ni lo que solo suena igual (`ANOTHER_THING_RE`: «Times Square», «tarjeta madre», «techo panorámico»).
- **«En 4K» dice cuántos píxeles, no la forma** (`anyShape`): un retrato en 4K salía apaisado. La forma la elige quien redacta la imagen
  y `withPixelsOf` le da esos píxeles; sin su respuesta, 16:9.
- **Dónde se verá manda sobre la pieza** (`WHERE_IT_IS_SEEN`, `withItsPlace`): «un flyer formato historia», «una portada con mis
  hijos, es para Facebook», «un menú para la tele de mi local» (`isSeenOnATv`). Un logo o una foto profesional para una red es su foto
  de perfil. La portada de un menú, una tesis o un cuaderno es una hoja A4, y una tarjeta de cumpleaños no es de presentación.
- **Para qué es, lo que se escribe y lo que se vende no son la pieza** (`isForThat`, `isSaid`, `tellsWhatTheySell`): «3 fotos para mi
  menú» son tres fotos y «un flyer para mi imprenta: tarjetas, banners y lonas» es ese flyer. Con otra pieza al lado («un logo para mi
  flyer») se pregunta. Un nombre tampoco lo es (`PART_OF_A_NAME_RE`, `A_MEAL_RE`, `TALE_RE`): «a poster for my post punk band», «una
  foto del menú de hoy», «vendo sofá en buen estado».
- **En un cambio** (`asItShouldBe`, `withoutAdded`) cuenta la forma que quieren, no la que tiene («pásalo de vertical a horizontal»,
  «convierte esto en historia», «con este diseño hazme una tarjeta»). Lo que se pone, se quita o se escribe no dice nada del lienzo:
  «ponle 2x1», «agrega las medidas», «pon el precio en un cuadrado rojo», «agrégale mi logo y un sticker». Lo que se dice del diseño
  entero, sí (`PUTS_A_SHAPE`, `SETS_ITS_SIZE_RE`): «pon el flyer horizontal», «cambia las medidas a 90x50», «ponle 9:16». También
  unos píxeles al final («ponle fondo blanco 1000x1000», `IN_PIXELS_RE`). Cada línea es una orden, y dictada sin comas también
  (`APART_RE`: «cambia el fondo a azul hazla vertical»). Unos píxeles o una proporción que se dejan fuera se preguntan (`sizeLeftOut`).
- **Tamaños**: una hoja sin unidad es la suya si va junto a la pieza («menu 11x17», «volante 14x21», «tarjeta 9x5»; `INCH_SHEETS`,
  `CM_SHEETS`), y con palabras también («3 metros de largo por 1 de alto», «3 mts x 80 cm»). No los de lo que venden (`isSold`). Lo que
  cuelga va acostado (`LIES_RE`: «un banner 3x6»), salvo un pendón, uno que se para solo («0.80 x 1.80») o con «vertical». La foto de la
  visa de Estados Unidos mide 2 × 2 pulgadas.
- **Una lista se lee entera** (`listed`, `punctuated`): por líneas, con números o marcas en una sola línea («1) un logo 2) un flyer»,
  `unmarked`), dictada sin comas («un flyer una historia y un post»), en otra frase («un flyer. También quiero un logo», «…, además una
  tarjeta») o con «baner» y «targeta» (`MISTYPED`). «Dos banners, uno para Facebook y otro para YouTube» son esos dos (`those` en
  `readFormats`), y lo dicho al final es de las piezas («un flyer y un menú, horizontales», «…, tamaño A4», `saidAtTheEnd`).
- **Cuántas** (`media/media-request.js` `whatIsCounted`): «cumple 15 años, foto de ella» pintaba quince. Un número cuenta imágenes
  (`pictures`), algo de una sola (`shown`: «a 15 soles», «viernes 13», «talla 40», «una hoja con 20 stickers», «un volante con 6
  fotos») o puede ser las dos cosas (`either`: «un post con 4 fotos», «cartel menú del día 3 opciones»). En la duda decide quien
  redacta la imagen (`mayBeOne` en su encargo), que lee la conversación; sin él, son las que dice el número. `shown` es solo para lo
  seguro: con reglas más amplias, «ayúdame con 5 fotos para mi menú» perdía cuatro. En un cambio (`{ editing: true }`) lo que se pone
  en la imagen no se cuenta.
- **El verbo mal escrito** (`services/meant-words.js` `verbMeant`): «geenra una imagen», «asme un logo», «ocupo un logo» o
  «hacé un logo» se preguntan al modelo elegido (`pictureDoubt`); por sí solos no dibujan nada.
- **Cuando redactan las reglas** (`media/image-prompt-fidelity.js`): la orden no se pinta («dibújame»), una cifra va como se
  escribió y cada palabra tiene su traducción («un piano» era «a guitar»). Una palabra nueva es una fila de `NOUN_ENTRIES`; la
  que puede ser otra cosa («planes», «Brujas») o es el nombre de alguien («para Rosa», `withoutNames`) se deja como está. «Que diga
  Dulce Hogar con flores», sin comillas, no dice dónde termina el texto: la escena se detiene ahí y el mensaje llega entero al modelo
  de imagen (`givesWords`).
- **El primer mensaje no espera a las reglas**: preparar estos patrones tarda más que usarlos, así que `media/warm-readers.js` lo hace al
  arrancar el servidor y en las pausas de la página (`lib/chat/warm-picture-reading.ts`). Uno nuevo y largo va en `COSTLY`.
- **Antes de tocar una regla**, compárala con producción en frases reales: ninguna puede quedar peor. Pruébala en combinaciones al
  azar («post, formato post, formato» la rompía; si aun así falla, la imagen se pinta como si nadie hubiera dicho un formato) y en un
  texto de 40.000 letras: lo que se mira junto a una palabra es solo lo que la rodea (`BESIDE`). Compara también a quien la usa:
  `asksOnlyForFormat`, `continuesRecentImage` y la página cuando el modelo no responde (`lib/chat/image-followup.ts`).
- Tests: `format-judge`, `picture-format`, `media-request`, `meant-words`, `image-prompt-fidelity`, `picture-instruction`,
  `visual-media-tools`, `chat-picture-tools`, `warm-readers`, `readers-long-texts`, `direct-task-http` e `image-generation-workflow`.

## Imágenes con GPT Image 2.6 (added 2026-12-26)

OpenAI apaga `gpt-image-2`, el modelo que hacía las imágenes, el 10 de febrero de 2027. DALL-E, GPT Image 1, Imagen
y las versiones de prueba de Gemini ya no existen.
- `media/image-engine.js` es la única puerta a los proveedores. `VERSIONS` dice quién responde por cada modelo que su
  proveedor retira, en la misma API y con la misma clave: `gpt-image-2.6-sunburst` y, si la cuenta aún no lo tiene,
  no acepta un ajuste nuestro o no responde (también un 5xx), `gpt-image-2`. Lo que no se puede usar descansa una hora.
  Lo que es del pedido o de la cuenta (contenido, ritmo por minuto, clave, saldo) se dice enseguida (AGENTS.md §10.1).
- Una fila activa de Admin → Modelos con el nombre viejo sigue sirviendo. Si la persona nombra el modelo (`pinned`),
  solo ese responde.
- Con 2.6 una imagen «2K» tiene 2K de verdad y «4K», 3840 × 2160; una foto grande que se edita conserva más detalle.
- Al salir otra versión: su nombre en `VERSIONS` y en `model-catalog-manifest.js`, y `areaFor` si cambian los tamaños.
- Tests: `backend/tests/image-engine-versions.test.js`.

## Edición exacta: solo cambia lo que se pide (added 2026-12-26)

Pedido de Luis: «que edite exactamente las partes que el usuario le pide de esa imagen y que obviamente no se pierda la
calidad». Un modelo de imagen pinta todo otra vez para cambiar una cosa: una cara, un texto o una textura que nadie
nombró volvía distinta y más borrosa.
- **Dónde está el cambio**: quien lee la imagen (`media/picture-instruction.js`) empieza su respuesta con `ONLY x,y,w,h THING`
  (lo que cambia; `TEXT` si ahí solo cambian letras) o `KEEP x,y,w,h` (quien se queda cuando cambia lo demás, «cambia el
  fondo»). Un estilo, la luz o la calidad de toda la imagen no llevan esa línea y salen como se pintaron. Si se equivoca de
  sitio, el cambio se toma de donde está.
- **Motor** (`media/exact-edit.js` + `workers/exact-edit.worker.js`: OpenCV en un hilo propio, 2 a 4 s): pone lo pintado
  sobre el original, iguala la luz, encuentra lo que cambió y toma solo eso. El resto conserva cada píxel. Con un fondo
  nuevo, la cara y los textos de quien se queda son los suyos, con la luz de la nueva escena.
- **De cerca**: una zona pequeña se pinta sola, con lo que la rodea, a su resolución real, y vuelve a su sitio. Si no
  encaja se pinta entera (tras tres seguidas que no encajan, una hora sin intentarlo: nadie paga por dos). Si tampoco
  encaja se entrega como se pintó. El segundo intento, cuando quien revisa dice que falta algo, toma la zona como vino.
- **Foto de teléfono** (`image-engine.js` `sentPicture`): 12 MP pesan 23 MB en PNG, más que los 20 MB de una imagen, y su
  edición se rechazaba. Ahora viaja a la medida que el modelo aprovecha (3840 px; con zona marcada, 2560 px las dos).
- Adaptado de ComfyUI-jvXimage-editor (MIT, `.agents/comfyui-jvximage-editor-upstream`). En OpenCV.js `Mat.clone()`
  comparte memoria (copia con `matFromArray`) y el módulo tiene su propio `then`: nunca lo devuelvas en una promesa.
- Tests: `backend/tests/exact-edit.test.js`, casos en `picture-instruction` e `image-generation-workflow`.

### Varias imágenes en una (added 2026-12-26)

«ponle a la segunda el sombrero de la primera», «fusiona estas 20». Cambiaba siempre la primera que se envió, quien leía el
pedido solo veía cuatro y con más de ocho la respuesta era un error.
- **Qué da cada una** (`media/picture-material.js`): quien lee el pedido las ve todas, con su número y el nombre de su
  archivo, en el orden en que la persona las ve (las del chat y luego las que envió). Su respuesta empieza con `BASE 2` (la
  que cambia) o `BASE NEW` (una nueva hecha con lo que tienen) y una línea `USE 5 x,y,w,h: the straw hat` por cada cosa. Si no
  lo dice, van todas enteras.
- **Lo que recibe el modelo que pinta** (`gather`): la que cambia, entera, y de las demás solo esa parte, de cerca. El `[5]`
  de la instrucción pasa a ser el lugar que tiene en lo que se envía. Cuántas caben lo dice `imageEngine.mostPictures` (16,
  14 u 8); las que no caben comparten una hoja con letras: ninguna se queda fuera.
- Una nueva no tiene original (`isNew`): lleva el formato que la persona dijo o el que le conviene. En una serie cada
  resultado parte de la suya (`[4]` al inicio de su línea). La edición exacta vale también aquí, y quien revisa el resultado
  ve lo que tenía que entrar.
- Muchas fotos pesadas viajan a 2048 px; la que cambia y las partes salen del archivo como se envió (`asSent`).
- Tests: `backend/tests/picture-material.test.js`, casos en `picture-instruction`, `image-source` e
  `image-generation-workflow`.

### Zonas marcadas, lados nuevos y cambios dentro de una respuesta (added 2026-12-26)

Lo pintado en una zona marcada, o al pasar una foto a otro formato, se pegaba sobre el original tal como venía: con una
línea en el borde y, a menudo, un poco más grande o corrido.
- **La unión** (`exact-edit.worker.js` `meet`, `image-edit-canvas.js` `join`): encuentra dónde y a qué tamaño quedó la foto
  en lo pintado, iguala luz y tono con lo que rodea cada zona y funde el borde. De una zona toma solo lo que cambió; fuera
  de ella cada byte es el original (`protect`). Los huecos que deja el pincel dentro de un trazo cuentan como marcados.
- **Lados nuevos** (`paintSides`): el lienzo tiene las proporciones del modelo que pinta, así nada se recorta. Si llega otra
  escena se pinta una vez más; si vuelve a pasar, se entrega como vino, sin pegarle la foto encima.
- **Dentro de una respuesta** (`media/picture-change.js`, herramienta `edit_image` del chat y de las tareas): «cuéntame de
  mi gato y ponle un gorro en la foto» tiene la misma precisión que un pedido directo: quien ve las imágenes dice qué cambia
  y qué da cada una (hasta 24), se toma solo eso y se revisa. Sin un modelo que vea imágenes se pinta como antes.
- OpenCV: dilatar con una elipse grande tarda 45 s; con radios grandes se usa `MORPH_RECT`.
- Tests: casos en `image-edit-canvas`, `image-generation-workflow`, `chat-picture-tools` y `short-answer`.

## Colores: medidos, obedecidos y exactos (added 2026-12-26)

Pedido de Luis: «un lector rápido de cuáles son sus colores» y «si el usuario le pide, no tomes en cuenta estos colores,
hay que hacerle caso». Todo está en `backend/src/services/media/picture-colors.js`.
- **Medidos**: `paletteOf` cuenta en los píxeles qué colores tiene una imagen, con su código y cuánto cubre cada uno
  (7-30 ms; también un logo pequeño sobre una hoja blanca). El nombre sale del tono en OKLCH (`familiesAt`), no de la
  muestra más cercana: así un azul marino no se llama «morado».
- **Quién los recibe**: el modelo que escribe lo que se pinta (de cada imagen que ve), la respuesta a «¿qué colores tiene
  mi logo?» o «haz una web con los tonos de mi marca» (`coloursNote`), y el agente de documentos junto al nombre de cada
  imagen. El chat muestra el color al lado de su código (`ColourSample` en `message-component.tsx`).
- **Obedecidos**: con «solo azul y blanco», «sin rojo» o «no tomes en cuenta los colores de esta foto», ese modelo escribe una línea
  `COLOURS ONLY …` / `COLOURS NOT …`. El resultado se mide y quien lo revisa sabe qué color sobra: se pinta una vez
  más. La piel, la comida o una planta conservan los suyos. Sin nadie que lo vea solo cuenta un color prohibido y evidente.
- **Exactos**: un color dado por su código («#E4002B») sale con ese código. `inExactColours` mueve el que quedó parecido
  (`workers/exact-colours.worker.js`, en su propio hilo) solo en un diseño plano; una fotografía conserva su luz. Un código
  descartado («sin #E4002B», «evita…», «en vez de…») nunca es la meta, y dos códigos parecidos siguen siendo dos colores.
- Tests: `backend/tests/picture-colors.test.js`, casos en `image-generation-workflow`, `chat-picture-tools`,
  `picture-{instruction,prompt,review}`, `chat-earlier-picture-http` y `tests/components/message-markdown-render.test.tsx`.

## Cada imagen se revisa y se corrige antes de entregarla (added 2026-12-28)

Pedido: «mejora la generación de imágenes a nivel muy muy avanzado». Antes alguien miraba la imagen en conjunto, con un solo sí o
no y una sola corrección. Ahora hay un ciclo cerrado, el mismo en todas las vías.
- **Lista** (`media/picture-checks.js`): mientras se pinta, el modelo elegido escribe qué tiene que verse, un hecho por línea
  (`MUST`, `COUNT 3 …`, `WORDS "…"`, `NEVER`). Es la misma para todos los intentos, formatos y variantes. En un cambio dice qué texto
  toma el lugar de cuál (`WORDS "Ceviche S/ 30" instead of "Ceviche S/ 25"`, `was`): así se sabe si nadie lo cambió, también con
  «ponlo al doble», y el mismo precio en otro plato no es uno que tenía que irse.
- **Un texto que cambia** (`changesIn` en `picture-words.js`): no se busca en todo lo escrito, donde otro plato puede costar lo
  mismo. Se cuenta qué se fue y qué llegó respecto de lo que decía su imagen, y en qué lugar (`sideBySide`). La orden vale al pie de la
  letra: de «Chicharrón de pollo» a «Pollo saltado» se cambia el nombre entero, no una palabra (`apart`). Lo que había que añadir y nadie
  pintó («Cumpleaños de Sofía y Mateo») también se pide. Lo que tenía que irse y sigue en otro renglón («las puertas se abren a las
  8:00 PM») lo decide quien mira, con el pedido delante, y cada número pasa a ser el que está en su lugar (`leftElsewhere`).
- **Mirar** (`media/picture-review.js`): quien sabe qué se pidió responde punto por punto; a la vez se copian los textos y se
  cuentan las cosas sin saber qué se pidió (`picture-reading.js`), y cada texto se deletrea otra vez, recortado y solo
  (`picture-words.js`): «Mistrua» no es «Mistura». Una de 1400 px o más se ve también en cuatro partes, donde una mano o un rostro
  no se emborronan (`quartersOf`), y una duda se mira de cerca antes de pagar otra pintura. Los píxeles dicen si salió vacía, con
  franjas o igual que la original (`picture-measures.js`). Un cambio de formato solo no lo mira nadie: la imagen de la persona
  conserva cada píxel.
- **Lo suyo está bien** (`asTheyHaveIt`): si quien escribe la lista copia mal un nombre de su volante, manda el volante, y antes de
  cambiar una letra se deletrea en el suyo (`keepTheirLetters`); lo que dice su logo no es un dato inventado, y «quita el texto
  «OFERTA»» deja el nombre del negocio. Un cambio que la persona pidió nunca vuelve a como estaba en su volante, aunque la lista lo
  escriba de otra manera (`askedIn`: «7 pm» y «7:00 PM», «Sofia» y «Sofía»); lo que nadie nombró, un «JHON» o un precio, se queda
  como lo tiene, y una tilde la pide quien la escribe. Una palabra dicha de paso («la hora de mi cevicheria») no pide otras letras. Un
  teléfono, un correo o una web que la persona no escribió en el chat (`typed`) se leen en su tarjeta mientras se pinta
  (`asTheirsSay`): quien la describió y la lista pueden tener el mismo desliz. Un texto que solo ve quien lo buscaba se mira otra vez.
- **Horas y precios** (`picture-words.js`): «7:00 PM» es «7 pm» y «S/ 25.00» es «25 soles». Cada número sabe qué es (`kindOf`:
  hora, día, precio, %): el 7 de «Sábado 7» no es el de «7 pm», ni los «20 años» el precio. Otro signo («$ 25») u otra mitad del día
  es otra cosa. Un número es de lo que acompaña (`isTheOne`): una etiqueta («HORA:») es de lo que viene después, y en una fila de
  precios cada uno es del nombre que tiene encima. Lo que es de otro texto, entero y bien, no es de este («Sábado 14 de marzo» y
  «Sábado 21 de marzo»), y un número que está en otra parte solo está mal si hay otro en su sitio (`writtenInstead`). Un teléfono es
  una palabra, en los grupos que sea y aunque le falte una cifra (`grouped`). Un número mal escrito da una sola orden: escribirlo bien.
  Los números de una carta o de un horario van en el orden de la lista, en filas o en columnas: si uno solo no, ese es el que está mal
  (`numbersInOrder`). Si además falta otro, el que está mal es del nombre que tiene antes (`oneInPlace`). «28 / 30 / 32» son tallas, no
  una fecha (`dateOf`), y una etiqueta solo sobra si la dice un icono (`labelsOf`).
- **Quien mira no piensa en voz alta** (`ai/short-answer.js` `visionReader`): DeepSeek razona si no se le dice que no, y se le iba en
  eso el espacio de la respuesta: nadie había mirado. Cada modelo de la escalera recibe su «no pienses» (`tune`) y su propio
  tiempo (`eachMs`); el que no contesta queda el último para las demás preguntas de la misma imagen (`movesOn`).
- **Corregir** (`media/picture-harness.js` `paintUntilRight`): lo que está mal en una parte se corrige en su sitio, sobre la propia
  imagen (`exact-edit.js`); lo demás se pinta otra vez, diciendo qué falló. Un cambio de una parte que no se hizo se pide otra vez
  entero (`isSomewhere`): solo, el nombre nuevo quedaría al lado del viejo. Una línea de texto se toma entera y solo ella (`inOnePiece`,
  `lineIn` en el worker): letra por letra quedarían trazos de la vieja, y un rostro o un renglón vecinos saldrían mitad y mitad. Es la
  que tiene algo nuevo en su caja; si ahí no hay nada, la de al lado, porque quien mira puede equivocarse por un renglón (`aboutIn`).
  Sus tildes van con ella (`onTop`), y una letra que el modelo cambió en el renglón vecino no se cuela. Una cosa no tiene renglones: se
  toma todo lo que cambió en ella. Cada caja dice de qué es (`isThing`), porque quien la escribió vio la imagen; si nadie lo dijo, es
  texto cuando la instrucción trae comillas (`isWritten`). Una lista de frases no sirve para eso: acierta con las que se usaron al
  escribirla y falla con las demás. El borde que el modelo no llegó a pintar se queda como estaba (`paintedAt`). Se entrega la mejor,
  que no siempre es la última: entre dos con algo mal en el mismo texto, la que tiene menos letras mal (`shareOf`). Lo que siga mal se
  le dice a la persona, solo si se vio dos veces, y «Corrige esto: …» es su primer pedido siguiente; de una publicación social queda
  anotado con ella (`mediaGeneration.stillWrong`).
- **Costo**: la persona paga una imagen. Son dos intentos; un tercero solo en una tarea de una sola imagen y por algo que
  cualquiera comprueba (una letra, un número, algo que ella dio). Lo que se pintó de cerca y no encaja se pinta entero, una vez por
  imagen (`mayRepeat`): tres pinturas como máximo, cuatro en esa tarea. Tras diez intentos seguidos que no mejoran nada, una hora sin repetir.
  Quien mira tarde o no responde nunca detiene la entrega, y sin nadie que vea se pinta una vez, como antes. En una serie, y dentro
  de una respuesta del chat (`clockOf` en `visual-media-tools.js`), se corrige solo si queda tiempo para lo que falta. Una respuesta
  con imágenes dura más (`pictureRuntimeMs` en `react-agent.js`), también si el mensaje no parecía pedirlas («sí, hazlas»).
- **El pedido llega entero**: si el modelo elegido no contesta, redacta la imagen el que las ve, no las reglas. Un pueblo, un lugar,
  una época o un movimiento no son un artista (`image-rag-director.js` `isPlaceOrTime`): «al estilo de Cusco» llega al modelo; un
  artista por su nombre sigue sin imitarse (AGENTS.md §10.3; `NAMES`: los que terminan como un pueblo, «Mondrian»). Lo que va
  escrito en la imagen («Ceviche al estilo de Doña Rosa») se pinta letra por letra (`written`, `quotedIn`). Una palabra de
  paso no decide el tipo de imagen (`image-rag-corpus.js` `isAbout`: «3 gatos negros» salía como maqueta 3D); una técnica nombrada, sí
  (`MADE_AS`: «estilo anime», «estilo acuarela»). «Una sala estilo japonés» es una sala, no un dibujo.
- **Motor** (`image-engine.js`): cuando cambia solo una parte va con `complexity: 'low'` (`touchesLittle`; lo recomienda OpenAI), y una
  respuesta lenta aparta a la versión nueva 10 minutos, no una hora. Dentro de una respuesta del chat se pinta en calidad alta.
- **Sin fondo** (`image-background-key.js`): «un logo sin fondo» se pinta sobre un color que no está en él ni se nombra (`keyFor`; un
  código como «#E6007E» también cuenta) y ese color se quita aquí (`takeOff`), con el borde limpio: transparencia real con cualquier
  modelo. De «un logo sin fondo y una tarjeta», solo el logo (`image-cutout.js` `isWithoutBackground`). «Un gato sin fondo sentado»
  no tiene; «un pozo sin fondo» y «sin fondo recargado», sí (`ANOTHER`). Lo que se le pida después («ahora en azul») la conserva: se
  cambia sobre ese color (`putOnKey`), salvo que el pedido le ponga un fondo o la lleve a otro sitio («ponlo en una taza»;
  `getsBackground`).
- **Dónde**: `/generate-image` (`drawChecked`), `generate_image` y `edit_image` del chat (`picture-change.js` `paintAnew` y
  `paintChange`) y las publicaciones sociales. Una vía nueva que pinte pasa por `paintUntilRight`.
- **Medir**: `node backend/scripts/run-picture-eval.js --model=<modelo>` dice cuántos defectos conocidos encuentra un modelo real y
  cuántas imágenes buenas da por malas (`--min=0.8` termina en 1 si no llega). `tests/picture-eval.test.js` simula el ciclo entero; sus
  tasas de error son inventadas.
- Tests: `backend/tests/picture-{harness,review,checks,reading,words,measures,eval,without-background}.test.js`,
  `social-company-picture`, casos en `image-generation-workflow`, `direct-task-http`, `chat-picture-tools`, `short-answer`,
  `exact-edit` e `image-rag-director`.

## Mi estilo: skills que se guardan solas (added 2026-12-26)

Pedido de Luis: «guardar memoria… por si el usuario ya tiene un estilo», «skills para todo tipo de tareas… que se vayan
guardando en su memoria». `backend/src/services/style-notes.js` guarda cómo le gusta a cada persona cada tipo de trabajo
(imágenes, videos, canciones, páginas y mini apps, gráficos, documentos, presentaciones, hojas de cálculo) en una skill
suya: «Mi estilo de imágenes» (`mi-estilo-imagenes`), que ve, edita o apaga en Ajustes → Skills.
- **Qué se anota**: lo que dice que vale siempre («siempre con fondo blanco», «mis colores son…»), al instante; lo que pide
  en dos trabajos distintos, al leer sus últimos pedidos cada tres. Un cambio del mismo trabajo no cuenta como otro
  (`goesOn`). Lo escribe el modelo interno de la memoria, en líneas `ADD (2, 5) …` / `CHANGE 1 (5) …` / `REMOVE 3 (6)`, y cada
  una se comprueba contra los pedidos que cita. Nunca datos de nadie ni de qué trata un trabajo.
- **Lo suyo manda**: lo que la persona escribe o quita en Ajustes solo cambia si lo dice en su último mensaje. Apagar la
  memoria o la skill detiene todo; «Borrar toda la memoria» quita lo que anotó SiraGPT y los pedidos guardados
  (`forgetStyles`), no lo que ella escribió. Los pedidos (12 por tipo) viven en `.styles.json`, junto a sus skills.
- **Quién lo usa**: solo un trabajo NUEVO; un cambio conserva lo que hay. `styleNote(userId, tipo)` va a quien escribe la
  imagen, el video, la canción, la página, el gráfico o el documento; `everyStyle` al chat y a los pasos de una meta con
  varios documentos (que ahora también reciben las skills elegidas en «+ → Skills»).
- **En el chat**: bajo el trabajo se lee «Anotado en «Mi estilo de imágenes»: …» (`styleNoted` en la metadata,
  `components/chat/style-noted-line.tsx`) y abre Ajustes. «Guarda este estilo», «¿qué sabes de mi estilo?» u «olvida lo del
  fondo blanco» usan la herramienta `my_style`, que solo escribe si lo dice la persona y no una página que se leyó.
- Tests: `backend/tests/style-notes.test.js`, casos en `direct-task-http`, `image-generation-workflow` y
  `agent-runner-f4-orchestrator`, y `tests/components/style-noted-line.test.tsx`.

## Pantalla de /agentes minimalista y uniforme (added 2026-12-24)

Pedidos de Luis: «Chat agéntico | Coding» arriba a la izquierda, en la fila de «Contraer barra lateral»; nada en el centro
de la página; sin memoria en la interfaz; un solo navegador; «deja todo uniforme» entre los dos modos, con el aspecto de
la portada de Coding como referencia. Sustituye al lockup «SiraGPT» del sidebar (2026-10-01), a la memoria del «+»
(2026-09-30), al botón de la computadora y al menú propio de Coding.
- **Modo** (`components/chat/workspace-modes.tsx`, `lib/chat/workspace-mode-sync.ts`): dos íconos a la derecha de
  «Contraer». La cabecera del chat los muestra a la izquierda solo con el sidebar cerrado: un único par en la página. En
  otra página ninguno está marcado y un clic pide el modo y vuelve a la conversación abierta o a un chat nuevo. «Nuevo
  agente» conserva el modo abierto.
- **Un menú** para los dos modos (`app-sidebar.tsx`): filas de 32 px a 13 px, encabezados de 11,5 px, chats sin ícono ni
  hora (la fecha va en el `title`), estado al final de la fila, herramientas de sección al pasar el mouse (siempre visibles
  al tocar). Los proyectos de Coding salen en «Carpetas».
- **Una portada**: mismo título, cuadro y fila de botones, en la misma posición. En Coding el primer botón es el proyecto
  (`components/chat/coding-project-picker.tsx`). La fila reserva su alto en paneles angostos para que nada se mueva al
  cambiar de modo; lo mide `e2e/chat-composer-stable-size.spec.ts`.
- **Un navegador** (`components/chat/browser-views.tsx`): el globo (`chat-browser-button`) lo abre y lo cierra. Un solo
  selector con las vistas del proyecto, de lectura e interactiva (`BrowserView = "project" | "reader" | "interactive"`).
  El escritorio, los archivos y la terminal de la nube siguen en su menú ⋮.
- **Memoria**: fuera del chat (cerebro de la cabecera, «+ → Memoria», «Recordar»). Sigue en Ajustes → Memoria, en las
  aprobaciones y en el panel de fuentes; para guardar algo se escribe en el chat.
- `components/chat/workspace.css` es monocromo y mucho más corto. Nada de `:has()` sobre un contenedor de la
  conversación (ver «Escribir sin demora en un chat largo»).

## Documentos nuevos en la nube (added 2026-12-24)

Pedido de Luis: «absolutamente todas las tareas se deben trabajar en la nube». Antes, cerrar o recargar la página mientras
se creaba un Word, Excel o PowerPoint cortaba el trabajo y el pedido se perdía.
- **El pedido se guarda primero** (`backend/src/services/document-creation-turn.js`): `POST /api/doc/generate` con
  `streamId` reserva el chat con la misma reserva que una edición (`document-editor/document-turn.js`, origen
  `doc.generate`; fila de la pregunta `deu…`, respuesta `dea…`). Cerrar el socket ya no corta nada: solo lo cortan
  «Detener», el límite de 10 min o un reinicio, y siempre queda UNA respuesta en el chat. Un pedido sin `streamId` (una
  pestaña vieja) sigue atado a su página.
- **Un documento a la vez por chat**: otro pedido recibe 409 `DOCUMENT_EDIT_BUSY` con el motivo en palabras y puede
  repetirse después con la misma clave.
- **Detener** va por `/api/ai/stop-stream` con `scope: 'document'`, contesta y libera el chat al instante. La página lo
  repite si llegó antes que el pedido (`apiClient.stopDocument`).
- **Reinicio del servidor**: `document_turns_close` escribe «Se interrumpió la creación…» o «Se interrumpió la edición…» en
  cada chat y lo deja libre. El trabajo no se retoma solo.
- **La página** (`lib/document-stream.ts`): tras un corte lee `/api/doc/receipt` (202 con los pasos) sin volver a pedir;
  aguanta unos 12 min sin red contando lecturas, no el reloj. Tras recargar lo sigue `use-document-editor-chat` (`creates`).
- `lib/message-preservation.ts`: una respuesta guardada con `documentResult` gana siempre al aviso local de conexión
  perdida, aunque el aviso sea más largo.
- Tests: `backend/tests/document-creation-cloud.test.js`, `e2e/document-creation-cloud.spec.ts` (recarga, corte y Detener en
  un navegador real, en la puerta de CI) y casos nuevos en `tests/lib/document-stream.test.ts`,
  `document-edit-stream.test.ts` y `turn-review.test.ts`.

## Punto rojo solo cuando la tarea falló (added 2026-12-24)

Los chats «Hola» y «Crea una interfaz…» tenían el punto rojo de «Tarea con error» con su respuesta ya escrita: el bucle
agéntico se había detenido sin respuesta, la escribió el stream normal, y el mensaje conservaba el fallo del primer intento.
- `agentic-chat-stream` no anuncia el final de un turno cuya respuesta se descarta: devuelve `closeRun(answered)` y la ruta
  (`closeAgentRun` en `routes/ai.js`) lo cierra una vez, como completado si otra respuesta lo reemplazó y como fallo si no.
- Una transcripción en segundo plano o la conexión de GitHub no son un fallo (`isHandedOffAgentStopReason`,
  `lib/chat/agent-outcome.ts`, también para mensajes ya guardados). Un motivo desconocido sigue siendo un fallo.
- Abrir el chat quita su punto rojo y no vuelve al recargar (`sira:read-failures`).
- Tests: `backend/tests/agent-run-outcome-http.test.js` (ruta real), `tests/chat-work-status.test.ts`,
  `e2e/chat-failure-dot.spec.ts` (en la puerta de CI).

## Coding trabaja con el motor de opencode (added 2026-12-25)

Pedido de Luis: «todo el motor de codigo de https://github.com/anomalyco/opencode colocalo en https://siragpt.com/agentes».
En Coding, cada turno de un chat con proyecto lo hace el motor de opencode (MIT, `@opencode/sdk` 2.6.7 fijado) con el modelo
que eligió el usuario. No se copió su código fuente ni su interfaz. Guía completa: `docs/operations/CODING_ENGINE.md`.
- **Tres piezas**: el motor es UN proceso hijo del backend, sin credenciales, puertos ni disco
  (`backend/engines/opencode/`, empaquetado al construir la imagen); `backend/src/services/codex/engine/` le da el modelo,
  los permisos y la conexión; `scripts/code-runner-workspace-agent.js` es su mano en el ejecutor, con el uid del proyecto.
- **Entrada**: `agentic-chat-stream` llama a `runCodingTurn` (`engine/turn.js`) en vez de `reactAgent.run`; recibe y responde
  lo mismo. `null` = no se pudo usar y no se hizo nada: sigue el bucle de antes (modelo sin herramientas nativas, contexto
  menor de 60k, imagen sin el paquete, ejecutor viejo). Cuando ya empezó, nunca se vuelve a empezar: se dice qué pasó.
- **Permisos**: el motor pregunta antes de cada herramienta y `engine/actions.js` lo convierte en la herramienta del chat
  (`project_read`, `project_edit`, `project_exec`…), una a la vez, con su permiso y su fila. En Protegido se escribe
  exactamente lo que el usuario leyó. Los secretos del proyecto no se leen ni se escriben.
- **Respuesta honesta** (`engine/finish-check.js`): lo que la respuesta afirma (pruebas, build, cambios, PR) debe constar en
  una acción posterior al último cambio; si no, vuelve al motor. Una pregunta suya sale como opciones del chat.
- **Memoria**: `<UPLOAD_DIR>/.coding-engine/<proyecto>/`; la borra un trabajo diario cuando el proyecto ya no existe o pasó un
  mes sin uso. Si el usuario edita o repite un mensaje, empieza otra sesión.
- **En Coding todo mensaje es para el proyecto** (`agents/software-build-intent.js` y su gemelo `lib/software-build-intent.ts`,
  opción `coding`), salvo saludos, crear imagen/video/audio, un documento propio o el trabajo sobre un archivo adjunto.
  «sí», «dale» u «ok» contestan lo que preguntó el motor (`isAnswer`), no son un saludo. En «Solo lectura» o ⚡ se responde
  sin herramientas, y una orden clara sobre el proyecto avisa (409 `coding_tools_disabled`).
- **Cambiar la versión**: siempre exacta (`src/sdk.mjs` importa dos archivos internos del paquete) y revisar
  `src/settings.mjs`, que es una lista de permitidos.
- Tests: `backend/tests/coding-engine-{parts,gateway,process,turn}.test.js` (sin el paquete) y
  `backend/engines/opencode/test/` (el motor real, trabajo «Coding engine» de CI).

## Una respuesta en marcha se ve desde cualquier página (added 2026-12-25)

La respuesta ya seguía sin la página; al recargar o abrir el chat en otro aparato solo se veía un aviso.
- **Servidor**: `ai/live-turns.js` guarda en memoria, por persona y chat, el pedido, los pasos y el texto de cada respuesta
  en curso (`openLiveTurn` / `findLiveTurn`); `res.write` de `/generate` lo anota aunque su página se haya ido.
  `GET /api/chats/:id` la devuelve en `live`, con los archivos de la pregunta.
- **Página**: `selectChat` la muestra con `addMessage({ follow: live })`: sigue el stream desde el principio
  (`X-Stream-View: arrive` en `GET /generate/replay`, o en el POST con cursor en Coding), con Detener, y nunca vuelve a pedirla.
- **Respuestas de más de 30 s**: el stream se cerraba sin `[DONE]` y la página se reconectaba. El cierre va una sola vez, al final.
- Los diálogos del menú (Ajustes, búsqueda, carpetas) están fuera de `<Sidebar>`: en un teléfono con el menú cerrado no se abrían.
- Un reinicio del servidor pierde la respuesta en marcha.
- Tests: `backend/tests/ai-generate-live-http.test.js`, `e2e/chat-direct-receipt.spec.ts` (en el CI),
  `tests/lib/api-ai-stream-retry-policy.test.ts`.

## Los mensajes en cola salen con la página cerrada (added 2026-12-25)

Un mensaje escrito mientras el chat trabaja esperaba en la página: al cerrarla no salía, y al recargar quedaba en pausa.
- **`lib/chat/turn-request.ts`**: una sola forma de armar la petición de un mensaje (`composeTurn`), para el que sale ahora, el
  de la cola y el que espera en la nube (`waitingTurn`). `sealGenerateRequest` (`lib/api.ts`) añade lo mismo a los tres.
- **`PUT /api/chats/:id/queue`** (`services/chat-queue.js`): el navegador (`holder`) entrega TODOS los que tiene esperando
  (`turns`); los que ya no están en la lista no salen. Con `sending` toma uno para enviarlo él, y con `keys` solo pregunta.
  Responde `held` (saldrán de aquí), `left` (`running | done | failed`) y `busy` (algo trabaja en el chat, también desde otro
  aparato).
- **Quién envía**: la página abierta, en cuanto el chat queda libre. Sin página, el servidor tras 15 s libre, en orden y de uno
  en uno, con una petición a su propia ruta (`/api/ai/generate` o `/api/doc/generate`) con las cabeceras de quien lo escribió:
  misma sesión, mismos permisos, mismos límites. La clave de cada mensaje impide que salga dos veces.
- **Si uno falla**, los siguientes esperan a la persona. También si cambió sus permisos después de escribirlo.
- **Página** (`lib/chat/cloud-queue.ts`, `use-cloud-queue.ts`): tras recargar pregunta qué pasó con los suyos y la cola sigue
  sola. Un mensaje nuevo nunca se adelanta a los que esperan.
- **`leavesOnItsOwn`** dice cuáles pueden salir sin la página de su chat. No: comandos, búsquedas académicas, cambios a un
  documento, respuestas a una imagen, grabaciones y herramientas del navegador. Esos esperan a que se abra su chat, como antes.
- Esperan en memoria: un reinicio del servidor los deja solo en el navegador que los escribió. Topes: 20 por chat, 50 por
  persona, un día. Dos pestañas con mensajes en el MISMO chat: la nube guarda los de la última que avisó.
- Tests: `backend/tests/chat-queue{,-http}.test.js`, `tests/lib/{cloud-queue,turn-request}.test.ts`,
  `e2e/chat-direct-receipt.spec.ts` (página cerrada y recarga, con la ruta real).

## Las páginas web se leen en un hilo propio (added 2026-12-26)

Encontrar el artículo de una página (jsdom + Readability + Turndown) es trabajo pesado y síncrono. `web_fetch` y
`read_url` lo piden a `backend/src/services/web/page-text.js`, que lee cada página en un hilo
(`backend/src/workers/page-text.worker.js`): dos a la vez, 10 s y 768 MB por página, y Detener lo corta. Si el artículo
no sale o tarda demasiado se devuelve todo el texto de la página. Nunca llamar a jsdom ni a Readability desde el hilo que
atiende a las personas. Test: `backend/tests/web-page-reading-thread.test.js`.

## Conexiones externas
- Repo: https://github.com/infosiragpt-ops/SiraGPT-APP
- Remoto: `origin`
- Rama de producción: `production-main` (solo vía PR + squash-merge; nunca push a `main`)
- CI: GitHub Actions, check requerido "CI · required checks passed" (frontend, backend en 4
  shards, seguridad, licencias, UI lock, visual regression, e2e-critical, desktop)
- Producción: https://siragpt.com (health en `/api/health`; `api.siragpt.com` es 404)

## Entendimiento: presupuesto del prompt y preguntas aclaratorias (added 2026-10-20)

Medido con el prompt maestro real en un turno pesado (bloque operativo agéntico de ~140k chars):
- **Presupuesto** (`prompt-budget-allocator.js`): instrucciones personalizadas, restricciones explícitas, fecha y contrato de formato no estaban en `TIER_BY_KIND` → tier 3 → quedaban al ~4%; la evidencia RAG al 4.5% y los ejemplos 👍 al 9%. Ahora `user-profile`, `constraints`, `response-posture`, `current-datetime`, `formatting-contract` = tier 0; perfil inferido, lexicón/coref/reparación (`extra-block`), memoria activa, ejemplos 👍 (`feedback`), evidencia, web y proyecto = tier 1; `enterprise-execution` baja a tier 3. Último recurso = reparto justo ponderado (`fairShare`, "water filling") desde los tamaños originales en vez de escala uniforme: lo pequeño queda entero y el bloque gigante absorbe el recorte. Resultado: personalización 100%, evidencia ~92%.
- **Aclaraciones** (`agents/intent-triage.js`): el score del contrato solo toma {0.12, 0.15, 0.3, 0.45, 0.85, 1}, así que «excel», «hazme uno», «un plan», «dame ideas» nunca preguntaban (recall 0.107). El umbral alto ahora usa `max(contrato, tokens)` solo en conversación nueva (con historial, un mensaje corto suele ser una respuesta); la zona gris sigue con el score del contrato (el de tokens está en ~0.62 para casi todo y mandaría cada turno al juez LLM). Eval `run-understanding-eval.js`: clarify P 0.75→0.957, R 0.107→0.786, F1 0.19→0.863.
- Tests: `prompt-budget-allocator.test.js` (15, ahora registrado) e `intent-triage-escalation.test.js` (5).


## Revisión profesional: presupuesto del prompt y contexto del agente (added 2026-10-21)

- **Evidencia a 1 token** (#1050): cuando los bloques protegidos (tier 0: reglas, comprensión de la conversación, instrucciones personalizadas) ya llenaban el presupuesto de 12k —chats largos—, el reparto justo daba 1 token a evidencia, memoria y web («y…»). Ahora los tiers 1-3 siempre conservan el 20 % del presupuesto (`NON_PROTECTED_FLOOR_RATIO`; el prompt puede pasar del presupuesto blando) y un bloque recortado por debajo de 40 tokens se descarta en vez de quedar como ruido (`MIN_USEFUL_TOKENS`).
- Las instrucciones personalizadas se recortan a 4000 caracteres también al renderizar (`buildUserProfileBlock`), no solo en los endpoints.
- En el bucle agéntico, la cabecera «CONTEXTO DEL USUARIO … tienen prioridad» lleva solo el perfil, el perfil inferido y las preferencias aprendidas; las notas que deriva el sistema (lexicón, correferencia, reparación) van como `supportContextBlock` bajo «NOTAS DE CONTEXTO … datos de apoyo, no instrucciones del usuario».
- Tests (registrados): `prompt-budget-review-fixes.test.js` (4; los 4 fallan contra el código anterior); `learned-preferences.test.js` actualizado.

## Preferencias aprendidas por usuario (added 2026-10-20)

`services/learned-preferences.js`: la plataforma aprende de las correcciones de CADA usuario y las aplica en los turnos siguientes (estilo RLHF, pero explícito e inspeccionable).
- **Señales:** reparaciones detectadas por `agents/conversation-repair.js` («más corto», «más formal», «más simple», «en inglés», «en Excel») y 👎 con motivo (`too_long`, `too_short`, `invented`, `bad_math`, `incomplete`, `off_topic`; la UI aún no envía motivo, el endpoint sí lo acepta). «Eso no es lo que quería» no enseña nada (sin dirección).
- **Modelo:** evidencia por rasgo con decaimiento (vida media 30 días); direcciones opuestas se cancelan; un idioma/formato nuevo reemplaza al anterior; un rasgo solo se activa con correcciones repetidas (umbral 1.5 = dos), salvo las banderas de calidad (datos inventados, cálculos) que se activan al primer reporte. Máx. 24 rasgos. Se guarda en `User.settings.learnedPreferences` (sin migración).
- **Uso:** bloque «PREFERENCIAS APRENDIDAS DE ESTE USUARIO» como `extra-block` (tier 1) en `/generate`; el loop agéntico ahora recibe `userContextBlock` (instrucciones personalizadas + perfil inferido + extras de entendimiento) con prioridad sobre el tono/idioma genérico, que ya no fuerza «SIEMPRE español».
- Tests: `backend/tests/learned-preferences.test.js` (9).

## RAG: inflexiones, seguimientos con referente y coste del grafo (added 2026-10-20)

- **Inflexiones** (`rag/document-retrieval.js`): `documentTokens` alimenta los dos recuperadores de documentos (docintel `retrieveEvidence` y la pata BM25 del RAG híbrido). Ahora emite, además de la forma de superficie, un stem ligero ES/EN (`lightStem`: plurales, -ción/-ciones, género a/o/e; solo tokens alfabéticos de ≥5 letras). «riesgo» encuentra «riesgos», «acción» → «acciones», «risk» → «risks». La forma exacta suma por superficie y por stem, así que sigue ganando a la coincidencia solo por stem. Las palabras interrogativas («cuál», «cómo», «what», «which»…) ya no cuentan como evidencia; «will», «can», «era» y «not» siguen siendo buscables. `searchDocumentLexical` acepta una lista ya tokenizada (docintel la pasa) para no stemizar dos veces («intereses» → «interes» → «inter» coincidía con «inter-institucional»). `SIRAGPT_DOCINTEL_MAX_EVIDENCE_TERMS`: default 24 → 40, porque cada palabra puede aportar forma + stem. Corpus de 7 preguntas a mano: top-1 4/7 → 7/7.
- **Seguimientos con referente** (`rag/operational-runtime.js` `retrievalQueryFor`): «¿y el tercero?» no tiene nada buscable. Si el resolvedor de correferencias fijó el referente en texto concreto (ítem numerado de la respuesta anterior o juez LLM, confianza ≥ 0.6), la búsqueda usa prompt + referente, y lo mismo el foco del extracto y el filtro Jev. La línea `Query:` del bloque de evidencia sigue mostrando el prompt del usuario. Nombres de archivo, fragmentos de código y fallbacks de baja confianza no se añaden.
- **Coste del grafo**: la expansión por grafo (`useGraph`) empieza con una llamada LLM y solo sirve si algún triple almacenado tiene embedding (`linkTriple`). El backfill del chat nunca los embebe, así que en cada seguimiento pagaba la llamada y devolvía `[]`. Ahora el chat solo la activa con triples enlazables (`triple-graph.stats().embedded`). El backfill de triples de documentos largos (una extracción LLM por chunk) corría en cada turno; ahora solo cuando el turno indexó texto nuevo. Su salida no se lee en el chat (GraphRAG se omite con fuentes acotadas), así que no se pierde respuesta.
- Tests (registrados): `rag-inflection-retrieval.test.js` (5), `rag-chat-retrieval-gates.test.js` (5); `operational-rag.test.js` actualizado (`useGraph` es false sin triples enlazables).


## Revisión profesional: stemming del RAG (added 2026-10-21)

- **Colisiones por género** (#1052): quitar la a/o/e final juntaba palabras distintas (plazo/plaza, marco/marca, cuento/cuenta, medio/media) y docintel trata cualquier término compartido como evidencia: «¿cuál es el plazo?» traía el pasaje de la plaza de toros. `lightStems` (en `rag/document-retrieval.js`) ahora solo pliega PLURALES: -ciones/-siones, -ies→-y, -ces→-z y quitando la -s (prices→price, sources→source; antes «priz»/«sourz»), -[lrndjzs]es→ quitando -es y -s (ciudades→ciudad, intereses→interes, files→file, cases→case), y -s simple. Se pierde «nueva»≈«nuevo» a propósito.
- Test: `rag-inflection-retrieval.test.js` +1 (falla contra el stemmer anterior); 288/289 en las suites de RAG/docintel (1 omitido, igual que antes).

## Sandbox: cualquier librería de PyPI, verificada antes de instalarse (added 2026-10-20)

- **Antes**: `install_sandbox_package` solo instalaba la lista curada (`sandbox-packages/policy.js`, ~145 nombres); todo lo demás se rechazaba y quedaba como gap para el administrador.
- **Ahora** (`sandbox-packages/vetting.js`): un nombre fuera de la lista se verifica y, si pasa, se instala con el mismo instalador aislado. Requisitos: existe en PyPI con wheels vivas (el instalador es solo-wheels, nunca corre setup.py); no está en cuarentena ni todo retirado; OSV no tiene un aviso de código malicioso para la versión que pip instalaría (la más alta estable, no la última subida: pydicom 2.4.5 es un backport subido después de 3.0); ≥ 90 días en PyPI; ≥ 2 000 descargas el último mes (pypistats; sin estadísticas, ≥ 1 año y ≥ 5 versiones); y el nombre no imita a uno popular («reqeusts», «python-requests», «scikitlearn»), salvo que tenga ≥ 50 000 descargas propias («pyaml», «scapy»). Si PyPI u OSV no responden, se rechaza. Caché de veredictos de 6 h, sin cachear fallos transitorios.
- **Avisos maliciosos**: no basta el prefijo `MAL-`. El secuestro de ultralytics 8.3.41-46 está en OSV como `PYSEC-2024-154` («contained malicious crypto miner software»). Se detecta por texto preciso (malware, backdoor, supply-chain attack, crypto miner, «contained/injected malicious», «compromised release»…) sin marcar la redacción normal de un CVE («a malicious user», «execute malicious code»). Barrido real de 40 paquetes populares con CVE (torch, mlflow, gradio, langchain, transformers…): 0 rechazos.
- **Dependencias**: el instalador ya lista TODAS las wheels resueltas fuera de la allowlist (`not_allowed`) antes de copiar nada. Se verifican esas (máx. 40) y se reintenta una vez con ellas permitidas. Todo en el backend, sin redeploy del microservicio: la allowlist viaja en el campo `allow` del install remoto.
- **Cableado**: `policy.vetting` (default on; off con `SIRAGPT_SANDBOX_PIP=allowlist` o con un índice privado). El runner (`agent-runner/index.js`) inyecta `sharedVetter()` solo si la herramienta ofrecida es `VETTED_INSTALL_TOOL_DEFINITION`, así que prompt, descripción de la herramienta, nota de recuperación y ejecutor dicen lo mismo. Sin vetter inyectado, el comportamiento de lista curada no cambia. `SIRAGPT_SANDBOX_PIP_DENY` manda también aquí: un nombre denegado no se verifica ni se instala, ni pedido ni como dependencia.
- Tests (registrados): `sandbox-package-vetting.test.js` (13, PyPI/OSV/pypistats falsos); `agent-runner-install-sandbox-package.test.js` actualizado (cableado del vetter).

## Sandbox del chat: una computadora real tipo Claude (added 2026-10-21)

Inspirado en las capacidades públicas del entorno de archivos de Claude.ai (sin copiar código propietario): el código que escribe el modelo en el chat trabaja en una computadora aislada por conversación.
- **`runIsolated` (`agents/isolated-code-runner.js`)**: nuevo `workdir: 'workspace'` (el script corre con `/workspace` del chat como directorio de trabajo, persistente entre llamadas y turnos), `stage` (sube archivos a `/workspace`, se salta los que ya están con el mismo tamaño; los grandes viajan en trozos de 16 MB porque el driver remoto manda base64 en JSON), `outbox` (devuelve SOLO lo que la ejecución creó o cambió en `outputs/`: foto antes y diff después en el mismo comando; el detector va inline en el comando, nunca en un archivo que el modelo pueda reescribir, y los tamaños se vuelven a medir con un comando propio antes de leer; sin symlinks, máx. 10 archivos de 50 MB), exporta `WORKSPACE_DIR`/`OUTPUT_DIR`/`UPLOADS_DIR`/`SIRA_RUN_DIR`, y `bash` como lenguaje. Los llamadores sin estas opciones conservan el comando de una línea exacto. Un run abortado ya no deja `tmp/run-*`: el siguiente run del chat barre los de más de 30 min.
- **`python_exec` / `bash_exec` (`agents/task-tools.js`)**, modo aislado (producción): los adjuntos del turno se cargan una vez por turno con `loadFilesByIds` (dueño verificado) y quedan en `uploads/` con los mismos nombres que usa el agente de documentos; todo archivo nuevo/cambiado en `outputs/` se valida con `validateAgentArtifactBuffer` y se entrega como descarga (`saveArtifact` + evento `file_artifact`, el mismo camino y guardia de entrega que `create_document`); lo que no pasa la validación o excede límites se informa al modelo con el motivo y no se entrega. `bash_exec` ahora es bash de verdad (antes ejecutaba Node aunque varias partes del sistema lo trataban como shell); en el host de desarrollo sigue siendo Node y lo dice. Salidas al modelo: 8000/4000 caracteres con cabeza + cola (antes 4000/2000 solo cabeza).
- **`run_tests`** corría el código del modelo en el host de la API incluso en producción: ahora el arnés corre en el sandbox (`code-sandbox.runTests` acepta `runner`). **`verify_artifact`** en producción abre el archivo dentro del sandbox (python-docx/python-pptx/pypdf); antes docx/pptx/pdf se «verificaban» solo por tamaño porque el host solo tiene openpyxl.
- Descripciones honestas (ya no dice «read-only system, fresh workspace per run») y la línea del prompt del chat explica uploads/ y outputs/ solo cuando el modo es aislado.
- Tests (registrados): `chat-sandbox-computer.test.js` (12, incluye runs reales con el driver local); `task-tools-isolated-exec.test.js` actualizado.

## Sandbox del chat: instalar librerías de PyPI verificadas + recuperación de imports (added 2026-10-21)

- **`install_sandbox_package` en el chat** (`agents/task-tools.js`): ejecuta el MISMO ejecutor del agente de documentos (`agent-runner/tools.js`: lista curada + verificación de cualquier otra distribución de PyPI con sus dependencias, `sandbox-packages/vetting.js`) contra el volumen de ESTE chat; las wheels quedan en `/workspace/.sira-packages` (en `PYTHONUSERBASE` para todo `python_exec`/`bash_exec` posterior). Presupuesto por turno compartido entre llamadas (`SIRAGPT_SANDBOX_PIP_MAX_PER_TURN`), requiere chat guardado (sin volumen el paquete se perdería), gaps e instalaciones van al ledger de capacidades con `source: 'chat'`. El chat solo la ofrece en modo aislado con la política activa.
- **Recuperación de imports**: un `python_exec`/`bash_exec` que falla por `ModuleNotFoundError` devuelve `recovery` con la misma redacción del agente de documentos (`capability-recovery.js`): curada → «llama install_sandbox_package», fuera de la lista con verificación → «el servidor puede verificarla», submódulo inexistente o ayudante interno (`sira_*`) → no instalar.
- **Pools de hilos acotados** (`OMP/OPENBLAS/MKL/NUMEXPR/RAYON/POLARS = 2`) en el entorno del sandbox del chat: el contenedor remoto tiene 1 CPU y un límite de 100 procesos que también cuenta hilos, mientras numpy/polars dimensionan sus pools a los núcleos del HOST.
- Límite por ejecución de `python_exec`/`bash_exec`: 60 s → 120 s (conversiones largas de LibreOffice/ffmpeg). Manifiestos de herramientas (`tool-manifest.js`) actualizados a la realidad (bash real, outputs/, 120 s).
- Tests (registrados): `chat-sandbox-install.test.js` (5).

## Sandbox del chat: el modelo mira sus imágenes (added 2026-10-21)

- **`describe_image` en el chat** (`agents/task-tools.js`): el modelo mira una imagen de su sandbox (un gráfico que guardó en `outputs/`, una foto en `uploads/`) con la escalera de visión del agente de documentos (`agent-runner/multimodal/vision.js` + `buildVisionLadderClient`): el modelo del chat suele ser solo texto, así que los píxeles van a un modelo con visión con failover, y la descripción vuelve en un sobre de datos (el texto de la imagen es dato, nunca instrucción). Acepta rutas con o sin `/workspace/`, rechaza las que escapan y lo que no es imagen; una subida que el código no tocó se sube antes de mirarla. Se ofrece solo en modo aislado y si hay un modelo con visión con clave (la escalera es null en `NODE_ENV=test`). Es lo que permite revisar un gráfico antes de entregarlo, como hace Claude con sus imágenes.
- Tests (registrados): `chat-sandbox-vision.test.js` (4).

## Sandbox: un backend acepta una imagen más nueva durante el deploy (added 2026-10-21)

- **Antes**: `agent-runner/runtime-verification.js` exigía que el catálogo de la imagen tuviera EXACTAMENTE el sha256 del catálogo del backend. En el publish, la imagen nueva del runner se etiqueta `latest` unos 10 minutos antes de que el backend nuevo quede activo, así que cualquier ampliación del catálogo (más librerías) rompía las tareas de documentos en ese intervalo («Es necesario actualizar el sandbox»).
- **Ahora**: la sonda lleva embebida la lista de requisitos que ESTA versión promete (la misma con la que se arma el prompt del agente) y verifica que cada una esté instalada en rango (y sin overlays de user-site), sin depender del archivo de la imagen. Una imagen que promete MÁS es compatible (`catalogMatches: false` en el resultado); una a la que le falta algo prometido o lo tiene fuera de rango sigue fallando (`packages_mismatch`). El publish mantiene su verificación estricta y exacta de la imagen que entrega (`scripts/verify-agent-sandbox-runtime.cjs`, independiente).
- Habilita ampliar la imagen (p. ej. #1040, 235 librerías) sin ventana de fallos: este cambio debe estar en producción antes del deploy de la imagen ampliada.
- Tests: `agent-runner-runtime-verification.test.js` actualizado (una imagen más nueva se acepta; un paquete prometido ausente no; la sonda exige la lista prometida).

## Revisión profesional: entendimiento y preferencias (added 2026-10-21)

Hallazgos verificados de la revisión de #1050/#1051 y su corrección:
- **Triage preguntaba ante saludos y preguntas cortas** (regresión de #1050): el score de tokens vale 0.85 para CUALQUIER prompt de < 3 tokens, así que «hola Sira», «buen día», «thank you», «explícame recursión» o «2+2» recibían una pregunta aclaratoria. Ahora solo escala una petición «desnuda» (`isBareRequest` en `agents/intent-triage.js`: entregable o verbo genérico sin tema —«excel», «un plan», «dame ideas»—, fórmula vaga, o entrada sin contenido —«?», «123», «NULL»—). Corpus de entendimiento +12 casos (saludos y preguntas cortas): precisión 0.629 → 0.957 con recall igual (0.786).
- **Preferencias aprendidas de falsas correcciones** (#1051): el detector de reparación es solo patrones, así que «¿cómo se dice gracias en inglés?» o «¿cuál es el río más largo?» enseñaban «responde en inglés» / «más largo» a TODOS los chats. `isLearnableCorrection` (en `learned-preferences.js`): solo correcciones cortas (≤ 8 palabras) dirigidas a la respuesta anterior, nunca preguntas ni pedidos de traducción, y un idioma solo si la respuesta anterior estaba en otro.
- Las banderas de calidad (datos inventados, cálculos) nunca se activaban: un score 1 decae bajo el umbral 1 al milisegundo siguiente → umbral 0.5 (activas 30 días tras un 👎).
- Un 👎 cuenta una sola vez por mensaje (`dedupeKey: message.id`, últimos 50).
- La escritura usa `jsonb_set` solo sobre `learnedPreferences` (antes reescribía todo `settings` y podía pisar lo que guardaba otra pestaña).
- `learnedPreferences` e `inferred` son del servidor: GET `/api/users/settings` ya no los devuelve y PUT los ignora (una pestaña vieja o el localStorage de un navegador compartido los reescribía, incluso en otra cuenta). PUT `/settings` recorta las instrucciones personalizadas a 4000 caracteres como PUT `/profile`.
- Tests (registrados): `understanding-review-fixes.test.js` (9; los 9 fallan contra el código anterior).

## Segunda revisión: agente de documentos — ejecución y autorreparación del sandbox (added 2026-10-22)

Hallazgos verificados (cada uno con un test que falla sin la corrección):
- **`execute_python` cortado por una línea «PY»**: el heredoc terminaba en cualquier línea igual a `PY` (una cadena multilínea con códigos de país: AR / PY / UY) y bash ejecutaba el resto del Python como comandos de shell. `heredocDelimiter` (`agent-runner/tools.js`) conserva `PY` salvo que el script lo contenga; entonces usa uno único.
- **`grep` con comillas de JSON**: dentro de comillas dobles bash convertía `\$[0-9]+` (buscar montos) en `\-9+` y ejecutaría `$(…)`/backticks del patrón. Ahora comillas simples y `--`.
- **Una caída de PyPI/OSV era un rechazo permanente**: «do not retry», hueco de capacidad para el admin y presupuesto de instalación gastado. Ahora `vet_unavailable` es temporal (se puede reintentar, sin hueco, el presupuesto se devuelve); un rechazo real al lado se distingue; Detener durante la verificación es «cancelado»; en dependencias, código `vetting_unavailable`.
- **Límite de 20 requisitos del servicio remoto**: el reintento con dependencias fijadas podía superar el límite de `services/sandbox` y fallar con un 400 opaco después de verificar todo. El driver remoto declara `maxInstallRequirements: 20` y se rechaza antes con el límite real (`too_many_dependencies`).
- **`execute_python` reenviado tras un 502/503/reset**: solo se excluía el timeout de transporte; el comando podía estar corriendo y se mandaba hasta 3 veces. Ahora los comandos de ejecución solo se reintentan si el fallo prueba que no arrancó (sin capacidad, conexión rechazada, DNS); lo demás devuelve una observación honesta («puede que se haya ejecutado o no») y el turno sigue.
- **Overlay roto = chat roto para siempre**: un paquete del usuario con versión inválida o metadatos ilegibles contaba como imagen incompatible (`catalog_invalid` / mismatch sin `overlay`) y la reparación nunca corría. Ahora es `overlay` u `overlayBroken` y se repara borrando `/workspace/.sira-packages`. Las herramientas CLI prometidas se buscan fuera del workspace (un script de consola en `.sira-packages/bin` ya no tapa un binario ausente).
- **Una imagen mala apagaba la visión de todos**: un 400/415/422 degradaba el modelo 6 h en todo el proceso; una imagen corrupta, mal etiquetada o rechazada por política degradaba a todos los candidatos. Ahora un 404 degrada al instante, y un 400/415/422 solo tras fallar con dos imágenes distintas.
- Tests (registrados): `agent-runner-sandbox-review-round2.test.js` (11: 10 fallan contra el código anterior; el de capacidad comprueba que se conserva ese reintento; las 2 sondas reales con Python requieren `packaging`). Ajustados `agent-runner-office-gate` (degradación con dos imágenes) y `agent-runner-runtime-verification` (búsqueda de CLI fuera del workspace).

## Revisión profesional: computadora del chat (added 2026-10-21)

Hallazgos verificados en la revisión de #1056/#1057/#1059 y su corrección:
- **El arnés cortaba las herramientas a los 120 s** (`agent-harness/event-stream.js` compite cada llamada contra `tool.timeoutMs`, 120 s por defecto). Un `python_exec` de 120 s más el arranque del contenedor, la cola y la entrega, o una instalación (hasta 180 s por intento), se cortaban. Ahora declaran su techo real: `python_exec`/`bash_exec`/`create_document` 240 s, `run_tests`/`verify_artifact`/`describe_image` 180 s, `install_sandbox_package` 2 × el tope del instalador + 120 s.
- **Se rechazaban archivos legítimos de `outputs/`**: se validaban con las reglas de «entregable sustancial» de `create_document` (CSV de 2+ columnas, 20+ caracteres). Ahora `validateOutboxFile` comprueba integridad: no vacío, cabecera del formato (PNG/JPG…), paquete Office con `[Content_Types].xml`, PDF con `%PDF-` y `%%EOF`, JSON parseable, SVG sin scripts. Un CSV de una columna, una nota corta o una página HTML pequeña se entregan.
- **Re-subida corregida del mismo tamaño ignorada**: el staging comparaba tamaño. Ahora compara sha256, y sube los adjuntos solo en la primera llamada del turno (una edición en el sitio no se revierte en la siguiente llamada; el turno siguiente vuelve a subir).
- **Estado por turno perdido en llamadas aprobadas**: el arnés pasa una copia superficial del contexto a las llamadas que el usuario aprueba; el presupuesto de instalaciones y la caché de adjuntos vivían en propiedades no enumerables del contexto. Ahora viven en un `WeakMap` indexado por la señal de aborto del turno (compartida por referencia).
- **Ayudantes del runner secuestrables**: `/workspace/.sira-packages/bin` va primero en el PATH y el script del usuario puede escribir ahí. El detector de cambios y la sonda de tamaños/hash corren con `command -p python3 -I -s` (PATH del sistema, sin user site ni `.pth`); `cat`/`rm`/`timeout`/`find` también se resuelven por el PATH del sistema. La sonda nueva (`workspaceFileInfo`) recibe las rutas en JSON (nombres con comillas, acentos o saltos de línea son seguros).
- **Memoria acotada**: además de 10 archivos × 50 MB, como mucho 100 MB entregables por ejecución (`OUTBOX_MAX_TOTAL_BYTES`); lo demás se informa sin leerlo.
- **Driver local en producción**: el modo «aislado» del chat ya no lo acepta (falla cerrado con `local_driver_in_production`); quien quiera ejecutar en el host lo dice con `SIRAGPT_CODE_SANDBOX=host`.
- **Prueba real en cada publicación**: `verify-agent-sandbox-runtime.cjs` ejercita ahora el modo computadora con el driver real (subida a `uploads/`, bash, devolución desde `outputs/`, workspace efímero) y lo informa como `workspace` en la línea `SIRA_SANDBOX_RELEASE_OK`. Nunca bloquea el publish (la prueba previa corre en el backend anterior). Primera publicación con la prueba (`04a169924`): `"workspace":"ok"` con el driver remoto de producción.
- La misma línea informa `documentRuntime` (`verified` | `verified_newer_image` | `unverified:*` | `failed:*`): la sonda propia del agente de documentos (`verifySandboxRuntime`: paquetes prometidos en rango, sin instalaciones del usuario que los tapen, herramientas CLI prometidas) contra el driver real en un sandbox propio. Si fallara, fallaría cada turno de documentos; tampoco bloquea el publish.
- Revisado y correcto: la descarga de artefactos es `attachment` con dueño verificado (un `.html` nunca se renderiza en el origen), el agente de documentos no usa `tmp/run-*` y archiva `outputs/` al empezar su turno (sin choques con lo que entrega el chat).
- Tests (registrados): `chat-sandbox-review-fixes.test.js` (5); `chat-sandbox-computer.test.js`, `isolated-code-runner.test.js` y `sandbox-release-verification.test.js` actualizados.

## Verificación de PyPI: versiones como pip (PEP 440 completo) y malware ≠ CVE (added 2026-10-22)

`sandbox-packages/vetting.js` ahora lee versiones exactamente como `packaging` 26 (lo que usa pip moderno). Comprobado con un diferencial contra `packaging` 26.3: 17 190 casos de especificador, 6 400 ordenamientos, identidad de versión, 162 opt-ins de pre-release, 792 combinaciones de tags de wheel y 6 000 casos aleatorios, **0 diferencias**.
- **Cuarentena esquivable por ortografía (seguridad)**: las versiones se agrupaban por cómo las escribe el ARCHIVO. «1.0», «1.0.0», «v1.0» y «0!1.0» son la misma versión para PyPI y para pip (`==1.0` instala cualquiera y prefiere el wheel más específico): una cuenta secuestrada que sube hoy `pkg-1.0.0-cp312-….whl` a la «1.0» de hace dos años pasaba la cuarentena de 7 días y OSV. Ahora se agrupa por identidad PEP 440 (`canonicalVersionKey`) y la fecha es la de la subida más nueva de cualquier archivo; el pin conserva la ortografía de la primera subida.
- **PEP 440 completo** (`parseVersion`): época, «v» inicial, alpha/beta/c/pre/preview, post implícito (`1.0-1`), rev/r, dev, `+local`. Orden de `packaging` (un dev sin pre/post va antes de toda pre-release). `<V` usa `V.dev0` como límite si V no es pre-release; `>V` excluye la familia post de V (misma versión y misma pre-release), `>V.devN` empieza en `V.dev(N+1)` y `>V.postN` en `V.post(N+1).dev0`; comodines solo tras una versión de release; `~=` exige dos componentes; `===` compara la forma normalizada. Pre-releases: las habilita una cláusula (no `!=`) cuya versión es pre/dev (`specifierAllowsPrereleases`).
- **Sin fecha de subida = recién subido** (fallar cerrado; antes contaba como 1970). Un `requires-python` inválido se ignora como hace pip (`evaluateSpecifier` distingue inválido de no-coincide).
- **Tags de wheel**: exactamente los de pip para CPython 3.12 en glibc (`cp312-{cp312,abi3,none}-PLAT`, `cp3x-abi3-PLAT`, `py3x-none-PLAT|any`, `cp312-none-any`), evaluando el producto de los tags comprimidos.
- **Malware vs vulnerabilidad**: la redacción debe hacer malicioso al PAQUETE (sus versiones, wheels, la cuenta del mantenedor), no a la entrada: «an archive containing malicious symlinks», «a PDF that contains a malicious font», «allowing malicious updates via MITM», «an attacker with a compromised account», «cookie stealer via stored XSS» ya no rechazan el paquete ni lo marcan como malware. Siguen contando MAL-*, CWE-506, «Embedded Malicious Code in …», cripto-minero, backdoor, «releases of X contained malicious…», «malicious versions of…», cuenta del mantenedor comprometida.
- Tests (registrados): `sandbox-vetting-pep440.test.js` (7; los 7 fallan contra el código anterior). `sandbox-vetting-review-fixes.test.js`: `==v1.0.0` ahora elige 1.0.0 como pip (antes «no existe»).

## Revisión profesional: verificación de paquetes y runtime del sandbox (added 2026-10-21)

Hallazgos verificados en la revisión de #1054/#1058 y su corrección:
- **La versión verificada no era la instalada** (#1054): se verificaba la versión más alta subida, pero pip recibía el especificador del usuario (podía instalar una versión retirada con `==`, otra dentro de un rango, o una más vieja si la nueva no tenía wheel para el sandbox), y las dependencias se verificaban solo por nombre. Ahora `vetting.js` elige la versión como lo haría pip (wheel para CPython 3.12 en Linux glibc de la arquitectura del servidor, `requires-python`, especificador PEP 440 `== != <= >= < > ~= ===` y comodines) y el instalador (`agent-runner/tools.js`) recibe exactamente `nombre[extras]==versión`; en el reintento, cada dependencia va también fijada a su versión verificada (si choca con lo que pide el paquete se explica, `pinned_dependency_conflict`).
- **Cuarentena de versiones nuevas**: una versión debe llevar ≥ 7 días publicada (`RELEASE_MIN_AGE_DAYS`); sin pin se elige la más nueva con esa antigüedad, y un pin a una más reciente se rechaza (`release_too_new`). Un wheel añadido hace poco a una versión vieja la vuelve nueva. Es el patrón de ultralytics 8.3.41 (proyecto viejo y popular, versión secuestrada retirada en horas).
- **Caché**: aprobaciones 30 min (un aviso nuevo no espera 6 h), rechazos 6 h, nunca se cachea un veredicto sin datos de descargas; un nombre parecido a uno popular sin datos es «no disponible» (antes se condenaba y cacheaba: «scrapy» → «imita a scapy»).
- El cuerpo de la respuesta se lee dentro del timeout (un cuerpo colgado ya no cuelga la herramienta ni escapa a Stop); una respuesta paginada de OSV no puede aprobar un paquete; avisos con CWE-506 o redacción de paquete comprometido («Embedded Malicious Code», «replaced with a malicious project», cuenta del mantenedor comprometida, «stealer») cuentan como maliciosos, sin marcar redacción normal de CVE («account takeover», «session hijacking», «malicious payload»).
- **Runtime** (#1058): un paquete que el usuario instaló en el chat y que la imagen trae luego en otra versión rompía para siempre el agente de documentos de ese chat (`packages_mismatch` no reintentable). La sonda distingue esos casos (`overlay`); si son la única diferencia, borra `/workspace/.sira-packages` (se reinstala a demanda) y vuelve a comprobar. La sonda vuelve a verificar las herramientas de línea de comandos prometidas (`cli_missing`), que se perdieron al dejar de exigir el sha256 del catálogo.
- Barrido real contra PyPI/OSV con 40 paquetes populares con CVE: 0 rechazos falsos; `ultralytics==8.3.41` rechazado (retirado), un rango hasta esa versión elige la 8.3.40.
- Tests (registrados): `sandbox-vetting-review-fixes.test.js` (7); `agent-runner-runtime-verification.test.js` +2.

## Segunda revisión: computadora del chat — resultados completos y honestos (added 2026-10-22)

Hallazgos verificados en el código (cada uno con un test que falla sin la corrección):
- **Salida larga sin el final**: `truncateText` (`isolated-code-runner.js`) guardaba solo el principio (64 KB): el traceback o el resultado final, que se imprimen al último, nunca llegaban al modelo, y el corte partía caracteres UTF-8 (U+FFFD). Ahora guarda principio + final y corta en límites de carácter.
- **Observación cortada por el medio**: el bucle (`react-agent.js formatObservation`) muestra cada observación en ≤ `SIRAGPT_REACT_OBS_MAX_CHARS` (8000) y corta las más grandes por la mitad del JSON, justo donde va `stderr`. `python_exec`/`bash_exec` mandaban hasta 8000 + 4000 caracteres. `fitSandboxPayload` (`task-tools.js`) ajusta el payload bajo ese tope; si la ejecución falló, `stderr` se lleva la mayor parte.
- **Servicio ocupado o caído = «error interno»**: con el driver remoto la sesión se crea en la primera subida, así que un 429 tras la cola, un 503, un error de red o de credenciales salía como `sandbox internal error` y los adjuntos del turno se marcaban como subidos aunque no lo estuvieran. Ahora un fallo **antes** de que arranque el script es `unavailable` (`BUSY_MESSAGE` si está lleno), y el turno solo se marca como subido con la prueba (`r.staged`).
- **Archivos a medio guardar**: `validateOutboxFile` exige siempre el final de lo que sin él no abre (ZIP/Office con su directorio central, PDF `%%EOF`, SVG `</svg>`, JSON parseable). Si la ejecución se cortó (tiempo, `137`/`143`), también el de las imágenes (PNG `IEND`, JPEG `FFD9`, GIF `;`, tamaño RIFF de WebP) — en una ejecución terminada no, porque una foto copiada tal cual puede traer datos tras su marca final (motion photos) — y un formato sin final comprobable (CSV, texto, HTML…) no se entrega y se explica.
- **Archivos perdidos en silencio**: si el detector de cambios no deja informe, la sonda de tamaños falla, o `outputs/` supera el escaneo (`OUTBOX_SCAN_MAX_ENTRIES`, ahora 2000; el detector informa `capped`), el modelo recibe el motivo (`detector_failed`, `unmeasured`, `scan_capped`). Más de 5 «demasiados archivos» se resumen en una línea.
- **Adjuntos**: los que no llegan a `uploads/` (más de 8 por mensaje, más de 64 MB, más de 256 MB en total, error al cargarlos) salen en `uploadsNotCopied` y nunca en `uploads`. `loadFilesByIds({ maxBytesPerFile })` no lee un archivo que supera el tope (antes un video de 900 MB entraba entero a la memoria del backend para descartarlo). Un error transitorio al cargar ya no deja la lista vacía para todo el turno.
- **`describe_image` revertía ediciones**: volvía a escribir la subida original encima de la que el script recortó o giró en el mismo turno. Ya no la escribe una vez subidos los adjuntos del turno.
- **Memoria llamada timeout**: un KILL (137) después de un arranque lento del contenedor se contaba como timeout (se medía desde antes de crear el contenedor). Ahora cuenta el tiempo del script, y un 137 antes del límite avisa que casi siempre es falta de memoria.
- **Selector de herramientas**: podía quitar `install_sandbox_package` y dejar `python_exec`, cuyo consejo ante `ModuleNotFoundError` es llamarla (`unknown_tool`). Ahora se queda siempre que quede `python_exec` o `bash_exec`, y `bash_exec`/`install_sandbox_package`/`describe_image` cuentan como código.
- **Timeout del arnés sin freno**: perder la carrera contra `timeoutMs` no detenía la herramienta: seguía, entregaba archivos tarde y un reintento corría a la vez. Las herramientas con `abortOnTimeout: true` (`python_exec`, `bash_exec`, `install_sandbox_package`, `describe_image`) reciben `ctx.callSignal`, que se aborta en su timeout y en Detener. `ctx.signal` sigue siendo la señal del turno (el estado por turno se indexa con ella).
- Tests (registrados): `chat-sandbox-review-round2.test.js` (14; los 14 fallan contra el código anterior). Ajustados `chat-sandbox-computer.test.js` y `chat-sandbox-review-fixes.test.js` (el stub devuelve `staged` como el runner real; los fixtures de PNG/ZIP son archivos completos).

## Errores del registro de producción (added 2026-10-26)

Triage del log de producción del 2026-10-26, reconciliado con #1103/#1104 (otra sesión sobre el
mismo log). `backend/tests/production-log-errors.test.js`: 8 tests; los 7 de arreglos fallan contra
`production-main` y el 8.º es la guarda de lo que ya hizo #1103.
- **Log con el modelo entero**: «rlhf-phase3 done» imprimía el reward model completo (1536 pesos).
  `jobs/rlhf-phase3.js` devuelve un resumen del entrenamiento (`summarizeTrainResult`: métricas,
  versión, `model.dim`). Todas las líneas `[system-cron] … done:` pasan por
  `utils/compact-log-json.js`: los resultados chicos quedan idénticos a `JSON.stringify` y los arrays
  largos, objetos anchos y textos largos se resumen, con la línea ≤ 2000 caracteres. La guarda de
  pesos que agregó #1103 en `system-cron` se conserva antes de compactar.
- **Consolidación nocturna de memoria `llm_not_json`**: mandaba toda la bóveda (hasta 400 entradas)
  en UNA llamada y el JSON salía cortado. Ahora va por tandas del mismo tema (`batchEntries`: ≤ 60
  entradas y ≤ 9000 caracteres; `max_tokens` 8000, el valor de #1103). Cada propuesta se valida
  fail-closed contra su tanda; una tanda fallida no toca sus entradas y la pasada queda `partial`,
  así que se reintenta la noche siguiente aunque nada cambie. Se conserva lo de #1103: reintento sin
  `response_format` y lectura de `reasoning_content`/`reasoning` (`replyText`). El diagnóstico de una
  respuesta inservible registra proveedor, `finish_reason` y tamaño, nunca el texto.
- **Respuesta inservible = siguiente proveedor**: `createFailoverClient`
  (`doc-agent/llm-runtime.js`) acepta `accept(response)` por llamada (no llega al SDK). Una respuesta
  vacía o cortada pasa al siguiente candidato sin degradar al que respondió; si ninguno sirve,
  devuelve la primera para diagnosticar. La degradación saca al candidato que falló por identidad
  (la corrección de #1103).
- **Búsqueda web en 0**: DuckDuckGo responde a la IP del servidor con su página anti-bots (a menudo
  HTTP 202) y se leía como «0 resultados, ok». Ahora es `blocked` (se conservan las respuestas
  instantáneas si las hubo), y un proveedor bloqueado descansa 10 min (`blocked_cooldown` en
  `attempts`) en lugar de sumar su latencia a cada búsqueda.
- **Ya resuelto por #1103/#1104, sin cambios aquí**: modelo de memoria por defecto sin saldo
  (`memory-llm-client`: primero los proveedores con saldo), SearXNG (parsea el HTML de una instancia
  pública; la página «Security check» da `[]`) y las líneas de Codex sin saldo (pausa de 6 h y un
  aviso por clave).

Lo que NO es código (requiere a Luis): sin saldo en DeepSeek, Anthropic, OpenRouter, Cerebras y
OpenAI; «Billing verification failed» en el proveedor Meta; solo xAI respondió. La búsqueda web
fiable necesita `BRAVE_SEARCH_API_KEY` o un SearXNG propio en `SEARXNG_BASE_URL`. Los 404 a
`/api/.env`, `…/proc/self/environ` o `/api/graphql` son escáneres de bots (la respuesta es
correcta). Los `[slow-query] raw.$queryRaw` de ~2,5–3 s (sondas `SELECT 1`, esporádicos tras
inactividad) apuntan a latencia de conexión con la base de datos; hay que mirar el servidor.

## Fidelidad al modelo elegido — tareas agénticas (added 2026-10-27)

Pedido de Luis: el modelo que elige el usuario ejecuta todo el proceso visible, sin sustitutos
silenciosos (AGENTS.md §13, I12). Una investigación encontró 23 puntos donde otra parte del pedido
corría con otro modelo; se corrigen por PRs según severidad. Decisión de Luis: memoria, compactación
y jueces de intención quedan como procesos internos; la respuesta, las herramientas, los documentos
y las imágenes usan el modelo elegido. Este PR cubre las tareas agénticas
(`agents/agent-task-runner.js`, `agents/task-contract-resolver.js`, `ai-service.js`).
- **Detección del proveedor** (`detectAgentRuntimeProvider`): para un id pelado usa primero la
  inferencia del chat (`ai/provider-inference.js`):
  - `claude-*` → Anthropic, con el cliente que usan el chat y el doc-agent
    (`createAnthropicStreamingClient`). Antes no se detectaba y un Claude elegido corría en
    DeepSeek (prod 2026-10-07).
  - `gpt-oss-*` y `llama-3.*` → Cerebras (FlashGPT). `gpt-oss-120b` se tomaba por OpenAI.
  - `*-versatile` → Groq.
  - Los slugs siguen yendo a OpenRouter.
  - Mistral, Custom (SiraGPT Mini) y los ids desconocidos no tienen runtime de tareas.
- **Un modelo elegido nunca corre con un sustituto.** `resolveAgentRuntimeClient(profile,
  { pinned: true })` no recorre la escalera DeepSeek → OpenRouter → OpenAI. Si no hay conexión
  (`unavailable: 'no_key'` o `'unsupported'`), la tarea termina al inicio del run:
  - Mensaje de `billing-failover.buildFailureMessage({ reason: 'unconfigured' })`: «… su conexión
    no está configurada. No cambié de modelo…».
  - `stoppedReason` `model_error: E_PROVIDER <causa>`, estado `failed`, ningún modelo llamado.
  - Los llamadores internos (sin `modelPinned`: telegram, batch, codex-runs) conservan el
    sustituto y la escalera.
- **El contrato de la tarea lo resuelve el modelo elegido.** `resolveTaskContract({ model,
  provider, pinned: true })` y `pickResolverRuntime` usan exactamente ese cliente y ese modelo:
  Pro sigue siendo Pro y no hay escalera OpenAI/DeepSeek/Cerebras/Gemini. Sin cliente se usa el
  contrato heurístico, que es código local.
- **La respuesta de rescate sobre un adjunto la escribe el modelo elegido**
  (`buildLlmAttachmentRecoveryAnswer({ pinnedRuntime })`), no gpt-4o-mini → Gemini → OpenRouter.
  Los opt-outs `AGENT_TASK_LLM_RECOVERY` siguen igual.
- **Imágenes:**
  - `describeAttachedImages(files, text, { provider, model, pinned, detailed })`: si el modelo
    elegido ve imágenes, las describe él.
  - Un modelo solo-texto no puede leer píxeles: las lee un modelo de visión y la línea de tiempo
    lo dice con el texto del chat, «X no ve imágenes: las lee Y» (`visionSwitchLabel`, checkpoint
    `vision_switch`). Lo mismo en la ruta de imagen sola.
- Tests: `backend/tests/agent-task-model-fidelity.test.js` (4) y
  `agent-task-pinned-model.test.js` (+4: E_PROVIDER sin sustituto con id no soportado y sin clave,
  llamadores internos conservan el sustituto, el contrato se resuelve con el modelo elegido). Los
  9 tests de comportamiento nuevo fallan con el código anterior. Actualizados
  `agent-task-runner-classify` y `agent-task-runner-remapped-runner-spec` (usaban Claude como «id
  sin runtime»).
- Pendiente (PRs siguientes):
  - Pasos secundarios del chat: rama de artefactos (gpt-4o-mini), contexto de herramientas
    (`self_rag_answer`, `describe_image`, RAG), recuperación de adjuntos sin `pinned` y
    DeepSeek → OpenRouter silencioso.
  - Documentos: redactores del pipeline, edición source-preserving, vision ladder. El AgentRunner
    (`doc-agent/llm-runtime.js` LADDER) no acepta Cerebras/Groq como modelo fijado: una tarea de
    documento con FlashGPT `llama-3.*` termina con un `E_PROVIDER` honesto, donde antes corría en
    DeepSeek en silencio (`gpt-oss-120b` ya fallaba antes, porque iba a OpenAI).
  - figma y gráficos: el front debe enviar el modelo (`lib/chat-context-integrated.tsx`, UI-lock
    autorizado por Luis).
  - Sub-agentes de codex: heredar `run.model`.

## Transcripción masiva — pool de proveedores STT (added 2026-11-05)

Pedido de Luis: «si le cargamos 100 videos de 10 horas sea capaz de transcribirlo sin
problema… con un motor extremadamente potente». Investigación previa (dos informes web del
2026-11-05, offline aquí): para español los líderes son ElevenLabs Scribe v2 y AssemblyAI
Universal-3.5 Pro (≈ 3,2–3,9 % WER, hablantes incluidos, ≈ $220–230 por 1 000 h); Mistral
Voxtral Mini Transcribe V2 es el más barato con hablantes ($180/1 000 h, 3 h por petición);
Groq turbo el más barato a secas ($40/1 000 h, sin hablantes, 25 MB, ≥ 9 h de reloj por su
cuota de segundos de audio por hora); Deepgram Nova-3 el más rápido (≈ 550× tiempo real,
2 GB por archivo, 50 concurrentes) pero el más débil en español; OpenAI retira whisper-1 y
gpt-4o-transcribe el 2027-02-26. En CPU sola (la Lenovo) NO se alcanzan 1 000 h en < 24 h con
ningún motor de calidad (whisper.cpp turbo ≈ 0,8–1,3× tiempo real; Parakeet-TDT int8 10–30×):
la potencia viene de la nube en pool. Este PR es el motor (PR1); la carga directa a R2 y la
extracción de audio en el navegador son el PR2; los entregables por lote, el PR3.
- **`backend/src/services/transcription-governor.js`** (nuevo): admisión por proveedor para
  TODO el proceso. Cada petición de nube de cada trabajo (colas larga y corta, dictado, clips de
  enlaces, `transcribe_audio`) toma un permiso FIFO y abortable: tope en vuelo
  (`TRANSCRIBE_<PROVEEDOR>_IN_FLIGHT`, defaults por la concurrencia publicada de cada plan),
  RPM y segundos de audio por hora opcionales (ventanas deslizantes). Un 429 pausa al proveedor
  el Retry-After (15 s sin pista, tope 30 min) para todos y parte a la mitad el tope efectivo
  (una vez por ráfaga); cada minuto limpio devuelve una plaza (AIMD). `capacity()` dice si un
  proveedor puede tomar un tramo AHORA; `snapshot()` solo números. Singleton por proceso; un
  `options.env` inyectado (tests) tiene gobernador propio en su reloj (`now`/`sleep`), y un
  sleep falso que no mueve el reloj da la espera por servida (nunca gira).
- **Motor** (`audio-transcriber.js`): `callRung` toma el permiso antes de cada petición de
  nube; el veredicto `rate_limit` avisa al gobernador. `TRANSCRIBE_SCHEDULING=spread`
  (default): un peldaño de nube sin plaza libre AHORA se intenta después del siguiente con
  plaza (`rungOrderFor`; `isLastLiveRung` respeta el orden del tramo); con plaza en el primero
  es idéntico a la escalera; con todos saturados espera al primero; whisper.cpp nunca adelanta a
  un proveedor pagado solo ocupado. `ladder` restaura la espera estricta. Admisión:
  `TRANSCRIBE_CONCURRENCY` (plazas compartidas, 2) + pool `TRANSCRIBE_CLOUD_CONCURRENCY` (6)
  para trabajos con un peldaño de nube usable (`cloudCapable`); whisper.cpp de todos los
  trabajos largos acotado por `TRANSCRIBE_LOCAL_PARALLEL_TOTAL` (2; las plazas corta e
  interactiva conservan las suyas). `TRANSCRIBE_CLOUD_PARALLEL` hasta 16.
- **Peldaños**: orden por defecto `elevenlabs, assemblyai, openai, groq, deepgram, xai, meta,
  local` (solo corren los que tienen clave; `mistral` opt-in). ElevenLabs Scribe pasa a primera
  pasada cuando está en el orden (`scribe_v2`, `diarize` on, keyterms opt-in por recargo);
  `escalationRungs` nunca lo repite. Adaptadores nuevos `stt-providers/assemblyai.js`
  (`/v2/upload` → `/v2/transcript` → sondeo con backoff; ms → s; `utterances` con hablante) y
  `stt-providers/deepgram.js` (`/v1/listen` con `diarize`, `utterances`, `smart_format`,
  `mip_opt_out=true`, detección o `multi`); ambos devuelven errores con `status` + `headers`
  para los clasificadores del motor. Mistral Voxtral por `stt-providers/mistral.js` (multipart
  propio; ver ronda 2). Claves nuevas en
  Admin → Conexiones (backend: `assemblyai`, `deepgram` en `PROVIDER_ENV_MAP`, sondas y
  etiquetas; el desplegable del front sigue bajo UI lock).
- **Cola** (`media-transcription-queue.js`): `SIRAGPT_MEDIA_CONCURRENCY` (piso 2) y
  autoescalado hasta `SIRAGPT_MEDIA_MAX_CONCURRENCY` (8) mientras haya grabaciones esperando y
  `cloudCapacityAvailable()`; sin capacidad de nube vuelve al piso al instante
  (`nextMediaAutoscalerTarget`, puro; `createMediaAutoscalerTick` sube primero el tope global de
  la cola). Las descargas de R2 van a `SIRAGPT_MEDIA_SCRATCH_DIR` (`<UPLOAD_DIR>/.media-scratch`)
  y se barren las de > 24 h. Lotes de 100 (`SIRAGPT_MEDIA_BATCH_MAX`); `processing-status` hasta
  200 ids. El reporte de capacidades (`GET /api/admin/transcription-capabilities`) añade
  `stt.pool` (scheduling + límites/estado por proveedor).
- Tests (registrados): `transcription-governor` (6), `transcription-provider-pool` (8),
  `stt-providers` (6), `media-queue-autoscaler` (6); actualizados `audio-transcriber-ladder`,
  `audio-transcriber`, `attachments-transcription-image-fallback` (orden), `audio-transcriber-
  quality-loop` (scribe_v2), `audio-transcriber-rate-limit` (tras agotar reintentos, el
  siguiente tramo espera la pausa del gobernador), `media-batch` (101/100).
- **Ronda 2 (revisión adversarial con 3 lentes + verificadores)**: (1) el permiso del
  gobernador se toma en `transcribeCloudFile`, el único punto por el que pasa TODA petición de
  nube (tramos, segundas opiniones, clips cortos, dictado, clips de enlaces,
  `transcribeCloud`): antes los clips cortos y la ruta de un solo proveedor saltaban el
  gobernador y no reportaban sus 429. (2) Esperas acotadas: `acquire(provider, { maxWaitMs,
  priority })` → `GovernorError` (`governor_busy` / `governor_paused` /
  `governor_wait_timeout`, `isGovernorError`, nunca con forma de abort); el ladder usa
  `slotWaitMs` (= `TRANSCRIBE_RATE_LIMIT_MAX_WAIT_MS`; plaza corta 60 s, interactiva 10 s) salvo
  el último peldaño vivo (`Infinity`) y trata «busy» como democión sin contar fallo; antes un
  proveedor pausado 30 min por otro trabajo retenía cada tramo 30 min. Una segunda opinión
  (`obtainHypothesis`) pide `maxWaitMs: 0` → `skipped`. Prioridad por plaza interactiva 2 ·
  corta 1 · lote 0. (3) `reviewPlan` considera segunda opinión también los peldaños ANTES del
  productor (spread pudo saltarlos por ocupados); `rungOrderFor` sin ningún peldaño con plaza
  devuelve el orden configurado. (4) Admisión: una plaza reservada (corta/interactiva) antes
  que el pool de nube; `localWholeFileAnswer` toma los permisos compartidos de whisper.cpp
  (salvo plazas reservadas; se libera en `finally`). (5) `cloudUsable()` (clave sin cuarentena y
  sin pausa; un pool lleno con nuestro tráfico cuenta) alimenta el autoescalado, no
  `cloudCapacityAvailable`. (6) Dictado de pago / gratis con nube: `dictationLadderOptions`
  devuelve el orden compartido SIN `elevenlabs` (la ruta ya probó Scribe con su
  sub-presupuesto). (7) Adaptadores: `stt-providers/http-shared.js` `boundedSignal` → un tope
  agotado es `ETIMEDOUT` (no «aborted», que el motor leía como cancelación del usuario);
  `stt-providers/mistral.js` (multipart documentado por Mistral, en vez del SDK de OpenAI;
  `TRANSCRIBE_MISTRAL_DIARIZE`); AssemblyAI sondea con reintento transitorio (nunca re-sube) y
  usa la pista de idioma en clips < 50 s; `cloudSegmentTimeoutMs` honra
  `TRANSCRIBE_CLOUD_TIMEOUT_MS` explícito para todos y `rung.requestTimeoutMs` (AssemblyAI
  máx(300 s, 90 s + 1 s/s)). (8) ElevenLabs: keyterms saneados al contrato de la API; un 401
  `quota_exceeded` es saldo, no clave. Sonda de Deepgram en `/v1/auth/token`. Tests: +7 en
  `transcription-provider-pool` (14), +2 en `transcription-governor` (8), +4 en `stt-providers`
  (10); `transcription-capabilities` actualizado (dictado sin Scribe).
- **Decisiones de Luis pendientes**: financiar/pegar claves (ElevenLabs STT ya en prod — y con
  ella Scribe v2 pasa a ser la primera pasada de PAGO de toda grabación, ≈ $0,22/h;
  AssemblyAI, Deepgram, Mistral nuevas); si no quiere gastar aún, `TRANSCRIBE_PROVIDERS=openai,
  groq,xai,local` restaura el comportamiento previo. GPU en la Lenovo (RTX 4070/5070 Ti 16 GB)
  para un peldaño local Parakeet-TDT que sí alcance 1 000 h/día sin nube. Benchmark propio de
  2–3 h de audio LatAm antes de fijar el orden definitivo.

## Carga rápida — audio extraído en el navegador + subidas en paralelo (added 2026-11-05)

PR2 del pedido «carga extremadamente rápida, como WhatsApp». Lo que hace instantánea una subida
no es la red: es no subir el video. Solo lógica (UI lock re-baselineado para los archivos de
lógica tocados: `components/chat-interface-enhanced.tsx` (bucle de subida), `lib/api.ts`,
`lib/attachment-ingest.ts`, `lib/composer/resumable-upload.ts`); sin cambios visuales.
- **`lib/media/client-audio-extract.ts`**: extracción en el navegador con mediabunny 1.65.2
  (MPL-2.0, permitida por `scripts/oss-license-policy.js`; `import("mediabunny")` dinámico, nada
  se carga hasta adjuntar un medio). Tiers: `opus` (WebCodecs → Opus 16 kHz mono 24 kbps en Ogg;
  10 h ≈ 108 MB), `copy` (sin codificador Opus: la pista de audio tal cual a m4a/mp3/ogg/flac/wav/
  mka, descartando el video) y `none` (se sube el original). Verificación antes de reemplazar:
  la salida tiene pista de audio legible, ganancia ≥ 10 %, duración igual a la fuente
  (± 1,5 s / 0,5 %). Solo la pista de audio principal (`tracks: 'primary'`). Sube el original
  si el audio empieza > 0,1 s después del video (`audio_offset`) o si la pista es silencio
  (pico < −50 dBFS medido en `process`, `silent_audio`: el servidor necesita el video para
  subtítulos y texto en pantalla). Un video de menos de 20 min conserva el original sea cual sea
  su tamaño (`short_video`, `NEXT_PUBLIC_CLIENT_AUDIO_EXTRACT_MIN_VIDEO_MINUTES`): un clip se mira
  tanto como se escucha, y las clases y reuniones largas, el objetivo, quedan muy por encima.
  Varias pistas cuya elección importa (idiomas distintos, comentario, audiodescripción) también
  suben el original (`multiple_audio_tracks`): el servidor elige con la pista de idioma que da el
  usuario; pistas sin idioma (micrófono + escritorio de OBS) sí se extraen. La
  copia de pista (`copy`) no mide silencio; la de AAC escribe con `fastStart: false` (con
  «in-memory» el muxer retenía los buffers de lectura de la fuente: ≈ el video entero en RAM).
  La duración de la fuente sale solo de los metadatos (calcularla lee el archivo entero); sin
  ella, la regla de 20 min usa la duración leída de la salida, y la conversión no usa el
  `onProgress` de mediabunny (que la calcularía leyendo el archivo entero antes de convertir): el
  progreso es la parte del archivo leída (`followReads`, eventos `read` de la fuente, cada 1 % y
  al menos una vez por segundo, así el vigilante de 60 s la ve viva). El sondeo se cancela al
  instante (✕ libera la entrada), y la conversión también: el ✕ la cancela y libera la entrada,
  lo que rechaza las lecturas en vuelo. Abort real, también durante `Conversion.init`. Gate
  puro `planAudioExtraction` (video ≥ 100 MB, audio ≥ 32 MB); el interruptor
  `NEXT_PUBLIC_CLIENT_AUDIO_EXTRACT` se lee con un acceso literal (`BUILD_ENV`): Next solo
  inyecta así las `NEXT_PUBLIC_*` en el navegador. `extractedFileName` («Clase 3.mp4» →
  «Clase 3.audio.ogg»), `clientExtractedMetadata`. Seam `loadMediabunny` para tests.
- **`lib/media/prepare-upload-media.ts`**: orquestación pura por sub-tanda (extractor inyectable,
  señal por archivo, progreso 0–1, outcome por índice); lo que falla o se cancela se sube
  original; la alineación archivo ↔ chip nunca cambia. Un limitador para toda la pestaña
  (`sharedExtractionLimiter`, 1–2 según núcleos) acota las extracciones de todas las sub-tandas,
  drops y reintentos. Un vigilante abandona una extracción sin progreso en 60 s (`stalled`: se
  sube el original) y una cancelada que no se detiene suelta su lugar a los 5 s.
- **Partes en vuelo** (`lib/composer/resumable-upload.ts`): como mucho 4 sumando todas las subidas
  (`CHUNKED_UPLOAD_TOTAL_PARTS`, semáforo `createSlotLimiter` de `upload-scheduler.ts`): en
  HTTP/1.1 dos archivos × 3 partes ocupaban los 6 sockets del origen y el chat esperaba.
- **`lib/media/extracted-source-memory.ts`**: los videos cuyo audio extraído ya se subió
  (`name|size|lastModified`, 24 h, máx. 200, en `localStorage` y en memoria si está bloqueado).
  Re-adjuntar uno sube el video completo (`reattached_original`): es el remedio que dan los
  mensajes del servidor. El compositor lo recuerda solo cuando la subida del audio terminó bien,
  así quitar un chip y volver a ponerlo antes sigue extrayendo.
- **`lib/composer/upload-scheduler.ts`**: cola FIFO con N en vuelo (`runUploadQueue`,
  `NEXT_PUBLIC_COMPOSER_PARALLEL_UPLOADS` = 2), cancel por trabajo (pendiente nunca arranca,
  en curso se aborta y se da por cancelado al instante) y global, resultados en orden de entrada.
- **Compositor** (`handleAndUploadFiles`): el bucle serial `for (chunkIndex…)` pasa a
  `processChunk` + `runUploadQueue`; dentro de cada sub-tanda, `prepareMediaForUpload` extrae
  antes de subir (la extracción ocupa el primer 40 % del progreso del chip,
  `EXTRACTION_PROGRESS_SHARE`; el ✕ del chip aborta extracción y subida con el mismo
  `chunkAbort`). El archivo extraído viaja por el camino de siempre (chunked ≥ 32 MB o
  multipart) con `clientExtracted` (init del chunked; en el multipart un arreglo alineado con
  las partes, así dos archivos con el mismo nombre no se cruzan). El audio extraído no se
  reanuda tras recargar (`resume: false`: otra codificación tiene otros números de serie Ogg), y
  sin almacén de reanudación una pausa dice «vuelve a adjuntar el archivo» sin prometer que
  «continuará donde quedó» (`RESTART_MESSAGES`). El progreso de la extracción llega a React solo
  cuando sube un punto entero.
- **Tope**: `MAX_MEDIA_FILES_PER_MESSAGE = 100` (`lib/attachment-ingest.ts`), igual que
  `SIRAGPT_MEDIA_BATCH_MAX`.
- **Backend**: `services/client-extracted-metadata.js` (normalizador estricto: tier, nombre,
  tamaño, tipo, códec, duración acotados; nunca lanza); `routes/files.js` lo lee en
  `POST /upload/chunked/init` (viaja en la sesión, `chunked-upload-store`) y en `POST /upload`
  (por índice; el mapa por nombre solo para pestañas viejas) y lo guarda en
  `DocumentAnalysis.metadata.clientExtracted` con `archiveMediaExpander.mergeAnalysisMetadata`.
  El trabajo de transcripción guarda `sourceName` (el nombre de lo que subió el usuario) de todo
  audio extraído, también de un audio re-codificado («Entrevista.mp3»), y marca `sourceMedia:
  'video'` cuando la fuente era video (`readMediaAnalysisInfo` + `isExtractedFromVideo`: por el tipo, o por
  la extensión cuando el navegador no dio tipo, como un `.mkv` vacío o `application/octet-stream`;
  un tipo `audio/*` gana), también en una corrección de tramo
  (`spliceRefinedRange` los conserva); `isVideoRow` lo respeta (los subtítulos automáticos
  siguen) y los entregables llevan el nombre de la fuente, no «Clase 3.audio.ogg»: la
  transcripción y también la traducción y el análisis (`mediaRowsForAnalysis` renombra las filas
  con o sin tramo; la entrega durable lo llama siempre). También el texto: el mensaje de la entrega,
  su notificación y el título de un chat re-creado (la entrega renombra las filas con el
  `sourceName` de la transcripción), y en el turno la etiqueta y el progreso, el hand-off, los
  `fileNames` del registro (la línea «Detuve…») y la vista previa (`loadPresentedNames` lee
  `clientExtracted` de la subida en una consulta; `presentRows`). Una grabación que falló o sigue en
  cola cuando cierra la entrega conserva el nombre que el runner guardó (`record.fileNames`), y las
  herramientas del chat (`transcript_lookup`, `retranscribe_range`, `rename_speaker`) también nombran y
  encuentran lo que se subió (`presentedRows`). Una corrección por nombre encuentra la grabación por
  lo que subió el usuario («revisa el minuto 12 de Clase 3»; `pickRowByName` ignora el «.audio» de la
  extracción y compara el nombre entero: «Clase 10» nunca es «Clase 1», y «clase2.mp4» responde a «la
  clase 2»). Si el audio de un video no
  tiene voz, el fallo es final y lo explica (`extracted_audio_no_speech`: subtítulos y texto en
  pantalla quedaron en el video; «vuelve a adjuntar el mismo video: esta vez se sube completo»).
  Las herramientas de cuadros sobre un video del que solo se subió el audio dicen eso y el mismo
  remedio (`MEDIA_ORIGINAL_NOT_UPLOADED`) en vez de «no encontrado».
  La entrega durable admite 500 archivos (`MAX_FILES`; antes 50, por debajo del lote de 100), y
  el seguimiento del compositor reconoce el lote de 100 (`resolveMediaFollowupFiles`).
- Tests: `tests/lib/upload-scheduler.test.ts` (6), `tests/lib/client-audio-extract.test.ts` (14),
  `tests/lib/prepare-upload-media.test.ts` (7), `tests/lib/extracted-source-memory.test.ts` (4),
  `tests/chat-fast-upload-source.test.ts` (6), `tests/attachment-ingest.test.ts` (100/101),
  `backend/tests/client-extracted-metadata.test.js`, `backend/tests/client-extracted-names.test.js`
  (9: nombres en la transcripción guardada, sus archivos, la traducción y el análisis; silencio de
  un audio que no es video; corrección por nombre, progreso y vista previa),
  `backend/tests/package-test-script-paths.test.js`
  (cada ruta del script `npm test` existe), casos nuevos en `media-transcript-artifacts`,
  `media-transcript-store`, `media-delivery-store`, `chunked-upload-resumable` y
  `chat-composer-files`.
- **Pendiente (PR2b, requiere R2 en producción)**: multipart directo a R2 desde el navegador
  (`createR2MultipartTransport` sobre `ResumableUploadTransport`, firmante con
  `requestChecksumCalculation: 'WHEN_REQUIRED'`, CORS con `ExposeHeaders: ETag`, lifecycle
  `AbortIncompleteMultipartUpload` 1 día) y lectura por rangos en el worker. Hoy producción no
  pasa `R2_*` al backend. También: validación real en Safari/Firefox (WebCodecs Opus), cola de
  extracción persistente entre recargas (IndexedDB). mediabunny no lee pistas de subtítulos de
  entrada, así que un video ≥ 100 MB con subtítulos incrustados pierde su contraste de
  subtítulos (los videos con pista en silencio sí suben originales). Un video largo con música
  pero sin voz, o al que luego se le piden cuadros, necesita el original: se consigue
  re-adjuntándolo. Una opción visible por archivo («subir el original») o subir el video en
  segundo plano tras el audio es UI, decisión de Luis.

### Entregables profesionales por lote (PR3), fidelidad de nombre extraído y ajustes del pool STT (2026-11-11)

- **Paquete ZIP por lote e índice maestro (`backend/src/services/media-transcript-artifacts.js`, `media-delivery.js`, `media-delivery-store.js`, `media-handoff.js`, `agents/agent-task-runner.js`)**:
  - Completa el **PR3** pendiente de transcripciones por lote sin añadir dependencias nuevas (usa `pizzip` ya instalado).
  - Genera `Transcripciones (N archivos).zip` (`application/zip`) automáticamente a partir de `BATCH_ZIP_THRESHOLD = 5` archivos listos/parciales, cuando el usuario pide paquete/archivos separados (`wantsZip`), o cuando hay `> 20` archivos con subtítulos (`SUBTITLE_FILE_CAP`).
  - Incluye `00-INDICE.md` y `00-INDICE.csv` (UTF-8 con BOM `\uFEFF` para Excel) con estado honesto de **todo** el lote (`allRows`: completos, parciales, con incidencia y pendientes, duración, idioma, palabras, hablantes, cobertura, calidad y tramos dudosos/faltantes), `txt/<NN> - <Nombre>.txt` individual por grabación, `srt/` y `vtt/` para todos los videos del lote y para los 25–100 archivos cuando se piden subtítulos (eliminando la pérdida a partir del archivo 21 sin inundar las tarjetas sueltas del chat), y `subtitulos-incrustados/` cuando hay pista embebida.
  - Soporta solicitud dual `Word y PDF` (`alsoPdf: true` conserva `docx` + añade `pdf`) y protege a Pandoc/`docx` frente a OOM en lotes masivos (`MAX_COMBINED_DOC_MARKDOWN_CHARS = 1_200_000`) generando un documento compacto de índice + extractos mientras el texto íntegro queda en TXT y ZIP; carga de sidecars acotada en paralelo (`8` a la vez).
- **Fidelidad de `sourceName` / `sourceMedia` sin fugas `.audio.ogg` y mejoras del pool STT**:
  - `media-transcription-queue.js` + `media-transcript-store.js` + `media-batch.js` + `media-delivery.js`: preserva `sourceMedia: 'audio'` + `sourceName` también cuando el navegador recodifica audios grandes (`≥ 32 MB`, p. ej. `Entrevista.wav` → `.audio.ogg`) sin tratarlos como video ni disparar `extracted_audio_no_speech`, e hidrata `DocumentAnalysis.metadata.clientExtracted` en lote (`hydrateClientExtractedRows`) para que progreso, hand-off, vista previa (`buildTranscriptChatPreview`), título del chat, mensaje de entrega (acotado para lotes `> 30` sin ocultar incidencias) y notificaciones muestren siempre el nombre real.
  - `transcription-governor.js`: reprograma el despertar cuando entra un waiter interactivo con `maxWaitMs` menor que el sleep de lote en curso (`wakeSeq`), evitando bloqueos de dictado.
  - `audio-transcriber.js` + `stt-providers/{assemblyai,deepgram,mistral}.js`: propaga `hints.speakers` (`speakers_expected` en AssemblyAI, `numSpeakers` en ElevenLabs Scribe) y `hints.verbatim` (`disfluencies: true` en AssemblyAI), preserva `confidence` promediada al agrupar palabras en AssemblyAI/Deepgram, clasifica `mistral`/`voxtral` como motor cloud (`Mistral`) y verifica `signal.aborted` antes de leer disco; `media-delivery.js` respeta `model.pinned` en análisis/traducción diferida (`AGENTS.md` §13) y `transcription-document-fast-path.js` usa copia temporal UUID con limpieza en `finally`.

## Detener y seguimientos durante una transcripción en segundo plano (added 2026-11-05)

Pedido de Luis con captura: tras «te aviso aquí cuando termine», Detener quedaba gris y un mensaje
nuevo esperaba hasta 4 min y terminaba en una segunda entrega.
- **Detener** (`components/chat-interface-enhanced.tsx`): `hasPendingMediaDelivery` (memo de
  `pendingMediaDeliveries`, no se recalcula durante un stream) mantiene `isStopButtonVisible`;
  `isForegroundWorkRunning` (lo mismo sin la entrega) alimenta el ícono de la computadora. Si solo
  queda la entrega, Detener llama `apiClient.cancelMediaDeliveries` y vuelve a leer el chat. Enviar
  no se encola por la entrega (`isBusy` no la incluye). Mientras corre la cancelación, el disco de
  Detener muestra su spinner (`cancellingDeliveryChatId` → `pendingStop`). Toasts: «Sigo
  transcribiendo…» para un hand-off, «Anotado…» para un seguimiento.
- **Servidor**: `POST /api/media-deliveries/cancel` `{ chatId, deliveryIds?, fileIds? }` (auth + CSRF,
  solo entregas del usuario). Con ids, detiene también toda entrega abierta del chat con la misma
  tarea o los mismos archivos: dos enlaces en un turno son dos entregas y el hand-off nombra solo la
  primera (el compositor manda los `sourceFileIds` de los pendientes). Store: estado `cancelled`; `cancel` cierra bajo el lock y, si un holder está
  entregando, deja `md_<id>.cancel`, que el holder honra antes de publicar y que `claim` cierra;
  `amend` solo con `pending`; `listActiveForChat`; `mergeDeliveryAmendment` puro; `MAX_FILES` 500.
  `cancelDelivery` publica la línea que cierra el pendiente (`source: 'media-delivery'` +
  `mediaDelivery` + `deliveryKind: 'cancelled'`, sin `servedBy`) ANTES de cerrar el registro, bajo
  el lock (`beforeClose`): un corte entre ambos pasos deja un registro cuyo siguiente intento
  encuentra esa línea y no publica nada más. Luego detiene los trabajos de los archivos que ninguna
  otra entrega abierta necesita (`cancelUnneededMediaJobs`). Un fallo definitivo publica otra
  línea (`'failed'`). La marca `.cancel` se escribe bajo el lock antes de la línea: un reinicio
  entre la línea y el cierre deja una entrega detenida (el seguimiento recibe `cancelled`, y el
  barrido la cierra con su línea y detiene los trabajos), nunca una abierta. Un «Detener» sobre una
  entrega ya cerrada sin línea en el chat (un post fallido, o un fallo de antes de que hubiera
  línea) la publica ahora y el pendiente se cierra. El holder de una entrega vigila la marca cada
  2 s y aborta el análisis o la traducción en curso (`signal` en `analyze` → `translateMediaBatch`
  / `analyzeMediaBatch`): «Detener» no sigue pagando cada fragmento ni retiene la compuerta de
  entregas. Una corrección de tramo detenida detiene su trabajo (`refines` en
  `cancelMediaTranscription`: el job `refineJobIdFor` en espera se quita y el que corre se aborta;
  la transcripción guardada no cambia).
- **Cola**: `cancelMediaTranscription` quita el trabajo en espera y aborta el que corre
  (`media_cancelled`, sin reintento, conserva checkpoints); otro proceso lo ve en su chequeo de
  propiedad. La fila queda `failed` + `CANCELLED_NOTE`: la recuperación de 60 s no la toca y
  `waitForMediaBatch` la reencola cuando se pide de nuevo (`isUserCancelledRow`). Un trabajo que
  llega a una fila detenida no corre. Una fila que ya había fallado (DRM, sin audio) conserva su
  motivo y no se reencola. Un reintento transitorio o un apagado en otro worker nunca borra la
  nota de Detener (`writeUnlessStopped`, escritura condicional). Pedirla de nuevo reemplaza un
  trabajo detenido que sobrevivió (un corte de Redis). Abortar solo una corrección de tramo deja
  la fila escrita (un reintento de huecos que esperaba detrás vuelve a `ready` + nota parcial).
  El chip muestra «Transcripción detenida» sin guardarlo como terminal y lo vuelve a leer (15 s,
  luego 30 s, 60 s y cada 2 min; tras un día detenida, cada 30 min); un chip nuevo de la grabación
  (el del mensaje que la pide de nuevo) la lee al instante, todos los chips lo siguen, y el trabajo
  retomado tiene su propia ventana de 24 h contada desde que se retomó. Detener durante la espera en línea del turno (antes del
  hand-off) también detiene esos trabajos: `claimTaskCancel` marca `cancelClaimed` en el registro
  de la tarea, así un vencimiento o un apagado no los toca.
- **Seguimientos** (`agent-task-runner.js`, antes de `step_start media_transcription`): con una
  entrega abierta que cubre esos archivos, `amendDelivery` suma traducción
  (`output.translationTarget` gana sobre el objetivo leído del goal), resumen o pregunta (solo
  entregable explícito), Word/PDF, subtítulos, rango, idioma y nombres, y también quita
  («ya no la traduzcas» → `no_translation`, «sin resumen» → `no_analysis`). «reintenta» reencola
  lo fallido y la misma entrega lo espera. Una instrucción que ninguna regla nombra («solo lo que
  dice el profesor») pide el análisis, que la responde; un «gracias», un «transcribe» repetido o
  una instrucción que las reglas sí leyeron y que ya estaba así («en Word» dos veces, «sin
  traducción» sin traducción pendiente) no. El idioma se confirma con su nombre («al catalán»).
  Un tramo en el seguimiento recorta los archivos de la transcripción solo si pide esa parte
  («solo del minuto 10 al 20», «transcribe del 10 al 20», un tramo a secas). Una pregunta o un
  resumen de un tramo lo leen solo (`output.analysisRange`; dos preguntas sobre dos momentos
  leen ambos, su extensión; una sin tramo después de una con tramo lee toda la grabación). Una
  traducción de un momento o de un tramo lo traduce solo (`output.translationRange`), y la
  traducción de un momento no suma resumen. «no lo analices» (también con «c»), «no lo quiero
  en Word» o «sin subtítulos» quitan, nunca agregan (`negatedTranscriptFormats` en
  `resolveTranscriptOutput`: también en un primer pedido). El modelo de la entrega cambia solo si
  el seguimiento pide trabajo del modelo (traducción, resumen, su tramo) o si la entrega no tenía
  ninguno: «en Word» o los nombres no cambian el modelo que debía escribir un resumen (AGENTS.md
  sección 13). «Regenerar» sobre
  un «Anotado» vuelve a leer el chat como en un hand-off. Un «Detener» que el almacén no pudo
  registrar responde 500 (`cancel_failed`, nunca «ya había terminado») y detiene igual los
  trabajos. El modelo del turno del seguimiento escribe el análisis o la traducción. Si el usuario lo
  eligió (`model.pinned`, el indicador que guarda el runner y lee `defaultAnalyze`), la entrega lo
  resuelve fijado: sin conexión falla con «X no pudo responder: su conexión no está configurada. No
  cambié de modelo…» en vez de pasar en silencio a DeepSeek u otro proveedor. Un modelo que el
  usuario no eligió, o una entrega sin modelo (enlaces, notas de voz), conserva la escalera. Responde
  `amendedMessage`/`stillRunningMessage` con `stoppedReason: 'media_delivery_amended'`
  (notificación diferida). `too_late`, `cancelled` y `busy` siguen el camino de siempre. No aplica
  a una corrección de tramo ni a un turno con otros adjuntos.
- **Análisis no pedido** (`media-batch.wantsMediaAnalysis`): un pedido de transcripción («transcribe…»,
  «la transcripción», «subtítulos») solo suma un análisis con un entregable explícito (resumen, acta,
  capítulos, puntos clave, comparar, extraer, decisiones, próximos pasos…) o una pregunta real sobre la
  grabación. Antes «todo lo que dicen», «del tema 3», «es para una tarea» o «sistemas operativos» («tema»
  dentro de la palabra) disparaban un análisis pagado de todo el lote; en 100 × 10 h topaba con el límite
  de llamadas y terminaba en «No pude terminar el análisis que pediste». También cuentan los temas,
  preguntas para estudiar y lo que dice, pedidos con su verbo («dime los temas», «hazme 5 preguntas»,
  «dime de qué trata», «cuéntame qué dijo»); «dime cuando termines» o «del tema 3» no. En los demás
  pedidos sigue la lectura amplia, ahora con «qué» acentuado.
- **Compositor** (`lib/chat/composer-files.ts`): mientras el lote se transcribe, una instrucción
  corta sobre su resultado va a ese lote (`isPendingDeliveryAmendPrompt`: vocabulario cerrado,
  ≤ 10 palabras, sin enlace). Un hecho de la grabación («está en inglés», «los nombres son…»,
  «son 3 hablantes») la alcanza aunque haya pasado varios turnos (hasta 30), igual que un pedido
  que nombra la grabación. Un deseo sobre el resultado («en Word», «sin resumen») o un
  «tradúcelo» solo justo después del lote o de otra enmienda (cuyo mensaje lleva el lote): pueden
  ser sobre la respuesta de arriba (un correo escrito mientras tanto). Una pregunta solo si es
  corta y sin nada después del verbo («¿de qué hablan?», «¿qué dijo?»); «¿cómo se explica la
  fotosíntesis?» o «hay 3 personas en mi equipo, ¿cómo…?» quedan en el chat. Un «en inglés» a
  secas no se enruta. `pendingMediaDeliveries` se memoiza por arreglo de mensajes
  (`pendingMediaDeliveryFileIds`).
- **Quién detiene qué** (tercera revisión): el aborto en el mismo proceso es solo del dueño
  (`stops` guarda `{ stopper, userId }`); un id pedido que no está abierto en el chat se reporta
  `missing` sin efectos (una rama o un compartido guardado copian el hand-off). Las copias se marcan:
  `withoutMediaDeliveryState` (`lib/chat/branch-metadata.ts` y `backend/src/utils/copied-message-metadata.js`
  en `/chats/save-shared`) quita `mediaDeliveryHandoff`/`mediaDeliveryAmended` y el `stoppedReason`
  de entrega y deja `mediaDeliveryCopy: true`, que `pendingMediaDeliveries` y la guarda de «Regenerar»
  ignoran. Un «Detener» que no encuentra nada abierto oculta Detener para esos hand-offs en la pestaña,
  solo en ese chat (`settledHandoffKeys` por `chatId:pendingHandoffKey`: una rama vieja que nombra el
  trabajo del chat original no oculta el Detener de este). El hand-off de una corrección de tramo espera
  solo la grabación corregida (`transcriptionFileIds: [fileId]`; los viejos que listaban el lote se
  leen por `mediaRefine.fileId`).
- **Detener ante fallos**: si la línea no se pudo publicar (`settleFailure`: un `chat_unavailable`
  cierra; lo demás no), `store.cancel` deja el registro abierto con su marca (`settleFailed`,
  `cancel_requested`) hasta 6 h (`cancelSettleRetryMs`; la marca conserva la hora del primer Detener):
  el siguiente Detener lo encuentra entre los abiertos del chat y el barrido publica la línea. Con la
  marca, el barrido detiene los trabajos aunque `cancel` no consiga el lock (un proceso que murió a
  mitad) y no entrega nada (`cancelling`). Los detiene una sola vez por Detener (`jobsStopped` en la
  marca, `noteJobsStopped`): el barrido que solo reintenta la línea nunca detiene una grabación que el
  usuario volvió a pedir. La marca solo se escribe si todos los trabajos quedaron detenidos
  (`cancelUnneededMediaJobs` → `complete`); si una caída de la base de datos deja alguno corriendo, la
  marca anota solo esos (`pendingStops`, `unsettled`) y el barrido, el siguiente Detener o el holder
  detienen únicamente lo que quedó (`stopWhatTheStopLeft`; una marca anterior sin la lista conserva el
  barrido completo). Los trabajos se detienen antes de cerrar: dentro del `beforeClose` de
  `store.cancel` (Detener y barrido) y antes de `markCancelled` (un holder que honra el Detener); con uno
  todavía corriendo, la línea se publica igual pero el registro queda abierto (`stop_incomplete`), así
  nunca dice «Detuve…» mientras una grabación sigue facturando. Pedir de nuevo la transcripción
  (`resumeScope`) libera esas grabaciones de un Detener pendiente (`releasePendingStops`), y un
  Detener que espera a otro proceso (`cancel_requested`) sigue sin marcarse como hecho. Un pedido de transcripción retoma solo lo que nombra (`resumeScope`: «transcribe la clase 2»
  → esa; «la clase 2» nunca es «Clase 20» y «clase2.mp4» responde a «la clase 2») y nada si habla de
  las terminadas («pasa a PDF las que ya están transcritas», `limitsToFinished`), salvo un «retómalas»
  o «reintenta» explícito; un «ya» de relleno («ya, listo: transcribe…») no limita. Los nombres se leen
  con `namedRecordings`: varios a la vez («la clase 2 y la 3», «las clases 2 y 3»), exclusiones
  («todas menos la clase 4», «la clase 4 no», «sin la clase 4», «no transcribas la clase 4») y el
  nombre más largo gana donde dos coinciden («la reunión 2» es «Reunión 2», «la clase 2b» es «Clase
  2B», «los ejercicios de la clase 2» es «Clase 2 - ejercicios»); `pickRowByName` (correcciones por
  nombre y herramientas del chat) usa la misma lectura. «reintenta los audios fallidos» reintenta solo
  lo que falló; una grabación detenida vuelve solo por `resumeStopped`. «… y retoma las demás»
  retoma aunque el verbo no abra el mensaje (`asksToResume`, por cláusula). Con una entrega abierta,
  «transcribe también la clase 3» o «retómalas» vuelven a poner en cola esas grabaciones («Retomo la
  transcripción de…») y nunca compran un resumen; el hand-off nombra las que siguen detenidas, la
  entrega las lista como «detenida (escribe «retómala»…)» y una tarea que las deja detenidas termina
  como parcial, no como fallida. Un resumen, una
  traducción o una pregunta también retoman cuando nada más está transcrito ni en curso, o cuando nombran
  una grabación detenida (solo esa); «no la retomes» o «déjala así» no retoman nada (`refusesResume`). El
  informe del turno cuenta aparte las detenidas («Una grabación sigue detenida: escribe «retómala»…»),
  nunca como «no se pudo transcribir». Un pedido detenido con su línea pendiente no necesita nada: no retiene los
  trabajos de otro Detener, y una corrección de tramo detenida en un chat conserva el trabajo que
  comparte con una corrección abierta del mismo tramo en otro chat. Tras «Detuve…», «retómala»,
  «reanuda la transcripción» o «sigue transcribiendo las clases» llegan a las grabaciones (solo
  después de esa línea; «continúa» a secas sigue en el chat) y el runner las lee como transcripción,
  sin análisis pagado. Cuánto después cuenta (`turnsSinceStop` → `resumeAnswersStop`): lo que nombra
  la transcripción o las grabaciones, hasta 4 turnos sobre otra cosa; «retómala», justo después o tras
  un pedido sobre esas mismas grabaciones (su mensaje las lleva y no corta la búsqueda); «continúalo»
  o una clase como objeto («continúa la clase», «sigue con la sesión»), solo justo después de la línea.
  La grabación tiene que ser el objeto del verbo, como en el servidor (`RESUME_TRANSCRIPT_RE`): «sigue
  explicando la clase», «continúa con la explicación de la clase» o «sigue profe» se quedan en el chat;
  una muletilla en medio no corta («retoma por favor la transcripción», «retoma de nuevo…», «retoma
  también los audios», «Sí, por favor, retómala»; `RESUME_FILLER`), y «la junta», «la audiencia» o «el
  archivo» cuentan como una clase (solo justo después de la línea: «sigue con el archivo» tras pedir un
  Excel es ese Excel). La línea ancla las grabaciones que nombra (`stoppedBatchFiles`): un audio o un PDF
  enviados mientras se transcribía nunca la reemplazan. Una respuesta que pide «escribe «retómala»» (el
  aviso, una respuesta sobre las listas o la entrega con una «detenida») lleva `metadata.stoppedFileIds`
  y cuenta como esa línea, también tras un Detener durante la espera en línea. Un
  hecho con muletilla o dos puntos («Por cierto, está en inglés», «Ojo: son 3 hablantes», «Los nombres
  son: Juan…») llega al lote pendiente; uno de dos idiomas («está en inglés y español») se queda en el
  chat y, si llega, cuenta como leído (`statesRecordingLanguages`, nunca el análisis de reserva). Un
  mensaje en cola que retoma o modifica un lote espera a que se abra su chat (`mayReachMediaBatch` en
  el drenado de fondo, siempre: la fila de la lista de chats que deja una recarga trae un solo
  mensaje), y el drenado de fondo solo toma el primer mensaje en cola de cada chat: uno posterior nunca
  se adelanta a uno retenido. Una pregunta dictada sin «?» («qué dice el profesor cuando habla en
  inglés») es una pregunta (`asksForDeliverable`), también junto a un idioma o a dos. Una opción ya pedida junto a una pregunta («en Word y dime de qué trata la
  clase», «no lo traduzcas, solo dime qué dice el profesor»; también junto a «transcribe…», un tramo,
  el idioma o nombres) pide el análisis solo con un entregable o una pregunta real
  (`asksForDeliverable`: «que es más fácil de editar», «porque…», «de acuerdo» no lo son); la opción
  sola ya no marca el mensaje como leído. «no la traduzcas porfa / por ahora / aún» retira la
  traducción, y una condición («no traduzcas los nombres propios») cuenta como leída, nunca como
  análisis de reserva. «¿y en el minuto 45?» lee ese momento, no la ventana anterior. «traduce lo
  que dice del 10 al 20» no agrega resumen, «transcribe lo que dice del 10 al 20» recorta, y
  «transcribe del 10 al 20 y dime de qué trata» recorta y analiza. En el primer pedido, un formato
  solo («ponlo en Word», `EXPORT_FORMAT_RE`) es transcripción y uno con informe o «lo más
  importante» no; «resúmemelo», «me la resumes», «menciona los acuerdos» y «compárala» piden su
  análisis. «ponlo en
  txt» ya es así (el TXT siempre va) y nunca dispara el análisis de reserva. Recién hecho el aviso, un
  pedido suelto («¿de qué trata?», «dime los temas», «hazme 5 preguntas») llega al lote pendiente. Un momento de una grabación que la entrega ya traduce completa al
  mismo idioma no estrecha la traducción (`translation_moment_covered`: «completa (incluye ese
  momento)»). Los tramos de traducción se suman: los que la traducción ya lee (sus tramos, el rango
  de la transcripción o toda la grabación) nunca se achican; un momento dentro no cambia nada
  (`translation_moment_included`) y uno fuera se agrega como tramo propio (`translation_range_added`,
  `output.translationRanges`: dos momentos lejanos se traducen cada uno, nunca lo que hay entre ellos,
  y un tramo abierto sigue abierto: «desde 30.00»). El momento de un primer pedido («traduce al inglés
  lo que dice en el minuto 30») se guarda igual, como tramo de la traducción (`output.translationRange`),
  sin recortar la transcripción. «traduce también al inglés lo que dice en el minuto 50» y «traduce al
  inglés lo del minuto 50» son tramos de traducción, sin resumen; «lo del minuto 30» solo es un momento
  junto a una traducción («transcribe lo del minuto 30» o «solo lo del minuto 10 al 20» no compran un
  análisis). Solo «tradúcela completa», «tradúcelo todo», «traduce toda la clase» o «quiero la
  traducción completa» (`asksWholeTranslation` → `translationWhole`) traducen la grabación entera, sin
  nombrar el idioma: un seguimiento que pide traducir sin idioma toma el de la traducción pendiente
  (`asksToTranslate`: un pedido, nunca «la traduzco yo» ni «¿la traducción estará completa?») y nunca
  llega al análisis de reserva; sin traducción pendiente, se pregunta el idioma («¿A qué idioma la
  traduzco?»). Nombrar el idioma otra vez, o cambiarlo («mejor al francés»),
  conserva el tramo y dice cómo pedirla completa (`translation_range_kept`). Un momento en otro idioma
  («traduce también al francés lo del minuto 30») es una segunda traducción (`output.extraTranslations`,
  cada una con sus tramos; «también» cuenta junto al verbo o al idioma, `asksAlsoTranslation`: «… y
  también en Word» cambia el idioma): la primera sigue completa. «no lo traduzcas al inglés sino al francés»
  cambia el idioma (`switchedTranslationTarget`). Un «traduce…» rechazado retira la traducción salvo
  que nombre una parte o una manera (`CONDITION_OBJECT_RE` o un determinante con algo que no es la
  grabación): «no la traduzcas porfavor / por fa / para nada / en absoluto / a ningún idioma» y «no
  traduzcas los audios / de momento» la retiran («sin la traducción»); una condición («no traduzcas
  los nombres propios», «no traduzcas el saludo inicial», «deja las siglas sin traducir», «no lo
  traduzcas literal») la conserva y llega al traductor, igual que una indicación positiva («tradúcelo
  literal», «deja las siglas en inglés», «mantén los términos técnicos en español»): `translationConditions`
  del pedido y de cada seguimiento → `translateMediaBatch({ conditions })`; la última sobre la misma
  parte gana («incluidos los nombres» deshace «no traduzcas los nombres propios») y la respuesta dice
  «con tus indicaciones para la traducción». Cambiar Word por PDF quita el Word de `formats` y la respuesta lo dice
  («en PDF en lugar de Word», `document_replaced`), un formato rechazado sale de `formats` aunque otro lo
  hubiera reemplazado, y la entrega no arma ni reporta como faltante un documento rechazado o
  reemplazado. El formato que un cambio reemplaza queda rechazado (`negatedTranscriptFormats`: «en PDF en
  lugar de / en vez de Word», «mejor en PDF que en Word», «pasa el Word a PDF»), también el Word
  automático. «también en PDF» (o «en Word y PDF», `alsoPdf` de #1137) conserva el Word y suma el PDF
  («en Word y en PDF», `document_added`; «también» cuenta solo junto al formato, `addsDocumentFormat`); «sin
  el PDF», «sin Word» y «solo en Word» los quitan de a uno. «documento» nombra el documento entregable:
  «ya no lo quiero en documento» o «sin documento» rechazan Word y PDF (nunca agregan un Word) y llegan
  al lote desde el compositor. Una grabación fallida cuyo audio
  extrajo el navegador conserva el nombre que el runner guardó al entregarla (`record.fileNames`).
  «Regenerar» sobre un «Anotado» de un trabajo ya cerrado avisa «Esa
  transcripción ya terminó o se detuvo». Un Detener que el dueño honró a mitad del análisis y cuya
  línea no se publicó cuenta como detenido (`cancel_requested`, nunca «ya había terminado»): el
  hand-off conserva Detener y el siguiente lo publica. El manejador `failed` de BullMQ no reescribe
  la nota de un trabajo detenido (`media_cancelled`): la fila ya la tiene o se volvió a pedir. Una
  grabación detenida solo se reanuda cuando se vuelve a pedir la transcripción
  (`waitForMediaBatch({ resumeStopped })`: el runner lo pasa con un pedido de transcripción,
  «retómala» o «reintenta»); un resumen o una pregunta sobre las listas no reinicia (ni cobra) las
  demás; nombrar «la transcripción» («resume la transcripción de la clase 1») o «pásalo a Word» no es
  pedirla de nuevo: solo un verbo de pedido («transcribe…», «dame la transcripción»), `isResumeGoal`
  o «reintenta». Detener escribe el estado detenido él mismo (`settleStoppedRow`, solo sobre una fila aún
  pendiente: una que terminó entretanto conserva su transcripción), y el barrido de recuperación
  (sin `retry`) nunca borra una nota escrita después de leer la fila (`writeUnlessStopped`). Una corrección de tramo que sobrevivió al Detener termina
  antes de llamar a un proveedor y la que corre en otro worker se detiene en su chequeo
  (`isRefineJobWanted` → `isRefineWanted` en la cola; otra entrega abierta con la misma clave de
  trabajo la mantiene). Pedirla de nuevo con el trabajo detenido aún `active` sin abort local
  (atascado tras un despliegue, otro worker) borra la nota sin esperar; un trabajo que terminó por la
  nota de otro proceso no reescribe la fila (`localStop` marca el abort local), y la recuperación lo
  vuelve a correr (`askedAgain`: `failedReason` = nota y fila sin nota).
- **Negaciones y tramos** (cuarta revisión): `backend/src/services/request-negation.js` lee qué rechaza
  un pedido (ES/EN, sin acentos): una negación («no», «sin», «ni», «nada de», «no hace falta», «quita»,
  «without», «don't») cubre su cláusula hasta una coma, un punto, «pero», «sino», «y» u ocho palabras; «Word
  no» cierra la suya; «no, mejor en PDF», «no solo», «no olvides», «no sé», «sin embargo» y una sugerencia
  («¿por qué no lo pones en Word?») no rechazan nada. Lo usan `negatedTranscriptFormats` (un formato
  rechazado cede ante el mismo formato pedido en otra parte), `stripNegatedAnalysis`, `refusesAnalysis`
  (el `explicitNoAnalysis` del runner) y `negatesTranslation` (solo una retractación: «no traduzcas los
  nombres propios» o «no lo traduzcas literal» son condiciones y la traducción sigue). Lo rechazado
  queda en `output.declinedDocuments` / `declinedSubtitles` y apaga también el Word y los subtítulos
  automáticos (cambio `no_auto_document` → «sin Word»). Un pedido de transcripción con formato («en
  Word», «pásalo a PDF», «pasa estos audios a texto»: `isTranscriptGoal`) no paga un análisis. Las
  alternativas de pedido de `wantsMediaAnalysis` abren su cláusula (`CLAUSE_LEAD`): «el profesor explica…»,
  «el ministro responde las preguntas», «son temas clave», «resume» en tercera persona o «fotosíntesis»
  (ya no «síntesis») no son pedidos. Tramos del seguimiento: uno abierto («desde el minuto 90») llega al
  final; una pregunta sin «?» («qué dice del minuto 10 al 20») se responde; una pregunta o un resumen de
  un tramo nunca recorta los archivos; «traduce lo del minuto 30 y resúmelo» resume ese momento; el
  tramo de la traducción gana al rango de la entrega y una traducción completa lo borra
  (`translation_whole`); el análisis genérico del catch-all conserva la ventana (`keepWindow`). El
  compositor envía al lote los rechazos («sin subtítulos», «nada de PDF», «no quiero que lo resumas»). Un
  hecho se lee en su primera cláusula («está en inglés, gracias», «son 2 hablantes: Juan y María») y nunca
  en una pregunta; los nombres llegan si van con mayúscula, comillas o «correctos son» («los términos son
  confusos» queda en el chat). Una pregunta corta sobre la grabación admite un tema con preposición o un
  momento («¿qué dice sobre el examen?», «¿y qué dice al final?»), nunca un sujeto ni «se». Un «ok gracias»
  o «¿cuánto falta?» entre medio no corta el alcance (`ACK_TURN_RE`).
- **Novena y décima revisión (2026-11-12; 14 y 15 hallazgos, la décima revisó la novena)**:
  - **Traducción**:
    - Un cambio de idioma con tramo («mejor tradúcela al francés del minuto 10 al 20», «no la
      traduzcas al inglés sino al francés…», «en vez de (al) inglés…») reemplaza el idioma y toma ese
      tramo (`translationSwitch`, `replacesTranslation`); nunca suma uno nuevo cobrando el rechazado. La
      señal debe nombrar el idioma correcto (el nuevo tras «mejor»/«cámbiala», el pendiente tras «en vez
      de»: «el profesor cambia al inglés» no cambia nada) y «también» siempre suma.
    - «ya no la traduzcas al francés» quita solo ese idioma (`refusedTranslationTargets`: si nombra
      todos los pendientes, «… al francés ni al inglés», «…, tampoco al inglés», los quita todos;
      `refusedTranslationTarget` →
      `removeTranslationTarget`, cambio `no_translation:<código>`, «sin la traducción al francés (sigue
      la traducción al inglés)»). Quitar el primero promueve el agregado con sus tramos; un idioma que no
      estaba pendiente no cambia nada.
    - Un idioma agregado guarda sus tramos propios; sin tramo propio lee los de la primera traducción
      (también un rango puesto después), y solo «completa» lo marca como toda la grabación (`whole`).
      La respuesta dice cuál.
    - El traductor recibe hasta 5 indicaciones, las mismas que lee `translationConditions`.
  - **Formatos**:
    - «pásalo de Word a PDF», «conviértelo de PDF a Word» y «cambia el PDF por un documento Word»
      convierten: el formato de origen queda rechazado (`SOURCE_FORMAT_RE`) y el compositor las manda al
      lote pendiente (`FORMAT_CONVERSION_RE`: solo «de PDF a Word» pelado tras el verbo; «la
      transcripción de mi PDF en Word» sigue siendo otra fuente).
    - Un «no» después del formato lo rechaza (`request-negation`: «el Word sí, el PDF no», «… que el
      PDF no me sirve», «el PDF no lo necesito»; «el PDF no se ve bien» no), y «solo en …» nunca deja
      los dos (`documentOnly` antes que `bothAsked`; «solo en Word y PDF» pide ambos). El compositor
      enruta solo esas formas de cierre (`FORMAT_CHOICE`, `FORMAT_CHOICE_END`).
    - «también lo quiero en PDF», «el PDF también lo quiero» y «el PDF también mándamelo» suman el PDF
      (`ALSO_FORMAT_RE`: pocas palabras dentro de la cláusula).
    - «también en PDF» sin documento elegido conserva el Word automático de una grabación larga
      (`professionalBuildArtifacts` deja `documentFormat` nulo con `alsoPdf`).
  - **Detener**:
    - Una grabación que el Detener aún no pudo parar se lee como detenida en el turno
      (`pendingStopFileIds` → `asStoppedRows`, y la espera la mantiene así). Un seguimiento sobre las
      otras nunca la encola, espera ni entrega; solo pedirla de nuevo la retoma y la libera, incluido
      «todas menos la clase 4». No cuenta la que otro pedido abierto, anterior al Detener, sigue
      necesitando, y un reintento parcial detenido se lee como su transcripción parcial.
    - Un pedido creado después del Detener no la protege del barrido (`stoppedAt`), salvo una corrección
      del mismo tramo, que sigue compartiendo su trabajo de refine.
    - Las escrituras del marcador van en serie por entrega (`withMarker`). La lista que reescribe un
      reintento nunca vuelve a agregar lo liberado: la marca guarda `released`. La cola revisa la marca
      justo antes de detener cada grabación (`cancelMediaTranscription({ shouldStop })` → `released`).
  - **Compositor**:
    - El servidor lee como retomar todo lo que el compositor enruta: rellenos, «la junta», «la
      audiencia» (`RESUME_TRANSCRIPT_RE` con `RESUME_FILLER` y `RESUME_RECORDING_WORDS`). Un retomar con
      un entregable («sigue con esta entrevista y dame los puntos importantes») no es solo transcripción.
    - «las demás / el resto» retoma si después viene una palabra de grabación («de las grabaciones»,
      «transcripciones»), «que detuve» o un relleno; «sigue con los otros puntos» continúa la respuesta,
      en ambos lados (`RESUME_TAIL_WORDS`).
    - Una respuesta o una entrega con `stoppedFileIds` ancla la transcripción o cualquier retomar con
      «retoma/reanuda» (`StopAnchor` `answer`, `RESUME_NAMED_RE`), nunca «continúalo» ni «sigue con la
      clase». Un turno con archivos del mismo lote (`transcriptionFileIds` ∪ `stoppedFileIds`) no corta
      la búsqueda.
    - Una exclamación o un «cuánto falta» no es una pregunta dictada (`EXCLAMATION_OPENING_RE`); una
      pregunta con tilde al inicio sí lo es («cuándo es el examen y pásalo a Word»), y «como/cuando/donde»
      sin tilde necesitan un verbo de lo dicho.
- **Undécima revisión (2026-11-12; 10 hallazgos sobre los arreglos de la décima)**:
  - Traducción: «ya no la traduzcas al francés solo al inglés» quita el francés y conserva el inglés
    (la cláusula del rechazo termina en «solo/sino/mejor/déjala…»); con tres idiomas, nombrar dos quita
    solo esos (`removeTranslationTargets`, una lista). «cambia/cámbiame la traducción al francés» y
    «puedes cambiar la traducción…» cambian el idioma; un cambio explícito gana a un «también» que habla
    de una parte («traduce también los títulos»): `ALSO_TRANSLATE_RE` exige un idioma.
  - Formatos: «solo en Word y el PDF no lo mandes» entrega solo el Word; «en Word también quiero el
    resumen» no suma un PDF (el «también» posterior debe cerrar la cláusula). En el compositor, una
    conversión con otra fuente («pásame de PDF a Word el documento de mi tesis») y una elección sin coma
    ni «y» («el pdf no el word sí», «PDF no tiene portada») quedan en el chat.
  - Preguntas y retomar: «cómo vas, ponlo en Word» no compra un análisis (una pregunta con tilde necesita
    un verbo de lo dicho o de contenido); «Retómala, la necesito para mi informe» sigue siendo
    transcripción (`DELIVERABLE_ASK_RE`: un entregable pedido, no un propósito). «retómala» sobre un
    reintento de huecos que el Detener aún no paró lo vuelve a encolar y espera la transcripción entera
    (`stopPending` cuenta como detenida).
- Tests: `backend/tests/media-delivery-stop-and-followup.test.js` (19),
  `backend/tests/media-delivery-pinned-model.test.js` (2),
  casos de las revisiones en `backend/tests/media-batch.test.js` y `tests/chat-composer-files.test.ts`,
  `backend/tests/media-delivery-stop-review.test.js` (un hallazgo de las revisiones adversariales
  por prueba; la base simulada lee `NOT` como PostgreSQL), `tests/lib/file-processing-status-hook.test.tsx` (chip detenido),
  `tests/lib/media-delivery-refresh.test.ts` (copias), `tests/chat-background-transcription-stop-source.test.ts`, casos nuevos en
  `backend/tests/media-batch.test.js` (rama del runner con la entrega abierta) y
  `tests/chat-composer-files.test.ts` (enrutado al lote pendiente).

## Cada chat guarda sus archivos y una subida no se corta (added 2026-12-25)

Abrir otro chat, «Nuevo agente» u otra página cortaba lo que se estaba subiendo y quitaba los archivos del mensaje sin
enviar, aunque su texto sí se conservaba.
- **`lib/composer/draft-files.ts`** (`createDraftFiles`, uno por cuenta, en `ChatProvider`, por encima de las páginas): los
  archivos y el progreso del mensaje sin enviar de cada chat (`null` es el de la portada). `capture()` da las subidas del
  chat en pantalla (`DraftUploads`), y todo lo que tarda (leer una carpeta, extraer el audio, subir) escribe en ellas:
  termina en su chat aunque se vea otro. `current()` dice si ese chat está en pantalla; solo entonces hay avisos, y lo
  demás lo cuenta el propio archivo al volver.
- **Qué detiene una subida**: quitar su archivo, borrar el chat, cerrar sesión o cambiar el proyecto para el que se eligió.
  Cerrar la página también, porque el archivo está en el dispositivo: el navegador pregunta antes, con cualquier chat
  abierto. Uno de 8 MB o más sigue donde quedó al adjuntarlo otra vez.
- **Al recargar**, lo ya subido sigue en su mensaje, junto al texto sin enviar (`savedFiles` en
  `hooks/use-composer-uploads.ts`: por cuenta y chat, en el navegador; cerrar sesión lo borra). Dos pestañas en el mismo chat
  conservan los archivos de ambas. Un texto pegado de más de 8.192 caracteres vuelve como archivo, sin «Restaurar»: traer
  solo una parte perdería el resto (tampoco en un mensaje en cola).
- **`move(from, to)`**: un chat nuevo recibe su id y sus archivos van con él; un primer mensaje que no salió los devuelve a la
  portada. `useChat()` expone `attachedFiles()` (lo adjunto ahora mismo, para lo que dura más que un render) y `draftFiles`.
- Enviar un mensaje solo quita los archivos de ese mensaje, y lo hace el compositor. `addMessage` ya no toca el borrador:
  por eso no existe `preserveComposerAttachments`.
- Tests: `tests/components/{composer-upload-visit,draft-files}.test.tsx`,
  `e2e/{chat-upload,workspace-upload-receipt,workspace-attachment-boundary,workspace-session-boundary}.spec.ts`.

## Voz, música y página web siguen en la nube (added 2026-12-24)

Pedido de Luis: «absolutamente todas las tareas se deben trabajar en la nube». Una voz, una canción o una página web solo
existía mientras la página que la pidió seguía abierta: cerrarla o recargar la perdía (y podía cobrarse).
- **`backend/src/services/agents/direct-task.js`** (`startDirectTask`): la pregunta y una tarjeta «Generando audio /
  Componiendo música / Creando la página web» se guardan primero, la petición responde 202 con ese recibo y el trabajo
  sigue en el servidor. Es una tarea normal (mismo almacén, eventos, Detener, límite de 3 por persona y mensajes) de un
  solo paso, sin bucle del agente. La respuesta se guarda antes de anunciar el final; uso y título, una vez y solo tras un
  éxito guardado. Tope de 20 min (`E_TIMEOUT`). Un reinicio deja terminar 3 s lo que casi está y cierra el resto con su
  motivo (`E_SERVER_RESTART`, paso `direct_tasks_close` del apagado): no se retoma, porque sería pagar otra vez.
- **Rutas** (`/generate-speech`, `/generate-music`, `/generate-webdev`): eso ocurre con `background: true`. Sin él
  responden como antes, para una pestaña de una versión anterior. La misma petición repetida recibe la misma tarea.
- **Página web**: la hace y la corrige el modelo elegido. El navegador mandaba siempre `provider: 'DeepSeek'`, así que un
  GPT elegido se pedía a DeepSeek; `lib/chat/catalog-model.ts` tampoco reconocía GPT-6 como OpenAI. Si el modelo no puede
  responder, sus propias palabras son la respuesta. Casi todo pedido de web o app («crea una app…», «hazme una
  landing…») va antes al trabajo de código del chat (`detectCodingIntent`); aquí llega el resto («crea el html de…»).
- **Navegador** (`makeInCloud`, `lib/chat/cloud-task.ts`): la pregunta y la tarjeta se ven al enviar; al llegar el recibo
  toman los ids guardados y el chat sigue la tarea igual que tras recargar o en otro dispositivo. Detener nunca corta la
  petición de salida: cancela la tarea que devuelve. Sin modelo de voz o de música activo, el texto vuelve al cuadro.
- Tests: `backend/tests/direct-task-http.test.js`, `tests/lib/cloud-task.test.ts`,
  `tests/components/queued-generation-attachments.test.tsx`, `e2e/chat-media-preview-players.spec.ts`.

### Gráficos, cálculos, planos y mini apps (added 2026-12-24)

Se hacían dentro de la petición de la página y solo con el texto del mensaje: «haz un gráfico con esos datos» salía con
datos inventados y «cámbiale el color a rojo» no llegaba al gráfico.
- **`agents/piece-task.js`** (`launchPiece('viz' | 'math' | 'plan' | 'artifact')`): una tarea del chat como las de arriba, en
  `/api/viz/generate`, `/api/math/solve`, `/api/plan/generate` y `/api/artifact/generate`. Una pestaña anterior recibe 409
  `page_outdated`. `/api/plan/generate` sin `chatId` sigue atendiendo a la página `/plan`.
- **`chat-pieces.js`** (puro, también lo usa el navegador): el generador recibe la conversación (8 mensajes con sus
  documentos, hasta 40.000 caracteres o un tercio de la ventana del modelo) y el JSON de lo que está a la vista. Un cambio
  devuelve ese mismo JSON con solo lo pedido distinto. El chat también lee los datos de un gráfico cuando le preguntan por él.
- **Qué quiere el mensaje**: lo decide el juez de imágenes (`POST /api/ai/intent/picture`). Junto a una pieza responde
  también `change` o `another`; sin respuesta decide la regla (`ordersChange`). Una pregunta editada se lee con lo que había
  antes de ella (`questionId` → `readChat({ before })`).
- **Repetir**: `metadata.kind` dice qué era y `metadata.request` con qué se pidió (voz, duración, estilo). «Reintentar», y el
  «Intentar de nuevo» de una tarjeta que falló o se detuvo (`TaskRetryHost.askAgain`), hacen lo mismo otra vez desde su
  pregunta (`userMessageId`: no se escribe dos veces). Editar la pregunta la vuelve a leer; la de una voz o una canción es
  su texto. En el navegador todo pasa por `makePiece` / `makePieceAgain`.
- `completeStructured` ya no recibe `maxTokens`: 16.000, o el límite del modelo si es menor. Con 4.000, un modelo que piensa
  dejaba el gráfico a medias.
- La vista baja sola cuando llega lo hecho en la nube, salvo que la persona haya subido a leer.
- Ya no existen `/api/ai/generate-chart` ni `/api/figma/*` (con `figma-service.js`): usaban siempre su propio modelo. Los
  diagramas guardados con tipo `figma` se siguen viendo.
- Tests: `backend/tests/{chat-pieces,direct-task-http,picture-judge,math-viz-generation}.test.js`,
  `tests/lib/picture-intent.test.ts`, `tests/components/queued-generation-attachments.test.tsx`,
  `e2e/chat-media-preview-players.spec.ts`.

### Las imágenes, también en la nube (added 2026-12-24)

Una imagen solo existía mientras la página que la pidió seguía abierta: al recargar o volver a su chat no se veían ni el
pedido ni la imagen en camino.
- **Servidor** (`/api/ai/generate-image` con `asTask: true`; `background` ya significa el fondo de la imagen): la misma
  tarea de arriba (`kind: 'image'`). La respuesta guardada es la de siempre, con sus archivos. Sin `asTask` responde como
  antes, para una pestaña anterior y para quien llama a la API.
- **`services/media/picture-card.js`**: lo que se guarda con la tarjeta (`metadata.picture`): proporción, cantidad, la imagen
  de la que se parte y el pedido que la dibuja otra vez. De una zona marcada solo quedan sus límites, no lo pintado.
- **Navegador** (`lib/chat/cloud-picture.ts`, `drawPicture` / `drawAgain`): la burbuja y la imagen tomando forma se ven al
  enviar, tras recargar y al volver desde otro chat; se dibujan de `metadata.picture`, no de un texto especial.
- Tests: `backend/tests/direct-task-http.test.js`, `tests/lib/cloud-picture.test.ts`,
  `tests/components/{queued-generation-attachments,task-retry-controls}.test.tsx`, `e2e/chat-picture-editor.spec.ts`.

### La búsqueda académica, también en la nube (added 2026-12-24)

Una búsqueda de artículos se cortaba al recargar o cerrar la página, y su informe se perdía.
- **Servidor** (`POST /api/search/agentic` con `background: true` y `chatId` → `searchBrain/chat-task.js`): la misma tarea de
  arriba (`kind: 'research'`, tope de 6 min). `work(signal, report)` cuenta cada paso como un evento `research` de la tarea,
  con cinco fuentes a lo sumo y sin el informe. El informe es la respuesta y guarda todas sus fuentes
  (`metadata.selectedSources`, `metadata.stats`). Sin `background` responde en SSE, como antes.
- **Navegador**: `makePiece('research')`, con el envío, Detener, «Intentar de nuevo» y edición de las demás piezas. La
  tarjeta se dibuja de los eventos de su tarea (`followSearch` en `lib/chat/academic-search.ts`, cada uno una sola vez),
  también tras recargar o en otro dispositivo. `lib/chat/academic-history.ts` dice qué tarjeta lleva cada respuesta,
  incluidas las búsquedas guardadas antes. Una pregunta editada que pide artículos es otra búsqueda.
- **Para toda tarea del chat**: una respuesta que no se pudo guardar termina en `E_MESSAGE_PERSISTENCE` y se puede pedir otra
  vez; antes decía «completada» y no había nada. La tarjeta se guarda con una hora posterior a su pregunta: en el mismo
  milisegundo, al repetirla quedaba la tarjeta vieja.
- Tests: `backend/tests/direct-task-http.test.js`, `tests/lib/academic-chat.test.ts`, `e2e/chat-followup-queue.spec.ts`
  (rutas reales en `backend/tests/helpers/academic-browser.cjs`).

### Lo que un reinicio u otro chat abierto dejaban a medias (added 2026-12-24)

- **Doblajes y audiolibros** (`voice-studio/jobs.js`): un trabajo cortado por un reinicio seguía «en curso» para siempre y su
  dueño no podía pedir otro (`job_limit`). `recoverInterruptedJobs` se llama ahora al arrancar. Un trabajo terminado no cambia
  más: gana su primer final. Si no entregó un archivo (falló, se cortó o se detuvo), lo dice en su chat.
- **Edición de un documento**: `document-turn.js` guarda los turnos de este proceso (`holdDocumentTurn`), ediciones y
  creaciones. Un reinicio contesta en el chat y lo deja libre; antes una edición lo tenía ocupado hasta su tope de 8 min.
- **Mensajes en cola**: cada uno recuerda su modelo y su esfuerzo (`choices.model`, `choices.effort`). Con otro chat abierto,
  el mensaje salía con el modelo de ese otro chat.
- Tests: `backend/tests/{voice-studio-pipelines,document-edit-http-preservation}.test.js`,
  `tests/lib/{composer-queue,chat-turn-single-retry-path}`, `e2e/chat-followup-queue.spec.ts`.

## Contexto del hilo — cada mensaje se lee con su conversación (added 2026-12-26)

Reporte de Luis: «hola» → «dame una PPT de la gestión administrativa» → «cámbialo a color rosado» hacía OTRA
presentación, sobre el color rosado. Cada camino decidía con listas de frases y sin leer el chat; el pedido de
documento ni siquiera sabía que había una PPT, y los modelos leían el JSON de la tarea o «Attached file: undefined».
- **Qué pide el mensaje** (`backend/src/services/document-request.js`, puro; la página importa el mismo archivo):
  decide lo que el mensaje trae PROPIO. Si solo dice cómo debe verse, cuánto debe durar o en qué idioma o formato
  («en rosado», «la misma pero más corta», «ahora en word»), es del documento que hay; con tema propio, es otro. El tema
  se reconoce por su lugar («una ppt de producción», «sobre el color», «de mejora continua»), no por la palabra. Una
  frase nueva se añade como palabra de su grupo, nunca como otra regex de frase completa.
- **Con la conversación** (`document-judge.js` `readDocumentTurn`): `change | new | same | words | ask`, qué archivos
  (el último, el nombrado, «la primera», «la otra», la versión anterior) y el pedido COMPLETO. Lo que las palabras
  dejan en duda lo lee el modelo elegido con una pregunta corta (`ai/short-answer`). Si falta algo o hay dos archivos
  posibles, se pregunta con opciones, y la respuesta («rosado», «2») completa la orden. «otra vez» tras un fallo
  repite el pedido, igual que «dale» o «¿y la ppt?»; «sí» tras «¿la hago en rosado?» lo hace. «pásalo a word», «haz un resumen en pdf» o «crea la ppt»
  hacen el archivo con lo último que hay, completo (`from`, `answerId`: esa respuesta, nunca el «de nada» de después).
  «hazme una tabla con eso», sin nombrar un archivo, la responde el chat, sin preguntar el formato.
- **Búsqueda web y académica** (`web/search-in-chat.js`): la búsqueda la escribe el modelo elegido con lo que se dijo antes
  («¿y en Lima?» es «clima en Lima hoy»; «10 artículos sobre eso», el tema del chat) o dice que no hace falta («gracias»,
  «más corto», «dame los artículos en APA»). Sale sola a otra empresa: nunca con datos privados. Si el modelo no dice, valen
  las palabras. «5 más» salta los artículos que ya se dieron (`given`). En la página (`academic-search-intent.ts`), el
  pedido que dice su tema se busca al instante; «mi tesis» es el trabajo de la persona, no una búsqueda; y un texto largo o
  con enlaces va al chat. Los años se leen como se escriben («de 2020 a 2025») y «clima laboral» no es el cambio climático;
  los del tema («la pandemia 2020-2021, publicados desde 2023») se quedan en él.
- **Junto con palabras** (`changeWithWords`): «lee la presentación y cambia el fondo», «dime qué errores tiene y corrígelos»
  cambian el archivo; «dime si el fondo cambia» no ordena nada. «revisa si hay errores» y «¿está bien?» son sobre el archivo.
- **El atajo del color** (`recolours`) es solo para otro color y nada más: con teoría, animaciones, otro formato o dos
  colores, el motor hace el pedido completo. El color es el nuevo («cambia el rosado por azul», `coloursAsked`), y
  «gracias, ahora agrega costos» no añade una lámina de «Gracias».
- **Como se habla y se dicta**: «o sea», «digamos», «se supone que» no cuentan (`SPOKEN`), salvo como tema («una ppt de la
  falta de agua»). Lo que se niega no se pide («no me des otra, solo cambia el color», `isRefused`), y «es para una
  exposición, hazla más corta» dice para qué es, no pide otra.
- **Hablar de un archivo no es pedirlo** (`isAsked`): «no puedo abrir un pdf», «te mando un word», «estoy haciendo una ppt»,
  «¿qué es un pdf?» o «¿puedes generar archivos word?» van al chat, sin «¿Sobre qué tema lo hago?». Tampoco tocan la
  presentación que hay «hazme una página web», «arregla mi código», «corrige este texto: …», «la ppt le gustó a mi jefe».
- **Varios archivos** (`placeOf`): «la primera», «la otra», «la segunda no, la primera», «las dos» y «agrega una lámina» (es de
  la presentación aunque el Word sea lo último); no «la primera lámina» ni «la segunda» tras dos fotos o tres ideas. El motor
  recibe el pedido con el archivo en ese lugar («la presentación ponla en azul») y «las dos en rosado» recolorea cada una.
- **Las tres entradas leen igual**: `/api/ai/generate`, `/api/doc/generate` y las tareas de la nube; el motor recibe
  `documentTurn` (archivo exacto y pedido completo). `same` entrega el archivo guardado sin modelo. Si el motor falla en
  un cambio, el chat sigue con sus otras herramientas; un documento nuevo que no se pudo hacer termina en su aviso.
- **Lo que cada modelo lee del chat** (`chat-thread.js`): las palabras de cada respuesta (nunca el estado de su tarea) y,
  en el mensaje siguiente, una nota de la app con lo que entregó y lo que el archivo dice ahora. El bucle recibe la
  conversación como mensajes, hasta donde cabe en su modelo; el resumen de un chat largo anota los archivos hechos.
- **Navegador**: tras una respuesta, solo un pedido con tema propio va al creador de documentos (`classifyIntent`); lo
  demás va al chat. Un cambio nunca se contesta con un texto fijo.
- **Videos, canciones y voces** (`media/whole-request.js`): quien los genera recibe un solo texto y no sabe nada del chat,
  así que «más alegre» hacía una canción sobre nada y «crea un audio que diga hola» leía la orden entera. El modelo elegido
  escribe el pedido COMPLETO: `AGAIN` (el último, con todo lo que se le pidió y este cambio), `NEW`, `SAME`, o `LAST` (leer en
  voz alta la última respuesta). Sin su respuesta, el último pedido va junto con las palabras nuevas (`leansOnTheLast`). Lo
  que se pidió queda en la tarjeta (`brief`), y así lo ven también el chat («¿de qué trataba la canción?») y el siguiente
  cambio. Otro video «más lento» conserva forma, duración, calidad y sonido del anterior (`videoSettings`), salvo lo que se
  eligió ahora en el menú (`chosen`), y un GIF sigue siendo un GIF (`endsAsGif`).
- Invariante **I18** de AGENTS.md. Tests: `backend/tests/{document-request,document-judge,document-judge-engine,
  chat-thread,chat-thread-http,search-in-chat,whole-request}.test.js`, casos en `document-creation-cloud`,
  `agent-runner-f2-routing`, `direct-task-http`, `video-ends-in-chat`, `research-query-english`,
  `tests/{ai-service-intent,academic-search-intent}.test.ts` y `tests/lib/turn-request.test.ts`;
  `e2e/{chat-articles-in-chat,chat-picture-editor}.spec.ts`.

## Un texto largo o repetitivo se lee al instante (added 2026-12-26)

Buscar algo en un mensaje, una respuesta o un documento tarda lo mismo que leerlo, sea cual sea el texto.
- **Patrones**: el que lee lo que escribe una persona o un modelo no lleva una repetición dentro de otra, ni dos
  alternativas que digan lo mismo («por favor» y «porfa» + «vor»), ni `\s*,?\s*` dentro de un grupo repetido
  (`\s*(?:,\s*)?`). Lo que mira el final de una línea la recibe ya recortada. Dos palabras en orden (`una.*otra`) se
  buscan con `inOrder`. Un tope de letras no es el arreglo: la función o la pregunta más larga dejaría de encontrarse.
  Unos espacios antes de un salto se buscan desde el primero (`(?<!\s)\s+\n`; en la página no, que Safari anterior a 16.4 no lee `(?<!`).
- **Tokens** (`usage-service.js`): el contador lee por partes los espacios, letras o signos seguidos (una tabla de celdas
  vacías le tomaba diez segundos). Cada parte termina donde termina un token: el número es el mismo que de una vez.
- **Documentos** (`backend/src/utils/calm-text.js`): los analizadores buscan en una copia sin huecos de miles de
  espacios, líneas o celdas, y sin palabras sin fin (una imagen dentro del texto). La sangría de un código y las columnas
  de una tabla quedan iguales, porque algunos citan lo que encuentran. Lo que leen el modelo y la persona no cambia. De una palabra sin fin
  quedan el principio y el final; un párrafo en chino o tailandés, sin espacios, se lee entero. Mientras analizan uno
  largo, el servidor atiende a los demás cada 40 ms (`document-professional-analyzer.js`).
- **Una vez por mensaje**: lo que varias reglas miran (el texto sin acentos, una palabra mal escrita) se calcula una vez.
- Test: `backend/tests/long-texts-are-read-at-once.test.js`.

## Dictado del chat: una sola grabación, sin cortes ni envíos (added 2026-12-26)

Reporte de Luis: el dictado «no capta, como que se hace doble clic, se entrecorta, se manda el texto antes que termine».
Usaba el reconocimiento del navegador, que se apaga en cada pausa: se perdían palabras al reiniciarlo, en el teléfono las
repetía y el botón de enviar quedaba al lado del micrófono.
- **`lib/chat/dictation.ts`** (`Dictation`): una grabación continua (`MediaRecorder`) desde el primer toque hasta «Listo».
  La frase dicha desde la última pausa se graba además aparte y se lee enseguida: las palabras aparecen mientras se habla.
  Al final se lee la grabación entera, con todo su contexto, y ese es el texto que queda; un dictado largo se lee por
  tramos de 45 s o más, siempre cortados en una pausa. Si la lectura falla, la grabación sigue ahí («Reintentar»). Si otra
  app toma el micrófono, lo dicho queda. La pantalla del teléfono no se apaga mientras se dicta.
- **`components/chat/dictation-panel.tsx`** ocupa el lugar del cuadro y de sus botones: mientras se dicta no existe un botón
  de enviar. «Cancelar» (Esc) deja el cuadro como estaba; «Listo» (⏎) pone el texto donde estaba el cursor, y solo la
  persona lo envía. Un segundo toque donde estaba «Listo» no envía (600 ms). El alto del cuadro no cambia.
- El micrófono del editor de imágenes usa lo mismo (`lib/chat/use-dictation.ts`).
- El servidor lee con `scribe_v2` en los planes de pago (`ELEVENLABS_STT_MODEL`); el plan gratuito, con su propio motor.
- Tests: `tests/lib/dictation.test.ts`, `tests/components/image-viewer.test.tsx` y `e2e/chat-dictation.spec.ts` (un
  micrófono simulado que habla con pausas: mide que ninguna voz se pierda).

## Apps del chat: Gmail, Calendar, Drive y Spotify (added 2026-12-26)

Un mensaje con una app encendida («+ → Apps») tenía un camino aparte en cada una: Gmail solo recordaba sus propias
respuestas y solo funcionaba con un modelo de OpenAI, Spotify leía el último mensaje con `gpt-3.5-turbo` y Calendar con
Drive usaban `gpt-4o`. Ahora las cuatro son un solo turno (`backend/src/services/connected-app-turn.js`): el modelo que la
persona eligió (`pickedModelRuntime`), la conversación completa (`chat-thread.js`) y las herramientas de esa app, en el
mismo bucle del chat (`react-agent.js`).
- **Herramientas**: `gmailReadTools` (buscar y leer; en Gmail nada se envía ni se borra desde el chat), `google-mcp.tools`
  y `spotify-mcp.tools`. Un evento se cambia o se borra solo por el id de la lista, nunca «el primero».
- Las tarjetas (correos y canciones, de todas las búsquedas del mensaje) las cuenta `deliveriesOf` con su orden: «resume el
  segundo» o «más de la segunda» saben cuál es.
- La página envía estos pedidos una sola vez (`appTurn` en `lib/api.ts`): repetidos crearían el evento dos veces.
- Un modelo que no se puede usar: 503 con el motivo en palabras. Permiso ausente, vencido o incompleto: la tarjeta para conectar.
- Tests: `backend/tests/connected-apps-turn.test.js`, `tests/lib/connected-app-turn.test.ts`.

## Cuánto falta: porcentaje y tiempo de cada trabajo (added 2026-12-26)

Pedido de Luis («como Uber: que el cliente sepa cuánto tiempo va a esperar… y así en todos los procesos»). Las tarjetas
decían «Creando» o «Render en progreso» con una barra que no medía nada. Ahora dicen «42 % · faltan 18 s».
- **De dónde sale** (`backend/src/services/wait-times.js`): los tiempos reales de los últimos 20 trabajos iguales que
  terminaron bien, de lo general a lo exacto (`image` → `image/edit` → `image/edit/gpt-image-2`). Se dice el tiempo en que
  terminan tres de cada cuatro. Viven en `<UPLOAD_DIR>/.wait-times.json`; antes de medir hay un valor usual por tipo.
- **En la nube**: `startDirectTask` (`spec.wait: { names, units }`, o `false` para lo que sale al instante) guarda
  `state.wait = { startedAt, expectedMs }` con la tarjeta y mide al terminar. `units` es cuántas veces el trabajo de uno
  (`picture-set.turnsOf`: cuatro imágenes a la vez; un video de 24 s son tres). Los videos lo llevan en su línea
  (`takesTime`, `video.js`) y los documentos en el turno del agente (`['document', 'create'|'edit', formato, modelo]`).
  Lo que falla o se detiene no enseña nada.
- **En la página** (`lib/chat/time-left.ts` `howFar`, `components/chat/time-left.tsx` `TimeLeft` y `ProgressBar`): sube
  parejo hasta el 90 % en el tiempo usual y luego cada vez más lento; el 100 % es solo el resultado. De una serie cuentan
  las que ya salieron. La hora es la del servidor (`lib/server-clock.ts`), porque el reloj del teléfono puede estar mal.
- Tests: `backend/tests/wait-times.test.js`, `tests/lib/time-left.test.ts`, casos en `direct-task-http`,
  `video-ends-in-chat`, `agent-task-recent-artifact-edit`, las dos tarjetas y `e2e/chat-media-cloud-reload.spec.ts`.

## Modelos 3D de verdad (added 2026-12-27)

Pedido de Luis: «si yo le pido, quiero que generes esta imagen en 3D, que sea factible». Antes devolvía otra foto con aspecto
3D. Ahora la respuesta trae un modelo que se gira en el chat, se amplía, se ve en el cuarto desde el teléfono y se descarga
en GLB, STL (imprimir) u OBJ (editar); y se cambia con palabras («más grueso», «de metal», «que mida 30 cm»).
- **Qué se pide** (`media/model-request.js`, pura; la página lee el mismo archivo): `speaksOf3d` hace que se pregunte al modelo
  del turno (`picture-judge`, palabra `MODEL`; `CHANGE` si hay un modelo a la vista) y `orders3d` decide si nadie responde.
  Un dibujo «estilo 3D», un render o un ícono siguen siendo imágenes; un gráfico, un plano o una pieza con medidas exactas, de
  sus herramientas.
- **Cómo se hace** (`media/model-3d.js` `planModels` → `makeModels`): el modelo del turno mira las imágenes y dice en líneas
  (`TITLE`, `MAKE`, `PICTURE`, `COLOUR`, `FINISH`, `DEPTH`, `SIZE`, `FORMAT`, `REPLY`, `ASK`) uno de dos caminos:
  - `FLAT` (logo, letras, dibujo plano): `flat-picture.js` separa sus colores y traza sus bordes, `raised-shapes.js` les da
    grosor y `glb.js` lo escribe. Se hace en el servidor, en ~1,5 s, sin proveedor ni costo, con los colores exactos.
  - `SOLID` (lo que tiene cuerpo): si la foto no lo muestra solo y entero, antes se dibuja y se revisa; luego
    `solid-from-picture.js` lo construye con el proveedor de los videos. Si no está disponible se dice antes de dibujar. Si
    el primer constructor no responde sigue otro y la respuesta lo dice; con fotos de varios lados no hay otro, porque los
    demás solo miran la de frente.
  - `SAME` conserva el modelo del chat y cambia solo color, acabado, grosor, tamaño o tipo de archivo. Rehecho desde su
    imagen («ponle un sombrero», `from`) conserva lo que no se dijo: tamaño, acabado, grosor y los colores que se le dieron
    (`recoloured`).
- **Dónde** (`media/model-task.js`): `POST /api/ai/generate-3d` es una tarea del chat (`direct-task`, tipo `model3d`) y sigue
  con la página cerrada; con palabras al lado o en la cola lo hace la herramienta `create_3d_model`. La imagen de origen queda
  con el modelo (`pictureId`): el cambio siguiente parte de ella. `GET /api/ai/generate-3d/:fileId/:tipo` convierte.
- **Página**: `components/chat/model-3d-view.tsx` + `lib/chat/model-3d-stage.ts` (three, cargado solo cuando hay un modelo cerca).
  Un modelo lejos de lo que se ve devuelve la memoria de la pantalla y deja su última vista.
- **Peso de la página** (`scripts/bundle-size-check.js`, el CI lo limita): three se importa por nombres, nunca con
  `import("three")`, que lo trae entero. Las gramáticas de Emacs Lisp y Wolfram del visor de código (268 KB) quedan fuera en
  `next.config.mjs`; ese código se ve igual (`lib/use-shiki-highlight.ts`).
- `media/picture-file.js` usa los mismos trazos para «dámelo en SVG».
- Tests: `backend/tests/{model-3d,model-request,raised-models,solid-from-picture}.test.js`, casos en `direct-task-http` y
  `chat-picture-in-answer-http`, `tests/components/model-3d-view.test.tsx`, `tests/lib/picture-intent.test.ts`,
  `e2e/chat-model-3d.spec.ts`.

## Interfaz avanzada: índice de la conversación, centro de comandos y acabado (added 2026-12-27)

Pedido de Luis: «mejorar la interfaz a una versión más avanzada». Blanco y negro, y cada control sigue en su sitio.
- **Índice de la conversación** (`components/chat/conversation-index.tsx`, `lib/chat/conversation-index.ts`): desde la tercera
  pregunta, una marca por pregunta en el margen derecho. El puntero, un clic o el teclado abren la lista; elegir una lleva a ella,
  también en un chat virtualizado. Lo dibuja `ChatMessageList` con un portal sobre `.workspace-chat-pane`: queda fuera de la
  región viva y escribir no lo renderiza. Solo aparece si el panel tiene margen (980 px).
- **⌘K / Ctrl K** (`ChatSearchDialog`, prop `actions`; las acciones salen de `app-sidebar.tsx`): además de buscar chats hace
  cosas. Sin texto muestra las `quick`; con dos letras o más, las que tienen una palabra que empieza así van primero y no esperan
  al servidor. El primer chat reciente sigue siendo lo que abre Enter sin escribir nada.
- **Portada**: cuadrícula de puntos que se desvanece, cuadro con profundidad y anillo suave al escribir; en el teléfono los
  botones van en dos columnas iguales. La entrada solo cambia la opacidad, porque las posiciones se miden.
- **Menú «+»**: opaco y de 20 rem, para que las descripciones se lean completas.
- **Tablas de una respuesta**: copiar, descargar y ampliar van encima de la tabla; antes tapaban la última columna.
- Tests: `tests/lib/conversation-index.test.ts`, `tests/components/conversation-index.test.tsx`, casos en
  `chat-search-dialog.test.tsx` y `e2e/chat-navigation.spec.ts`.

## Llamada por voz en el chat (added 2026-12-27)

Pedido de Luis: «El botón de modo rápido quería que fuese Iniciar Llamada por Voz así como en Claude, que funcione». El rayo
de la barra es ahora «Iniciar llamada por voz». El modo rápido sigue: es una fila al pie del menú de modelos, junto a
«Esfuerzo», y el botón del modelo lleva un rayo mientras está activo (`components/chat/composer-fast-mode-toggle.tsx`).
- **Una llamada es el chat, hablado** (`lib/chat/voice-call.ts`, clase `VoiceCall`): cada frase es un mensaje normal y cada
  respuesta una respuesta normal (`sendReadingQuestion` con `voiceCall: true`), así que al colgar todo queda escrito. No hay
  otro historial ni otro modelo. El borrador del cuadro no se toca.
- **Oído** (`voice-call-ear.ts`): lleva el tiempo por el sonido que llega, no por un reloj. A los 450 ms de silencio empieza a
  leer la frase; a los 700 la envía si lo leído es una oración entera, y a los 1 200 en todo caso. Si la persona sigue, es la
  misma frase. Lee por la ruta del dictado (`POST /api/elevenlabs/speech-to-text`), en WAV mono de 16 kHz.
- **Turno** (`backend/src/services/voice-call.js`): `applyVoiceCall` lo pone en el carril directo, sin herramientas ni
  razonamiento, con un prompt corto escrito para el oído. La memoria y la búsqueda web automática siguen. Con archivos, citas
  o un proyecto de código la marca se ignora. Un GPT propio o un proyecto conserva sus instrucciones.
- **Voz** (`voice-call-voice.ts`, `POST /api/voice/call/speech`): dice cada oración mientras el resto se escribe, con la voz
  neural gratuita que ya usa el chat. Tras dos fallos seguidos habla el navegador. Nunca elige una voz de pago ni guarda o
  registra el texto.
- **Interrumpir**: hablar encima la calla; si fue un ruido, o su propio eco (`isEcho`), sigue desde la misma palabra. En un
  equipo que devuelve el eco, o con la voz del navegador, se interrumpe con el botón.
- **Fin**: colgar, otro chat, el micrófono desconectado, 5 minutos de silencio o tres fallos seguidos. El micrófono se cierra
  siempre. Todo el sonido se crea dentro del toque, porque el iPhone no deja sonar nada que nadie tocó.
- Tests: `backend/tests/voice-call.test.js`, casos en `generate-chat-coding-workspace`, `tests/lib/voice-call.test.ts`,
  `tests/lib/voice-call-text.test.ts` y `e2e/chat-voice-call.spec.ts`.
