'use strict';

// Parse only a complete request. Quoted data stays opaque, including commas,
// conjunctions and words that resemble commands. Never compile a prefix.
const { prepareContextRequest, change, only, fold } = require('./section-request');
const { looseKey } = require('./ops');

const roles = [
  ['autor', 'autora', 'autores', 'autoras', 'coautor', 'coautora', 'coautores', 'coautoras', 'autoria', 'presentado por', 'elaborado por', 'tesista', 'tesistas', 'bachiller', 'bachilleres'],
  ['asesor', 'asesora', 'asesores', 'asesoras'], ['tutor', 'tutora', 'tutores', 'tutoras'],
  ['integrante', 'integrantes', 'miembro', 'miembros'], ['participante', 'participantes'],
  ['responsable', 'responsables'], ['coordinador', 'coordinadora', 'coordinadores', 'coordinadoras'],
  ['investigador', 'investigadora', 'investigadores', 'investigadoras'], ['jurado', 'jurados'],
  ['revisor', 'revisora', 'revisores', 'revisoras'], ['editor', 'editora', 'editores', 'editoras'],
  ['director', 'directora', 'directores', 'directoras'], ['colaborador', 'colaboradora', 'colaboradores', 'colaboradoras'],
];
const roleIndex = new Map(roles.flatMap(group => group.map(label => [label, group[0]])));
const roleOf = (text) => {
  const key = looseKey(text);
  return roleIndex.get(key) || roleIndex.get(key.replace(/\s*\(\s*(?:e?s|as?|os?)\s*\)/g, '').replace(/\s+/g, ' ').trim());
};
const monthNames = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre'.split(' ');
const datePart = '(\\d{1,2})(?: de (' + monthNames.join('|') + '|setiembre)(?: (?:de |del )?(\\d{4}))?)?';
const datePair = new RegExp('^(?:la )?fecha(?: (de [a-z]+|del parrafo|en el parrafo|del punto \\d+(?: de la lista(?: numerada)?)?))? (?:de[l]? |del dia )?' + datePart + ' (?:a|al|por) (?:el )?' + datePart + '$', 'd');
const add = '(?:ag+reg+a(?:r|me|te|le)?|anad(?:e|ir)|inserta(?:r)?|inclu(?:ye|ir)|incorpora(?:r)?|suma)';
const placement = '(?:bajo|debajo de|despues de|a continuacion de|al pie de)';
const split = new RegExp('(?:\\s*(?:[,;\\n]|\\. )\\s*(?:y )?| y )(?=(?:' + change + '|' + add + ')\\b)', 'g');

function dateValue(day, month, year) {
  const index = monthNames.indexOf(month === 'setiembre' ? 'septiembre' : month);
  return index >= 0 && Number(day) > 0 && Number(day) <= new Date(Date.UTC(Number(year), index + 1, 0)).getUTCDate();
}

// «…en todo el documento», «…en la tesis»: not a place inside the file, so there is no single
// paragraph to look for. The model does it with replace_text (all=true).
const WHOLE_FILE = /^(?:(?:el|la|este|esta|mi|los|las) )*(?:tod[oa]s?(?: .*)?|(?:documento|word|docx|archivo|tesis|trabajo|informe)(?: (?:complet[oa]|enter[oa]|de word))?)$/;

