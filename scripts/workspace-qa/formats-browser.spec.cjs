'use strict';

// Real Chromium, local editor and file downloads. Authentication, account
// and chat are fixtures. Never execute the produced source or notebooks.
const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const { writeFile, mkdir } = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { launch, download } = require('../../e2e/helpers/document-studio.ts');
const { WRITE_FORMATS } = require('../../lib/documents/model.ts');

const summary = 'Biblioteca itinerante';
const text = 'La sede Norte abrió dos salas de lectura. En mayo recibió 42 visitas.';
const table = 'Sede,Visitas,Año\nNorte,42,2026\nSur,37,2026';
const slides = '# Biblioteca itinerante\nAforo de mayo\n---\n# Sede Norte\n42 visitas registradas\n---\n# Sede Sur\n37 visitas registradas';
const writing = '# ' + summary + '\n' + text + '\nLa sede Sur recibió 37 visitas.';
const record = '{"sede":"Norte","visitas":42,"año":2026}';
const records = record + '\n{"sede":"Sur","visitas":37,"año":2026}\n';
const markup = '<!doctype html><html lang="es"><meta charset="UTF-8"><title>Biblioteca</title><body><p>' + text + '</p></body></html>';
const samples = {
  docx: writing, xlsx: table, pptx: slides, odt: writing, ods: table, odp: slides, pdf: writing, rtf: writing,
  epub: '# Biblioteca itinerante\n## Mayo\n' + text + '\n## Balance\nSe recibieron 79 visitas.',
  ipynb: 'sede = "Norte"\nvisitas = 42\n',
  md: writing, markdown: writing, txt: summary + '\n' + text,
  tex: '\\documentclass{article}\n\\begin{document}\nSede Norte. 42 visitas.\n\\end{document}\n',
  bib: '@misc{visitas2026,\n  title = {Sede Norte},\n  year = {2026}\n}\n',
  rst: summary + '\n' + '='.repeat(summary.length) + '\n\n' + text + '\n',
  srt: '1\n00:00:00,000 --> 00:00:03,250\nLa sede Norte recibió 42 visitas.\n',
  vtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:03.250\nLa sede Norte recibió 42 visitas.\n',
  csv: table, tsv: table.replaceAll(',', '\t'),
  sps: '* Visitas por sede.\nDATA LIST FREE /sede (A12) visitas (F8.0).\nBEGIN DATA\nNorte 42\nSur 37\nEND DATA.\nFREQUENCIES VARIABLES=visitas.\n',
  qdc: '<?xml version="1.0" encoding="UTF-8"?><CodeBook xmlns="urn:QDA-XML:codebook:1.0">' +
    '<Codes><Code guid="5346d517-e651-4d47-a46a-985322a1a7e8" name="Sede Norte" isCodable="true">' +
    '<Description>Visitas de mayo</Description></Code></Codes></CodeBook>',
  sql: "SELECT 'Norte' AS sede, 42 AS visitas;\n",
  json: record, jsonl: records, ndjson: records,
  xml: '<?xml version="1.0" encoding="UTF-8"?><visitas sede="Norte">42</visitas>',
  yaml: 'sede: Norte\nvisitas: 42\n', yml: 'sede: Norte\nvisitas: 42\n',
  toml: 'sede = "Norte"\nvisitas = 42\n', log: '2026-05-30T12:00:00Z Visitas de mayo sede=Norte visitas=42\n',
  html: markup, htm: markup,
  css: '.sede-Norte {color: #224499}\n', scss: '.sede-Norte {color: #224499}\n',
  js: "const sede = 'Norte'\n", jsx: 'const Sede = () => <h1>Norte</h1>\n',
  ts: "const sede: string = 'Norte'\n", tsx: 'const Sede = () => <h1>Norte</h1>\n',
  py: "sede = 'Norte'\n", r: 'sede <- "Norte"\n', java: 'class Sede {String zona = "Norte";}\n',
  c: 'const char sede[] = "Norte";\n', cpp: 'constexpr char sede[] = "Norte";\n',
  cs: 'class Sede {const string zona = "Norte";}\n', rb: 'sede = "Norte"\n',
  rs: 'const SEDE: &str = "Norte";\n', go: 'package sedes\n\nconst Sede = "Norte"\n',
};

