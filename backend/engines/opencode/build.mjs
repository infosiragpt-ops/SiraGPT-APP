// Bundles the engine's process (src/main.mjs) with the pinned @opencode/sdk into dist/engine.mjs, one ESM file for
// Node 22, with its wasm asset, its third-party notices and the offline smoke test.
//   node build.mjs [--libc=glibc|musl]   (default: the libc of this Node)
import { build } from 'esbuild'
import { builtinModules } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const outdir = path.join(here, 'dist')
const flag = process.argv.find((arg) => arg.startsWith('--libc='))?.slice(7)
const libc = flag || (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl')
const banner = "import{createRequire as __cr}from'node:module';import{fileURLToPath as __f}from'node:url';import{dirname as __d}from'node:path';const require=__cr(import.meta.url);const __filename=__f(import.meta.url);const __dirname=__d(__filename);"

fs.rmSync(outdir, { recursive: true, force: true })
fs.mkdirSync(outdir, { recursive: true })
const { metafile } = await build({
  absWorkingDir: here, entryPoints: ['src/main.mjs'], outfile: path.join(outdir, 'engine.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', conditions: ['node', 'import'],
  metafile: true, logLevel: 'warning', legalComments: 'none',
  define: { OPENCODE_LIBC: JSON.stringify(libc) },
  alias: {
    // Optional peer with a proprietary licence: never bundled.
    '@anthropic-ai/claude-agent-sdk': './stubs/claude-agent-sdk.mjs',
    'jsonc-parser': './node_modules/jsonc-parser/lib/esm/main.js',
  },
  // Only names the engine loads lazily; anything static must be bundled.
  external: ['@number0/iroh', '@lydell/node-pty', '@ff-labs/fff-node', '@ff-labs/fff-bun', 'bun-pty', 'bun', 'bun:*'],
  banner: { js: banner },
})
const output = Object.values(metafile.outputs)[0]
const stray = [...new Set(output.imports.filter((i) => i.external && i.kind === 'import-statement').map((i) => i.path))]
  .filter((name) => !name.startsWith('node:') && !builtinModules.includes(name))
if (stray.length) throw new Error(`static imports the runtime image does not have: ${stray.join(', ')}`)

// ── Notices: every package with bytes in the bundle ──
const ALLOWED = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'CC0-1.0',
  'BlueOak-1.0.0', // permissive; model licence of the npm CLI packages
  'CC-BY-3.0', // spdx-exceptions: a data list, attribution kept below
])
const packages = new Map()
for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
  const at = input.lastIndexOf('node_modules/')
  if (at < 0 || !bytesInOutput) continue
  const rest = input.slice(at + 13).split('/')
  const name = rest[0].startsWith('@') ? rest.slice(0, 2).join('/') : rest[0]
  packages.set(path.join(here, input.slice(0, at + 13), name), name)
}
packages.set(path.join(here, 'node_modules/@silvia-odwyer/photon-node'), '@silvia-odwyer/photon-node')
const upstream = fs.readFileSync(path.join(here, 'LICENSE.opencode'), 'utf8').trim()
const texts = new Map()
const missing = []
for (const [dir, name] of [...packages].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const license = typeof manifest.license === 'object' ? manifest.license.type : manifest.license
  if (!ALLOWED.has(license)) throw new Error(`${name}@${manifest.version}: licence «${license}» is not reviewed for bundling`)
  const files = fs.readdirSync(dir).filter((file) => /^(licen[cs]e|copying|notice)/i.test(file) && fs.statSync(path.join(dir, file)).isFile())
  let body = files.map((file) => fs.readFileSync(path.join(dir, file), 'utf8').trim()).join('\n\n')
  if (!body && name.startsWith('@opencode/')) body = upstream
  if (!body) {
    missing.push(`${name}@${manifest.version}`)
    const repository = typeof manifest.repository === 'object' ? manifest.repository.url : manifest.repository
    const author = typeof manifest.author === 'object' ? manifest.author.name : manifest.author
    body = `Licence: ${license} (the package publishes no licence file).\nAuthor: ${author || 'see repository'}\nSource: ${repository || manifest.homepage || `https://www.npmjs.com/package/${name}`}`
  }
  if (!texts.has(body)) texts.set(body, [])
  texts.get(body).push(`${name}@${manifest.version} (${license})`)
}
const rule = '='.repeat(78)
fs.writeFileSync(path.join(outdir, 'THIRD_PARTY_NOTICES.txt'),
  `Third-party software inside engine.mjs and photon_rs_bg.wasm\n\n${[...texts].map(([body, names]) => `${rule}\n${names.join('\n')}\n${rule}\n\n${body}\n`).join('\n')}`)
fs.copyFileSync(path.join(here, 'node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm'), path.join(outdir, 'photon_rs_bg.wasm'))
fs.copyFileSync(path.join(here, 'smoke.mjs'), path.join(outdir, 'smoke.mjs'))
console.log(JSON.stringify({ libc, bytes: output.bytes, packages: packages.size, noticeBytes: fs.statSync(path.join(outdir, 'THIRD_PARTY_NOTICES.txt')).size, withoutLicenceFile: missing }))
