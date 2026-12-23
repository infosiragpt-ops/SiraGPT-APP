'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { documentPdf, prompt, assertMarked } = require('../../backend/tests/helpers/synthetic-pdf.cjs');

async function seedPdf(sql, dir) {
  const file = path.join(dir, 'ventas.pdf');
  const original = await documentPdf();
  await fs.writeFile(file, original, { flag: 'wx' });
  const row = 'INSERT INTO files(id,"userId",filename,"originalName","mimeType",size,path,"createdAt") ' +
    'VALUES ($1,$2,$3,$3,$4,$5,$6,now())';
  for (const actor of ['owner', 'other']) {
    await sql.query(row, ['pdf-' + actor, actor, 'ventas.pdf', 'application/pdf', original.length, file]);
  }
  return { file, original, artifacts: path.join(dir, 'officehttp', 'artifacts') };
}

module.exports = { prompt, seedPdf, assertMarked };
