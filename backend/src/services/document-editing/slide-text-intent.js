'use strict';

const { ORDINALS, resolveSlideScope } = require('./presentation-title-intent');
const { quotedInstruction } = require('./docx-precision-intent');

const ordinal = Object.keys(ORDINALS).join('|');
const position = ordinal + '|ultima|ultimo|last';
const only = '(?:(?:solo|solamente|unicamente|only) )?';
const mention = '(?:aparicion|mencion|coincidencia|ocurrencia|vez|occurrence)';
const unit = '(?:diapositiva|lamina|slide)';
const address = '(?:la |el |the )?(?:' + unit + ' (?:numero |#)?\\d{1,3}|(?:' + ordinal + ') ' + unit + ')';
const location = only + '(?:en|in|on) ' + address;
const literal = new RegExp('^' + only + '(?:(?:la|el|the) )?(?:\\uE000|(?:' + position +
  '|penultim[ao]|antepenultim[ao]|penultimate|\\d+\\.?ª) (?=\\uE000|y |o |and |or |' + mention + ')|(?:\\w+ )?' + mention + 's? )');
const place = new RegExp('(?:^| )(' + location + ')(?=$|[, :])', 'g');
const verb = /\b(?:cambia|cambiar|reemplaza|reemplazar|sustituye|modifica|corrige|replace|change|substitute) /;
const choose = new RegExp('^' + only + '(?:la |el |the )?(?:(' + position + ')(?: ' + mention +
  '(?: de| of)?)?|' + mention + ' (?:numero |#)?([1-9]\\d{0,2})(?: de| of)?)$');
const property = '(?:(?:el|la|los|las|the) )?(?:estilos?|notas?(?: del (?:presentador|orador))?|formato(?: original)?|diseno|resto|(?:todo )?lo demas|otras apariciones|notes|styles|formatting|layout)';
const preserve = new RegExp('[,.; ]+(?:(?:y|and) )?(?:conserva|conservando|preserva|manten|sin cambiar|sin tocar|keep|preserve) ' +
  property + '(?:(?:,? (?:y|and) |, )' + property + '){0,5}$');

// The single quoted value is data. In particular, a slide number inside
// the new note never selects another slide. Appending and replacing the
// entire speaker body are distinct from changing words on the slide.
const notePlace = only + '(?:de|en|in|on|of|for) ' + address;
const speaker = '(?:(?:la|las|una|the) )?(?:notas? del (?:presentador|orador)|notas|(?:speaker|presenter) notes?)';
const subject = speaker + '(?: ' + notePlace + ')?';
const value = '(?:el texto )?\\uE0000\\uE001';
const replaceNotes = new RegExp('^(?:cambia|reemplaza|sustituye|replace|change|set) ' + only + subject +
  ' (?:por|con|a|with|to) ' + value + '$');
const appendNotes = new RegExp('^(?:anade|agrega|anexa|add|append) (?:' + value + ' (?:a|al final de|to) ' +
  subject + '|(?:(?:a|al final de|to) )?' + subject + ':? ' + value + ')$');
const notePrefix = new RegExp('^' + location + '[,:]? +');
const noteTarget = new RegExp('^(?:cambia|reemplaza|sustituye|replace|change|set|anade|agrega|anexa|add|append) ' +
  only + '(?:' + value + ' )?(?:(?:a|al final de|to) )?' + speaker + '\\b');

