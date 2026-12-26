#!/usr/bin/env node
/**
 * Builds lib/writing/lexicon.bin, the word knowledge of the writing corrector
 * of the chat (lib/writing).
 *
 *   node scripts/writing/build-lexicon.mjs <common-voice>/server/data
 *
 * Source: the sentences of Common Voice (CC0 1.0), our own vocabulary lists
 * and the verb forms that verbs.mjs writes. Nothing else.
 *
 * The file, gzipped: uint32 length of a JSON header, the header, padding to
 * four bytes, the edges of the word graph (uint32 each: 24 bits target, 6 bits
 * letter, last sibling, end of a word), and two Bloom filters of the pairs of
 * words that follow each other: the ones seen, and the ones seen often.
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { conjugate, IRREGULAR } from './verbs.mjs'
import { learnContext } from './learn-context.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const data = process.argv[2]
if (!data) { console.error('usage: build-lexicon.mjs <common-voice>/server/data'); process.exit(2) }

export const LETTERS = "abcdefghijklmnopqrstuvwxyzáéíóúüñ'çàèòïâêôãõöä"
const FREQUENT = { es: 42_000, en: 26_000 }
const plain = (w) => w.normalize('NFD').replace(/[\u0300\u0301]/g, '').normalize('NFC')
const clean = (w) => w.toLowerCase().replaceAll('’', "'")
const usable = (w) => w.length <= 24 && [...w].every((c) => LETTERS.includes(c))

async function countWords(files) {
  const total = new Map(); const lower = new Map()
  for (const [file, weight] of files) {
    const lines = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })
    let n = 0
    for await (const line of lines) {
      n += 1
      if (n % 20 === 0) continue // kept apart to measure the corrector (measure.mjs)
      for (const [word] of line.normalize('NFC').matchAll(/\p{L}+(?:['’]\p{L}+)*/gu)) {
        const w = clean(word)
        total.set(w, (total.get(w) || 0) + weight)
        if (word[0] === w[0]) lower.set(w, (lower.get(w) || 0) + weight)
      }
    }
  }
  return { total, lower }
}
const vocabulary = (lang) => fs.readFileSync(path.join(here, `vocabulary.${lang}.txt`), 'utf8')
  .split('\n').filter((line) => !line.startsWith('#')).join(' ').split(/\s+/).filter(Boolean)

const sources = {
  es: [[`${data}/es/wiki.es.txt`, 1], [`${data}/es/sentence-collector.txt`, 12]],
  en: [[`${data}/en/wiki.en.txt`, 1], [`${data}/en/sentence-collector.txt`, 6]],
}
const [es, en] = await Promise.all([countWords(sources.es), countWords(sources.en)])
// Everyday words count as common ones, and the encyclopedia leaves some out («también»).
for (const [lang, corpus, floor] of [['es', es, 700], ['en', en, 700]]) {
  for (const word of vocabulary(lang)) {
    corpus.total.set(word, Math.max(floor, corpus.total.get(word) || 0))
    corpus.lower.set(word, Math.max(floor, corpus.lower.get(word) || 0))
  }
}
const raise = (words, n) => { for (const w of words) for (const map of [es.total, es.lower]) map.set(w, Math.max(n, map.get(w) || 0)) }
raise(['porque'], 9_000)
for (const line of fs.readFileSync(path.join(here, 'accented-e.es.txt'), 'utf8').split('\n')) {
  const [n, words] = line.split(':')
  if (Number(n)) raise(words.trim().split(' '), Number(n))
}

const count = (corpus) => (word) => corpus.total.get(word) || 0
const cEs = count(es)

