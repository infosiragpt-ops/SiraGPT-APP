'use strict';

/**
 * In-memory, user-scoped SiraCode sessions.
 *
 * Messages are event-sourced: every user prompt, tool call, permission
 * and assistant part is appended. Sessions never leak across users.
 */

const crypto = require('crypto');
const { DEFAULT_AGENT_ID, resolveAgentId, getAgent } = require('./agents');
const { createWorkspace } = require('./workspace');
const { snapshot, restore, projectKey } = require('./project-store');
const { publicPlan } = require('./plan-handoff');
const { DEFAULT_TITLE, isDefaultTitle } = require('./session-title');
const { describePending } = require('./question-tool');

const sessions = new Map();
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function publicSession(session) {
  const agent = getAgent(session.agentId);
  return {
    id: session.id,
    agent: agent.id,
    agentLabel: agent.label,
    title: session.title || DEFAULT_TITLE,
    userId: session.userId,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    plan: publicPlan(session.plan),
    chatId: session.chatId || null,
    pendingPermissions: [...(session.pendingPermissions || [])].map(([permissionId, pending]) => (
      describePending(permissionId, pending)
    )),
  };
}

async function createSession({
  userId,
  agent = DEFAULT_AGENT_ID,
  model = '',
  title = '',
  chatId = '',
  projectId = '',
  persistEnv = process.env,
} = {}) {
  const id = newId('sc');
  const agentId = resolveAgentId(agent, { allowInternal: false });
  const workspace = await createWorkspace(id);
  const now = Date.now();
  const rawTitle = String(title || '').trim();
  const key = projectKey(chatId || projectId);
  const session = {
    id,
    userId: String(userId || ''),
    agentId,
    model: String(model || ''),
    title: rawTitle && !isDefaultTitle(rawTitle) ? rawTitle.slice(0, 200) : DEFAULT_TITLE,
    chatId: key || null,
    persistEnv,
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    messages: [],
    events: [],
    seq: 0,
    workspace,
    abort: null,
    pendingPermissions: new Map(),
    permissionGrants: new Set(),
    permission: 'default',
    plan: null,
  };
  if (key && session.userId) {
    try {
      await restore(workspace, session.userId, key, persistEnv);
    } catch (err) {
      await workspace.destroy().catch(() => {});
      throw err;
    }
  }
  sessions.set(id, session);
  return session;
}

function getSession(id) {
  return sessions.get(String(id || '')) || null;
}

function requireOwnedSession(id, userId) {
  const session = getSession(id);
  if (!session) {
    const err = new Error('sesión no encontrada');
    err.code = 'session_not_found';
    err.status = 404;
    throw err;
  }
  if (!session.userId || !userId || session.userId !== String(userId)) {
    const err = new Error('sesión no encontrada');
    err.code = 'session_not_found';
    err.status = 404;
    throw err;
  }
  return session;
}

function switchAgent(session, agentId) {
  const next = resolveAgentId(agentId, { allowInternal: false });
  if (session.agentId !== next) {
    session.pendingPermissions.clear();
    session.permissionGrants.clear();
  }
  session.agentId = next;
  session.updatedAt = Date.now();
  return session;
}

function appendMessage(session, message) {
  const row = {
    id: message.id || newId('msg'),
    role: message.role,
    content: message.content || '',
    parts: Array.isArray(message.parts) ? message.parts : [],
    agentId: session.agentId,
    ts: Date.now(),
  };
  session.messages.push(row);
  session.updatedAt = row.ts;
  return row;
}

function abortSession(session) {
  session.status = 'cancelled';
  session.pendingPermissions.clear();
  session.updatedAt = Date.now();
  if (session.abort) {
    try { session.abort.abort(); } catch { /* already aborted */ }
  }
  return session;
}

function requireIdle(session) {
  if (session.abort) {
    const err = new Error('Ya hay una operación en curso en esta sesión.');
    err.code = 'session_busy';
    err.status = 409;
    throw err;
  }
}

// A prompt and an approved action touch the same workspace. Keep the lock
// until the operation settles, even if a running tool is slow to stop.
async function withSessionOperation(session, signal, run) {
  requireIdle(session);
  const controller = new AbortController();
  session.abort = controller;
  try {
    return await run(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
  } finally {
    if (session.abort === controller) session.abort = null;
  }
}

function listUserSessions(userId) {
  const uid = String(userId || '');
  return [...sessions.values()]
    .filter((s) => !uid || s.userId === uid)
    .map(publicSession);
}

async function destroySession(session) {
  abortSession(session);
  if (session.chatId && session.userId && session.workspace) {
    await snapshot(session.workspace, session.userId, session.chatId, session.persistEnv).catch(() => {});
  }
  sessions.delete(session.id);
  if (session.workspace && typeof session.workspace.destroy === 'function') {
    await session.workspace.destroy().catch(() => {});
  }
}

function sweepExpired(now = Date.now(), ttlMs = DEFAULT_TTL_MS) {
  const dead = [];
  for (const session of sessions.values()) {
    if (!session.abort && now - session.updatedAt > ttlMs) dead.push(session);
  }
  return Promise.all(dead.map((session) => destroySession(session)));
}

function _resetForTests() {
  sessions.clear();
}

module.exports = {
  sessions,
  createSession,
  getSession,
  requireOwnedSession,
  requireIdle,
  withSessionOperation,
  switchAgent,
  appendMessage,
  abortSession,
  listUserSessions,
  publicSession,
  destroySession,
  sweepExpired,
  _resetForTests,
};
