'use strict';

const { executionSignal } = require('../agent-harness/tool-lifetime');
const { raceWithSignal } = require('../../utils/async-guard');

// Read the authenticated account's profile for every turn. Older accounts
// have no preference. A client can opt out while its settings save is
// pending, but it cannot grant a permission denied by the server.
function automaticMemoryAllowed(user, { disableMemory } = {}) {
  if (!user || disableMemory === true) return false;
  const enabled = user.settings?.capabilities?.memories;
  return enabled === undefined || enabled === true;
}

async function readAutomaticMemory(prisma, userId, options = {}) {
  if (!userId || options.disableMemory === true) return false;
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { settings: true } });
    return automaticMemoryAllowed(user, options);
  } catch {
    // Missing permission must not turn into a fallback to the default store.
    return false;
  }
}

// The preference can be changed on a second replica while an extractor,
// an embedding operation or a document job is in flight. Share only an
// outstanding check for this turn. Never cache a settled permission.
function memoryWriteCheck(prisma, userId) {
  let checking;
  return (owner = userId) => {
    if (owner !== userId) return Promise.resolve(false);
    checking ??= readAutomaticMemory(prisma, userId).finally(() => { checking = null; });
    return checking;
  };
}

// The runner normally falls back to its own personal-memory store, even
// with persistMemory=false. Override both directions when the user opts out.
const emptyStore = Object.freeze({
  recall: async () => [],
  persist: async () => ({ stored: 0 }),
});

function runnerMemoryOptions(enabled, allowed) {
  if (enabled !== true) return { disableMemory: true, memoryStore: emptyStore, persistMemory: false };
  if (!allowed) return {};
  const store = require('../agent-runner/memory').createDefaultMemoryStore();
  return {
    memoryStore: {
      async recall(args) {
        if (!args?.userId || !await allowed(args.userId)) return [];
        const items = await store.recall(args);
        return items.length && !await allowed(args.userId) ? [] : items;
      },
      async persist(args) {
        if (!args?.userId || !await allowed(args.userId)) return { stored: 0 };
        return store.persist({ ...args, canAppend: allowed });
      },
    },
  };
}

// /doc/generate has its own runner entry. A queue worker must resolve a
// fresh policy too, since callbacks cannot be sent through the queue.
async function documentMemoryOptions(prisma, { userId, disableMemory, standaloneDocument }) {
  if (!userId || standaloneDocument || disableMemory === true || !require('../agent-runner/memory').memoryEnabled()) {
    return runnerMemoryOptions(false);
  }
  const allowed = memoryWriteCheck(prisma, userId);
  return runnerMemoryOptions(await allowed(), allowed);
}

// Keep independent connectors and project tools. These tools read or
// change personal facts, or retrieve the owner's other conversations.
function withoutMemoryTools(tools) {
  return tools.filter(tool => !isMemoryTool(tool));
}

function isMemoryTool(tool) {
  return /^memory_|^chat_history_search$/.test(tool?.name);
}

function guardMemoryTools(tools, userId, allowed, onRead) {
  return tools.map(tool => !isMemoryTool(tool) ? tool : {
    ...tool,
    async execute(input, context, readSignal) {
      const denied = { ok: false, error: 'memory_disabled' };
      if (!userId || context?.userId !== userId) return denied;
      // Only recall runs inside the task read window. A permission check can
      // outlive that window; do not start a lookup or confirm a late result.
      const signal = tool.name === 'memory_recall' && (readSignal || context.signal || context.callSignal)
        ? executionSignal(context.signal, context.callSignal, readSignal) : null;
      const stopped = { ok: false, error: 'aborted' };
      const check = signal ? () => raceWithSignal(Promise.resolve(allowed()), signal) : allowed;
      if (signal?.aborted) return stopped;
      try {
        if (!await check()) return denied;
        if (signal?.aborted) return stopped;
        const result = signal ? await tool.execute(input, context, signal) : await tool.execute(input, context);
        // Hide a read completed after opt-out. Never turn an acknowledged
        // write or deletion into a failure which could invite a replay.
        if (tool.name !== 'memory_write' && tool.name !== 'memory_forget') {
          if (signal?.aborted) return stopped;
          if (!await check()) return denied;
          if (signal?.aborted) return stopped;
          onRead?.();
        }
        return result;
      } catch (err) {
        if (signal?.aborted) return stopped;
        throw err;
      }
    },
  });
}

module.exports = {
  automaticMemoryAllowed, readAutomaticMemory, memoryWriteCheck,
  withoutMemoryTools, guardMemoryTools, runnerMemoryOptions, documentMemoryOptions,
};
