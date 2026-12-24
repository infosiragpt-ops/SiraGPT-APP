'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { getWorkspaceChanges, workspaceRunId, WorkspaceChangesError } = require('./workspace-changes');
const {
  RAW_DIFF, parseRawDiff, readPublicationBytes, assertFileCount, fileRevision, treeRevision,
} = require('./publication-files');

const MAX_AGE_MS = 10 * 60_000;
const OBJECT_ID = /^(?!0+$)(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function changed() {
  throw new WorkspaceChangesError('workspace_revision_changed', 'La revisión ya no coincide. Actualiza los cambios y revisa el plan.', 409);
}

function context(project, sc) {
  if (!sc || project.status !== 'ready' || project.deletedAt || !project.userId) changed();
  return hash([
    project.id, project.userId, project.organizationId, project.workspacePath,
    project.brief?.kind, project.brief?.chatId, sc.repoUrl, sc.fullName, sc.sourceBranch,
  ]);
}

function readView(runner, project, sc) {
  return getWorkspaceChanges({ runner, projectId: project.id, baseBranch: sc.sourceBranch, forReview: true });
}

// A text diff alone cannot identify binary data, a rename deletion or
// executable mode. Hash the complete bytes one file at a time; only the
// digests are retained. Never acquire a project lock to do these reads.
async function workingTree(runner, projectId, view) {
  const out = await runner.exec(projectId, ['git', ...RAW_DIFF, view.base.sha, '--']);
  if (out?.exitCode !== 0 || out.timedOut) changed();
  const entries = parseRawDiff(out.stdout, { working: true });
  const visible = new Map();
  for (const file of view.files) {
    if (file.status === 'renamed') visible.set(file.from, true);
    visible.set(file.path, file.status === 'deleted');
    if (file.status === 'untracked') {
      if (!['100644', '100755'].includes(file.mode)) changed();
      entries.push({ path: file.path, mode: file.mode, deleted: false });
    }
  }
  assertFileCount(entries.length);
  if (visible.size !== entries.length) changed();
  const rows = [];
  let bytes = 0;
  for (const entry of entries) {
    if (visible.get(entry.path) !== entry.deleted) changed();
    visible.delete(entry.path);
    const content = entry.deleted ? null : await readPublicationBytes(runner, projectId, entry);
    bytes += content?.length ?? 0;
    rows.push(fileRevision(entry.path, entry.mode, content));
  }
  return { tree: treeRevision(rows), bytes };
}

async function inspect(runner, project, sc, { readOnly = false } = {}) {
  const view = await readView(runner, project, sc);
  if (!view.files.length && !view.truncated) return { view };
  try {
    if (view.truncated || !OBJECT_ID.test(view.base.sha) || !OBJECT_ID.test(view.head.sha)) changed();
    const scope = context(project, sc);
    const { tree, bytes } = await workingTree(runner, project.id, view);
    const display = hash(view);
    return { view, display, scope, tree, bytes, revision: hash([scope, display, tree]) };
  } catch (error) {
    // A read-only diff remains available on older runners and when a
    // manifest cannot be verified. It cannot be turned into an approval.
    if (readOnly) return { view };
    throw error;
  }
}

// A version precondition, not a bearer credential. Every call is authorized
// independently. The opaque receipt binds the exact proposed branch,
// account, title and body to one revision and a ten-minute review window.
function planFor(review, { projectId, account, title, body }, receipt) {
  const [issued, nonce] = receipt === undefined
    ? [Date.now(), randomBytes(12).toString('hex')]
    : String(receipt).split('.', 2);
  const age = Date.now() - Number(issued);
  if (!Number.isSafeInteger(Number(issued)) || !/^[a-f0-9]{24}$/.test(nonce) || age < 0 || age >= MAX_AGE_MS) changed();
  const runId = workspaceRunId(projectId, new Date(Number(issued))).replace('agentes-', 'agentes-' + nonce);
  const digest = hash([review.revision, account, title, body, runId, Number(issued)]);
  const approval = [issued, nonce, digest].join('.');
  if (receipt !== undefined && receipt !== approval) changed();
  return { runId, approval };
}

function requireReceipt(request) {
  if (typeof request.approval !== 'string' || typeof request.revision !== 'string' ||
      !/^[0-9]{13}\.[0-9a-f]{24}\.[0-9a-f]{64}$/.test(request.approval) || !/^[0-9a-f]{64}$/.test(request.revision)) {
    throw new WorkspaceChangesError('workspace_review_required', 'Actualiza los cambios y solicita un plan antes de confirmar el PR.', 428);
  }
}

function checkApproval(review, input, request) {
  if (!input.account || !review.revision || request.revision !== review.revision) changed();
  return planFor(review, input, request.approval);
}

async function checkLockedView(runner, project, sc, review) {
  if (review.scope !== context(project, sc) || review.display !== hash(await readView(runner, project, sc))) changed();
}

module.exports = {
  inspect, planFor, requireReceipt, checkApproval, checkLockedView, changed, context, OBJECT_ID,
};
