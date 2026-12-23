'use strict';

// Only synthetic documents constructed here are used.
// It tests the command and Office bytes. No container runtime is exercised.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);

// Just one BIFF8 fixture. Writing XLS via Calc is expensive under parallel QA.
// The product still has to read, convert and render this binary workbook.
function syntheticXls() {
  const sheets = [
    { name: 'Llegadas', rows: [['Responsable', 'Meta'], ['Lucía', 14], ['Diego', 0]] },
    { name: 'Salidas', rows: [['Turno', 'Horas'], ['Tarde', 17]] },
    { name: 'Reservado', rows: [['FUERA_DEL_RESUMEN']], hidden: true },
  ];
  const words = (...values) => {
    const bytes = Buffer.alloc(2 * values.length);
    values.forEach((value, i) => bytes.writeUInt16LE(value, i * 2));
    return bytes;
  };
  const uint = value => words(value & 0xffff, value >>> 16);
  const wide = text => Buffer.from(text, 'utf16le');
  const shortString = text => Buffer.concat([Buffer.of(text.length, 1), wide(text)]);
  const record = (type, ...parts) => Buffer.concat([words(type, parts.reduce((n, p) => n + p.length, 0)), ...parts]);
  const bof = type => record(0x0809, words(0x0600, type, 0x0dbb, 1996), uint(0x41), uint(6));
  const eof = record(0x000a);

  const strings = [];
  const pages = sheets.map(({ rows }, sheet) => {
    const cells = rows.flatMap((row, r) => row.map((value, c) => {
      const address = words(r, c, 15); // Normal cell format
      if (typeof value === 'string') return record(0x00fd, address, uint(strings.push(value) - 1)); // LABELSST
      const number = Buffer.alloc(8);
      number.writeDoubleLE(value);
      return record(0x0203, address, number);
    }));
    return Buffer.concat([bof(0x0010),
      record(0x0200, uint(0), uint(rows.length), words(0, rows[0].length, 0)), // DIMENSIONS
      ...cells,
      record(0x023e, words(sheet === 0 ? 0x06b6 : 0x00b6, 0, 0, 0x40), Buffer.alloc(10)), // WINDOW2
      eof]);
  });
  const bounds = sheets.map(({ name, hidden }) => record(0x0085, uint(0), words(hidden ? 1 : 0), shortString(name)));
  const globals = [
    bof(0x0005), record(0x0042, words(1200)), // Unicode
    record(0x003d, words(0, 0, 16000, 10000, 0x38, 0, 0, 1, 600)), // WINDOW1
    record(0x0031, words(200, 0, 0x7fff, 400, 0, 0, 0), shortString('Arial')),
    ...Array(15).fill(record(0x00e0, words(0, 0, 0xfff5), Buffer.alloc(14))), // style XFs
    record(0x00e0, words(0, 0, 1), Buffer.alloc(14)), // cell XF
    record(0x0293, words(0x8000, 0xff00)), // Normal
    ...bounds,
    record(0x00fc, uint(strings.length), uint(strings.length),
      ...strings.map(s => Buffer.concat([words(s.length), Buffer.of(1), wide(s)]))), // SST
    eof,
  ];
  let offset = globals.reduce((n, part) => n + part.length, 0);
  bounds.forEach((part, i) => {
    part.writeUInt32LE(offset, 4); // BOUNDSHEET points to the worksheet BOF
    offset += pages[i].length;
  });

  // OLE2 v3, one FAT sector (#0), one directory (#1), one regular 4 KiB
  // Workbook stream (#2–9). Pad after EOF to stay above the mini-stream cutoff.
  const end = 0xfffffffe;
  const header = Buffer.alloc(512, 0xff);
  Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(16),
    words(0x3e, 3, 0xfffe, 9, 6, 0, 0, 0), uint(0), uint(1), uint(1), uint(0),
    uint(4096), uint(end), uint(0), uint(end), uint(0), uint(0)]).copy(header);
  const fat = Buffer.alloc(512, 0xff);
  Buffer.concat([0xfffffffd, end, 3, 4, 5, 6, 7, 8, 9, end].map(uint)).copy(fat);
  const directory = Buffer.alloc(512);
  for (let i = 0; i < 512; i += 128) directory.fill(0xff, i + 68, i + 80); // no siblings or children
  function entry(at, name, type, start, length) {
    const size = wide(name + '\0').copy(directory, at);
    Buffer.concat([words(size), Buffer.of(type, 1)]).copy(directory, at + 64);
    Buffer.concat([uint(start), uint(length)]).copy(directory, at + 116);
  }
  entry(0, 'Root Entry', 5, end, 0);
  directory.writeUInt32LE(1, 76); // Workbook is the root's only child
  entry(128, 'Workbook', 2, 2, 4096);
  const workbook = Buffer.concat([...globals, ...pages]);
  return Buffer.concat([header, fat, directory, workbook, Buffer.alloc(4096 - workbook.length)]);
}