const structured = new Set(['docx', 'pptx', 'xlsx', 'ods', 'odt', 'odp', 'rtf', 'pdf', 'ipynb', 'epub']);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const output = path.join(process.env.SIRA_QA_OUTPUT, 'examples');

test.use({ locale: 'es-PE', viewport: { width: 1366, height: 920 }, serviceWorkers: 'block' });
test.beforeAll(async () => {
  expect([...WRITE_FORMATS].sort()).toEqual(Object.keys(samples).sort());
  await mkdir(output, { recursive: true });
});

async function selectPassage(dialog, revision, term) {
  await expect(revision).toBeVisible();
  if (!(await revision.inputValue()).includes(term)) {
    const filter = dialog.getByLabel('Buscar texto o posición');
    await filter.fill(term);
    const candidates = dialog.locator('[data-block-index]');
    await expect(candidates).toHaveCount(1);
    await candidates.first().click();
  }
  await expect(revision).toHaveValue(new RegExp(term));
}

for (const format of WRITE_FORMATS) {
  test('create, edit, download and reopen .' + format, async ({ page }) => {
    const { dialog, editor, sent, errors, uploads } = await launch(page);
    const input = samples[format];
    const picker = dialog.getByTestId('studio-picker');
    const selector = dialog.getByTestId('studio-format');
    const available = await selector.locator('option').evaluateAll(options => options.map(option => option.value));
    expect(available).toEqual(WRITE_FORMATS);
    await selector.selectOption(format);
    await dialog.getByTestId('studio-name').fill('Biblioteca');
    await dialog.getByTestId('studio-source').fill(input);
    const original = await download(page);
    expect(original.name).toBe('Biblioteca.' + format);
    const hash = sha(original.buffer);

    await dialog.getByRole('button', { name: 'Editar copia' }).click();
    await picker.setInputFiles(original);
    const revision = dialog.getByTestId('studio-revision');
    if (format === 'pdf') {
      // A plain PDF without fields offers an extra page for a printed note.
      await revision.fill('Corrección de sede. Donde figura Norte debe leerse Centro.');
    } else {
      await selectPassage(dialog, revision, 'Norte');
      await revision.fill((await revision.inputValue()).replace('Norte', 'Centro'));
      await expect(revision).toHaveValue(/Centro/);
    }

    const revised = await download(page);
    expect(revised.name).toBe('Biblioteca-v2.' + format);
    expect(sha(original.buffer)).toBe(hash);
    expect(sha(revised.buffer)).not.toBe(hash);
    if (!structured.has(format)) {
      expect(original.buffer.toString('utf8')).toBe(input);
      expect(revised.buffer.toString('utf8')).toBe(input.replace('Norte', 'Centro'));
    } else if (format === 'pdf') {
      expect((await PDFDocument.load(original.buffer)).getPageCount()).toBe(1);
      expect((await PDFDocument.load(revised.buffer)).getPageCount()).toBe(2);
    }

    await picker.setInputFiles(revised);
    await expect(dialog.locator('.studio-file')).toContainText(revised.name);
    if (format !== 'pdf') await selectPassage(dialog, revision, 'Centro');
    expect(uploads).toHaveLength(0);
    for (const target of ['/files/upload', '/chats', '/ai/generate', '/memory']) expect(sent(target)).toHaveLength(0);
    expect(errors).toEqual([]);
    await expect(editor).toHaveValue('Borrador del chat');
    for (const file of [original, revised]) await writeFile(path.join(output, file.name), file.buffer, { flag: 'wx', mode: 0o600 });
  });
}
