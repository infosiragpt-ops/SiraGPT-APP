'use strict';

// Only spawned by document-redis.cjs with a fresh socket-only Redis.
const { load } = require('./private-store.cjs');
const [mode, socket] = process.argv.slice(2);
if (typeof process.send !== 'function' || process.env.NODE_ENV !== 'test' ||
    !['office', 'officehttp', 'stall'].includes(mode) || !/^\/tmp\/sira-redis-[a-zA-Z0-9]{6}\/redis\.sock$/.test(socket)) {
  throw Error('Expected the private QA parent.');
}
const { once } = require('node:events');
const Redis = load('ioredis');
const { Worker } = load('bullmq');
const { startAgentRunnerWorker } = load('./src/services/agent-runner/queue');
const connection = new Redis({ path: socket, maxRetriesPerRequest: null });
class BriefLease extends Worker {
  constructor(name, handler, options) {
    super(name, handler, { ...options, lockDuration: 800, stalledInterval: 250 });
  }
}

async function run(params) {
  await connection.rpush('effects-' + mode, params.instruction);
  if (mode === 'stall') {
    // Simulate process loss between an irreversible effect and completion.
    process.exit(72);
  }
  const { runAgentRunnerForChat } = load('./src/services/agent-runner');
  const steps = [
    ['execute_python', { code: [
      'from docx import Document',
      'doc=Document()',
      'doc.add_heading("Registro del vivero", level=1)',
      'doc.add_paragraph("Total de plantas 418")',
      'doc.save("/workspace/outputs/vivero.docx")',
    ].join('\n') }],
    ['inspect_document', { path: 'outputs/vivero.docx' }],
    ['verify_visual', { after: 'outputs/vivero.docx', checklist: ['Título y cantidad'],
      expect: { contains: ['Total de plantas 418'] } }],
  ];
  let calls = 0;
  // Only the model is scripted. The runner must produce, verify and save
  // the actual Word bytes. The parent opens them in another process.
  const client = { chat: { completions: { create: async () => {
    if (calls === 2 && process.env.SIRA_QA_HOLD === '1') {
      const resume = once(process, 'message', { signal: AbortSignal.timeout(45_000) });
      process.send('held');
      if ((await resume)[0] !== 'continue') throw Error('Unexpected QA command');
    }
    const item = steps[calls++];
    const message = item ? { role: 'assistant', content: null, tool_calls: [{
      type: 'function', id: 'qa-' + calls, function: { name: item[0], arguments: JSON.stringify(item[1]) },
    }] } : { role: 'assistant', content: 'Informe de prueba listo.' };
    return { choices: [{ message }] };
  } } } };
  return runAgentRunnerForChat({ ...params, prisma: null, driver: 'local', client, persistMemory: false });
}

const worker = startAgentRunnerWorker({
  queueName: mode, connection, run, WorkerImpl: mode === 'stall' ? BriefLease : Worker,
  ...(mode === 'officehttp' && process.env.SIRA_QA_DROP_PUBSUB !== '1' ? {} : { publish: async () => {} }), // exercise both live stages and polling
});

worker.waitUntilReady().then(() => process.send('ready'));
process.on('disconnect', async () => {
  try { await worker.close(true); }
  finally { connection.disconnect(); }
  // A normal server keeps its checkpoint client open for further turns.
  // This isolated worker has completed its only dispatch.
  process.exit(0);
});
