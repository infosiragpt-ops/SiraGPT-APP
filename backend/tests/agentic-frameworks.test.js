const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  BACKEND_PACKAGES,
  buildAgenticFrameworkStatus,
  buildLangChainToolRegistry,
  createSemanticKernelAdapter,
  inspectFrameworkImports,
} = require('../src/services/agents/agentic-frameworks');
const {
  createConfiguredRagAdapter,
} = require('../src/services/ai-product-os/adapters/rag-adapter');

test('agentic framework SDK imports are available', async () => {
  const imports = await inspectFrameworkImports({ force: true });
  for (const [id, pkg] of Object.entries(BACKEND_PACKAGES)) {
    assert.equal(imports[id].installed, true, `${pkg} should import`);
  }

  const rootLock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package-lock.json'), 'utf8'));
  for (const pkg of ['ai', '@ai-sdk/openai', '@ai-sdk/langchain', '@ai-sdk/react']) {
    assert.ok(rootLock.packages?.[`node_modules/${pkg}`], `${pkg} should be pinned in the root lockfile`);
  }
});

test('LangChain registry wraps siraGPT tools as tool descriptors', async () => {
  const registry = await buildLangChainToolRegistry([
    { name: 'web_search', description: 'Search the web' },
    { name: 'create_document', description: 'Create a file' },
  ]);

  assert.equal(registry.enabled, true);
  assert.deepEqual(registry.registeredTools, ['web_search', 'create_document']);
});

test('agentic framework status reports fallbacks without credentials', async () => {
  const previousProvider = process.env.AGENTIC_RAG_PROVIDER;
  const previousOpenAi = process.env.OPENAI_API_KEY;
  process.env.AGENTIC_RAG_PROVIDER = 'llamaindex';
  delete process.env.OPENAI_API_KEY;

  const status = await buildAgenticFrameworkStatus({
    tools: [{ name: 'rag_retrieve', description: 'Retrieve context' }],
    langGraphLayer: { enabled: true, provider: '@langchain/langgraph', nodes: ['plan'], checkpointer: 'MemorySaver', humanInTheLoop: true },
  });

  assert.equal(status.active.ragProvider, 'llamaindex');
  assert.equal(status.frameworks.llamaindex.enabled, true);
  assert.equal(status.frameworks.llamaindex.fallback, 'internal-token-overlap-no-openai-key');
  assert.equal(status.frameworks.semanticKernel.officialJavascriptSdk, false);
  assert.equal(status.frameworks.vercelAi.ready, true);

  if (previousProvider === undefined) delete process.env.AGENTIC_RAG_PROVIDER;
  else process.env.AGENTIC_RAG_PROVIDER = previousProvider;
  if (previousOpenAi === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = previousOpenAi;
});

test('framework checks reuse only project lock flags, including legacy entries, and refresh on replacement or removal', async t => {
  const cwd = path.resolve(__dirname, '..');
  const server = path.join(cwd, 'package-lock.json');
  const client = path.resolve(cwd, '..', 'package-lock.json');
  const nested = path.join(cwd, 'backend', 'package-lock.json');
  const data = new Map([
    [server, { dependencies: { langsmith: {}, ai: {} } }],
    [client, { packages: { 'node_modules/@ai-sdk/openai': {}, 'node_modules/@ai-sdk/langchain': {}, 'node_modules/@ai-sdk/react': {} } }],
  ]);
  let inode = 13n;
  const counts = new Map();
  const originalRead = fs.readFileSync, originalStat = fs.lstatSync;
  const paths = [server, client, nested];
  t.mock.method(process, 'cwd', () => cwd);
  t.mock.method(fs, 'lstatSync', (file, options) => {
    if (!paths.includes(file)) return originalStat(file, options);
    return data.has(file) ? { isFile: () => true, dev: 9n, ino: file === client ? inode : 6n, size: 100n, mtimeNs: 1n, ctimeNs: 2n } : undefined;
  });
  t.mock.method(fs, 'readFileSync', (file, options) => {
    if (!paths.includes(file)) return originalRead(file, options);
    counts.set(file, (counts.get(file) || 0) + 1);
    if (!data.has(file)) throw new Error('fixture missing');
    return JSON.stringify(data.get(file));
  });
  const run = tools => buildAgenticFrameworkStatus({ tools });
  const first = await run([{ name: 'tool_A' }]);
  assert.equal(first.frameworks.vercelAi.ready, true);
  assert.equal(first.frameworks.langsmith.installed, true);
  first.frameworks.vercelAi.packages.vercelAi.installed = false;
  const second = await run([{ name: 'tool_B' }]);
  assert.deepEqual(second.frameworks.langchain.registeredTools, ['tool_B']);
  assert.equal(second.frameworks.vercelAi.packages.vercelAi.installed, true);
  assert.deepEqual(counts, new Map([[server, 1], [client, 1]]));

  // A replacement can preserve mtime and size. A nested module is not
  // evidence for the exact top-level frontend package.
  inode++;
  data.set(client, { packages: { 'node_modules/other/node_modules/@ai-sdk/openai': {} } });
  assert.equal((await run()).frameworks.vercelAi.packages.vercelAiOpenai.installed, false);
  assert.equal(counts.get(client), 2);
  assert.equal(counts.get(server), 1);
  data.delete(server);
  assert.equal((await run()).frameworks.langsmith.installed, false);
  data.set(server, { packages: { 'node_modules/langsmith': {} } });
  const restored = await run();
  assert.equal(restored.frameworks.langsmith.installed, true);
  assert.equal(restored.frameworks.vercelAi.packages.vercelAi.installed, false);
});

test('Semantic Kernel-compatible adapter supports plugins, memory and agents', async () => {
  const kernel = createSemanticKernelAdapter();
  kernel.registerPlugin('Research', {
    summarize: {
      description: 'Summarize input',
      invoke: async ({ text }) => String(text).toUpperCase(),
    },
  });
  await kernel.memory.save('profile', 'tone', { value: 'formal' });

  const agent = kernel.createAgent({
    name: 'research_agent',
    instructions: 'Use registered research plugins.',
    plugins: ['research'],
  });
  const result = await kernel.runAgent(agent, {
    input: 'hola',
    tool: 'research.summarize',
    args: { text: 'hola' },
  });

  assert.equal(result.output, 'HOLA');
  assert.equal((await kernel.memory.get('profile', 'tone')).value, 'formal');
  assert.equal(kernel.capabilities().official_javascript_sdk, false);
});

test('configured RAG adapter can use LlamaIndex document objects with local fallback ranking', async () => {
  const previous = process.env.AGENTIC_RAG_PROVIDER;
  process.env.AGENTIC_RAG_PROVIDER = 'llamaindex';
  const rag = createConfiguredRagAdapter();
  await rag.ingest({
    collection: 'kb',
    documents: [
      { id: 'a', text: 'LangGraph supports durable execution and checkpoints.' },
      { id: 'b', text: 'A spreadsheet stores rows and formulas.' },
    ],
  });
  const hits = await rag.query({ collection: 'kb', query: 'durable checkpoints', mode: 'sparse', topK: 1 });
  const info = rag.collectionInfo('kb');

  assert.equal(rag.vendor, 'llamaindex');
  assert.equal(hits[0].id, 'a');
  assert.equal(info.provider, 'llamaindex');
  assert.equal(info.llamaDocumentCount, 2);

  if (previous === undefined) delete process.env.AGENTIC_RAG_PROVIDER;
  else process.env.AGENTIC_RAG_PROVIDER = previous;
});
