/**
 * Corrects what a person types: the word just finished, and the one before it
 * once its context is known. Pure, about a millisecond. It changes a word only
 * when it is clearly another one; a name, a rare word, a link, code or a quoted
 * text stays as it was written.
 */
import { COMMON_MISTAKES } from "./common-mistakes"
import { plainWord, type Language, type Lexicon } from "./lexicon"

export type Correction = { start: number; end: number; from: string; to: string }
export type ReviewOptions = {
  /** Text that was pasted: it stays as it is. */
  pasted?: readonly [number, number] | null
  /** The message ends here: the last word has its whole context. */
  ends?: boolean
  /** The language of the person when the message is still too short to tell. */
  language?: Language
  /** Words this person keeps as they write them. */
  keep?: (word: string) => boolean
}
type Token = { text: string; start: number; end: number }

const WORD = /\p{L}+(?:['’]\p{L}+)*/gu
const TOKEN = /\p{L}+(?:['’]\p{L}+)*|[.,;:!?¿¡()"«»\n]|\d+/gu
/** Links, addresses, files, handles, commands, code and quoted text are the person's, letter by letter. */
const VERBATIM = /https?:\/\/\S+|www\.\S+|\S+@\S+|(?<![\p{L}\d])[\w./\\-]*[\p{L}\d]\.[a-z][a-z0-9]{1,5}(?![\p{L}\d])|(?<!\S)[@#/]\S+|```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|«[^»]*(?:»|$)|“[^”]*(?:”|$)|"[^"\n]*(?:"|$)|\S*[\d_\\=<>{}[\]|~^\p{M}]\S*/giu

/** Keys next to each other, and letters that sound alike in Spanish. */
const ROWS = ["qwertyuiop", "asdfghjklñ", "zxcvbnm"]
const near = new Map<string, Set<string>>()
const pair = (a: string, b: string) => { for (const [x, y] of [[a, b], [b, a]]) near.set(x, (near.get(x) ?? new Set()).add(y)) }
ROWS.forEach((row, r) => [...row].forEach((key, i) => {
  if (row[i + 1]) pair(key, row[i + 1])
  for (const j of [i - 1, i]) if (ROWS[r + 1]?.[j]) pair(key, ROWS[r + 1][j])
}))
const SOUNDS = new Set(["bv", "vb", "sz", "zs", "sc", "cs", "cz", "zc", "gj", "jg", "yi", "iy", "nñ", "ñn", "nm", "mn", "kc", "ck", "xs", "sx"])

/** Slips a hand makes, and what each one costs. A missing accent is hardly one. */
const COST = { accent: 0.2, tilde: 0.35, silent: 0.6, double: 0.7, sound: 0.75, swap: 0.8, near: 0.95, missing: 1, extra: 1.05, far: 1.7 }
const LETTERS = "abcdefghijklmnopqrstuvwxyzñ"
const change = (from: string, to: string) => (SOUNDS.has(from + to) ? COST.sound : near.get(from)?.has(to) ? COST.near : COST.far)

/** Every spelling one slip away from `word`, and its cost; `likely` leaves out letters that went missing. */
function* oneSlip(word: string, likely = false): Generator<[string, number]> {
  for (let i = 0; i < word.length; i += 1) {
    const before = word.slice(0, i); const letter = word[i]; const after = word.slice(i + 1)
    if (after && after[0] !== letter) yield [before + after[0] + letter + after.slice(1), COST.swap]
    yield [before + after, letter === word[i - 1] || letter === after[0] ? COST.double
      : near.get(letter)?.has(word[i - 1] ?? "") || near.get(letter)?.has(after[0] ?? "") ? COST.near : COST.extra]
    for (const other of LETTERS) {
      const cost = other === letter ? COST.far : change(letter, other)
      if (cost < COST.far) yield [before + other + after, cost]
    }
  }
  if (likely) { yield ["h" + word, COST.silent]; return }
  for (let i = 0; i <= word.length; i += 1) {
    for (const letter of LETTERS) {
      yield [word.slice(0, i) + letter + word.slice(i), letter === "h" ? COST.silent : letter === word[i - 1] || letter === word[i] ? COST.double : COST.missing]
    }
  }
}

const ACUTE: Record<string, string> = { a: "á", e: "é", i: "í", o: "ó", u: "ú" }
/** The real words that `word` is once one vowel carries its accent. */
function marked(word: string, lexicon: Lexicon): string[] {
  const out: string[] = []
  for (let i = 0; i < word.length; i += 1) {
    const spelling = ACUTE[word[i]] && word.slice(0, i) + ACUTE[word[i]] + word.slice(i + 1)
    if (spelling && lexicon.known(spelling)) out.push(spelling)
  }
  return out
}
const PRONOUNS = /(?:(?:me|te|se|nos)(?:lo|la|los|las)|lo|la|los|las|le|les|me|te|nos)$/
/** «agregá», «tenés», «hacelo»: how people talk where they say vos. Right as they are written. */
function isVoseo(word: string, lexicon: Lexicon): boolean {
  const base = plainWord(word.replace(PRONOUNS, "")).replace(/([aei])s$/, "$1")
  return /[aei]$/.test(base) && lexicon.known(base + "r")
}
/** A form that nobody says without «vos»: «tené», «podés». Not «comí», «salió», «haré». */
const onlyVoseo = (form: string) => /(?:[^r][áé]|[^r][áé]s|ís)$/.test(form)

/** Spanish words that get stuck to the next one: «quenecesito», «unaimagen». */
const GLUED = ["una", "un", "que", "de", "del", "la", "las", "los", "el", "en", "con", "por", "para", "mi", "tu", "su", "me", "te", "se", "no", "al"]

/** The word that `word` was meant to be, or null when it is not clear. */
function meant(word: string, { language, lexicon, before, after, named }: { language: Language; lexicon: Lexicon; before: string; after: string; named: boolean }): string | null {
  const plain = plainWord(word)
  const n = plain.length
  if (n < 3) return null
  const found = new Map<string, number>() // word → how likely
  const add = (real: string, weight: number, cost: number) => {
    if (named && weight < -9.4) return // «Breton» is a name before it is «bretón»
    let score = weight - 4.4 * cost
    // Whoever writes an accent means it; whoever writes none leaves it to the context.
    if (cost > COST.tilde && plainWord(real) !== real) score += word === plain ? -0.6 : 2
    // «la nuve» is «la nube», not «la nueve»; «me gustna las» is «me gustan las».
    if (before) score += [0, 1.4, 2.6][lexicon.follows(before, real, language)]
    if (after) score += [0, 1.4, 2.6][lexicon.follows(real, after, language)]
    if (score > (found.get(real) ?? -Infinity)) found.set(real, score)
  }
  const consider = (spelling: string, cost: number) => {
    const usual = COMMON_MISTAKES[language].get(spelling)
    if (usual && cost) add(usual, -6.4, cost)
    for (const [real, weight] of lexicon.spelled(spelling, language)) add(real, weight, cost)
    if (n >= 6) for (const [real, weight] of lexicon.spelled(spelling, language === "es" ? "en" : "es")) add(real, weight - 3.5, cost)
  }
  consider(plain, COST.accent)
  if (language === "es") {
    // «kiero», «kreo»
    if (plain.includes("k")) consider(plain.replace(/k(?=[ei])/g, "qu").replace(/k/g, "c"), COST.silent)
    for (let i = 0; i < n; i += 1) if (plain[i] === "n") consider(plain.slice(0, i) + "ñ" + plain.slice(i + 1), COST.tilde)
    if (word === plain) {
      const forms = marked(word, lexicon).filter((form) => !onlyVoseo(form) && !found.has(form))
      const said = lexicon.weight(word.replace(PRONOUNS, ""), "es")
      // «pasalo» → «pásalo»: as likely as the order it comes from.
      if (forms.length === 1) add(forms[0], PRONOUNS.test(word) && said > -12 ? said - 3 : -12.4, COST.accent)
      if (!found.size && isVoseo(word, lexicon)) return null
    }
  }
  for (const [one, cost] of oneSlip(plain)) consider(one, cost)
  if (n >= 6) {
    for (const [one, first] of oneSlip(plain, true)) {
      if (first <= COST.missing) for (const [two, second] of oneSlip(one, n < 8)) consider(two, first + second + 0.15)
    }
  }
  const ranked = [...found].sort((a, b) => b[1] - a[1])
  // The shorter the word, the likelier that it is simply another one. A capital may be a name.
  const floor = [0, 0, 0, -7.6, -11, -12.4, -13.8, -14.8, -17.2, -17.6][Math.min(n, 9)] + (named ? 2.6 : 0)
  if (ranked.length && ranked[0][1] >= floor) {
    const [right, score] = ranked[0]
    // Another accent of the same word (esta / está) is no rival: the context tells them apart.
    const rival = ranked.find(([other]) => plainWord(other) !== plainWord(right))
    if (score - (rival?.[1] ?? -30) >= (n === 3 ? 2.2 : n === 4 ? 1.5 : 1.3)) {
      const twin = ranked.find(([other]) => other !== right && plainWord(other) === plainWord(right))
      // «envie» is envíe or envié: only the person knows.
      return plainWord(right) === plain && twin && word === plain && score - twin[1] < 2 ? null : right
    }
    return null
  }
  if (named || n < 6) return null
  // A rare word, when it is the only one a slip away: «eludiir», «tiirarse».
  const rare = new Set<string>()
  for (const [one, cost] of oneSlip(plain, true)) {
    if (cost > COST.near) continue
    if (lexicon.known(one)) rare.add(one)
    if (language === "es") for (const form of marked(one, lexicon)) if (!onlyVoseo(form)) rare.add(form)
    if (rare.size > 1) return null
  }
  if (rare.size) return [...rare][0]
  if (language === "es") {
    for (const glue of GLUED) {
      const rest = word.slice(glue.length)
      if (word.startsWith(glue) && rest.length >= 4 && lexicon.weight(rest, "es") > -8.4) return `${glue} ${rest}`
    }
  }
  return null
}

const words = (text: string) => new Set(text.split(" "))
const INTERROGATIVE = new Map(Object.entries({
  que: "qué", como: "cómo", cuando: "cuándo", donde: "dónde", quien: "quién", quienes: "quiénes", cual: "cuál", cuales: "cuáles",
  cuanto: "cuánto", cuanta: "cuánta", cuantos: "cuántos", cuantas: "cuántas", porque: "por qué",
}))
const OPENS_QUESTION = words("y pero o entonces oye hola ok a de en por para con desde hasta sobre")
/** What follows a question that nobody closes with its mark: «que es un kpi», «como puedo entrar». */
const ASKS: Record<string, Set<string>> = {
  que: words("es son significa hora tal opinas piensas pasa pasó paso haces hago puedo debo sabes tipo diferencia fue era sería"),
  como: words("puedo hago hacer estás estas funciona quedaría hiciste está puede"),
  donde: words("vas va van vives trabajas está esta están estan queda puedo encuentro"),
  cuanto: words("es cuesta vale mide pesa dura falta gana"), cuanta: words("gente"),
  cual: words("es son sería fue"), quien: words("es fue era ganó inventó descubrió creó escribió hizo"),
  cuando: words("es fue sale empieza termina nació murió vence"),
}
const AFTER_HAZ = words("un una unos unas el la los las lo que me mi mis clic click otro otra más mas algo esto eso todo")
const PARTICIPLE = /(?:[ai]d[oa]s?|ídos?|hecho|dicho|visto|puesto|escrito|abierto|vuelto|roto|muerto|resuelto|impreso)$/
const AFTER_IS = /^(?:el|los|un|unos|muy|bien|mal|list[oa]|hecho|todo|aqu[ií]|ah[ií]|all[ií]|tan|casi|en|cerca|lejos|m[aá]s|perfect[oa]|llen[oa]|vac[ií][oa]|rot[oa]|correct[oa]|segur[oa]|[a-zá-ú]+(?:ando|iendo|yendo|[ai]do))$/
const BEFORE_DONE = words("he has ha hemos han haber había habían habías está esta están estan estaba fue es son bien mal ya un el de ser sido muy")
const HE_DOES = words("se me te le les nos es está era fue tiene tenía dice dijo quiere quería puede va ha había hizo sabe vive estaba será también")
const KNOWS = words("sé se sabe sabes saber saben entiendo entender explica explícame dime pregunta averigua")

const lower = (text: string) => text.toLowerCase().replaceAll("’", "'")
/** `to` written the way the person wrote `from`. */
const cased = (from: string, to: string) => (from[0] !== from[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to)

/** Words of Portuguese, French, Italian, German and Catalan that are no words here: such a message is left alone. */
const FOREIGN = new Set(("uma não nao você voce isso fazer muito são meu minha seu quero imagem obrigado então com em um "
  + "je vous avec est être mon votre nous faire bonjour merci veux cette dans il non sono questo della gli voglio fare ciao grazie "
  + "und ich nicht ist ein eine mit für auf bitte der das amb és els què vull fer").split(" "))

/** The language of the message by its own words; undefined while it is too short to tell, null for another one. */
export function languageOf(text: string, lexicon: Lexicon): { language?: Language | null; familiar: number } {
  let es = 0; let en = 0; let all = 0; let familiar = 0; let foreign = 0
  for (const [match] of text.slice(-600).matchAll(WORD)) {
    const word = lower(match)
    const inEs = lexicon.weight(word, "es"); const inEn = lexicon.weight(word, "en")
    all += 1
    if (FOREIGN.has(word)) foreign += 1
    if (inEs > -13 || inEn > -13 || lexicon.known(word) || lexicon.spelled(plainWord(word), "es").length) familiar += 1
    if (Math.abs(inEs - inEn) > 1.2) { if (inEs > inEn) es += 1; else en += 1 }
  }
  // Two or three words tell little: «nose» is also an English word.
  if (foreign && foreign * 3 >= Math.max(es, en)) return { language: null, familiar: 0 }
  return { language: es - en > 1 ? "es" : en - es > 1 ? "en" : undefined, familiar: all ? familiar / all : 1 }
}

/** A long text is not read again on every word: this much before the caret tells enough. */
const REACH = 1500

/** What to correct in `text` when the person finishes a word at `caret`. */
export function reviewTyped(text: string, caret: number, lexicon: Lexicon, options: ReviewOptions = {}): Correction[] {
  if (caret > REACH && (text.slice(0, caret - REACH).split("```").length % 2 === 0)) return [] // inside a block of code
  const away = caret > REACH ? text.indexOf(" ", caret - REACH) + 1 : 0
  if (away) {
    const near = options.pasted && [Math.max(0, options.pasted[0] - away), Math.max(0, options.pasted[1] - away)] as const
    return reviewTyped(text.slice(away), caret - away, lexicon, { ...options, pasted: near }).map((c) => ({ ...c, start: c.start + away, end: c.end + away }))
  }
  const head = text.slice(0, caret)
  const found: Token[] = [...head.matchAll(TOKEN)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }))
  const last = found.findLastIndex((token) => /\p{L}/u.test(token.text))
  if (last < 0 || (caret === found[last].end && !options.ends)) return []

  const verbatim = [...text.matchAll(VERBATIM)].map((m) => [m.index, m.index + m[0].length])
  const { pasted } = options
  const about = languageOf(pasted ? `${head.slice(0, pasted[0])} ${head.slice(pasted[1])}` : head, lexicon)
  if (about.language === null) return []
  const language = about.language ?? options.language ?? "es"
  if (about.familiar < 0.45 && found.length > 5) return [] // neither Spanish nor English

  const said = found.map((token) => lower(token.text))
  const opens = (i: number) => i === 0 || /^[.!?\n¿¡]$/.test(found[i - 1].text)
  const mine = (i: number) => {
    const token = found[i]
    if (!token || !/\p{L}/u.test(token.text)) return false
    if (pasted && token.start < pasted[1] && token.end > pasted[0]) return false
    if (options.keep?.(lower(token.text)) || verbatim.some(([a, b]) => token.start < b && token.end > a)) return false
    const first = token.text[0]; const rest = token.text.slice(1)
    if (rest !== rest.toLowerCase()) return false // siglas, iPhone
    if (first !== first.toLowerCase() && !opens(i)) return false // un nombre propio
    // Part of something longer: a-b, a/b, a_b.
    return !/[-_/\\&+*'’]/.test(text[token.start - 1] ?? "") && !/[-_/\\&+*]/.test(text[token.end] ?? "")
  }
  const ends = Boolean(options.ends)
  /** What stands around a word, as scripts/writing/learn-context.mjs describes it. */
  const around = (i: number) => {
    const at = (j: number) => (j < 0 || found[j]?.text === "\n" ? "^" : j >= found.length ? (ends ? "$" : "") : /\d/.test(found[j].text) ? "0" : plainWord(said[j]))
    const before = at(i - 1); const after = found[i + 1]?.text === "\n" ? "$" : at(i + 1)
    return [`<${before}`, `<<${before === "^" ? "^" : at(i - 2)}`, `>${after}`,
      ...(before.length >= 5 ? [`<-${before.slice(-3)}`] : []), ...(after.length >= 5 ? [`>-${after.slice(-3)}`] : [])]
  }

  const out = new Map<number, Correction>()
  const put = (i: number, to: string | null | undefined) => {
    if (!to || to === said[i] || !mine(i)) return
    const { start, end, text: from } = found[i]
    const written = cased(from, to)
    if (written !== from) out.set(i, { start, end, from, to: written })
    said[i] = to.split(" ").at(-1)!
  }

  // 1. The word just finished, and the one before it if it was not clear: is it a word at all?
  const beside = (i: number) => (/^\p{L}/u.test(said[i] ?? "") ? said[i] : "")
  for (const i of [last - 1, last]) {
    if (!mine(i)) continue
    const word = said[i]
    const usual = COMMON_MISTAKES[language].get(word)
    if (usual) put(i, usual)
    else if (lexicon.known(word)) put(i, language === "es" ? almostNobodySays(word, lexicon) : null)
    else {
      put(i, meant(word, { language, lexicon, before: opens(i) ? "^" : beside(i - 1), after: beside(i + 1), named: found[i].text[0] !== word[0] }))
    }
  }

  // 2. Words that exist but do not belong here, once the word after them is written.
  const closed = ends || last < found.length - 1
  const place = { lexicon, language, words: said, opens, around, ends }
  for (let i = last - (closed ? 0 : 1); i >= Math.max(0, last - 2); i -= 1) {
    if (mine(i) && !out.has(i)) put(i, misplaced(i, place, i >= last - 1))
  }

  // 3. A question carries its accent: «que es un kpi?».
  if (language === "es" && found[found.length - 1].text === "?" && last === found.length - 2) {
    let i = last
    while (i > 0 && !opens(i)) i -= 1
    while (OPENS_QUESTION.has(said[i]) || found[i]?.text === ",") i += 1
    const accent = INTERROGATIVE.get(said[i])
    if (accent && i < last) put(i, accent)
  }
  return [...out.values()].sort((a, b) => a.start - b.start)
}

/** «viajó» for «viajo», «mandé» for «mande»; empty for what is not such a verb. */
function pastOf(word: string, lexicon: Lexicon): string {
  return /[oe]$/.test(word) && lexicon.known(word.slice(0, -1).replace(/qu$/, "c").replace(/gu$/, "g") + "ar")
    ? word.slice(0, -1) + (word.endsWith("o") ? "ó" : "é") : ""
}
/** «pagina», «cafeteria»: they exist, but whoever writes them left out the accent. */
function almostNobodySays(word: string, lexicon: Lexicon): string | null {
  const [real, weight] = lexicon.spelled(word, "es").find(([other]) => other !== word) ?? []
  if (!real || plainWord(word) !== word || real === pastOf(word, lexicon) || lexicon.inPlace(word, [], "es")) return null
  return weight! - lexicon.weight(word, "es") > 3.4 ? real : null
}

type Place = { lexicon: Lexicon; language: Language; words: string[]; opens: (i: number) => boolean; around: (i: number) => string[]; ends: boolean }

/** The word that belongs at `i` instead of the one written; null when it is fine or not clear. */
function misplaced(i: number, { lexicon, language, words: said, opens, around, ends }: Place, near: boolean): string | null {
  const word = said[i]; const before = said[i - 1] ?? ""; const next = said[i + 1] ?? ""
  const alone = next ? /^[,.;:!?)\n]$/.test(next) : ends
  const rule = language === "es" ? spanish() : english()
  if (rule !== undefined) return rule
  if (!near) return null
  // «viajo» and «viajó», «mande» and «mandé»: who does it decides, and it is seldom said.
  const past = language === "es" ? pastOf(word, lexicon) : ""
  if (past && (word.endsWith("o") ? /^(?:se|él|ella|usted|nadie|alguien)$/ : /^(?:yo|ayer|anoche)$/).test(before) && lexicon.known(past)) return past
  const group = lexicon.inPlace(word, around(i), language)
  if (group) {
    const top = group.chance.indexOf(Math.max(...group.chance))
    const best = group.options[top]
    if (best === word || best === past) return null
    const accent = plainWord(best) === plainWord(word)
    // A missing accent is common; one that somebody wrote was mostly meant.
    if (accent && plainWord(word) !== word) return null
    return group.chance[top] >= (!accent ? 0.985 : opens(i) ? 0.97 : 0.92) ? best : null
  }
  return null

  /** Undefined: no rule speaks of this word, the context decides. Null: it stays. */
  function spanish(): string | null | undefined {
    switch (word) {
      case "haber": return (opens(i) && /^(?:si|qu[eé]|c[oó]mo|cu[aá]ndo|d[oó]nde|dime)$/.test(next)) || /^(?:voy|vamos)$/.test(before) ? "a ver" : null
      case "has": return next && (AFTER_HAZ.has(next) || (opens(i) && !PARTICIPLE.test(next))) ? "haz" : null
      case "haz": return PARTICIPLE.test(next) ? "has" : null
      case "echo": return BEFORE_DONE.has(before) && next !== "de" ? "hecho" : null
      case "hecho": return null
      case "sino": return opens(i) && next && !/^(?:que|tambi[eé]n)$/.test(next) ? "si no" : null
      case "el": if (alone || HE_DOES.has(next)) return "él"; break
      case "paso": if (/^(?:qué|se|le|les|nos|algo|nada)$/.test(before) || (before === "que" && alone)) return "pasó"; break
      case "mas": return opens(i) || before === "," ? null : "más"
      case "esta": if (AFTER_IS.test(next) || (alone && /^(?:no|ya|as[ií]|c[oó]mo|d[oó]nde|ah[ií]|aqu[ií]|todo)$/.test(before))) return "está"; break
      case "este": if (/^(?:que|cuando|aunque|no|ojal[aá])$/.test(before) && /^(?:list[oa]|bien|muy|mal|[a-zá-ú]+(?:ando|iendo|[ai]d[oa]))$/.test(next)) return "esté"; break
      case "papa": case "mama": if (/^(?:mi|tu|su|hola)$/.test(before)) return word.slice(0, -1) + "á"; break
      case "estas": if (/^(?:list|segur|loc)[oa]$|^(?:bien|muy|ah[ií]|aqu[ií])$|[aei]ndo$/.test(next) || (alone && /^c[oó]mo$/.test(before))) return "estás"; break
      // «no se que hacer», «no se usar esto»: what one knows.
      case "se": if (/^(?:no|ya|yo)$/.test(before) && (/^(?:que|qu[eé]|c[oó]mo|si|cu[aá]ndo|d[oó]nde|qui[eé]n|cu[aá]l|porque|nada)$/.test(next)
        || (next === "por" && /^qu[eé]$/.test(said[i + 2] ?? "")) || (/[aei]r(?:me|te|l[oae]s?)?$/.test(next) && next.length > 3))) return "sé"; break
      case "si": if (alone && (opens(i) ? next === "," : before === "que" && next !== ",")) return "sí"; break
      case "mi": if (/^(?:para|a|de|por|sin|sobre|en)$/.test(before) && (alone || next === "me")) return "mí"; break
      case "halla": if (PARTICIPLE.test(next)) return "haya"; break
      case "que":
        if (before === "por" && (opens(i - 1) || KNOWS.has(said[i - 2] ?? ""))) return "qué"
        // «no sé qué hacer», «dime qué pasó»
        if (before === "sé" && (/[aei]r(?:l[oae]s?)?$/.test(next) || ASKS.que.has(next))) return "qué"
    }
    if ((opens(i) || (OPENS_QUESTION.has(before) && opens(i - 1))) && ASKS[word]?.has(next)) return INTERROGATIVE.get(word)
    return undefined
  }
  function english(): string | null | undefined {
    if (word === "your" && /^(?:welcome|not|the|a|an|so|very|being|gonna|going|doing|looking|trying|making|getting|saying|talking|using)$/.test(next)) return "you're"
    if (word === "its" && /^(?:a|an|the|not|been|going|just|so|very|too|ok|okay|fine|good|great|really|my|your)$/.test(next)) return "it's"
    return undefined
  }
}
