'use strict';

const REPORT = 'outputs/verificacion.md';
const OFFERED = new Set(['read_file', 'inspect_document', 'render_preview', 'verify_visual', 'write_file']);
const pathOf = value => typeof value === 'string' ? value.replace(/^\/workspace\//, '') : '';

function safePath(name) {
  return typeof name === 'string' && /^uploads\/[\w.\-() À-ɏ/]+$/u.test(name)
    && !name.split('/').some(part => !part || part === '.' || part === '..');
}

// These paths come from staging the current node's actual buffers. Arbitrary
// paths from a plan, prompt, prior chat or model response confer no authority.
function createVerification({ uploads, targets }) {
  const files = new Set(uploads.filter(safePath));
  const required = new Set(targets);
  const seen = new Set();
  let visualFailure = false;

  function permits(name, args) {
    if (!OFFERED.has(name) || !args || typeof args !== 'object' || Array.isArray(args)) return false;
    if (name === 'verify_visual') {
      return files.has(pathOf(args.after)) && (!args.before || files.has(pathOf(args.before)));
    }
    const path = pathOf(args.path);
    if (name === 'write_file') {
      return path === REPORT && typeof args.content === 'string' && !!args.content.trim()
        && args.content.length <= 8000 && !args.content.includes('\0');
    }
    return files.has(path) || (name === 'render_preview' && path === REPORT);
  }

  function schemas(available) {
    return available.filter(def => OFFERED.has(def?.function?.name)).map(def => {
      if (def.function.name !== 'write_file') return def;
      return { ...def, function: { ...def.function,
        description: 'Guarda solo el informe interno de revisión. No se entrega al usuario.',
        parameters: { type: 'object', properties: {
          path: { type: 'string', enum: [REPORT] },
          content: { type: 'string', minLength: 1, maxLength: 8000 },
        }, required: ['path', 'content'], additionalProperties: false },
      } };
    });
  }

  function wrap(name, handler) {
    return async (args, context) => {
      // Revalidate after the runner's argument normalization and repairs.
      if (!permits(name, args)) return 'ERROR: operación fuera del alcance de la revisión.';
      const path = pathOf(args.path);
      const output = await handler(name === 'write_file' ? { path: REPORT, content: args.content } : args, context);
      const text = typeof output === 'string' ? output : String(output?.text || '');
      if (name === 'verify_visual' && (text.startsWith('ERROR:') || !/^VEREDICTO: VERIFICADO(?:\s|$)/m.test(text))) visualFailure = true;
      if (!required.has(path) || !text.trim() || text.startsWith('ERROR:')) return output;
      // A conversion, listing or the verifier's own report is not evidence
      // that the submitted document was read.
      if (name === 'read_file' && /^1\t[^\0]/.test(text) && !/\n…\[(?:result truncated|\d+ more lines)\]$/.test(text)) {
        seen.add(path);
      } else if (name === 'inspect_document') {
        try {
          const result = JSON.parse(text);
          if (result?.ok === true && Object.keys(result).length > 1) seen.add(path);
        } catch { /* an incomplete inspection is not sufficient */ }
      }
      return output;
    };
  }

  function summary(result) {
    const evidence = { read: seen.size, required: required.size, visualFailure };
    const inspected = required.size > 0 && seen.size === required.size && !visualFailure;
    const pending = visualFailure ? 'La revisión visual quedó pendiente. Comprueba el diseño de la copia.'
      : required.size ? 'Revisión pendiente. Archivos leídos ' + seen.size + ' de ' + required.size + '.'
        : 'Revisión pendiente. No se recibió un archivo de entrega para comprobar.';
    const stated = result.stoppedReason === 'final' && String(result.finalText || '').trim();
    return { evidence, reviewPending: !(inspected && stated),
      finalText: inspected && stated ? 'Revisión asistida. ' + stated : pending };
  }

  // The timeline should describe the review, never expose internal notes,
  // unreviewed verdicts, file contents or a model-supplied action label.
  function progress(event) {
    const { type, iteration, tool, callId, ok } = event;
    if (type === 'final' || type === 'thought') return null;
    if (type === 'tool_call' || type === 'tool_result') {
      return { type, iteration, tool, callId, ok,
        label: ok === false ? 'Comprobación incompleta' : tool === 'write_file'
          ? 'Registrando la revisión' : 'Revisando el archivo' };
    }
    return event;
  }

  return { schemas, permits, wrap, summary, progress };
}

module.exports = { createVerification };
