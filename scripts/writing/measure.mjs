#!/usr/bin/env node
/**
 * Measures the corrector with sentences it never read (one in twenty of the
 * source): what it changes in a clean text, which accents it puts back, and
 * how many slips of the hand it corrects.
 *
 *   node scripts/writing/measure.mjs <common-voice>/server/data
 */
import fs from 'node:fs'
import readline from 'node:readline'
import { loadEngine, typeText } from './engine.mjs'

const data = process.argv[2]
const engine = await loadEngine()
const { lexicon, plainWord } = engine
console.log('load', engine.loadMs.toFixed(0), 'ms')

async function apart(file, max) {
  const out = []; let n = 0
  for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8') })) {
    n += 1
    if (n % 20 === 0 && out.push(line.normalize('NFC')) >= max) break
  }
  return out
}
let seed = 5
const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
const ROWS = ['qwertyuiop', 'asdfghjklñ', 'zxcvbnm']
const beside = (c) => {
  for (let r = 0; r < 3; r += 1) { const i = ROWS[r].indexOf(c); if (i >= 0) return [ROWS[r][i - 1], ROWS[r][i + 1], ROWS[r + 1]?.[i], ROWS[r - 1]?.[i]].filter(Boolean) }
  return [c]
}
function slip(word) {
  const i = 1 + Math.floor(random() * (word.length - 1)); const kind = Math.floor(random() * 5)
  if (kind === 0 && i < word.length - 1 && word[i] !== word[i + 1]) return word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2)
  if (kind === 1) return word.slice(0, i) + word.slice(i + 1)
  if (kind === 2) return word.slice(0, i) + word[i] + word.slice(i)
  const keys = beside(plainWord(word[i])); const key = keys[Math.floor(random() * keys.length)]
  return kind === 3 ? word.slice(0, i) + key + word.slice(i) : word.slice(0, i) + key + word.slice(i + 1)
}
const letters = (text) => text.match(/\p{L}+/gu) || []

const sets = [
  ['Spanish, spoken', await apart(`${data}/es/sentence-collector.txt`, 650), 'es'],
  ['Spanish, written', await apart(`${data}/es/wiki.es.txt`, 1200), 'es'],
  ['English, spoken', await apart(`${data}/en/sentence-collector.txt`, 650), 'en'],
]
const only = process.argv[3]
for (const [name, lines, language] of sets) {
  if (only && !name.includes(only)) continue
  let words = 0; const touched = []; const started = performance.now()
  for (const line of lines) { words += letters(line).length; for (const c of typeText(engine, line, language).changes) touched.push(c.join('→')) }
  console.log(`\n${name}: ${words} clean words, ${touched.length} changed (1 in ${Math.round(words / Math.max(1, touched.length))}), ${((performance.now() - started) / words).toFixed(2)} ms a word\n  ${touched.slice(0, 50).join('  ')}`)
  if (language === 'es') {
    let back = 0; let left = 0; const wrong = []
    for (const line of lines) {
      const goal = letters(line); const got = letters(typeText(engine, line.replace(/[áéíóúÁÉÍÓÚ]/g, plainWord), 'es').out)
      if (got.length !== goal.length) continue
      goal.forEach((word, i) => { if (got[i] === word) { if (plainWord(word) !== word) back += 1 } else if (got[i] === plainWord(word)) left += 1; else wrong.push(`${plainWord(word)}→${got[i]}`) })
    }
    console.log(`  without accents: ${back} back, ${left} left (${(100 * back / (back + left)).toFixed(0)}%), ${wrong.length} wrong\n  ${wrong.slice(0, 40).join('  ')}`)
  }
  let right = 0; let left = 0; let real = 0; const wrong = []; const missed = []
  for (const line of lines) {
    const all = [...line.matchAll(/(?<=\s)\p{Ll}{4,}(?=\s)/gu)]
    if (!all.length) continue
    const m = all[Math.floor(random() * all.length)]; const typo = slip(m[0])
    if (typo === m[0]) continue
    if (lexicon.known(typo)) { real += 1; continue }
    const change = typeText(engine, line.slice(0, m.index) + typo + line.slice(m.index + m[0].length), language).changes.find(([from]) => from === typo)
    if (!change) { left += 1; missed.push(`${typo} (${m[0]})`) } else if (change[1] === m[0]) right += 1; else wrong.push(`${typo}→${change[1]} (${m[0]})`)
  }
  console.log(`  slips: ${right} right, ${left} left, ${wrong.length} wrong (${(100 * right / (right + left + wrong.length)).toFixed(0)}% corrected, ${(100 * right / Math.max(1, right + wrong.length)).toFixed(1)}% precise), ${real} made another real word\n  wrong: ${wrong.slice(0, 26).join('  ')}\n  left: ${missed.slice(0, 26).join('  ')}`)
}
