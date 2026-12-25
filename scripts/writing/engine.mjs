/** The corrector (lib/writing, TypeScript) and its word file, for the scripts of this folder. */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ts = createRequire(path.join(root, 'package.json'))('typescript')

export async function loadEngine() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'writing-'))
  for (const name of ['common-mistakes', 'lexicon', 'correct']) {
    const { outputText } = ts.transpileModule(fs.readFileSync(path.join(root, `lib/writing/${name}.ts`), 'utf8'), { compilerOptions: { module: 'ESNext', target: 'ES2022' } })
    fs.writeFileSync(path.join(out, `${name}.mjs`), outputText.replace(/from "\.\/([\w-]+)"/g, 'from "./$1.mjs"'))
  }
  const at = (name) => import(pathToFileURL(path.join(out, `${name}.mjs`)).href)
  const [{ reviewTyped }, { Lexicon, plainWord }] = [await at('correct'), await at('lexicon')]
  const raw = zlib.gunzipSync(fs.readFileSync(path.join(root, 'lib/writing/lexicon.bin')))
  const started = performance.now()
  const lexicon = await Lexicon.read(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
  return { lexicon, plainWord, reviewTyped, loadMs: performance.now() - started }
}

/** Types `text` as a person does, reviewing at the end of each word; what is left, and what changed. */
export function typeText(engine, text, language = 'es') {
  let out = ''
  const changes = []
  const review = (ends) => {
    for (const c of engine.reviewTyped(out, out.length, engine.lexicon, { language, ends }).reverse()) {
      out = out.slice(0, c.start) + c.to + out.slice(c.end)
      changes.push([c.from, c.to])
    }
  }
  for (let i = 0; i < text.length; i += 1) {
    out += text[i]
    if (/[\s.,;:!?)]/.test(text[i]) && /\p{L}/u.test(text[i - 1] || '')) review(false)
  }
  review(true)
  return { out, changes }
}