async function makeLegacyFixtures() {
  const { Document, Paragraph, Packer } = require('docx');
  const deck = new (require('pptxgenjs'))();
  const doc = new Document({ sections: [{ children: [new Paragraph('Río azul'), new Paragraph('Río azul')] }] });
  deck.addSlide().addText('Sol', { x: 1, y: 1, w: 4, h: 1 });
  deck.addSlide().addText('Luna', { x: 1, y: 1, w: 4, h: 1 });

  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-office-data-'));
  try {
    async function convert(type, filter, data) {
      const file = path.join(home, 'origen.' + type);
      await fs.writeFile(file + 'x', data);
      await run('soffice', ['-env:UserInstallation=' + pathToFileURL(path.join(home, 'profile')).href,
        '--headless', '--norestore', '--convert-to', type + ':' + filter, '--outdir', home, file + 'x'], {
        cwd: home, timeout: 45_000, env: { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: home, TMPDIR: home },
      });
      return fs.readFile(file);
    }
    const result = {
      doc: await convert('doc', 'MS Word 97', await Packer.toBuffer(doc)),
      xls: syntheticXls(),
      ppt: await convert('ppt', 'MS PowerPoint 97', Buffer.from(await deck.write({ outputType: 'nodebuffer' }))),
    };
    for (const data of Object.values(result)) {
      if (data.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1') throw new Error('Expected a binary Office fixture');
    }
    return result;
  } finally {
    await fs.rm(home, { force: true, recursive: true });
  }
}

module.exports = { makeLegacyFixtures };

// Explicit mock of the ephemeral transport. Only exact, in-memory copies of
// these generated fixtures may run Office in this process's test workspace.
function mockWorkerTransport(fixtures, events = []) {
  const sandbox = require('../../src/services/doc-agent/sandbox');
  const local = sandbox._createLocalSandbox;
  return async ({ signal, persistKey }) => {
    if (persistKey !== null) throw new Error('Unexpected persistent worker');
    const adapter = await local({ signal });
    const item = { name: adapter.root, dropped: false };
    events.push(item);
    return {
      driver: 'docker', persistent: false, persistKey: null,
      async putFile(name, buffer) {
        if (name !== 'convert.py') {
          const ext = name.split('.')[1];
          if (name !== 'source.' + ext || !Buffer.isBuffer(fixtures[ext]) || !fixtures[ext].equals(buffer)) {
            throw new Error('Synthetic input required');
          }
          item.input = ext;
        } else {
          const script = await fs.readFile(path.resolve(__dirname, '../../src/services/document-pipeline/legacy-office.py'));
          if (!script.equals(buffer)) throw new Error('Unexpected task');
        }
        return adapter.putFile(name, buffer);
      },
      async exec(command, options) {
        if (!item.input || !/^python3 -I -B convert\.py (doc|xls|ppt) (copy|text|preview)$/.test(command)) throw new Error('Unexpected command');
        item.command = command;
        return adapter.exec(command, options);
      },
      async readFile(name) {
        item.output = name;
        return adapter.readFile(name);
      },
      async destroy() {
        await adapter.destroy();
        item.dropped = true;
      },
    };
  };
}
module.exports.mockWorkerTransport = mockWorkerTransport;
