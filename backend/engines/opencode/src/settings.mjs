// How SiraGPT configures the engine: one provider with the one model the user chose, the project's disk and shell
// through the runner, and nothing that acts on the backend host.
export const PROVIDER_ID = 'sira'
export const MODEL_URL = 'http://model.sira.invalid/v1'

const deny = (action, resource = '*') => ({ action, resource, effect: 'deny' })
const allow = (action, resource = '*') => ({ action, resource, effect: 'allow' })
const ask = (action, resource = '*') => ({ action, resource, effect: 'ask' })

// An allow-list: whatever a new version adds stays off until it is reviewed. An unknown name outside
// `opencode.*` and `siragpt.*` would be fetched from npm, so none belongs here.
const PLUGINS = [
  'opencode.agent', 'opencode.plan', 'opencode.vcs.git',
  'opencode.tool.input.repair', 'opencode.tool.read', 'opencode.tool.write', 'opencode.tool.edit',
  'opencode.tool.glob', 'opencode.tool.grep', 'opencode.tool.shell', 'opencode.tool.cancel',
  'opencode.tool.question', 'opencode.tool.subagent', 'opencode.tool.todo',
  'opencode.prompt.openai', 'opencode.prompt.anthropic', 'opencode.prompt.arcee', 'opencode.prompt.meta', 'opencode.prompt.kimi',
  'opencode.config.agent', 'opencode.config.provider', 'opencode.config.compaction', 'opencode.config.tool-output',
  'opencode.config.instruction', 'opencode.config.shell', 'opencode.config.image',
  'siragpt.*',
]

/** `model`: { id, name, context, output, images, reasoning, legacyMaxTokens }. */
export function engineSettings({ model, steps }) {
  return {
    model: `${PROVIDER_ID}/${model.id}`,
    providers: {
      [PROVIDER_ID]: {
        name: 'SiraGPT',
        package: '@opencode/ai/providers/openai-compatible',
        // The backend answers with whole responses and gives up on a silent provider long before this.
        settings: { baseURL: MODEL_URL, apiKey: 'none', headerTimeout: 600_000, chunkTimeout: 600_000 },
        models: {
          [model.id]: {
            name: model.name,
            limit: { context: model.context, output: model.output },
            // Without `input` the engine sends pictures to a model that cannot see them.
            capabilities: {
              tools: true, input: model.images ? ['text', 'image'] : ['text'], output: ['text'],
              reasoning: { supported: model.reasoning !== false },
            },
            ...(model.legacyMaxTokens ? { compatibility: { maxTokensField: 'max_tokens' } } : {}),
          },
        },
      },
    },
    plugins: ['-*', ...PLUGINS],
    // If our provider were ever unusable, the engine would pick a free public model and send it the user's code.
    policies: [
      deny('provider.use'), allow('provider.use', PROVIDER_ID),
      deny('integration.connect'), deny('integration.use'), allow('integration.use', PROVIDER_ID),
      deny('websearch.use'), deny('mcp.use'),
    ],
    // Every write and command asks, and the only one that answers is the gate of SiraGPT (chat-engine.mjs). A
    // plugin that fails to load is dropped by the engine without a word, and then nothing gets approved.
    // Never an `allow` here: these rules reach every agent and the last match wins.
    permissions: [
      ...['execute', 'websearch', 'webfetch', 'classify', 'generate_image', 'generate_video', 'opencode_*'].map((action) => deny(action)),
      // Outside the project there is only the engine's own directory, where the output of a long command is kept:
      // the runner's agent shows nothing else.
      ask('external_directory'), ask('edit'), ask('shell'),
      deny('read', '*.env'), deny('read', '*.env.*'), allow('read', '*.env.example'),
      deny('edit', '*.env'), deny('edit', '*.env.*'), ask('edit', '*.env.example'),
    ],
    agents: {
      build: { steps },
      general: { steps },
      // The stock Plan only blocks file edits: its shell and its general child can still write.
      plan: { steps, permissions: [deny('edit'), deny('shell'), deny('subagent', 'general')] },
      explore: { steps, permissions: [deny('edit'), deny('shell')] },
    },
    // Runs before a step that would not fit. In the background it would spend tokens nobody asked for.
    compaction: { auto: true, background: false },
    experimental: { todo: true },
    automations: false,
    websearch: false,
    share: 'disabled',
    update: 'disable',
  }
}
