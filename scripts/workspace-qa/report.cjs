'use strict';

// Offline, printable companion to summary.json. Only include the QA runner's
// own fields. In particular, don't copy paths, commands, test titles or logs.
const fs = require('node:fs');
const path = require('node:path');
const styles = fs.readFileSync(path.join(__dirname, 'report.css'), 'utf8');

const states = {
  pending: 'Pendiente', running: 'En curso', passed: 'Aprobado', failed: 'Falló', skipped: 'Omitido',
};
const totals = { pending: 'Pendientes', running: 'En curso', passed: 'Aprobados', failed: 'Con fallo', skipped: 'Omitidos' };
const reasons = {
  build: 'Se necesita una compilación válida.', loopback: 'Se bloqueó una conexión fuera del entorno local.',
  'previous-failure': 'Se detuvo la ronda tras un fallo anterior.',
};
const purpose = {
  harness: 'Ejecutor y procedencia', types: 'TypeScript', contracts: 'Contratos del cliente',
  unit: 'Funciones y componentes', backend: 'Servicios y rutas', statistics: 'Datos estadísticos',
  browser: 'Navegación local', postgres: 'Persistencia', 'postgres-current': 'Esquema actual',
  redis: 'Coordinación de procesos', turns: 'Turnos y recuperación', documents: 'Documentos en varios procesos',
  'coding-recovery': 'Recuperación del proyecto', greetings: 'Respuesta a saludos', burst: 'Carga con datos ficticios',
  build: 'Compilación y estilos', ui: 'Interfaz en Chromium', 'memory-ui': 'Memoria',
  'documents-ui': 'Archivos y conversación', 'text-ui': 'Versiones de texto', 'coding-ui': 'Editor y proyecto',
  'retry-ui': 'Reanudación', 'apps-ui': 'Aplicaciones', 'queue-ui': 'Cola de mensajes',
  'receipt-ui': 'Confirmación de adjuntos', 'reader-ui': 'Lecturas', formats: 'Formatos', historical: 'Expectativas históricas',
};
const valid = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : '—';
const name = value => valid(value, /^[a-z][a-z0-9_-]{0,72}$/);
const when = value => valid(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/).replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

function duration(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) return '—';
  if (ms < 1000) return ms + ' ms';
  const seconds = Math.floor(ms / 1000);
  return (seconds >= 60 ? Math.floor(seconds / 60) + ' min ' : '') + seconds % 60 + ' s';
}

// Some steps invoke other runners. Show counts from the outer runner only,
// and don't add results for nested suites, browsers or retries together.
function tally(lines = []) {
  const amounts = new Map();
  const labels = { pass: 'aprobadas', fail: 'fallidas', skipped: 'omitidas', cancelled: 'canceladas',
    todo: 'pendientes', interrupted: 'interrumpidas', flaky: 'inestables', 'did not run': 'sin ejecutar' };
  for (const line of lines) {
    const hit = /^ℹ (tests|pass|fail|skipped|cancelled|todo) (\d{1,9})$/.exec(line.trim());
    if (hit) amounts.set(hit[1], Number(hit[2]));
  }
  if (!amounts.size) {
    const cases = lines.findLast(line => /^Tests\s+/.test(line.trim()));
    const parts = cases ? cases.trim().slice(5).split('|') : lines;
    for (const line of parts) {
      const hit = /^(\d{1,9}) (passed|failed|skipped|flaky|interrupted|did not run|todo)(?: \([\d.hms ]+\))?$/.exec(line.trim());
      if (hit) amounts.set(hit[2].replace(/^(pass|fail)ed$/, '$1'), Number(hit[1]));
    }
  }
  return Object.entries(labels).filter(([k]) => amounts.get(k) > 0)
    .map(([k, label]) => amounts.get(k) + ' ' + (amounts.get(k) === 1 ? label.replace(/s$/, '') : label)).join(' · ');
}

function badge(status) {
  if (!Object.hasOwn(states, status)) return '<span>Sin estado</span>';
  return '<span class="badge ' + status + '">' + states[status] + '</span>';
}

function stepRow(step) {
  const count = tally(step.counts);
  const note = step.blocked ? reasons.loopback : count;
  return '<li><div><code>' + name(step.label) + '</code>' + (note ? '<small>' + note + '</small>' : '') +
    '</div>' + badge(step.ok ? 'passed' : 'failed') + '<span class="duration">' + duration(step.durationMs) + '</span></li>';
}

