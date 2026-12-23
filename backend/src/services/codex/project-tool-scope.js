'use strict';

// A live binding is necessary but insufficient. A chat can be detached or
// repointed between preflight, a human approval and the actual tool call.
// Pin the server's selection for this turn, never the client's project ID.
function matchesProject(project, { projectId, chatId, userId }) {
  return Boolean(project?.id && !project.deletedAt
    && (!projectId || String(project.id) === String(projectId))
    && (project.chatId == null || String(project.chatId) === String(chatId))
    && (project.userId == null || String(project.userId) === String(userId))
    && (project.status == null || project.status === 'ready'));
}

function toolBinding(ctx, base) {
  const projectId = ctx?.codingWorkspace?.projectId;
  if (!projectId) return base;
  const { chatId, userId, signal } = ctx;
  return {
    ...base,
    async findProjectForChat(input) {
      if (signal?.aborted || !chatId || !userId || String(input.userId) !== String(userId)
        || String(input.chatId) !== String(chatId)) return null;
      const project = await base.findProjectForChat(input);
      return !signal?.aborted && matchesProject(project, { userId, chatId, projectId }) ? project : null;
    },
  };
}

module.exports = { matchesProject, toolBinding };
