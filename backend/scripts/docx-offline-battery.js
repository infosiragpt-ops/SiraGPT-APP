'use strict';

// Local, generated packages only. No model, HTTP, rendering, persistent
// artifacts or external fixtures. Each oracle is built before invoking the engine.
// Usage: node backend/scripts/docx-offline-battery.js [variants per family] [batch size] [start variant]
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const PizZip = require('pizzip');
const F = require('../tests/helpers/synthetic-word');
const { editWordDocument } = require('../src/services/docx-engine');
const { verifyEditedDocx } = require('../src/services/docx-engine/verify');

const { p, run, table, heading, last, center } = F;
const pick = (items, n) => items[n % items.length];
const surname = n => Array.from({ length: 3 }, (_, j) => String.fromCharCode(65 + Math.floor(n / 26 ** j) % 26)).join('');
const quote = (s, n) => {
  const pair = pick(['«»', '“”', '""'], n);
  return pair[0] + s + pair[1];
};
const unrelated = n => p(run('Constancia ' + n + ' & anexo <' + (n + 1) + '>.', '<w:i/>'));
const styles = ['<w:b/>', '<w:i/>', '<w:color w:val="127862"/>', '<w:u w:val="single"/>', '<w:b/><w:i/>'];
function fields(n) {
  const row = 'Zona ' + surname(n);
  const column = pick(['Estado', 'Categoría', 'Prioridad', 'Condición'], n);
  const value = pick(['Finalizado', 'En curso', 'Revisado', 'Cerrado'], Math.floor(n / 5));
  const rows = [['Región', column, 'Clave'], [row, 'Pendiente', 'A-' + n], ['Sur', 'Pendiente', 'B-' + n], ['Este', 'Programada', 'C-' + n]];
  const make = v => {
    const data = rows.map(r => [...r]);
    data[1][1] = v;
    if (n % 2) [data[1], data[3]] = [data[3], data[1]];
    if (n % 3) for (const r of data) [r[1], r[2]] = [r[2], r[1]];
    return table(data);
  };
  return { from: make('Pendiente'), to: make(value), request: 'Cambia solo la celda ' + column + ' de ' + row + ' de Pendiente a ' + value };
}