function groupRow(group, steps) {
  const id = name(group.name);
  const reason = Object.hasOwn(reasons, group.reason) ? reasons[group.reason] : '';
  const rows = steps.filter(step => step.group === group.name).map(stepRow).join('');
  const contents = rows ? '<ul>' + rows + '</ul>' : '<p>' + (reason ||
    (group.status === 'failed' ? 'El grupo falló antes de registrar pasos.' : 'Sin pasos registrados.')) + '</p>';
  return '<details class="' + name(group.status) + '"' + (group.status === 'failed' ? ' open' : '') + '>' +
    '<summary><div><strong>' + (Object.hasOwn(purpose, id) ? purpose[id] : 'Grupo') + '</strong>' +
    '<code>' + id + '</code></div>' + badge(group.status) +
    '<span class="duration">' + duration(group.durationMs) + '</span></summary>' + contents + '</details>';
}

function report(run) {
  const { groups = [], steps = [], sourceChanges = [], sources = {} } = run;
  const count = status => groups.filter(g => g.status === status).length;
  const revision = valid(sources.revision, /^[a-f0-9]{40,64}$/);
  const readers = ['office', 'pyreadstat', 'pdf', 'notebook', 'epub'].filter(r => run[r + 'Requested']);
  const build = run.browserBuild || run.build;
  const warning = sourceChanges.length ? '<p class="warning">Cambiaron fuentes durante la ronda. ' +
    'Vuelve a ejecutar la comprobación con una sola versión.</p>' : '';
  const head = '<!doctype html><html lang="es"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<title>Verificación local de SiraGPT</title><style>' + styles + '</style><body><main>';
  const groupsHtml = groups.map(g => groupRow(g, steps)).join('');
  const filter = count('passed') && count('passed') < groups.length ?
    '<input type="checkbox" id="pending"><label for="pending">Ocultar grupos aprobados</label>' : '';
  const fingerprints = ['frontend', 'backend', 'tests'].map(id => '<div><dt>' + id + '</dt><dd><code>' +
    valid(sources[id]?.sha256, /^[a-f0-9]{64}$/) + '</code></dd></div>').join('');
  return head + '<header><b>SiraGPT</b><span>Verificación local</span>' + badge(run.status) + '</header>' +
    '<h1>' + (groups.length === 1 ? '1 grupo · ' + (Object.hasOwn(purpose, name(run.group)) ? purpose[name(run.group)] : 'Comprobación') :
    groups.length ? count('passed') + ' de ' + groups.length + ' grupos aprobados' : 'Preparando la ronda') + '</h1>' +
    '<p class="meta">' + name(run.group) + ' · ' + revision.slice(0, 12) + ' · ' + when(run.started) + '</p>' +
    '<div class="track" aria-hidden="true">' + groups.map(g => '<i class="' + name(g.status) + '"></i>').join('') + '</div>' +
    '<div class="totals">' + Object.entries(totals).filter(([id]) => count(id))
      .map(([id, title]) => '<span>' + title + ' <b>' + count(id) + '</b></span>').join('') + '</div>' + warning +
    (run.status === 'running' ? '<p>Último estado guardado. Recarga el archivo para ver avances. Una interrupción puede dejar esta ronda sin cierre.</p>' : '') +
    '<section><h2>Resultados por grupo</h2>' + filter + groupsHtml + '</section>' +
    '<footer><h2>Procedencia</h2><dl><div><dt>Commit</dt><dd><code>' + revision + '</code></dd></div>' +
    (build ? '<div><dt>Compilación</dt><dd><code>' + valid(build.id, /^[a-zA-Z0-9_-]{1,96}$/) + '</code>' +
      (build.verified === false ? ' · Sin registro de fuentes verificado' : '') + '</dd></div>' : '') +
    '<div><dt>Fin</dt><dd>' + when(run.finished) + '</dd></div>' +
    '<div><dt>Lectores solicitados</dt><dd>' + (readers.join(', ') || '—') + '</dd></div>' + fingerprints +
    '</dl><p>Las huellas SHA-256 corresponden a las fuentes seleccionadas al inicio. Los recuentos corresponden a cada paso y pueden incluir pruebas simuladas. Consulta los registros locales para distinguir las dependencias que se usaron.</p></footer></main></body></html>\n';
}

module.exports = { report, tally };
