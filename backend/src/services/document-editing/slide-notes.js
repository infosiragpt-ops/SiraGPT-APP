'use strict';

const { A, R, all, children, unique, relFile, canonical, check } = require('./office-picture-parts');
const { openSlide, visible, locked } = require('./slide-text');
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const deck = 'ppt/presentation.xml';
const types = '[Content_Types].xml';
const ct = 'application/vnd.openxmlformats-officedocument.presentationml.';

function related(state, owner, role, optional = false) {
  const links = [...(state.links.get(relFile(owner))?.values() || [])].filter(link => link.type === R + '/' + role);
  if (!links.length && optional) return null;
  check(links.length === 1 && links[0].path && state.files.has(links[0].path));
  return links[0];
}

// The speaker placeholder is not the slide number, header, footer, or
// anything else a presentation may display on its printed notes page.
function speakerBody(slide, path, kind) {
  const root = slide.xml(path).documentElement;
  const override = slide.state.overrides.get(canonical(path));
  check(override?.getAttribute('PartName') === '/' + path && override.getAttribute('ContentType') === ct + kind + '+xml');
  check(root.namespaceURI === P && root.localName === (kind === 'notesMaster' ? 'notesMaster' : 'notes') &&
    !all(root, '*', 'AlternateContent').length);
  const tree = unique(unique(root, P, 'cSld'), P, 'spTree');
  const group = unique(tree, P, 'nvGrpSpPr');
  check(visible(unique(group, P, 'cNvPr')) && !locked(group, 'grpSpLocks'));
  const fields = all(root, P, 'ph').filter(node => node.getAttribute('type') === 'body');
  check(fields.length === 1);
  const nv = fields[0].parentElement.parentElement;
  const shape = nv.parentElement;
  check(shape?.parentElement === tree && shape.namespaceURI === P && shape.localName === 'sp' &&
    unique(shape, P, 'nvSpPr') === nv && unique(unique(nv, P, 'nvPr'), P, 'ph') === fields[0] &&
    visible(unique(nv, P, 'cNvPr')) && !locked(nv, 'spLocks'));
  return shape;
}

function inspect(input, number) {
  const slide = openSlide(input, number);
  const { xml, state, part } = slide;
  const master = related(state, deck, 'notesMaster', true);
  const ref = children(xml(deck).documentElement, P, 'notesMasterIdLst');
  // python-pptx links an existing master directly without the optional ID list.
  // If present, the list must point at that same unique master.
  if (ref.length) check(master && ref.length === 1 && ref[0].children.length === 1 &&
    unique(ref[0], P, 'notesMasterId')?.getAttributeNS(R, 'id') === master.node.getAttribute('Id'));
  if (master) {
    check(/^ppt\/notesMasters\/[^/]+\.xml$/.test(master.path));
    speakerBody(slide, master.path, 'notesMaster');
  }
  const note = related(state, part, 'notesSlide', true);
  if (!note) {
    // Never attach a new part over orphaned notes or a broken link.
    for (const file of state.files) {
      if (/^ppt\/notesSlides\/[^/]+\.xml$/i.test(file)) {
        const owner = related(state, file, 'slide').path;
        check(owner !== part && related(state, owner, 'notesSlide').path === file);
      }
      if (/^ppt\/notesMasters\/[^/]+\.xml$/i.test(file)) check(file === master?.path);
    }
    return { ...slide, master, value: '' };
  }
  check(master && /^ppt\/notesSlides\/[^/]+\.xml$/.test(note.path) && state.owners.get(canonical(note.path)) === 1 &&
    related(state, note.path, 'slide').path === part && related(state, note.path, 'notesMaster').path === master.path);
  const body = speakerBody(slide, note.path, 'notesSlide');
  const tx = unique(body, P, 'txBody');
  check(tx && !['fld', 'br', 'extLst'].some(tag => all(tx, '*', tag).length) &&
    !['hlinkClick', 'hlinkHover', 'hlinkMouseOver'].some(tag => all(body, '*', tag).length));
  const paragraphs = children(tx, A, 'p');
  check(paragraphs.length <= 501 && all(body, A, 'p').length === paragraphs.length);
  const lines = paragraphs.map(p => {
    const runs = children(p, A, 'r');
    check(all(p, A, 't').length === runs.length && Array.from(p.children).every(el =>
      el.namespaceURI === A && ['pPr', 'r', 'endParaRPr'].includes(el.localName)));
    return runs.map(run => {
      const t = unique(run, A, 't');
      check(t && !t.children.length);
      return t.textContent;
    }).join('');
  });
  const value = lines.join('\n');
  check(value.length <= 16000);
  return { ...slide, master, note, paragraphs, value, lastParagraph: lines.at(-1) };
}

async function applyNotes(input, op, signal) {
  const { createSandbox } = require('../doc-agent/sandbox');
  const { installOfficeEngine, runEngine } = require('../agent-runner/tools.office');
  const sandbox = await createSandbox({ signal });
  try {
    check(await installOfficeEngine(sandbox));
    await sandbox.putFile('uploads/source.pptx', input);
    const result = await runEngine(sandbox, 'edit', {
      src: 'uploads/source.pptx', dst: 'outputs/copy.pptx', ops: [op],
    }, { timeoutMs: 30000, signal });
    signal?.throwIfAborted();
    const change = result.applied?.[0];
    check(result.ok && result.written && result.applied.length === 1 && change.op === op.op &&
      change.slide === op.slide && change.changed === true);
    return await sandbox.readFile('outputs/copy.pptx');
  } finally {
    await sandbox.destroy().catch(() => {});
  }
}

