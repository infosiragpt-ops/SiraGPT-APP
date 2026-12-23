'use strict';

// Cheerio 1.2 still selects through cheerio-select 2 and css-select 5.
// domutils 4 no longer re-exports isTag. Keep its traversal implementation
// intact and provide the predicate from the selectors' own domhandler.
// Remove this adapter once both selectors support domutils 4 directly.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const selectors = [
  ['cheerio-select', '2.1.0',
    '88acf4d77972751507b6d8f5467eb5b55c1302e8d391ab485e610fcedfddc66c',
    '26aa259e3f839f113fae7123201205bc56727bcf0f840fcb459c4e9b2862f0e5'],
  ['css-select', '5.2.2',
    '7a99d5f6dd568fa44ed04761fd2165e4c36ac67587f052000bb742b264b6845f',
    '5c3f9861f525cdd1b3108d586b4a310e43ffb258d85fc6d689e86577e82f24fa'],
];
const imports = [
  ['lib/index.js', 'var DomUtils = __importStar(require("domutils"));',
    'var DomUtils = Object.assign({}, require("domutils"), { isTag: require("domhandler").isTag });'],
  ['lib/esm/index.js', 'import * as DomUtils from "domutils";',
    'import * as tree from "domutils";\nimport { isTag } from "domhandler";\nconst DomUtils = { ...tree, isTag };'],
];

function adapt(root, verifyOnly = false) {
  const modules = path.join(fs.realpathSync(root), 'node_modules');
  function read(pkg, file) {
    const name = path.join(modules, pkg, file);
    if (fs.realpathSync(name) !== name) throw Error('Expected a workspace-local selector file');
    return fs.readFileSync(name, 'utf8');
  }
  function version(pkg) {
    return JSON.parse(read(pkg, 'package.json')).version;
  }
  if (version('domutils') !== '4.1.2' || version('domhandler') !== '5.0.3') {
    throw Error('Review the DOM adapter for the installed tree');
  }

  // Verify every CJS and ESM input before touching any of the four files.
  const changes = [];
  for (const [pkg, release, ...hashes] of selectors) {
    if (version(pkg) !== release) throw Error('Review the adapter for ' + pkg);
    for (const [index, [file, original, replacement]] of imports.entries()) {
      const installed = read(pkg, file);
      const source = installed.replace(replacement, original);
      if (createHash('sha256').update(source).digest('hex') !== hashes[index] || !source.includes(original)) {
        throw Error('Unexpected selector input in ' + pkg + '/' + file);
      }
      const next = source.replace(original, replacement);
      if (installed !== next) changes.push([path.join(modules, pkg, file), next]);
    }
  }
  if (verifyOnly && changes.length) throw Error('Selector adapters missing');
  for (const [file, contents] of changes) fs.writeFileSync(file, contents);
  return changes.length;
}

if (require.main === module) adapt(process.cwd(), process.argv.includes('--verify'));
module.exports = { adapt };
