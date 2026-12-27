/** The words of a voice call: what of an answer can already be said, and what the microphone heard of it. */

/** Short enough to sound at once; the next ones join sentences, so that the voice keeps its tone. */
const FIRST = 6
const NEXT = 70
/** One request to the voice, well under the limit of the server. */
const LONGEST = 280

const ABBREVIATION = /(?:^|[\s(¿¡])(?:sr|sra|srta|dr|dra|lic|ing|prof|av|jr|art|núm|nro|no|vs|etc|aprox|pág|ee|uu|p|ej|mr|mrs|ms|st|e\.g|i\.e|\p{Lu})\.$/iu
const END = /[.!?…]+["»”)\]*_]*(?=\s)|[:;](?=\s)|\n+/gu

/**
 * Cuts an answer that is still being written into what can be said. Nothing
 * is said twice, and nothing is cut in the middle of a sentence unless it is
 * too long to be said in one breath.
 */
export class SpokenText {
  private taken = ""

  /** What can be said now. `ended`: there will be no more text. */
  next(text: string, ended: boolean): string[] {
    // The server corrected the answer. What was said was said; the rest is new.
    if (!text.startsWith(this.taken)) {
      if (!ended) return []
      this.taken = text.slice(0, Math.min(this.taken.length, text.length))
    }
    const parts: string[] = []
    for (;;) {
      const rest = text.slice(this.taken.length)
      const length = this.cut(rest, ended)
      if (!length) return parts
      const part = rest.slice(0, length)
      this.taken += part
      if (/[\p{L}\p{N}]/u.test(part)) parts.push(part)
    }
  }

  private cut(rest: string, ended: boolean): number {
    if (!rest) return 0
    // A block of code is not read: it waits to be whole, and goes alone.
    const fence = rest.indexOf("```")
    if (fence === 0) {
      const close = rest.indexOf("```", 3)
      return close > 0 ? close + 3 : ended ? rest.length : 0
    }
    const open = fence > 0 ? rest.slice(0, fence) : rest
    const least = this.taken.trim() ? NEXT : FIRST
    for (const { 0: mark, index } of open.matchAll(END)) {
      const at = index + mark.length
      if (at > LONGEST) break
      if (open.slice(0, at).trim().length < least && !mark.includes("\n")) continue
      if (mark.startsWith(".") && ABBREVIATION.test(open.slice(0, index + 1))) continue
      return at
    }
    if (open.length > LONGEST) {
      const comma = open.lastIndexOf(", ", LONGEST)
      const space = open.lastIndexOf(" ", LONGEST)
      return comma > NEXT ? comma + 1 : space > 0 ? space : LONGEST
    }
    return ended || fence > 0 ? open.length : 0
  }
}

const wordsOf = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? []

/**
 * Whether the microphone heard the voice of the call itself. One word («para»,
 * «espera») is always the person: it is how a voice is interrupted.
 */
export function isEcho(heard: string, said: string): boolean {
  const words = wordsOf(heard)
  if (words.length < 2) return false
  const spoken = ` ${wordsOf(said).join(" ")} `
  const pairs = words.slice(1).map((word, index) => `${words[index]} ${word}`)
  return pairs.filter((pair) => spoken.includes(` ${pair} `)).length / pairs.length >= 0.6
}

/** What a reader of speech writes over silence or music, in any engine. It is nobody's question. */
const NOTHING = /^(?:[\s.…,!¡¿?♪-]*|\W*(?:subt[ií]tulos (?:realizados|creados|por)\b.*|suscr[ií]bete\b.*|gracias por ver(?: el v[ií]deo)?|thanks? (?:you )?for watching|\[?(?:m[uú]sica|music|silencio|aplausos)\]?)\W*)$/iu

export const saidSomething = (text: string) => !NOTHING.test(text.trim())