const cases = {
  localized(n) {
    const topic = 'Presupuesto ' + surname(n);
    const old = (1250 + n).toLocaleString('en-US').replace(',', '.');
    const value = (1700 + n * 3).toLocaleString('en-US').replace(',', '.');
    const focus = s => p(run(topic + ': ') + run(s, pick(styles, n)) + run(' unidades.', '<w:i/>'));
    const ref = p(run('Referencia: ' + old));
    const make = s => n % 2 ? ref + focus(s) : focus(s) + ref;
    return { before: make(old), after: make(value), request: 'Cambia ' + quote(old, n) + ' por ' + quote(value, n + 1) +
      ' en el párrafo que contiene ' + quote(topic, n + 2) + '. Conserva la negrita, el texto repetido y el formato.' };
  },
  mixed_runs(n) {
    const a = pick(['alta', 'prioritaria', 'leve', 'máxima', 'recurrente'], n);
    const b = pick(['urgente', 'sensible', 'vencida', 'variable'], Math.floor(n / 5));
    const c = pick(['moderada', 'menor', 'excepcional', 'normal', 'alta prioridad'], Math.floor(n / 20));
    const d = pick(['planificada', 'fija', 'crítica', 'única'], Math.floor(n / 100));
    const make = (x, y) => p(run('Caso ' + n + ': ') + run(x, '<w:b/>') + run(' y ') + run(y, '<w:i/>') + run('.')) +
      p(run('Referencia: ' + a + ' y ' + b));
    return { before: make(a, b), after: make(c, d), request: 'Cambia solo la primera aparición de ' + quote(a + ' y ' + b, n) +
      ' por ' + quote(c + ' y ' + d, n) + ', conservando la negrita, la cursiva y el resto.' };
  },
  dates(n) {
    const a = String(1 + n % 27), b = String(1 + (n + 8) % 28);
    const year = 2027 + Math.floor(n / 27);
    const m = pick(['abril', 'agosto', 'octubre', 'enero'], n);
    const make = (day, month) => F.date.replace('>15<', '>' + day + '<').replace('mayo', month).replace('2027', year) +
      p(run('Cierre el ' + a + ' de marzo de ' + year));
    return { before: make(a, 'marzo'), after: make(b, m), request: 'Cambia la fecha de inicio del ' + a + ' de marzo al ' + b +
      ' de ' + m + ' de ' + year + ' y conserva formato y contenido.' };
  },
  people(n) {
    const name = pick(['Vera', 'Aitana', 'María', 'João', 'Ana Luisa'], n) + ' ' + surname(n) + ' Río';
    const style = pick(styles, n);
    const original = heading('AUTORA') + p(run('Alba Vega', style), center) + (n % 2 ? F.identifier : '');
    const request = pick(['Agrega a ' + name + ' como segundo autor de este documento.', 'Incluye a ' + name + ' como autora',
      'en el documeto word aggregate un autor mas que es ' + name, 'Añade otra autora: ' + name], n);
    return { before: original + F.advisor, after: original + p(run(name, style), center) + F.advisor, request };
  },
  cells(n) {
    const cell = fields(n);
    const other = p(run('Referencia: Pendiente (conservar)'));
    return { before: cell.from + other, after: cell.to + other, request: cell.request };
  },
  compound(n) {
    const cell = fields(n);
    const note = 'Nota ' + n + ' & revisión ' + surname(n) + '.';
    return { before: F.date + cell.from, after: F.date.replace('>15<', '>20<') + cell.to + p(run(note)),
      request: 'Cambia la fecha del párrafo de 15 a 20 de mayo de 2027, ' + cell.request +
        ' y añade una nota bajo la tabla: ' + quote(note, n) + '. Conserva todo lo demás.' };
  },
  insertion(n) {
    const label = 'Acuerdos ' + surname(n);
    const note = 'Revisión ' + (1 + n % 20) + ' de zona ' + surname(n) + ' & áreas <nuevas>.';
    const anchor = heading(label);
    const before = n % 2 === 0;
    return { before: anchor, after: before ? p(run(note)) + anchor : anchor + p(run(note)),
      request: 'Inserta el párrafo ' + quote(note, n) + (before ? ' antes' : ' después') + ' del encabezado ' + quote(label, n + 1) + '.' };
  },
  formatting(n) {
    const target = 'Fase ' + surname(n) + ': estado ' + n;
    const prefix = 'Inicio ' + n + ' | ';
    const suffix = ' | Fin';
    const style = n % 2 ? '<w:i/>' : '<w:color w:val="AABBCC"/>';
    const reference = p(run('Otra fase: estado ' + n));
    return { before: p(run(prefix + target + suffix, style)) + reference,
      request: 'Aplica negrita a la frase ' + quote(target, n) + ', sin cambiar palabras ni otros estilos.',
      span: { target, prefix, suffix, style, reference } };
  },
  invalid(n) {
    const cell = fields(n);
    const name = 'Vera ' + surname(n);
    const [before, request] = pick([
      [F.people + F.people, 'Añade otro autor: ' + name],
      [F.advisor, 'Agrega a ' + name + ' como segundo autor de este documento.'],
      [cell.from + cell.from, cell.request],
      [cell.from, cell.request.replace('Pendiente', 'Ausente')],
      [F.date + cell.from, 'Cambia la fecha del párrafo de 15 a 20 de mayo de 2027 y ' + cell.request.replace('Zona ', 'Centro ')],
      [F.date, 'Cambia la fecha de inicio del 15 de mayo al 31 de abril de 2027'],
      [cell.from, 'Añade una nota bajo la tabla'],
      [F.people, 'Añade otro autor'],
      [p(run(name + ' - ' + name)), 'Pon en negrita ' + quote(name, n)],
      [p(run('Estado: Pendiente')) + p(run('Estado: Pendiente')), 'Cambia «Pendiente» por «Listo» en el párrafo que contiene «Estado».'],
    ], n);
    return { before, request, denied: true };
  },
  corruption(n) {
    const anchor = p(run('Conservar línea ' + n));
    const mid = p(run('Primera sección'), '<w:sectPr><w:pgMar w:top="1300"/></w:sectPr>');
    const marker = p('<w:r><w:br w:type="page"/></w:r>');
    const num = p(run('Lista'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="4"/></w:numPr>');
    const body = F.date + anchor + mid + F.table() + marker + num + F.identifier;
    const corrupt = [
      x => x.replace(anchor, ''), x => x.replace('w:top="1300"', 'w:top="100"'),
      x => x.replace('w:fill="DDEEFF"', 'w:fill="DDFF00"'), x => x.replace(marker, ''),
      x => x.replace('w:numId w:val="4"', 'w:numId w:val="5"'), x => x.replace(F.identifier, ''),
      x => x.replace(/<w:tr>.*?<\/w:tr>/, ''), x => x.replace(heading('Proyecto ' + n) + unrelated(n), unrelated(n) + heading('Proyecto ' + n)),
      (x, z) => { z.remove('word/media/sello.png'); return x; },
      (x, z) => { z.file('word/styles.xml', '<styles/>'); return x; },
    ];
    return { before: body, corrupt: pick(corrupt, n) };
  },
};

function verifySpan(doc, spec, original) {
  const { target, prefix, suffix, style, reference } = spec;
  const runs = doc.nodes('r', doc.nodes('p')[2]);
  assert.deepEqual(runs.map(r => doc.text(r)), [prefix, target, suffix]);
  assert.deepEqual(runs.map(r => Boolean(doc.nodes('b', r).length)), [false, true, false]);
  for (const r of runs) {
    if (style === '<w:i/>') assert.equal(doc.nodes('i', r).length, 1);
    else assert.equal(doc.nodes('color', r)[0].getAttribute('w:val'), 'AABBCC');
    assert.equal(doc.nodes('sz', r)[0].getAttribute('w:val'), '22');
    assert.equal(doc.nodes('rFonts', r)[0].getAttribute('w:ascii'), 'Liberation Serif');
  }
  const modified = doc.xml.match(/<w:p>.*?<\/w:p>/g)[2];
  assert.ok(modified.includes(run(prefix, style)) && modified.includes(run(suffix, style)));
  assert.ok(doc.xml.includes(reference));
  assert.equal(doc.xml.replace(modified, p(run(prefix + target + suffix, style))), original);
}

async function check(name, n) {
  const spec = cases[name](n);
  const input = F.word(unrelated(n) + spec.before + last, { title: 'Proyecto ' + n });
  const hash = F.digest(input);
  const original = new PizZip(input).file(F.PART).asText();
  try {
    if (spec.corrupt) {
      const z = new PizZip(input);
      const edited = original.replace('>15<', '>20<');
      z.file(F.PART, spec.corrupt(edited, z));
      const r = await verifyEditedDocx({ originalBuffer: input, editedBuffer: z.generate({ type: 'nodebuffer' }),
        changedParts: [F.PART], expectedValues: ['20 de mayo de 2027'] });
      assert.equal(r.ok, false, 'unauthorized change accepted');
      assert.ok(r.issues.length);
      return;
    }
    const r = await editWordDocument({ buffer: input, instruction: spec.request, render: null, client: null });
    if (spec.denied) {
      assert.ok(!r.ok && !r.buffer && r.status === 'needs_input', 'uncertain task must request information');
      return;
    }
    assert.ok(r.ok && r.verification?.ok, r.status || 'missing proof');
    const doc = F.preserved(input, r.buffer, hash);
    if (spec.span) verifySpan(doc, spec.span, original);
    else {
      const expected = original.replace(spec.before, () => spec.after);
      assert.notEqual(expected, original);
      if (doc.xml !== expected) {
        let i = 0;
        while (expected[i] === doc.xml[i]) i++;
        throw new Error('unexpected XML at ' + i);
      }
    }
  } finally { assert.equal(F.digest(input), hash); }
}

async function main() {
  const perFamily = Number(process.argv[2] || 1000);
  const size = Number(process.argv[3] || 500);
  const start = Number(process.argv[4] || 0);
  if (![perFamily, size, start].every(Number.isSafeInteger) || perFamily < 1 || size < 1 || start < 0) throw new Error('Invalid bounds');
  const started = performance.now();
  const counts = Object.fromEntries(Object.keys(cases).map(k => [k, { pass: 0, fail: 0 }]));
  const failures = {};
  let total = 0, failed = 0;
  for (let n = start; n < start + perFamily; n++) {
    for (const name of Object.keys(cases)) {
      try {
        await check(name, n);
        counts[name].pass++;
      } catch (err) {
        failed++;
        counts[name].fail++;
        const key = name + ':' + (err.stack?.match(/docx-offline-battery\.js:(\d+)/)?.[1] || 0);
        const error = failures[key] ??= { count: 0, ids: [], message: String(err.message).split('\n')[0].slice(0, 90) };
        error.count++;
        if (error.ids.length < 6) error.ids.push(n);
      }
      if (++total % size === 0) console.log(JSON.stringify({ batch: total / size, total, failed, ms: Math.round(performance.now() - started) }));
    }
    if (n % 10 === 0) await new Promise(resolve => setImmediate(resolve));
  }
  console.log(JSON.stringify({ total, passed: total - failed, failed, counts, failures, ms: Math.round(performance.now() - started) }, null, 2));
  if (failed) process.exitCode = 1;
}

if (require.main === module) main().catch(err => { console.error(err.name); process.exitCode = 1; });
module.exports = { cases, check };