// Verbs: an infinitive is one when the corpus also has its other forms. One that
// the corpus lacks shows in its participle, its gerund and its past («afeitar»).
const inferred = new Map()
for (const [w, n] of es.total) for (const ending of ['ado', 'ando', 'aba', 'aron', 'ada']) {
  if (n >= 2 && w.endsWith(ending) && w.length - ending.length >= 3) inferred.set(w.slice(0, -ending.length) + 'ar', (inferred.get(w.slice(0, -ending.length) + 'ar') || 0) + 1)
}
const verbs = [...new Set([...es.total.keys(), ...[...inferred].filter(([, n]) => n >= 3).map(([w]) => w)])].filter((w) => /^[a-záéíóúüñ]{2,}(?:ar|er|ir)$/.test(w)).filter((w) => {
  const stem = w.slice(0, -2)
  const forms = w.endsWith('ar') ? ['ado', 'ada', 'ó', 'ando', 'aba', 'aron', 'an', 'en'] : ['ido', 'ida', 'ió', 'iendo', 'ía', 'ieron', 'en', 'an']
  const seen = forms.filter((f) => cEs(stem + f) > 0).length
  return seen >= 3 || (seen >= 2 && cEs(w) && (es.lower.get(w) || 0) >= 0.8 * cEs(w))
})
const extraVerbs = 'afeitar peinar maquillar bostezar estornudar roncar abrochar abrigar agacharse aguantar alquilar amasar apagar aplaudir arañar arrugar asar asustar bañar barrer batir besar brindar broncear bucear calcar chatear chocar cocinar colorear coser cosechar cuchichear decepcionar desayunar descansar desbarrar deslizar despegar despeinar desvelar distraer duchar empacar emparejar empujar encoger enfadar enfriar engordar enojar ensuciar envidiar escupir estirar estrenar freír fregar garabatear gatear gritar hornear hospedar hojear jalar jugar ladrar lijar limpiar llorar madrugar masticar mimar mojar molestar morder nadar oler ordeñar parpadear patear patinar pelar perdonar perfumar pellizcar picar planchar plantar presentir prestar quejar quemar rallar rascar regalar regañar relajar remojar rezar romper saborear saltar salpicar secar silbar sonreír soplar sudar suspirar susurrar tapar tararear teclear tejer temblar tirar toser trapear trasnochar tropezar untar vacunar vestir visibilizar voltear zambullir actualizar adjuntar agendar alinear anexar anotar automatizar buscar cargar centrar chatear clonar colorear compartir configurar copiar cotizar decorar descargar difuminar digitar diseñar dibujar editar eliminar escanear etiquetar exportar facturar filtrar formatear googlear grabar guardar graficar imprimir importar instalar maquetar mejorar optimizar parafrasear pegar pintar programar publicar recortar redactar reenviar renderizar resaltar resumir retocar rotar sincronizar subrayar subtitular tachar transcribir vectorizar voltear'.split(' ')
const spanish = new Set(IRREGULAR)
for (const verb of new Set([...verbs, ...extraVerbs.map((v) => v.replace(/se$/, ''))])) for (const form of conjugate(verb, cEs)) spanish.add(form)
console.log('verbs', verbs.length, 'forms', spanish.size)

// Words of the corpus. One that only lacks its accents is a mistake, not a word («tambien»).
const accented = new Map()
for (const corpus of [es]) for (const [w, n] of corpus.total) {
  const p = plain(w); if (p !== w && n > (accented.get(p)?.[1] || 0)) accented.set(p, [w, n])
}
const missesAccent = (w, n) => { const best = accented.get(w); return Boolean(best && best[1] >= 25 * n && !spanish.has(w)) }
const known = { es: new Set(spanish), en: new Set() }
for (const [lang, corpus, floor, named] of [['es', es, 3, 6], ['en', en, 4, 12]]) {
  for (const [w, n] of corpus.total) {
    if (!usable(w) || w.length < 2) continue
    const common = (corpus.lower.get(w) || 0) >= n * 0.3
    if (n < (common ? floor : named)) continue
    if (lang === 'es' && missesAccent(w, n)) continue
    known[lang].add(w)
  }
}

