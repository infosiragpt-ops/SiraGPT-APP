# The coding engine of `/agentes`

In Coding, the work of a turn is done by the engine of
[OpenCode](https://github.com/anomalyco/opencode) (MIT): the same agent, tools,
sub-agents and session memory, with the model the user chose in SiraGPT.
Nothing of its interface, accounts or model catalogue is used.

## Where each part runs

| Part | Where | What it can reach |
|---|---|---|
| Engine | One child process of the backend, `engines/opencode/dist/engine.mjs`. Starts with the first Coding turn and ends after 15 minutes without any | Nothing by itself: no credential, no port, no project disk. It asks the backend for everything |
| Backend side | `backend/src/services/codex/engine/` | The model client of the turn, the permissions of the chat, the runner token |
| Workspace agent | `scripts/code-runner-workspace-agent.js`, one per open connection, inside the runner | Only the files and processes of that project: it runs with the project's own uid |

One turn:

1. `agentic-chat-stream` hands a turn of a chat with a linked project to
   `engine/turn.js` instead of the built-in loop. The answer has the same shape,
   so saving, billing and the timeline do not change.
2. Each model call of the engine comes to `model-gateway.js`, which uses the
   exact client and model of the turn. There is no fallback to another model.
3. Before each tool the engine asks. `actions.js` turns the question into the
   chat's own tool (`project_read`, `project_edit`, `project_exec`…), with its
   permission and its row. With «Solo lectura» the chat answers without tools,
   so the engine does not run.
4. The engine works on the project through a WebSocket
   (`GET /workspace/engine`, same token as the rest of the control API). Closing
   it ends every process that the turn left running.
5. `finish-check.js` compares what the answer claims with what was really done.
   A claim without proof goes back to the engine; it is never shown as true.

If the engine cannot be used and nothing was done yet (a build without the
bundle, an older runner, a model without native tools or with less than 60,000
tokens of context), the turn goes on with the built-in loop.

## Limits

25 minutes of work per turn (waiting for an approval does not count), 60 steps,
2 minutes per command (10 for tests, builds and installs), 1.5 GB of memory for
the engine process, 20 connections per runner and 4 per project, two files of
up to 20 MB served at once per connection.

## Build and checks

- `backend/Dockerfile` installs the pinned package without running its scripts,
  bundles it and starts the bundle once as the runtime user
  (`scripts/verify-coding-engine.cjs`). An image whose engine does not start is
  not built.
- `npm ci && npm run build && npm test` in `backend/engines/opencode` runs whole
  turns against the real engine with a scripted model. In them the engine's
  process may not open a connection or a port, nor start a program. CI does the
  same in the «Coding engine» job, and starts the musl bundle on
  `node:22-alpine`.
- `scripts/audit-engine-production.cjs` audits its dependencies.

## Changing the version

1. Set the exact version in `backend/engines/opencode/package.json` and run
   `npm install --package-lock-only`. Never use a range: `src/sdk.mjs` imports
   two internal files of the package.
2. Read the changes in plugins, tools and permissions upstream.
   `src/settings.mjs` is an allow-list, so whatever is new stays off until it is
   added there on purpose.
3. Run the three commands above, `npm run licenses:report` in the root, and
   update the commit in `THIRD_PARTY_NOTICES.md`.
