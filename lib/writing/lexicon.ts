/**
 * The word knowledge of the writing corrector: a graph of half a million
 * Spanish and English words, how common the usual ones are, which ones follow
 * each other, and what stands around the ones that get confused. Built by
 * scripts/writing/build-lexicon.mjs.
 */
export type Language = "es" | "en"
/** Weights of one confused group: the bias of each option, and of each word around it. */
type ContextModel = [number[], Record<string, number | number[]>]
type Header = {
  version: number
  letters: string
  edges: number
  /** Length, in words of 32 bits, of the filters of pairs seen and seen often. */
  pairs: [number, number]
  frequent: Record<Language, string[]>
  context: Record<Language, Record<string, ContextModel>>
}

const BARE: Record<string, string> = { á: "a", é: "e", í: "i", ó: "o", ú: "u" }
/** Without its acute accents; ñ and ü stay. */
export const plainWord = (word: string) => word.replace(/[áéíóú]/g, (letter) => BARE[letter])

export class Lexicon {
  private readonly letterCode = new Map<string, number>()
  /** By plain spelling: the real spellings, the most common first, with the logarithm of their frequency. */
  private readonly common: Record<Language, Map<string, [string, number][]>> = { es: new Map(), en: new Map() }
  private readonly groups: Record<Language, Map<string, { options: string[]; model: ContextModel }>> = { es: new Map(), en: new Map() }

  private constructor(private readonly edges: Uint32Array, private readonly pairs: Uint32Array[]) {}

  /** `rest` runs between two short pieces of work: the page never waits for it. */
  private async load(header: Header, rest?: () => Promise<unknown>) {
    ;[...header.letters].forEach((letter, code) => this.letterCode.set(letter, code))
    for (const language of ["es", "en"] as const) {
      const map = this.common[language]
      let rank = 0
      for (const list of header.frequent[language] ?? []) {
        // «3cir» repeats three letters of the word before it.
        const words: string[] = []
        for (const [, shared, rest] of list.matchAll(/(\d)([^\d]*)/g)) {
          words.push((words[words.length - 1] ?? "").slice(0, Number(shared)) + rest)
        }
        const weight = -Math.log(rank + words.length / 2 + 3)
        for (const word of words) {
          const key = plainWord(word)
          const same = map.get(key)
          if (same) same.push([word, weight])
          else map.set(key, [[word, weight]])
        }
        rank += words.length
        if (words.length > 500) await rest?.()
      }
      for (const [name, model] of Object.entries(header.context[language] ?? {})) {
        const options = name.split("|")
        for (const option of options) this.groups[language].set(option, { options, model })
      }
    }
    return this
  }

  static async read(bytes: ArrayBuffer, rest?: () => Promise<unknown>): Promise<Lexicon> {
    const length = new DataView(bytes).getUint32(0, true)
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, length))) as Header
    let start = Math.ceil((4 + length) / 4) * 4
    const next = (size: number) => {
      const part = new Uint32Array(bytes, start, size)
      start += size * 4
      return part
    }
    const edges = next(header.edges)
    return new Lexicon(edges, header.pairs.map(next)).load(header, rest)
  }

  /** How usual it is that `word` follows `before` («^» opens a sentence): 0 never seen, 1 seen, 2 often. */
  follows(before: string, word: string, language: Language): 0 | 1 | 2 {
    const key = `${language} ${plainWord(before)} ${word}`
    let a = 2166136261
    let b = 5381
    for (let i = 0; i < key.length; i += 1) {
      const code = key.charCodeAt(i)
      a = Math.imul(a ^ code, 16777619)
      b = (Math.imul(b, 33) + code) | 0
    }
    const marked = (filter: Uint32Array) => {
      for (let i = 0; i < 5; i += 1) {
        const bit = ((a >>> 0) + i * ((b >>> 0) | 1)) % (filter.length * 32)
        if (!((filter[bit >>> 5] >>> (bit & 31)) & 1)) return false
      }
      return true
    }
    return marked(this.pairs[1]) ? 2 : marked(this.pairs[0]) ? 1 : 0
  }

  /** A real word, however rare. */
  known(word: string): boolean {
    let at = 1
    for (let i = 0; i < word.length; i += 1) {
      const code = this.letterCode.get(word[i])
      if (code === undefined || !at) return false
      for (;;) {
        const edge = this.edges[at]
        if (((edge >> 2) & 63) === code) {
          if (i === word.length - 1) return (edge & 1) === 1
          at = edge >>> 8
          break
        }
        if (edge & 2 || edge === undefined) return false
        at += 1
      }
    }
    return false
  }

  /** The common words with this spelling, accents aside. */
  spelled(plain: string, language: Language): readonly [string, number][] {
    return this.common[language].get(plain) ?? []
  }

  /** How common a word is: about −1.5 for «de», −13 beyond the common ones. */
  weight(word: string, language: Language): number {
    return this.spelled(plainWord(word), language).find(([same]) => same === word)?.[1] ?? -13
  }

  /** How likely each word of a confused group is in its place. Null when the word is in no group. */
  inPlace(word: string, around: readonly string[], language: Language): { options: string[]; chance: number[] } | null {
    const group = this.groups[language].get(word)
    if (!group) return null
    const [bias, weights] = group.model
    const score = [...bias]
    for (const feature of around) {
      const weight = weights[feature]
      if (weight === undefined) continue
      for (let i = 1; i < score.length; i += 1) score[i] += typeof weight === "number" ? weight : weight[i - 1]
    }
    const top = Math.max(...score)
    const raw = score.map((value) => Math.exp((value - top) / 10))
    const sum = raw.reduce((a, b) => a + b, 0)
    return { options: group.options, chance: raw.map((value) => value / sum) }
  }
}