// Remove only the expected additions from our parsed verification snapshot,
// then compare the old structure. The exported bytes are never modified.
function verifyCreation(before, after, changed) {
  const { note, master, state, part } = after;
  const newPart = path => {
    check(!before.state.used.has(canonical(path)) && !before.state.used.has(canonical(relFile(path))));
    changed.add(path);
    changed.add(relFile(path));
    state.overrides.get(canonical(path)).remove();
  };
  const addedLink = (owner, link) => {
    changed.add(relFile(owner));
    link.node.remove();
  };
  newPart(note.path);
  const page = after.xml(note.path).documentElement;
  check(state.links.get(relFile(note.path)).size === 2 && after.paragraphs.length === 1 &&
    all(page, A, 't').length === 1 && !all(page, A, 'blip').length);
  addedLink(part, note);
  if (!before.master) {
    newPart(master.path);
    check(all(after.xml(master.path), A, 't').every(t => !t.textContent));
    const theme = related(state, master.path, 'theme');
    check(state.links.get(relFile(master.path)).size === 1 && before.state.files.has(theme.path) &&
      after.xml(theme.path).documentElement.namespaceURI === A && after.xml(theme.path).documentElement.localName === 'theme');
    addedLink(deck, master);
    unique(after.xml(deck).documentElement, P, 'notesMasterIdLst').remove();
  }
  for (const name of [types, relFile(part), ...(!before.master ? [deck, relFile(deck)] : [])]) {
    changed.add(name);
    check(before.xml(name).documentElement.isEqualNode(after.xml(name).documentElement));
  }
}

function verify(before, buffer, number, value, append) {
  const after = inspect(buffer, number);
  check(after.note && after.part === before.part && after.value === value &&
    (!before.master || before.master.path === after.master.path));
  const changed = new Set([after.note.path]);
  if (!before.note) {
    verifyCreation(before, after, changed);
  } else {
    check(before.note.path === after.note.path);
    const original = before.paragraphs;
    if (append) {
      check(original.every((p, i) => p.isEqualNode(after.paragraphs[i])));
    } else if (original.length) {
      // A replacement retains the first paragraph's formatting. An empty
      // placeholder can acquire a new run but must keep its paragraph style.
      const first = after.paragraphs[0];
      if (!children(original[0], A, 'r').length) unique(first, A, 'r').remove();
      for (const paragraph of [original[0], first]) for (const t of all(paragraph, A, 't')) t.textContent = '';
      check(original[0].isEqualNode(first));
    }
    for (const p of [...original, ...after.paragraphs]) p.remove();
    check(before.xml(before.note.path).documentElement.isEqualNode(after.xml(after.note.path).documentElement));
  }
  for (const [name, file] of Object.entries(before.zip.files)) {
    if (!file.dir && !changed.has(name)) check(after.zip.file(name)?.asNodeBuffer().equals(file.asNodeBuffer()));
  }
  for (const [name, file] of Object.entries(after.zip.files)) {
    if (!file.dir) check(changed.has(name) || before.state.files.has(name));
  }
  return true;
}

const decline = message => ({ ok: false, code: 'NEEDS_INPUT', message: message + ' Conservé el original.' });

async function editSlideNotes(input, request, signal, operation) {
  if (request.error) return decline('Indica una sola diapositiva y si deseas añadir o sustituir las notas del presentador. Escribe un único texto entre comillas de hasta 2000 caracteres.');
  let before;
  try {
    before = inspect(input, request.slide);
  } catch {
    return decline('Selecciona una diapositiva visible con notas simples, sin campos, enlaces ni protección.');
  }
  // A blank placeholder is not a paragraph to preserve before the new note.
  const append = request.append && Boolean(before.value.trim());
  // An independent retry may have a fresh turn key. Only the entire last
  // paragraph counts as a duplicate, not a suffix or a match earlier on.
  if ((append ? before.lastParagraph : before.value) === request.text) {
    return { ok: false, code: 'NO_CHANGES_NEEDED', message: append
      ? 'El último párrafo de las notas ya coincide con el texto solicitado. Conservé el original.'
      : 'Las notas ya coinciden con el texto solicitado. Conservé el original.' };
  }
  const value = append ? before.value + '\n' + request.text : request.text;
  if (value.length > 16000 || value.split('\n').length > 501) return decline('Acorta las notas a un máximo de 16000 caracteres y 501 párrafos.');
  try {
    const op = { op: 'set_slide_notes', slide: request.slide, text: request.text, append, expected_text: before.value };
    const buffer = await operation(op.op, 'Actualizando las notas del presentador', 'edit', () => applyNotes(input, op, signal));
    await operation('verify_package', 'Verificando las notas y la presentación', 'check',
      () => verify(before, buffer, request.slide, value, append));
    return { ok: true, buffer, validation: { passed: true, slide: request.slide, notes: request.append ? 'append' : 'replace' } };
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw error;
    return { ok: false, code: 'NO_VALID_OUTPUT',
      message: 'No pude verificar las notas y la presentación. Conservé el archivo original.' };
  }
}

module.exports = { editSlideNotes };
