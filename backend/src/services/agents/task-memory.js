'use strict';

const { readAutomaticMemory, runnerMemoryOptions, withoutMemoryTools, guardMemoryTools, memoryWriteCheck } = require('../memory/automatic');

// A queued job may run on another worker hours after submission. A request
// can prohibit personal memory for this job but cannot grant access to it.
// The model sees no disabled tools. Also check at the moment of recall so
// turning memory off while the model is working takes effect on its next read.
async function taskMemoryPolicy(prisma, task, tools) {
  const { userId, disableMemory } = task;
  const enabled = await readAutomaticMemory(prisma, userId, { disableMemory });
  if (!enabled) return {
    tools: withoutMemoryTools(tools),
    runnerOptions: async () => runnerMemoryOptions(false),
  };
  const allowed = memoryWriteCheck(prisma, userId);
  return {
    tools: guardMemoryTools(tools, userId, allowed),
    // Document processing is a separate entry point with its own personal
    // store. A disabled store must not be replaced by the runner's default.
    runnerOptions: async () => runnerMemoryOptions(await allowed(), allowed),
  };
}

module.exports = { taskMemoryPolicy };
