'use strict';

// Small native loop trace with one completed read, no request in flight.
// The boot pass, not this helper, supplies the terminal recovery receipt.
function interruptedRead(taskId, overrides = {}) {
  const goal = 'Busca una referencia ficticia';
  const args = JSON.stringify({ query: 'guía ficticia' });
  const observation = { ok: true, sources: [{ title: 'Guía', url: 'https://example.org/guia' }] };
  const savedAt = new Date(Date.now() - 10_000).toISOString();
  const jobId = 'initial-' + taskId;
  const events = [
    { type: 'queue_status', taskId, status: 'running', jobId },
    { type: 'step_start', id: 's1' },
    { type: 'tool_call', tool: 'web_search', stepId: 's1' },
    { type: 'tool_output', tool: 'web_search', stepId: 's1', partial: true },
    { type: 'tool_output', tool: 'web_search', stepId: 's1', ...observation },
    { type: 'step_done', id: 's1', ok: true },
    { type: 'checkpoint', status: 'saved', payload: { stepId: 's1' } },
  ].map((event, i) => ({ seq: i + 1, ts: savedAt, ...event }));
  return {
    taskId, jobId, userId: 'u1', chatId: 'chat-' + taskId,
    userMessageId: 'question-' + taskId, assistantMessageId: 'answer-' + taskId,
    status: 'running', createdAt: savedAt, updatedAt: savedAt, lastEventAt: savedAt,
    agentGoal: goal, displayGoal: goal, model: 'gpt-4o', maxSteps: 40,
    events, lastEventSeq: events.length, streamState: {
      done: false, steps: [{ id: 's1', status: 'done', toolCalls: [{ tool: 'web_search', output: observation }] }],
    },
    runnerCheckpoint: {
      v: 2, savedAt, elapsedMs: 40, stepsCompleted: 1,
      messages: [
        { role: 'user', content: goal },
        { role: 'assistant', tool_calls: [{ id: 'read', type: 'function', function: { name: 'web_search', arguments: args } }] },
        { role: 'tool', tool_call_id: 'read', content: JSON.stringify(observation) },
      ],
      steps: [{ step: 0, actions: [{ tool: 'web_search', args, observation }] }],
      toolUsageMap: { web_search: 1 }, toolErrorBudget: {},
    },
    ...overrides,
  };
}

function fakeHistory(...tasks) {
  const lookup = (chatId, userId) => tasks.find(task => task.chatId === chatId && task.userId === userId);
  return {
    chat: { findFirst: async ({ where }) => lookup(where.id, where.userId) ? { id: where.id, projectId: null } : null },
    message: { findMany: async ({ where }) => {
      const task = lookup(where.chatId, where.chat.userId);
      if (!task || task.taskId !== where.metadata.equals) return [];
      const { taskId, chatId, displayGoal, userMessageId, assistantMessageId } = task;
      return [
        { id: userMessageId, chatId, role: 'USER', deletedAt: null, content: displayGoal,
          metadata: { taskId, source: 'agent-task-user', fileIds: task.fileIds || [] } },
        { id: assistantMessageId, chatId, role: 'ASSISTANT', deletedAt: null,
          metadata: { taskId, source: 'agent-task', displayGoal, status: 'running' } },
      ];
    } },
  };
}

function interrupt(taskStore, ...tasks) {
  for (const task of tasks) taskStore.writeTaskSnapshot(task);
  const { recovered } = taskStore.recoverStaleRunningTasks({ staleAfterMs: 0, reason: 'recovered_after_boot' });
  return { prisma: fakeHistory(...tasks), recoveredRows: recovered };
}

module.exports = { interruptedRead, fakeHistory, interrupt };
