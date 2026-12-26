# Third-party notices

Attributions for third-party ARCHITECTURE adapted into this codebase.

- **OpenSandbox** (https://github.com/opensandbox-group/OpenSandbox,
  Apache-2.0) and **E2B** (https://github.com/e2b-dev/E2B, Apache-2.0)
  — the `coding-sandbox` session adapter
  (`backend/src/services/agentes-coding/coding-sandbox/`) is a native
  CommonJS rewrite of the lifecycle idea (create / exec / files /
  destroy) plus deny-by-default egress. No upstream SDK, CLI, or
  Kubernetes operator was vendored. Daytona (AGPL) is not used.
  See `docs/agentes-coding-sandbox.md` and `docs/agentes-arquitectura.md`.

- **ast-grep** (https://github.com/ast-grep/ast-grep, MIT) — Phase 3c
  `structural-edit` (`backend/src/services/agentes-coding/structural-edit/`)
  is a thin native CommonJS wrapper that shells out to an optional `sg`
  / `ast-grep` binary (injectable exec in tests). Pattern search/replace
  only; apply goes through the coding-sandbox `writeFile` jail. No
  upstream Rust/monorepo dump, no `--update-all`. See
  `docs/agentes-coding-struct-edit.md` and `docs/oss-catalog.md`.

- **Aider** (https://github.com/Aider-AI/aider, Apache-2.0) — Phase 3b
  `repo-map` (`backend/src/services/agentes-coding/repo-map/`) is a
  native CommonJS rewrite of the RepoMap *idea* (ranked file/symbol
  hints from a definition/reference graph, PageRank-style). No Python
  agent, no tree-sitter dump, no vendored Aider tree. See
  `docs/agentes-coding-repomap.md` and `docs/oss-catalog.md`.

- **ComfyUI-jvXimage-editor**
  (https://github.com/javawock7618/comfyui-jvximage-editor, MIT, © 2026
  javawock7618, commit `011d3cd926cb44071d3865b3351ea026d44efdcd`) — the
  exact edit of a picture (`backend/src/workers/exact-edit.worker.js`,
  `backend/src/services/media/exact-edit.js`) adapts `core/align.py` and
  `core/layout.py`: laying the repainted picture over the original by what did
  not change, a difference that forgives a shift of a few pixels, reading the
  light around the change and letting it grow only from its own zone. Written
  again in JavaScript; the original files and the MIT license are kept at
  `.agents/comfyui-jvximage-editor-upstream/`. It runs on **OpenCV**
  (`@techstark/opencv-js`, the official build of OpenCV for JavaScript,
  Apache-2.0), an npm dependency.

- **Monaco Editor** (`monaco-editor` / `@monaco-editor/react`, MIT) — Phase 3a
  reuses the existing npm wrapper already in `package.json` for the
  flag-gated `/agentes` IDE (`components/agentes/coding-ide-shell.tsx`,
  `components/code/monaco-code-area.tsx`). No additional vendor tree.
  See `docs/agentes-coding-ide.md`.

(Package licence texts live in the generated THIRD_PARTY_LICENSES.md —
do not add entries there by hand; the licenses CI gate regenerates it.)

- **OpenClaw** (https://github.com/openclaw/openclaw, MIT License) — the
  channel DM-pairing/allowlist security model, adapter contract, registry and
  Telegram adapter in `backend/src/services/business-channels/` are clean-room
  native rewrites derived from OpenClaw's `src/pairing` and `src/channels`
  architecture (code alphabet, TTL, pending cap, signature-first ingress and
  create-if-missing decisions preserved by design).
  The complete OpenClaw copyright and MIT license text is retained at
  `docs/upstream/OPENCLAW-LICENSE`.
  The native ReAct tool-result integrity and call-identity hardening in
  `backend/src/services/react-agent.js` and
  `backend/src/services/agents/tool-call-normalizer.js`
  also draws on OpenClaw's no-progress detection and replay-safe tool pairing
  architecture. The explicit no-op evidence fingerprint and argument-churn
  handling are native adaptations of that architecture, not copied result
  extractors; SiraGPT preserves its own structured output and checkpoint
  semantics. The history packer in
  `backend/src/services/agentic-chat-stream.js` uses the
  complete-turn retention concept reviewed in the existing inactive OpenClaw
  reference snapshot; its upstream revision was not independently verified.
  This is a SiraGPT-owned implementation, not a vendored gateway
  or provider adapter. Audited references and scope are recorded in
  `docs/agent-brain-integrity-20260906.md`.
  The /agentes idempotent cancel in
  `backend/src/services/agents/agent-task-cancel.js` fuses OpenClaw's
  already-aborted + idempotent run-handle clear
  (`infra/abort-signal.js`, `agents/pi-embedded-runner/runs.ts`) as a
  native CommonJS rewrite: a reconnect mid-run (or a second Stop) returns
  `already` + `E_CANCELLED` without a second abort or event. Snapshot SHA
  `b56ddcc6ffdfc5be78c1c9c93926518367b876eb`. No OpenClaw runtime,
  OpenRouter, or extra env. Not a dump of the upstream runner.
  The /agentes 429 backoff in `backend/src/utils/task-error-classifier.js`
  fuses OpenClaw's Retry-After idea (parse `Retry-After` / `retry-after-ms`
  / HTTP-date and do not retry before the hint) as a native CommonJS
  rewrite: Spanish user copy, 60s clamp matching the agent-task worker,
  no OpenClaw transport, SDK, env, or vendor names. Not a dump of
  `agents/provider-transport-fetch.ts`.
  The /agentes still-alive pulse in `backend/src/services/agents/task-store.js`
  (`touchTaskHeartbeat`) and `agent-task-event-resume.js` fuses OpenClaw's
  task `lastEventAt` activity stamp (media/subagent records, ACP wait) as a
  native CommonJS rewrite: ISO string, no event-log growth, `alive` on
  GET `/api/agent/task/:id/events` after SSE drop. Not a dump of
  `agents/media-generation-task-status-shared.ts` or the ACP control plane.
  Further ports are governed by docs/code/openclaw-port-charter.md.
  The agent-task error presenter in
  `backend/src/utils/task-error-classifier.js` (`presentTaskError`) is a
  native rewrite of OpenClaw's ACP `errorKind` → `stopReason` contract
  (`aborted` stays cancelled; timeout / refusal / generic error stay
  distinct) so `/agentes` can show separate Spanish labels for 503,
  cancel and timeout. Snapshot SHA
  `b56ddcc6ffdfc5be78c1c9c93926518367b876eb`. No OpenClaw runtime was
  vendored.
  The per-job overlap lease in
  `backend/src/services/scheduler/overlap-lease.js` (wired into
  `scheduler.js` and `cron-as-turn.js`) is a native CommonJS rewrite of
  OpenClaw's in-process active-job set and "already-running" skip: Redis
  SET NX + PX with token renew/release, Spanish fail-closed copy when
  the lease is held, and an honest single-process Map if Redis is down.
  Not a dump of `cron/active-jobs.ts` or `cron/service/ops.ts`. Snapshot
  SHA `b56ddcc6ffdfc5be78c1c9c93926518367b876eb`.
  The lease's Redis recovery is a SiraGPT-owned hardening of that adaptation:
  later operations probe the configured client again, local holders are not
  replaced during recovery, and a Redis renewal is never confirmed by a local
  shadow. No additional upstream runtime, dependency, credentials or gateway
  is copied for this refinement.
  The session/tool-budget circuit breaker in
  `backend/src/services/agents/tool-failure-circuit.js` (wired into
  `react-agent.js` and `agent-task-runner.js`) is a native CommonJS
  rewrite of OpenClaw loop-detection ideas: consecutive tool failures,
  generic repeat, ping-pong, unknown-tool streak, then a fail-closed
  session circuit with Spanish labels (`E_TIMEOUT`). Not a dump of
  `agents/tool-loop-detection.ts`. Snapshot SHA
  `b56ddcc6ffdfc5be78c1c9c93926518367b876eb`.
  Honest multichannel delivery receipts in
  `backend/src/orchestration/multichannel/delivery-receipt.js` (wired
  through `openclaw-adapter.js`, `orchestration-context.js`,
  `hermes-gateway-bridge.js` and `cron-as-turn.js`) are a native
  CommonJS rewrite of OpenClaw's receive/send lifecycle idea: accepting
  a payload is not a platform receipt. `accepted` and `delivered` stay
  separate; Spanish errors replace Conectada-style success when the
  transport never confirmed the send. Not a dump of
  `docs/concepts/message-lifecycle-refactor.md` or any channel plugin.
  Gateway-style session isolation in
  `backend/src/services/agents/session-isolation.js` (wired through
  `agent-gateway/index.js`, `agent-gateway/event-log.js`,
  `agent-gateway/http.js`, `agent-task-event-resume.js`,
  `agent-task-cancel.js`, `tool-failure-circuit.js`, `overlap-lease.js`
  and `delivery-receipt.js`) is a native CommonJS rewrite of OpenClaw
  multi-user session-scope ideas: owner-scoped abort, Last-Event-ID
  exclusive to that owner, and a Spanish `[DENEGACIÓN]` audit line for
  circuit / lease / receipt denials. Not a dump of `gateway/` or
  `sessions/`. Snapshot SHA
  `b56ddcc6ffdfc5be78c1c9c93926518367b876eb`.

  The scheduled-job completion contract in
  `backend/src/services/scheduler/scheduler.js` is a native adaptation of
  OpenClaw commit `b56ddcc6ffdfc5be78c1c9c93926518367b876eb`, specifically
  `src/cron/types.ts` (`CronRunOutcome`), `src/cron/service/timer.ts`
  (persisting `lastRunStatus` from the execution outcome), and
  `src/cron/service.persists-delivered-status.test.ts` (execution outcome
  distinguished from delivery acknowledgment). The existing inactive
  snapshot at `src/upstream/openclaw/` preserves the reference; the MIT
  license is retained at `docs/upstream/OPENCLAW-LICENSE`. No upstream
  scheduler, gateway, provider fallback or retry runtime is activated.
  SiraGPT's prohibition on replaying an entire effectful agent turn is a
  local safety policy, not a claim that OpenClaw disables all retries.

- **OpenCode** (https://github.com/anomalyco/opencode, MIT License) —
  SiraCode (`backend/src/services/sira-code/`) is an **independent rewrite**
  inspired by OpenCode's session/prompt loop, build vs plan agents,
  permissioned tools (read / edit / bash / grep), the plan→build
  session reminder (execute the approved plan; do not rewrite it),
  the permission reply (ask → once / always / reject, then execute),
  `SessionPrompt.ensureTitle` (title the session from the first
  real user message, once, without overwriting a custom title),
  tool-result truncation / transcript prune (`Truncate.output` +
  `SessionCompaction.prune`: cap by lines and bytes, keep the recent
  tail, shrink older tool output), and a reconnect summary
  (`SessionSummary`: compact snapshot so the client hydrates without
  the full event log), and a per-turn tool-round guard
  (`agent.steps` / last-step finalize: cap tool executions in one
  user turn and stop with a Spanish /agentes label), a
  sandboxed `bash`/`shell` contract (allowlisted read-ish
  commands, timeout + size caps, no network unless `allowNetwork`,
  Planificar stays read-only even after permission-resume; ~0%
  copy of `vendor/opencode` `shell.ts` — see AGENTS.md §25), and
  workspace-jailed grep/glob matching the OpenCode search contract
  (`pattern` / `path` / `include` / `limit`, bounded previews), and
  jailed `read` / `write` / `edit` matching the OpenCode file-tool
  contract (1-indexed offset, unique old_str, size caps, binary
  reject, symlink-aware path jail; Planificar stays read-only;
  Construir writes go through permission-resume when the composer
  asks), and a workspace-jailed `diagnostics` summary matching the
  OpenCode LSP.Diagnostic contract (`pretty` / `report`: severity
  labels, 1-based `[line:col]`, `<diagnostics file>` blocks, per-file
  cap; optional injectable runner instead of an Effect LSP client),
  and a native `question` / user-ask tool matching the OpenCode
  clarifying-ask contract (`questions[]` with `header` / `options` /
  `multiple`; replies are arrays of labels; Construir pauses on the
  existing permission-resume card; Planificar may ask read-only
  clarifications that never unlock writes), batched `multiedit`
  (atomic jailed edits[] with unique old_str; Planificar stays
  read-only), and a `task` subagent spawn stub that queues a child
  job via the existing agent-task APIs (`enqueueAgentTask` /
  `createTaskRecord`; Planificar only read-only children; no LLM
  loop in the stub).
  ~0% copy of `vendor/opencode` `read.ts` / `write.ts` /
  `edit.ts` / `src/lsp/diagnostic.ts` / `question.ts` / `task.ts`
  — see AGENTS.md §25.
  The native helpers are local and deterministic — no title-agent
  LLM, no Effect runtime, no Snapshot git-diff, no MAX_STEPS
  prompt dump, no ripgrep sidecar, no global tool-output
  directory, no silent swallow. No OpenCode source, SST console,
  Nix, desktop, Electron, or TUI was vendored into this tree.
  SiraGPT / SiraCode is **not affiliated with** OpenCode or Anomaly.
  The upstream MIT license text is retained at `vendor/opencode/LICENSE`
  for the historical sidecar reference only; the native engine does not
  depend on that tree.

  Conditional native file mutations draw on
  `anomalyco/opencode@ecbc6ccac85b3e8087b6445e584318419b9e2b34`,
  `packages/core/src/file-mutation.ts` and
  `packages/core/src/effect/keyed-mutex.ts` (MIT, Copyright (c) 2025 opencode).
  The expected-byte check, cooperating process-local serialization and
  exclusive-create contract are adapted into
  `backend/src/services/sira-code/{workspace,file-tools,apply-patch}.js` with Node
  APIs, not the upstream Effect runtime. The matching MIT text remains in
  `vendor/opencode/LICENSE`; this pin describes the consulted modules, not
  the entire historical vendor tree. Evidence and limitations are recorded
  in `docs/operations/OPENCODE_FILE_MUTATIONS.md`.

  Coding-engine recovery, multi-file patching, fuzzy path diagnosis,
  hierarchical instruction discovery and staged compaction draw on
  `anomalyco/opencode@4cf9db957485dd51a5b195fb6e2c1e03d8da1107` (MIT,
  Copyright (c) 2025 opencode), specifically:
  `packages/core/src/tool/plugin/edit.ts` (typographic normalization,
  LCS region-aware LF/CRLF ending preservation, actionable `missHint`),
  `packages/util/src/patch.ts` + `packages/core/src/tool/plugin/patch.ts`
  (heredoc stripping, `@@ [context]` seeking, `*** End of File`, 4-tier
  fuzzy `seek`, BOM preservation, two-phase pre-verification, case-only
  rename handling), `packages/core/src/tool/plugin/read.ts` +
  `packages/core/src/instruction-discovery.ts` (canonical look-alike
  recovery, 4-tier Levenshtein path suggestions, missing-parent diagnosis,
  hierarchical `AGENTS.md`/`CLAUDE.md` discovery with `preferAgents`), and
  `packages/core/src/session/compaction.ts` (staged exchange-level
  compaction preserving system prefix and newest exchange). Adapted
  natively in CommonJS inside
  `backend/src/services/codex/{opencode-coding-intel,edit-matching,build-tools,tool-scheduler,opencode-harness,agent-loop}.js`,
  `backend/src/services/codex/agent-sdk/index.js`, and
  `backend/src/services/sira-code/{apply-patch,file-tools,tool-result}.js`.
  Zero Effect-TS/Bun runtime, credentials, telemetry or UI files were
  copied or altered.

- **OpenCode engine** (https://github.com/anomalyco/opencode, MIT License,
  Copyright (c) 2025 opencode) — the Coding mode of `/agentes` runs this
  engine itself, not a rewrite: the npm package `@opencode/sdk` 2.6.7, built
  by its publisher from commit `2bf34b3e01552db6e50f062dc81a93ec2baca3f5`
  (npm provenance) and pinned with its integrity hashes in
  `backend/engines/opencode/package-lock.json`. No upstream source file is
  copied into this repository. `backend/engines/opencode/build.mjs` bundles
  the package while the backend image is built, and stops if any package in
  the bundle has a licence that was not reviewed; the bundle carries all
  their notices in `dist/THIRD_PARTY_NOTICES.txt`. The optional Claude Agent
  SDK peer (proprietary) is replaced by a stub and never bundled.
  What SiraGPT adds is its own: `backend/engines/opencode/src/`,
  `backend/src/services/codex/engine/`, the runner's
  `scripts/code-runner-workspace-agent.js` and `createEngineBridge` in
  `scripts/code-runner-utils.js`. Sharing, updates, telemetry, remote
  plugins, model catalogues and web search of the engine are off
  (`src/settings.mjs`), and its process receives no credential. Operation and
  how to change the version: `docs/operations/CODING_ENGINE.md`.
  SiraGPT is **not affiliated with** OpenCode or Anomaly.

- **Simple Icons** (https://simpleicons.org/, CC0 1.0) — brand-colored SVGs
  under `public/conexiones-logos/` used as official marks on `/conexiones`
  and `/gpts` app cards.

- **OpenCode** (https://github.com/sst/opencode, MIT License, © SST Inc.) —
  the tool-catalog mapping, permission-evaluate semantics (last-match-wins,
  default ask), read limits, public-repo clone and GitHub publish-plan
  contracts in `backend/src/services/codex/opencode-harness.js` plus the
  `POST /api/codex/projects/clone` and `/projects/:id/github/*` routes in
  `backend/src/routes/codex.js` are CommonJS ports of
  `packages/opencode/src/tool/registry.ts`,
  `packages/opencode/src/permission/index.ts` and
  `packages/opencode/src/tool/{read,write,edit,glob,grep,shell,task,todo,webfetch,websearch,skill,plan}.ts`.
  No Effect-TS runtime was copied. Read-only upstream reference vendored at
  `vendor/opencode/` (see `vendor/opencode/LICENSE`).

- **Hermes Agent** (https://github.com/NousResearch/hermes-agent, MIT License,
  © 2025 Nous Research, commit `8b69ec03af50de892ae0bca1f7e2384a8f6eb5a8`) —
  the `.agents/skills/pr-production-loop/SKILL.md` playbook (branch → commit →
  PR → CI → squash-merge → SHA-pinned publish) is a SiraGPT-native rewrite of
  the PR-lifecycle structure in upstream
  `skills/github/github-pr-workflow/SKILL.md` (branch/commit/open/CI/merge
  sections). No Hermes code, credentials, hostnames or agent runtime was
  copied; all paths, gates (`production-main`, required checks, `publish.sh`
  TARGET+PREVIOUS SHAs) and policies are SiraGPT-owned. The upstream MIT
  license text is retained at `.agents/hermes-upstream/LICENSE` (snapshot
  pinned in `.agents/hermes-upstream/SNAPSHOT.json`).
  The skill-library curator and Biblioteca deposit in
  `backend/src/services/agents/hermes-skill-curator.js`,
  `backend/src/services/agents/hermes-skill-hygiene.js`,
  `backend/src/services/agents/hermes-biblioteca.js` and
  `.agents/skills/biblioteca-deposit/SKILL.md` adapt Hermes curator
  observation → stale → archive (never delete), consolidation/rename-map
  hygiene, and `logs/curator/REPORT.md` landing. Native hash/name dedupe
  plus high-signal Biblioteca promote with provenance is SiraGPT-owned.
  No Python curator was copied; every write is keyed by `userId`.
  The skill-prompt sandbox and content-free `skill_run` audit in
  `backend/src/services/agents/skill-prompt-sandbox.js` adapt Hermes
  skill-load-into-context plus scan-before-inject (same MEMORY/USER
  pattern already live). Optional SKILL.md bodies stay reference data
  (AGENTS.md §17); they are never treated as system instructions.
  The memory write guard in
  `backend/src/services/agents/memory-write-guard.js` adapts the Hermes
  MEMORY.md / USER.md character-limit contract (tools/memory_tool.py)
  plus a per-user write rate-limit. Errors are Spanish with §16 codes
  (`E_PARAMS` / `E_QUOTA`). No Python memory tool was copied.
  Session-memory compaction and ranked retrieval in
  `backend/src/services/agents/hermes-memory-compaction.js` adapt the
  Hermes MEMORY.md / USER.md bounded-store idea (fold older log text,
  never drop profile facts). Native CommonJS; no `tools/memory_tool.py`
  dump, no OpenRouter, no paid summarizer on the default path.
  Profile + compacted-notes export/import in
  `backend/src/services/agents/hermes-memory-portability.js` adapts the
  Hermes memories/ portability idea (copy USER.md + folded notes, verify
  bytes). Snapshots carry a sha256 checksum of a canonical payload;
  import fails closed on mismatch, size caps, or unsafe content.
  Spanish errors and §16 codes. Per-user isolation: a snapshot never
  selects another user's store. No upstream dump.

  The owner checks in `backend/src/routes/hermes.js`,
  `backend/src/services/agents/cron/hermes-cron-bridge.js` and
  `backend/src/services/agents/hermes-tools.js` are SiraGPT-owned security
  corrections to the existing native bridge, not newly copied Hermes code.
  They use SiraGPT's canonical authentication and job ownership contracts;
  no upstream credentials, authentication server or scheduler is activated.


- **Document toolkit Python dependencies** — the document runner installs
  pinned releases of docxcompose, docx2python, striprtf, jsonschema, jsonpatch,
  jmespath, ijson, packaging, RapidFuzz, Pint, uncertainties, svgpathtools,
  Altair, vl-convert-python, DuckDB, PyArrow and ImageHash, followed by
  docx-mailmerge2 1.0.3, bibtexparser 2.1.0, rispy 0.10.0, odfdo 3.27.2,
  segno 1.6.6, zxing-cpp 3.1.1 and deepdiff 9.1.0. Original projects,
  exact release links, licenses, artifact license-file fingerprints and
  bundled-notice requirements are recorded in
  [`services/sandbox/runner/DOCUMENT_TOOLKIT_LIBRARIES.md`](services/sandbox/runner/DOCUMENT_TOOLKIT_LIBRARIES.md).
  These are installed dependencies, not copied upstream source. Their original
  copyright, LICENSE/COPYING and NOTICE files remain in the distributions;
  PyArrow's bundled notices and packaging's two offered licenses are retained.
  SiraGPT's `smoke_document_toolkit.py` contains native integration fixtures,
  registered by the existing precision smoke runner. The catalog has 84
  explicit entries: the previous 60, twenty-three advertised additions and the
  formerly transitive packaging pin. This does not assert universal
  document-format support.
  The seven subsequent libraries are installed under MIT (docx-mailmerge2,
  bibtexparser, rispy, deepdiff), Apache-2.0 (odfdo, zxing-cpp), or BSD-3-Clause
  (segno). Odfdo's original NOTICE identifies educational recipes under
  CC-BY-3.0; that attribution remains intact, and SiraGPT does not copy those
  recipes. Observed transitive packages pylatexenc 2.11, cachebox 5.2.3 and
  orderly-set 5.5.0 retain their MIT licenses and are not counted as new catalog
  entries. Exact artifact license-file hashes and the original API/release
  links for these dependencies are in the document toolkit inventory above.
  No CSL style collection or upstream document parser source is vendored.