// A word brings its family: glosario → glosarios, ubicuo → ubicua, cochecito, facilísimo.
const accentless = (w) => plain(w)
const family = {
  es(w, n) {
    const out = []
    if (/[aeo]$/.test(w)) out.push(w + 's')
    else if (/[íú]$/.test(w)) out.push(w + 'es', w + 's')
    else if (/z$/.test(w)) out.push(w.slice(0, -1) + 'ces')
    else if (/[áéíóú]n$|[áéíóú]s$/.test(w)) out.push(accentless(w) + 'es', accentless(w) + 'a', accentless(w) + 'as')
    else if (/[lrdjy]$/.test(w)) out.push(w + 'es')
    if (/s$/.test(w) && /[aeo]s$/.test(w) && w.length > 5) out.push(w.slice(0, -1))
    if (/(?:os|ic|iv|ari|ori|iz|in|ad|id|al|an|ent|ient|uy|u|l|r|t|c)o$/.test(w)) out.push(w.slice(0, -1) + 'a', w.slice(0, -1) + 'as')
    if (/(?:os|ic|iv|ari|ori|iz|in|ad|id|al|an|ent|ient)a$/.test(w)) out.push(w.slice(0, -1) + 'o', w.slice(0, -1) + 'os')
    if (n >= 60) {
      const soft = (s) => s.replace(/c$/, 'qu').replace(/g$/, 'gu').replace(/z$/, 'c')
      const bare = accentless(w)
      if (/[oa]$/.test(w)) for (const e of ['ito', 'ita', 'itos', 'itas']) out.push(soft(bare.slice(0, -1)) + e)
      else if (/[enr]$/.test(w)) for (const e of ['cito', 'cita', 'citos', 'citas']) out.push(bare + e)
      else if (/[lzsdj]$/.test(w)) for (const e of ['ito', 'ita', 'itos', 'itas']) out.push(soft(bare) + e)
      const base = /[oae]$/.test(w) ? soft(bare.slice(0, -1)) : bare
      for (const e of ['ísimo', 'ísima', 'ísimos', 'ísimas']) out.push(base + e)
    }
    if (/(?:os|ic|iv|ari|ad|id|an|ent|al|il|ient)[ao]$|(?:al|il|ar|az|ble|ente|ante)$/.test(w)) out.push(w.replace(/o$/, 'a') + 'mente')
    return out
  },
  en(w) {
    const out = [/(?:s|x|z|ch|sh)$/.test(w) ? w + 'es' : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + 'ies' : w + 's']
    if (/s$/.test(w) && w.length > 5) out.push(w.slice(0, -1))
    const stem = /e$/.test(w) ? w.slice(0, -1) : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + 'i' : w
    if (en.total.has(stem + 'ed') || en.total.has(w.replace(/e$/, '') + 'ing')) out.push(stem + 'ed', w.replace(/e$/, '') + 'ing')
    if (en.total.has(stem + 'er') || en.total.has(stem + 'est') || en.total.has(w + 'ly')) out.push(stem + 'er', stem + 'est', w + 'ly')
    return out
  },
}
for (const [lang, corpus] of [['es', es], ['en', en]]) {
  for (const w of [...known[lang]]) {
    const n = corpus.total.get(w) || 0
    if (n < 3 || w.length < 4 || (corpus.lower.get(w) || 0) < n * 0.5) continue
    for (const kin of family[lang](w, n)) if (usable(kin) && !(lang === 'es' && missesAccent(kin, corpus.total.get(kin) || 0))) known[lang].add(kin)
  }
}
console.log('known', known.es.size, known.en.size)

/** The words by frequency, in classes of doubling rank; each class sorted and written as (shared prefix, rest). */
function classes(lang, corpus) {
  const ranked = [...corpus.total].filter(([w, n]) => usable(w) && w.length > 1 && known[lang].has(w) && n > 1)
    .map(([w, n]) => [w, n * ((corpus.lower.get(w) || 0) >= n * 0.3 ? 1 : 0.15)])
    .sort((a, b) => b[1] - a[1]).slice(0, FREQUENT[lang]).map(([w]) => w)
  const out = []
  for (let from = 0, size = 64; from < ranked.length; from += size, size = Math.round(size * 1.5)) {
    let before = ''
    out.push(ranked.slice(from, from + size).sort().map((w) => {
      let shared = 0; while (shared < 9 && shared < before.length && shared < w.length && w[shared] === before[shared]) shared += 1
      before = w
      return shared + w.slice(shared)
    }).join(''))
  }
  return out
}

