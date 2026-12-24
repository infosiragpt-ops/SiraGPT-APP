'use strict';

// Run with an isolated Node process and only the private fixture directory.
// Both HTTP producers must read the previous attempt before either can enqueue.
const { createLaunchFixture } = require('./agent-launch.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const [shared, owner, taskId] = process.argv.slice(2);
const fixture = createLaunchFixture();
const start = new Promise(resolve => process.once('message', resolve));
process.env.AGENT_TASK_STORE_DIR = shared;
let jobs = 0;
const db = require('../../src/config/database');
db.message = {
  async findMany() {
    process.send({ ready: true });
    await start;
    return [];
  },
};
fixture.control.enqueue = async (_payload, { jobId }) => {
  jobs++;
  await delay(50);
  return { id: jobId };
};

async function produce() {
  const row = fixture.store.getTaskSnapshotForUser(taskId, owner);
  const { taskRetry } = require('../../src/services/agents/agent-task-retry');
  const response = await require('supertest')(fixture.app)
    .post('/api/agent/task/' + taskId + '/retry').set('x-test-actor', owner)
    .send({ permission: 'default', chatId: row.chatId, attemptId: taskRetry(row).attemptId })
    .timeout({ deadline: 12000 });
  return { status: response.status, jobs, taskId, error: response.body.error };
}

produce().then(result => {
  process.send(result, () => process.disconnect());
}).catch(error => {
  process.exitCode = 1;
  process.send({ failed: error.name }, () => process.disconnect());
}).finally(() => {
  // createLaunchFixture only owns its own temporary tree, never the shared one.
  fixture.close();
});
