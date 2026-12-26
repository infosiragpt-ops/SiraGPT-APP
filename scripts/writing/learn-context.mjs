/**
 * Learns, from the same sentences, which of two or three words that get
 * confused belongs in a place: esta / está, pero / peor, hay / ahí, your /
 * you're. One small logistic model per group over the words around it.
 */
import fs from 'node:fs'
import readline from 'node:readline'

export const plain = (w) => w.normalize('NFD').replace(/[\u0300\u0301]/g, '').normalize('NFC')

/** Words whose letters (not only the accent) get confused. The first is what people usually mean. */
export const CONFUSED = {
  es: ['pero|peor', 'hay|ahí|ay', 'hecho|echo', 'haya|halla|allá', 'vaya|valla', 'tuvo|tubo', 'haz|has', 'hasta|asta', 'vez|ves', 'he|e', 'había|avía', 'hacia|asia', 'ha|a', 'ser|cer', 'hola|ola', 'sobre|sobré', 'cada|cata', 'habría|abría'],
  en: ["your|you're", "its|it's", "their|there|they're", 'then|than', 'to|too', 'lose|loose', "were|we're", "whose|who's", 'of|off', 'quite|quiet'],
}
/** Accents that no context settles, or that change a name. */
const LEAVE = new Set(['solo', 'futbol', 'periodo', 'periodos', 'video', 'videos', 'icono', 'iconos', 'guion', 'guiones', 'austriaco', 'austriaca', 'olimpiada', 'olimpiadas', 'coctel', 'chofer', 'cardiaco', 'cardiaca', 'policiaco', 'policiaca', 'zodiaco', 'aquel', 'aquella', 'aquellos', 'aquellas', 'esa', 'ese', 'eso', 'esos', 'esas', 'maria', 'jose', 'garcia', 'jesus', 'angel', 'martin', 'cesar', 'san', 'paris', 'peru', 'e', 'o', 'a', 'u', 'y'])

/** Accents no longer written (ésta, éste, sólo). */
const OLD = new Set(['ésta', 'éste', 'éstas', 'éstos', 'ése', 'ésa', 'ésos', 'ésas', 'aquél', 'aquélla', 'aquéllos', 'aquéllas', 'sólo'])

const RATE = 0.12; const ROUNDS = 6; const CAP = 24_000
/** Features kept per group: more where more is written. */
const kept = (options, examples) => (EVERYDAY.has(plain(options[0])) ? 900 : examples > 12_000 ? 220 : examples > 3_000 ? 110 : 60)
/** The ones people mistake every day. */
const EVERYDAY = new Set(['esta', 'este', 'estas', 'mas', 'el', 'tu', 'si', 'se', 'que', 'como', 'hay', 'ha', 'he', 'donde', 'cuando', 'haya', 'pero', "it's", 'its', 'your', "you're", 'their', 'there'])

export async function learnContext(sources, known) {
  const out = {}
  for (const lang of ['es', 'en']) out[lang] = await learnLanguage(sources[lang], known[lang], lang)
  return out
}