/** Minimal acyclic word graph (Daciuk et al.) of a sorted list. */
function graph(words) {
  const register = new Map(); const rootNode = { edges: [], end: false, id: 0 }
  let nextId = 1; const unchecked = []
  const signature = (n) => (n.end ? '1' : '0') + n.edges.map(([c, t]) => c + t.id).join('')
  const minimise = (down) => {
    while (unchecked.length > down) {
      const [parent, , child] = unchecked.pop()
      const key = signature(child); const same = register.get(key)
      if (same) parent.edges[parent.edges.length - 1][1] = same
      else { child.id = nextId; nextId += 1; register.set(key, child) }
    }
  }
  let before = ''
  for (const word of words) {
    let shared = 0; while (shared < before.length && shared < word.length && before[shared] === word[shared]) shared += 1
    minimise(shared)
    let node = unchecked.length ? unchecked[unchecked.length - 1][2] : rootNode
    for (const letter of word.slice(shared)) {
      const child = { edges: [], end: false, id: -1 }
      node.edges.push([letter, child]); unchecked.push([node, letter, child]); node = child
    }
    node.end = true; before = word
  }
  minimise(0)
  // Edge lists one after another; 0 = no children.
  const place = new Map(); const order = [rootNode]; let size = 1
  place.set(rootNode, size); size += rootNode.edges.length
  for (let i = 0; i < order.length; i += 1) for (const [, child] of order[i].edges) {
    if (child.edges.length && !place.has(child)) { place.set(child, size); size += child.edges.length; order.push(child) }
  }
  const edges = new Uint32Array(size)
  for (const node of order) node.edges.forEach(([letter, child], i) => {
    const code = LETTERS.indexOf(letter)
    edges[place.get(node) + i] = ((child.edges.length ? place.get(child) : 0) << 8 | code << 2 | (i === node.edges.length - 1 ? 2 : 0) | (child.end ? 1 : 0)) >>> 0
  })
  return edges
}
const byLetters = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const all = [...new Set([...known.es, ...known.en])].filter(usable).sort(byLetters)
const edges = graph(all)
console.log('words', all.length, 'edges', edges.length)

/** Pairs of words that follow each other, the first one without accents. */
async function pairs(lang, corpus) {
  const usual = new Set([...corpus.total].filter(([w, n]) => n >= 20 && known[lang].has(w)).map(([w]) => w))
  const seen = new Map()
  for (const [file, weight] of sources[lang]) {
    let n = 0
    for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
      n += 1
      if (n % 20 === 0) continue
      let before = '^'
      for (const [piece] of line.normalize('NFC').toLowerCase().matchAll(/\p{L}+(?:['’]\p{L}+)*|[.!?;:]/gu)) {
        const w = clean(piece)
        if (!usual.has(w)) { before = /\p{L}/u.test(w) ? '' : '^'; continue }
        if (before) { const key = `${before} ${w}`; seen.set(key, (seen.get(key) || 0) + weight) }
        before = plain(w)
      }
    }
  }
  return seen
}
const PAIR = { seen: { es: 9, en: 24 }, often: { es: 60, en: 160 } }
const both = { es: await pairs('es', es), en: await pairs('en', en) }
const filters = ['seen', 'often'].map((level) => {
  const keys = ['es', 'en'].flatMap((lang) => [...both[lang]].filter(([, n]) => n >= PAIR[level][lang]).map(([key]) => `${lang} ${key}`))
  const bits = Math.ceil((keys.length * 9) / 32) * 32
  const words = new Uint32Array(bits / 32)
  for (const key of keys) for (const at of pairBits(key, bits)) words[at >>> 5] |= 1 << (at & 31)
  console.log('pairs', level, keys.length, 'bytes', words.byteLength)
  return words
})
/** Where a pair is marked (lib/writing/lexicon.ts reads it the same way). */
function pairBits(key, bits) {
  let a = 2166136261; let b = 5381
  for (let i = 0; i < key.length; i += 1) { const c = key.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = (Math.imul(b, 33) + c) | 0 }
  return [0, 1, 2, 3, 4].map((i) => ((a >>> 0) + i * ((b >>> 0) | 1)) % bits)
}

const context = await learnContext(sources, { es: known.es, en: known.en })
const header = Buffer.from(JSON.stringify({ version: 1, letters: LETTERS, edges: edges.length, pairs: filters.map((f) => f.length), frequent: { es: classes('es', es), en: classes('en', en) }, context }))
const pad = Buffer.alloc((4 - ((4 + header.length) % 4)) % 4)
const length = Buffer.alloc(4); length.writeUInt32LE(header.length)
const raw = Buffer.concat([length, header, pad, Buffer.from(edges.buffer), ...filters.map((f) => Buffer.from(f.buffer))])
const packed = zlib.gzipSync(raw, { level: 9 })
fs.writeFileSync(path.join(root, 'lib/writing/lexicon.bin'), packed)
console.log('header', header.length, 'graph', edges.byteLength, 'file', packed.length, 'brotli', zlib.brotliCompressSync(raw).length)
