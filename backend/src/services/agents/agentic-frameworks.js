const fs = require('fs');
const path = require('path');
const { z } = require('zod');
const { createSemanticKernelAdapter } = require('./semantic-kernel-adapter');

const BACKEND_PACKAGES = Object.freeze({
  langgraph: '@langchain/langgraph',
  langchain: 'langchain',
  langchainOpenai: '@langchain/openai',
  langsmith: 'langsmith',
  llamaindexOpenai: '@llamaindex/openai',
  llamaindexWorkflowCore: '@llamaindex/workflow-core',
  llamaindexWorkflow: '@llamaindex/workflow',
  llamaindex: 'llamaindex',
});

const FRONTEND_PACKAGES = Object.freeze({
  vercelAi: 'ai',
  vercelAiOpenai: '@ai-sdk/openai',
  vercelAiLangchain: '@ai-sdk/langchain',
  vercelAiReact: '@ai-sdk/react',
});

let cachedImports = null;
// Persist only the five presence flags for the two shipped lockfiles.
// A different working directory can still be inspected without retaining it.
const projectLocks = new Set([
  path.resolve(__dirname, '../../../package-lock.json'),
  path.resolve(__dirname, '../../../../package-lock.json'),
]);
const tracked = [BACKEND_PACKAGES.langsmith, ...Object.values(FRONTEND_PACKAGES)];
const lockPresence = new Map();

async function buildAgenticFrameworkStatus({
  tools = [],
  langGraphLayer = null,
  ragProvider = process.env.AGENTIC_RAG_PROVIDER || 'internal',
  agentEngine = process.env.AGENTIC_AGENT_ENGINE || 'react',
} = {}) {
  const imports = await inspectFrameworkImports();
  const langChainTools = await buildLangChainToolRegistry(tools);
  const semanticKernel = buildSemanticKernelSummary(tools);
  const cwd = process.cwd();
  const current = packagesInLock(path.join(cwd, 'package-lock.json'));
  const langSmith = buildLangSmithSummary(current.has(BACKEND_PACKAGES.langsmith)
    || packagesInLock(path.join(cwd, 'backend', 'package-lock.json')).has(BACKEND_PACKAGES.langsmith));
  const vercelAi = inspectFrontendPackages(current, packagesInLock(path.join(cwd, '..', 'package-lock.json')));

  return {
    version: 'siragpt-agentic-framework-stack-2026-04',
    active: {
      agentEngine: ['react', 'langchain'].includes(agentEngine) ? agentEngine : 'react',
      ragProvider: ['internal', 'llamaindex'].includes(ragProvider) ? ragProvider : 'internal',
      orchestration: langGraphLayer?.enabled ? 'langgraph' : 'deterministic-runner',
      tracing: langSmith.enabled ? 'langsmith' : 'local',
      uiStreamBridge: vercelAi.ready ? 'vercel-ai-sdk' : 'sse',
    },
    frameworks: {
      langgraph: {
        package: BACKEND_PACKAGES.langgraph,
        installed: imports.langgraph.installed,
        enabled: Boolean(langGraphLayer?.enabled),
        fallback: langGraphLayer?.fallback || null,
        nodes: langGraphLayer?.nodes || [],
        checkpointer: langGraphLayer?.checkpointer || null,
        humanInTheLoop: Boolean(langGraphLayer?.humanInTheLoop),
        error: langGraphLayer?.error || imports.langgraph.error || null,
      },
      langchain: {
        package: BACKEND_PACKAGES.langchain,
        installed: imports.langchain.installed,
        enabled: langChainTools.enabled,
        registeredTools: langChainTools.registeredTools,
        error: langChainTools.error || imports.langchain.error || null,
      },
      langsmith: langSmith,
      llamaindex: {
        package: BACKEND_PACKAGES.llamaindex,
        installed: imports.llamaindex.installed,
        enabled: ragProvider === 'llamaindex' && imports.llamaindex.installed,
        provider: ragProvider === 'llamaindex' && imports.llamaindex.installed ? 'llamaindex' : 'internal',
        fallback: ragProvider === 'llamaindex' && !process.env.OPENAI_API_KEY ? 'internal-token-overlap-no-openai-key' : null,
        workflowInstalled: imports.llamaindexWorkflow.installed && imports.llamaindexWorkflowCore.installed,
        error: imports.llamaindex.error || null,
      },
      semanticKernel: semanticKernel,
      vercelAi,
    },
    observability: {
      langsmithProject: process.env.LANGSMITH_PROJECT || null,
      langsmithTracing: langSmith.enabled,
      traceExport: langSmith.enabled ? 'langsmith' : 'local-events',
    },
  };
}