async function* sentences(files) {
  for (const [file, weight] of files) {
    const lines = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })
    let n = 0
    // One line in twenty stays apart, to measure the corrector with text it never read (measure.mjs).
    for await (const line of lines) { n += 1; if (n % 20) yield [line.normalize('NFC'), weight] }
  }
}
/** Words and the marks that end or pause a sentence. */
export const tokens = (text) => text.toLowerCase().replaceAll('’', "'").match(/\p{L}+(?:'\p{L}+)*|[.,;:!?¿¡()"«»]|\d+/gu) || []

async function learnLanguage(files, known, lang) {
  const totals = new Map()
  for await (const [line] of sentences(files)) for (const t of tokens(line)) totals.set(t, (totals.get(t) || 0) + 1)
  // Groups: the confused words, and every pair that only an accent tells apart.
  const groups = new Map()
  for (const row of CONFUSED[lang]) { const options = row.split('|'); for (const o of options) groups.set(o, options) }
  if (lang === 'es') {
    const byPlain = new Map()
    for (const [w, n] of totals) if (n >= 25 && known.has(w) && !LEAVE.has(plain(w)) && !OLD.has(w)) byPlain.set(plain(w), [...(byPlain.get(plain(w)) || []), [w, n]])
    for (const [p, list] of byPlain) {
      const all = list.reduce((s, [, n]) => s + n, 0)
      if (list.length < 2 || all < 220 || p.length < 2) continue
      const options = list.sort((a, b) => b[1] - a[1]).map(([w]) => w)
      if (options.some((o) => groups.has(o))) { // está / esta also in a group of letters
        const joined = [...new Set(options.flatMap((o) => groups.get(o) || [o]))]
        for (const o of joined) groups.set(o, joined)
      } else for (const o of options) groups.set(o, options)
    }
  }
  const examples = new Map([...new Set(groups.values())].map((options) => [options, []]))
  let seed = 7; const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  for await (const [line, weight] of sentences(files)) {
    const t = tokens(line)
    for (let i = 0; i < t.length; i += 1) {
      const options = groups.get(t[i]); if (!options) continue
      const list = examples.get(options); const seen = totals.get(options[0]) + (totals.get(options[1]) || 0)
      if (list.length >= CAP * 1.4 || (seen > CAP && random() > (CAP * 1.2) / seen * (weight > 1 ? 4 : 1))) continue
      list.push([options.indexOf(t[i]), around(t, i)])
    }
  }
  const model = {}; const report = []
  for (const [options, list] of examples) {
    if (list.length < 120) continue
    const trained = train(options, list, random)
    if (trained) { model[options.join('|')] = trained.weights; report.push([options.join('|'), list.length, trained.right, trained.taken, trained.wrong]) }
  }
  report.sort((a, b) => b[1] - a[1])
  console.log(lang, 'groups', report.length, 'held out: taken', (100 * mean(report, 3)).toFixed(1) + '%', 'wrong', (100 * mean(report, 4)).toFixed(2) + '%')
  if (process.env.REPORT) for (const r of report.slice(0, Number(process.env.REPORT))) console.log(r[0], r[1], 'right', r[2].toFixed(3), 'taken', r[3].toFixed(2), 'wrong', r[4].toFixed(4))
  return model
}
const mean = (rows, i) => { const n = rows.reduce((s, r) => s + r[1], 0); return n ? rows.reduce((s, r) => s + r[i] * r[1], 0) / n : 0 }

/**
 * What stands around a word: two words before, one after, and how the two next
 * to it end (listo, hecho, viendo). ^ opens a sentence, $ closes it. The
 * corrector describes a place with these same words (lib/writing/correct.ts).
 */
export function around(t, i) {
  const at = (j) => (j < 0 ? '^' : j >= t.length ? '$' : /\d/.test(t[j]) ? '0' : plain(t[j]))
  const before = at(i - 1); const after = at(i + 1)
  return [`<${before}`, `<<${i - 1 < 0 ? '^' : at(i - 2)}`, `>${after}`, ...ending('<', before), ...ending('>', after)]
}
const ending = (side, word) => (word.length >= 5 ? [`${side}-${word.slice(-3)}`] : [])

function train(options, list, random) {
  const many = new Map()
  for (const [, f] of list) for (const x of f) many.set(x, (many.get(x) || 0) + 1)
  const features = new Map([...many].filter(([, n]) => n >= Math.max(3, list.length / 8000)).sort((a, b) => b[1] - a[1]).slice(0, 6000).map(([x], i) => [x, i]))
  const k = options.length
  const w = Array.from({ length: k }, () => new Float64Array(features.size)); const bias = new Float64Array(k)
  const held = []; const learn = []
  for (const row of list) (random() < 0.12 ? held : learn).push([row[0], row[1].map((x) => features.get(x)).filter((x) => x !== undefined)])
  const scores = (f) => { const s = [...bias]; for (let c = 0; c < k; c += 1) for (const x of f) s[c] += w[c][x]; const m = Math.max(...s); const e = s.map((v) => Math.exp(v - m)); const z = e.reduce((a, b) => a + b, 0); return e.map((v) => v / z) }
  for (let round = 0; round < ROUNDS; round += 1) {
    const rate = RATE / (1 + round * 0.6)
    for (const [label, f] of learn) {
      const p = scores(f)
      for (let c = 0; c < k; c += 1) { const g = (c === label ? 1 : 0) - p[c]; bias[c] += rate * g * 0.3; for (const x of f) w[c][x] += rate * (g - 0.0004 * w[c][x]) }
    }
  }
  // Keep what weighs; the rest is noise.
  const names = [...features.keys()]
  const spread = names.map((_, x) => { const v = w.map((c) => c[x]); return Math.max(...v) - Math.min(...v) })
  const strongest = names.map((_, x) => x).sort((a, b) => spread[b] * Math.sqrt(many.get(names[b])) - spread[a] * Math.sqrt(many.get(names[a]))).slice(0, kept(options, list.length))
  const keep = new Set(strongest)
  for (let x = 0; x < names.length; x += 1) if (!keep.has(x)) for (const c of w) c[x] = 0
  let right = 0; let taken = 0; let wrong = 0
  for (const [label, f] of held) {
    const p = scores(f); const best = p.indexOf(Math.max(...p))
    if (best === label) right += 1
    if (p[best] >= 0.97) { taken += 1; if (best !== label) wrong += 1 }
  }
  const round1 = (v) => Math.round(v * 10)
  const weights = [[...bias].map((b, c) => round1(b - bias[0])), {}]
  for (const x of strongest) { const v = w.map((c) => round1(c[x] - w[0][x])).slice(1); if (v.some(Boolean)) weights[1][names[x]] = v.length === 1 ? v[0] : v }
  return { weights, right: right / held.length, taken: taken / held.length, wrong: wrong / Math.max(1, held.length) }
}