function parseClause(raw, values) {
  const text = fold(raw);
  if (text.length !== raw.length || raw.length > 900) return null;
  // Use offsets into the unmodified clause, never copy case-folded values.
  function read(match, i) {
    const span = match.indices[i];
    if (!span) return '';
    const token = raw.slice(span[0], span[1]).trim();
    const ref = /^§(\d+)§$/.exec(token);
    if (ref) return values[Number(ref[1])];
    if (token.includes('§') || /[,;:!?]|\b(?:y|pero|excepto|si|sin|solo|salvo|también|cuando|mantén|conserva|además|luego|después|antes|primero|únicamente|entrega|devuelve|respetando|incluye|donde|que|agrega|añade|cambia|elimina|borra|haz|quita|modifica|formato|negrita|página)\b/iu.test(token)) return '';
    return token;
  }

  const remove = /^(?:elimina|borra|quita|suprime)(?: solo)? el parrafo (?:que dice )?(§\d+§)$/d.exec(text);
  if (remove) return { kind: 'removeParagraph', context: read(remove, 1) };
  const section = /^(?:inserta|agrega|anade) un salto de seccion(?: (?:de )?(pagina siguiente|continuo))? despues del parrafo (§\d+§)$/d.exec(text);
  if (section) return { kind: 'sectionBreak', context: read(section, 2), type: section[1] === 'continuo' ? 'continuous' : 'nextPage' };
  if (/^(?:convierte|cambia|transforma) (?:la lista (?:de|con) )?(?:las )?vinetas (?:en|a|por) (?:una |la )?(?:lista numerada|numeracion(?: decimal)?|numeros)$/.test(text))
    return { kind: 'numberList' };
  const style = /^(?:pon(?:le|er)?|aplica(?:r)?|marca(?:r)?|coloca(?:r)?|resalta|quita(?:r)?) (?:solo |unicamente )?(?:en |la |el )?(negrita|cursiva|subrayado)(?: (?:a|en|de))? (?:solo |unicamente )?(?:(?:la |el )?(?:frase|texto|palabra|parrafo) )?(§\d+§)(?: (?:solo )?en (?:el )?parrafo que contiene (§\d+§))?$/d.exec(text);
  if (style) return { kind: 'format', text: read(style, 2), context: read(style, 3) || null,
    property: { negrita: 'bold', cursiva: 'italic', subrayado: 'underline' }[style[1]], enable: !text.startsWith('quita') };

  const docPrefix = '(?:(?:al|en (?:el|este|mi)) (?:(?:docum[e]?n?to|archivo) (?:de )?)?(?:word|docx|documento|archivo)(?: adjunto)?,? )?';
  const insert = new RegExp('^' + add + ' ' + docPrefix + only + '(.+)$', 'd').exec(text);
  if (insert) {
    const body = insert[1];
    const piece = (re) => {
      const match = re.exec(body);
      if (!match) return null;
      const args = match.indices.slice(1).map(span => span && span.map(i => i + insert.indices[1][0]));
      return i => read({ indices: [null, ...args] }, i);
    };
    const tableNote = piece(new RegExp('^(?:(?:una?|la|el) )?(?:nota|parrafo|texto) ' + placement + ' la tabla(?: (\\d+))?(?:\\s*:?\\s*(?:con el texto |que diga )?(§\\d+§))?$', 'd'));
    if (tableNote) return { kind: 'afterTable', index: tableNote(1) ? Number(tableNote(1)) : null, value: tableNote(2) };
    const under = piece(new RegExp('^' + placement + ' la tabla(?: (\\d+))?(?: (?:una?|la|el) (?:nota|parrafo|texto))?\\s*:?\\s*(§\\d+§)$', 'd'));
    if (under) return { kind: 'afterTable', index: under(1) ? Number(under(1)) : null, value: under(2) };
    const paragraph = piece(/^(?:(?:una?|el|la) (?:parrafo|texto|nota) )?(§\d+§) (despues|antes|debajo) (?:de |del |de la )(?:(?:el |la )?(?:parrafo|titulo|subtitulo|seccion|encabezado) (?:que (?:contiene|dice) )?)?(§\d+§)$/d);
    if (paragraph) return { kind: 'paragraph', value: paragraph(1), side: /§\d+§ antes /.test(body) ? 'before' : 'after', context: paragraph(3),
      heading: /\b(?:titulo|subtitulo|seccion|encabezado)\b/.test(body) };
    const named = piece(/^(?:a )?(.+?) como (?:(nuev[oa]|otr[oa]|segund[oa]|tercer[oa]?) )?([a-z]+)(?: (?:de este|del) (?:documento|word|archivo))?$/d);
    const person = piece(/^(?:(?:un|una|otro|otra|al|el|la) )?(?:nuev[oa] )?([a-z]+)(?: mas| adicional)?(?: que es| con el nombre de| llamad[oa]| de nombre)?(?:\s*:\s*| a | )?(.+)?$/d);
    const label = named ? named(3) : person?.(1);
    const role = roleOf(label);
    if (!role) return null;
    const value = named ? named(1) : person(2);
    if (value && !/^[\p{L}\p{M}][\p{L}\p{M}'’.-]*(?:[ ,]+[\p{L}\p{M}][\p{L}\p{M}'’.-]*){0,9}$/u.test(value)) return null;
    const ordinal = /^segund/i.test(named?.(2)) ? 2 : /^tercer/i.test(named?.(2)) ? 3 : null;
    return { kind: 'person', role, value, ordinal, label };
  }

  const start = new RegExp('^(?:' + only + 'en (.{1,100}?),? )?' + change + ' ' + only + '(.+)$', 'd').exec(text);
  if (!start) return null;
  const body = start[2];
  const prefix = start[1] ? raw.slice(...start.indices[1]).replace(/^(?:el )?párrafo que contiene (.+)$/iu, '$1') : '';
  const context = /^§(\d+)§$/.test(prefix) ? values[Number(prefix.slice(1, -1))] : prefix;
  if (context.includes('§') || /\b(?:salvo|excepto|cuando|si|sin|antes|no|despues)\b/.test(fold(context))) return null;
  const offset = start.indices[2][0];
  const get = (m, i) => {
    const span = m.indices[i];
    return span ? read({ indices: [span.map(v => v + offset)] }, 0) : '';
  };
  const d = datePair.exec(body);
  if (d && d[6]) {
    const month = d[3] || d[6];
    const year = d[4] || d[7];
    const newYear = d[7] || year;
    if (!dateValue(d[2], month, year || 2000) || !dateValue(d[5], d[6], newYear || 2000)) return { kind: 'invalidDate' };
    return { kind: 'date', qualifier: d[1] || '', context, day: d[2], month, year: d[4],
      value: get(d, 5) + ' de ' + get(d, 6) + (newYear ? ' de ' + newYear : ''), newYear };
  }

  const field = /^(?:el |la )?campo (.{1,80}?) de (.{1,120}?) (?:a|por) (.+)$/d.exec(body);
  if (field && !prefix) return { kind: 'field', context: get(field, 1), from: get(field, 2), value: get(field, 3) };

  const cell = /^(?:(?:el |la )?(?:celda (?:de la )?|columna )?(?:columna )?)(.{1,65}?) (?:de|en|para) (?:la )?(?:fila )?(.{1,80}?) de (.{1,100}?) (?:a|por) (.+)$/d.exec(body);
  if (cell && /^(?:(?:el |la )?(?:celda|columna)|(?:el )?estado (?!de la fase ))/.test(body) && (!prefix || /^la tabla$/i.test(prefix)))
    return { kind: 'cell', column: get(cell, 1), row: get(cell, 2), from: get(cell, 3), value: get(cell, 4) };
  const at = /^(?:el |la )?(?:celda |columna )?(.{1,60}?) de (.{1,90}?) (?:a|por) (.+)$/d.exec(body);
  if (at && /^la fila /i.test(prefix)) return { kind: 'cell', column: get(at, 1), row: prefix.slice(8), from: get(at, 2), value: get(at, 3) };
  const end = /^(.{1,90}?) (?:por|a) (.{1,90}?) en la fila (.{1,90}?), (?:en la )?columna (.{1,80})$/d.exec(body);
  if (end && !prefix) return { kind: 'cell', column: get(end, 4), row: get(end, 3), from: get(end, 1), value: get(end, 2) };

  const target = /^(?:el |la )?(?:estado|mitigacion|fecha|texto|valor) del? (?:la |el )?(.{1,90}?) de (.{1,100}?) (?:a|por) (.+)$/d.exec(body);
  if (!prefix && target) return { kind: 'replace', context: get(target, 1), from: get(target, 2), value: get(target, 3), field: body.match(/(?:estado|mitigacion|fecha|texto|valor)/)[0] };

  const first = /^(?:(?:la )?primera (?:aparicion|mencion|coincidencia|vez) de )?(§\d+§) (?:por|a) (§\d+§)(?: (?:solo )?(?:en )?(?:la )?primera (?:aparicion|mencion|coincidencia|vez))?$/d.exec(body);
  if (first && !prefix && body.includes('primera ')) return { kind: 'first', from: get(first, 1), value: get(first, 2) };
  const scoped = /^(.{1,120}?) (?:por|a) (.{1,160}?) (?:(?:solo|unicamente|solamente) )?en (?:el |la )?(?:(?:parrafo|linea) que (?:contiene|dice) )?(.{1,120})$/d.exec(body);
  if (scoped && !prefix && WHOLE_FILE.test(fold(get(scoped, 3)).trim())) return null;
  if (scoped && !prefix) return { kind: 'replace', quotedContext: scoped[3].startsWith('§'), context: get(scoped, 3), from: get(scoped, 1), value: get(scoped, 2) };
  const pair = /^(.{1,120}?) (?:por|a) (.{1,160})$/d.exec(body);
  if (pair && prefix && WHOLE_FILE.test(fold(context).trim())) return null;
  if (pair && prefix) return { kind: 'replace', quotedContext: prefix.startsWith('§'), context: context.replace(/^(?:el |la )/iu, ''), from: get(pair, 1), value: get(pair, 2) };
  return null;
}

function parseContextRequest(request) {
  const prepared = prepareContextRequest(request);
  if (!prepared) return null;
  if ('section' in prepared) return prepared.section;
  const { raw, values } = prepared;
  const chunks = [];
  let from = 0;
  for (const m of fold(raw).matchAll(split)) {
    const segment = raw.slice(from, m.index).trim();
    if (/^(?:(?:solo|unicamente) )?en [^,]{1,100}$/.test(fold(segment)) && !/\b(?:cambia|modifica|reemplaza)\b/.test(fold(segment))) continue;
    chunks.push(segment);
    from = m.index + m[0].length;
  }
  chunks.push(raw.slice(from).trim());
  if (chunks.length > 8) return null;
  const tasks = chunks.map(c => parseClause(c, values));
  if (tasks.some(t => !t || (t.kind === 'replace' && !t.context) || ('from' in t && (!t.from || !t.value))
      || ('column' in t && (!t.column || !t.row)) || (t.kind === 'format' && !t.text?.trim()) || ('context' in t && !t.context && !['date', 'format'].includes(t.kind)))) return null;
  return tasks;
}

module.exports = { parseContextRequest, roleOf, dateValue };