async function inspectFrameworkImports({ force = false } = {}) {
  if (cachedImports && !force) return cachedImports;
  const entries = Object.entries(BACKEND_PACKAGES);
  const results = {};
  for (const [id, pkg] of entries) {
    results[id] = await tryImport(pkg);
  }
  cachedImports = results;
  return results;
}

async function tryImport(pkg) {
  // We only need to know whether the package is installed and resolvable —
  // we don't actually need the module's exports here. Using `require.resolve`
  // instead of `await import(pkg)` avoids loading every llamaindex /
  // langchain bundle at boot, which (a) wastes ~200ms of startup and
  // (b) triggers llamaindex's "was already imported" warning because the
  // four @llamaindex/* packages each ship their own copy of
  // @llamaindex/core and the runtime flags duplicates the first time
  // they coexist in the module graph.
  try {
    require.resolve(pkg);
    return {
      package: pkg,
      installed: true,
    };
  } catch (err) {
    return {
      package: pkg,
      installed: false,
      error: err?.message || String(err),
    };
  }
}

async function buildLangChainToolRegistry(tools = []) {
  try {
    const mod = await import('langchain');
    const toolFactory = mod.tool;
    if (typeof toolFactory !== 'function') throw new Error('langchain.tool export unavailable');
    const schema = z.object({}).passthrough();
    const registered = tools.map((tool) => toolFactory(
      async (args) => ({ tool: tool.name, args, delegated: true }),
      {
        name: normalizeToolName(tool.name),
        description: tool.description || tool.name,
        schema,
      }
    ));
    return {
      enabled: true,
      registeredTools: registered.map((tool) => tool.name).filter(Boolean),
    };
  } catch (err) {
    return {
      enabled: false,
      registeredTools: tools.map((tool) => normalizeToolName(tool.name)),
      error: err?.message || String(err),
    };
  }
}

function buildSemanticKernelSummary(tools = []) {
  const kernel = createSemanticKernelAdapter();
  const functions = {};
  for (const tool of tools) {
    functions[normalizeToolName(tool.name)] = {
      description: tool.description || tool.name,
      schema: tool.parameters || null,
      invoke: async (args) => ({ tool: tool.name, args, delegated: true }),
    };
  }
  if (Object.keys(functions).length > 0) {
    kernel.registerPlugin('siragpt_tools', functions);
  }
  const capabilities = kernel.capabilities();
  return {
    package: 'official-compatible-adapter',
    installed: true,
    enabled: true,
    officialJavascriptSdk: false,
    officialSupportedLanguages: capabilities.official_supported_languages,
    plugins: kernel.listPlugins(),
  };
}

function buildLangSmithSummary(installed) {
  const tracing = /^(1|true|yes)$/i.test(String(process.env.LANGSMITH_TRACING || process.env.LANGCHAIN_TRACING_V2 || ''));
  const hasKey = Boolean(process.env.LANGSMITH_API_KEY);
  return {
    package: BACKEND_PACKAGES.langsmith,
    installed,
    enabled: tracing && hasKey,
    configured: { tracing, apiKey: hasKey, project: process.env.LANGSMITH_PROJECT || null },
    fallback: tracing && !hasKey ? 'local-events-no-langsmith-api-key' : null,
  };
}

function inspectFrontendPackages(current, parent) {
  const packages = {};
  let ready = true;
  for (const [id, pkg] of Object.entries(FRONTEND_PACKAGES)) {
    const installed = parent.has(pkg) || current.has(pkg);
    packages[id] = { package: pkg, installed };
    ready = ready && installed;
  }
  return {
    package: 'ai-sdk',
    installed: ready,
    ready,
    bridge: ready ? 'agent-task-state-to-ui-message' : 'sse-only',
    packages,
  };
}

function lockStamp(file) {
  if (!projectLocks.has(file)) return null;
  try {
    const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    return info?.isFile() ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':') : null;
  } catch {
    return null;
  }
}

function packagesInLock(file) {
  const stamp = lockStamp(file);
  const cached = lockPresence.get(file);
  if (stamp && cached?.stamp === stamp) return cached.installed;
  lockPresence.delete(file);
  try {
    const lock = JSON.parse(fs.readFileSync(file, 'utf8'));
    const installed = new Set(tracked.filter(pkg => lock.packages?.[`node_modules/${pkg}`] || lock.dependencies?.[pkg]));
    if (stamp && stamp === lockStamp(file)) lockPresence.set(file, { stamp, installed });
    return installed;
  } catch {
    return new Set();
  }
}

function normalizeToolName(value) {
  return String(value || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

module.exports = {
  BACKEND_PACKAGES,
  FRONTEND_PACKAGES,
  buildAgenticFrameworkStatus,
  buildLangChainToolRegistry,
  createSemanticKernelAdapter,
  inspectFrameworkImports,
};