function parseNotes(command, values, instruction) {
  if (!/\b(?:notas?|notes?)\b/.test(command)) return null;
  const action = command.replace(notePrefix, '');
  const append = appendNotes.test(action);
  const replace = replaceNotes.test(action);
  if (!append && !replace && !noteTarget.test(action)) {
    const head = /^(?:en|on|in) (?:las? |the )?(?:diapositivas?|laminas?|slides?|notas?|(?:speaker|presenter) notes?)\b/.test(command);
    const compound = head && action.split(/[,;:]+ */).some(part => noteTarget.test(part));
    const fragment = /^(?:cambia|reemplaza|sustituye|replace|change|en|in|on) .*(?:en|in|on) (?:las |the )?(?:notas|(?:speaker|presenter) notes)\b/.test(action)
      || head && /\b(?:notas|(?:speaker|presenter) notes) .*(?:cambia|reemplaza|sustituye|replace|change) /.test(action);
    if (!compound && !fragment) return null;
  }
  const locations = command.match(new RegExp('(?:^| )' + notePlace + '(?=$|[, :])', 'g'));
  const scope = resolveSlideScope(command);
  if ((!append && !replace) || locations?.length !== 1 || !scope.slideNumber || scope.slideNumber > 200 ||
      scope.ambiguous || scope.allSlides || values.length !== 1 || /[\uE000\uE001\r\n]/.test(instruction) ||
      !values[0].trim() || values[0].length > 2000 || /[\u0000-\u001f\ufffe\uffff\p{Cs}]/u.test(values[0])) {
    return { kind: 'notes', error: 'selection' };
  }
  return { kind: 'notes', slide: scope.slideNumber, append, text: values[0] };
}

// Match one complete, explicitly scoped replacement. Keep headings, image,
// redesign and whole-deck instructions on their existing paths.
function parseSlideText(instruction) {
  if (typeof instruction !== 'string' || !/(?:diapositiva|l[aá]mina|slide)/i.test(instruction)) return null;
  const { text, values } = quotedInstruction(instruction);
  let command = text.trim().replace(/[ \t]+/g, ' ').replace(/^(?:por favor|please),? /, '').replace(/[.!]$/, '');
  if (!values.length || !/\b(?:diapositivas?|laminas?|slides?)\b/.test(command) ||
      /[¿?]/.test(command) || /\b(?:todas las diapositivas|cada diapositiva|all slides|every slide)\b/.test(command)) return null;
  const notes = parseNotes(command, values, instruction);
  if (notes) return notes;
  if (!/^(?:(?:solo |only )?(?:en|on|in) |cambia|reemplaza|sustituye|modifica|corrige|replace |change |substitute )/.test(command)) return null;
  const invalid = { error: 'selection' };
  const locations = [...command.matchAll(place)];
  const scope = resolveSlideScope(command);
  command = command.replace(preserve, '').replace(place, ' ').trim().replace(/^[,:] */, '').replace(/ +/g, ' ');
  const action = verb.exec(command);
  if (!action) return null;
  const edit = command.slice(action.index + action[0].length);
  if (!literal.test(edit)) return null;
  // A contradictory prefix must not send an ordinal to a generic editor.
  if (action.index !== 0) return scope.ambiguous || locations.length > 1 ? invalid : null;
  const pair = /\uE0000\uE001 (?:por|a|con|with|to) \uE0001\uE001/.exec(edit);
  if (!pair || values.length !== 2 || locations.length !== 1 || !scope.slideNumber || scope.ambiguous || scope.allSlides ||
      /[\uE000\uE001\r\n]/.test(instruction) || instruction.length > 1200) return invalid;
  const before = edit.slice(0, pair.index).trim();
  const after = edit.slice(pair.index + pair[0].length).replace(/^[, ]+/, '');
  const prefix = /^(?:solo|solamente|unicamente|only)$/.test(before) ? '' : before;
  if (prefix && after) return invalid;
  const selector = prefix || after;
  const selected = choose.exec(selector);
  if (selector && !selected) return invalid;
  const occurrence = selected?.[2] ? Number(selected[2]) : selected?.[1] ? ORDINALS[selected[1]] || 'last' : null;
  if (values.some(value => !value.trim() || value.length > 400 || /[\u0000-\u001f\ufffe\uffff\p{Cs}]/u.test(value))) return invalid;
  return { slide: scope.slideNumber, occurrence, needle: values[0], replacement: values[1] };
}

module.exports = { parseSlideText };
