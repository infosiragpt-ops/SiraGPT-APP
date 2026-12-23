'use strict';

// These are agent-side actions. A model-supplied "approved" argument, or
// an earlier approval of a web lookup, is never a substitute for review.
const REVIEWED_ACTIONS = new Set([
  'host_bash', 'host_file', 'clone_project', 'git_commit_push', 'git_workflow',
  'github_create_issue', 'github_publish_project', 'github_open_pull_request',
  'project_open_pull_request', 'linkedin_publish_post', 'x_publish_post',
  'memory_write', 'memory_forget', 'ws_delete', 'schedule_task',
  'install_skill', 'save_skill', 'apply_deployment_fix',
]);

const DEFAULT_TIER_OVERRIDES = Object.freeze(Object.fromEntries(
  [...REVIEWED_ACTIONS].map(name => [name, 'confirm']),
));

function requiresReview(name, args) {
  if (name === 'automations') return args?.action !== 'list';
  if (name === 'workspace_memory') return args?.action !== 'recall';
  return REVIEWED_ACTIONS.has(name) || String(name).startsWith('mcp__');
}

// Retain status and concrete labels, never memory facts, form input or
// viewport text. Only a live, one-time review can display proposed input.
const PRIVATE_LABELS = Object.freeze({
  project_list: 'Explorando archivos del proyecto',
  project_read: 'Leyendo un archivo del proyecto',
  project_edit: 'Aplicando cambios puntuales',
  project_write: 'Guardando cambios en el proyecto',
  project_exec: 'Ejecutando un comando del proyecto',
  project_preview_start: 'Iniciando la vista previa',
  project_preview_status: 'Comprobando la vista previa',
  project_preview_stop: 'Deteniendo la vista previa',
  project_changes: 'Revisando los cambios del proyecto',
  project_open_pull_request: 'Preparando una solicitud de cambios',
  project_pull_request_checks: 'Consultando las comprobaciones del repositorio',
  computer_navigate: 'Abriendo el navegador',
  browser_navigate: 'Abriendo el navegador',
  computer_screenshot: 'Revisando la página',
  computer_type: 'Escribiendo en la página',
  computer_click: 'Pulsando un control de la página',
  computer_keypress: 'Enviando una tecla',
  computer_scroll: 'Desplazando la página',
  browser_click: 'Pulsando un control de la página',
  browser_type: 'Escribiendo en la página',
  browser_scroll: 'Desplazando la página',
  memory_recall: 'Consultando tu memoria',
  memory_read_topic: 'Abriendo un tema de tu memoria',
  memory_search: 'Buscando en tu memoria',
  memory_write: 'Guardar un recuerdo',
  memory_forget: 'Olvidar un recuerdo',
  workspace_memory: 'Memoria del proyecto',
  chat_history_search: 'Buscando en tus conversaciones',
  connector_search: 'Buscando en tus conexiones',
});

function privateLabel(name) {
  return Object.hasOwn(PRIVATE_LABELS, name) ? PRIVATE_LABELS[name] : null;
}

function reviewText(text) {
  const vault = require('../memory/vault');
  if (typeof text !== 'string' || text.trim().length > vault.MAX_ENTRY_CHARS ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text)) {
    throw new Error('permission_denied: se necesita una frase breve y legible.');
  }
  const checked = vault.validateText(text);
  if (!checked.ok || require('../../utils/secret-redactor').redactString(checked.text) !== checked.text) {
    throw new Error('permission_denied: dato no apto para la memoria.');
  }
  return checked.text;
}

async function prepareMemoryReview(name, args, userId) {
  const vault = require('../memory/vault');
  if (name === 'memory_forget') {
    const target = await vault.removalCandidate(userId, args);
    if (!target) throw new Error('permission_denied: identifica un único recuerdo con memory_search antes de borrar.');
    // Never ask the user to approve an incomplete rendering of a longer entry.
    if (reviewText(target.text) !== target.text) throw new Error('permission_denied: revisa el recuerdo en Ajustes.');
    return { display: { text: target.text }, reviewedRemoval: { id: target.id, text: target.text } };
  }
  const project = name === 'workspace_memory';
  const text = reviewText(project ? args.fact : args.text);
  if (project && text !== args.fact.trim()) throw new Error('permission_denied: simplifica la preferencia del proyecto.');
  return { display: { text } };
}

module.exports = { requiresReview, privateLabel, DEFAULT_TIER_OVERRIDES, prepareMemoryReview };
