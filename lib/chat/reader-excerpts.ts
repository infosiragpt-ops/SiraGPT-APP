import { containsSensitiveText, stableExcerptText } from "./excerpt-safety"
import { publicLink } from "./browser-reader"
import { passageKey, quotedText, PASSAGE_LIMIT, MAX_PASSAGES, QUOTE_LIMIT, type Notebook, type Quotation } from "./reader-notebook"

export const READING_QUESTION_LIMIT = 3000
export const READING_PROMPT_LIMIT = 18000
export type ReadingExcerpt = Readonly<{
  id: string
  domain: string
  passage: number
  partial: boolean
  text: string
}>
export type ReadingQuestion = Readonly<{ question: string; excerpts: readonly ReadingExcerpt[] }>
export type PreparedReadingQuestion = ReadingQuestion & Readonly<{ prompt: string }>
type Issue = "unavailable" | "sensitive" | "select" | "length" | "question"
const marker = "\n\n```json\n"
const end = "\n```"

function validDomain(domain: string) {
  return typeof domain === "string" && domain.length <= 253 && /^[a-z\d.-]+$/.test(domain) &&
    publicLink("https://" + domain + "/") === "https://" + domain + "/"
}

function validText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && Boolean(value.trim()) &&
    stableExcerptText(value) && !containsSensitiveText(value)
}

function serialize(question: string, excerpts: readonly ReadingExcerpt[]) {
  return question + marker + JSON.stringify(excerpts).replaceAll("`", "\\u0060") + end
}

/** Only copy the approved excerpt, its ordinal and the verified domain.
 * Never serialize the notebook, original URL, title, notes, or other tabs. */
export function excerptForReview(book: Notebook, item: Quotation, ordinal: number):
  { excerpt: ReadingExcerpt } | { error: Issue } {
  try {
    const { reading } = item
    if (!book.readings.includes(reading) || !book.quotes.includes(item) ||
        publicLink(reading.url) !== reading.url || typeof reading.partial !== "boolean") return { error: "unavailable" }
    const domain = new URL(reading.url).hostname.replace(/^www\./, "")
    if (!validDomain(domain) || domain !== reading.domain) return { error: "unavailable" }
    const text = quotedText(item)
    if (!validText(text, PASSAGE_LIMIT) || containsSensitiveText(reading.passages[item.index].text)) {
      return { error: "sensitive" }
    }
    return { excerpt: { id: "C" + ordinal, domain, passage: item.index + 1, partial: reading.partial, text } }
  } catch {
    return { error: "unavailable" }
  }
}

/** Selection identity includes the source, passage and exact character
 * offsets. Reordering or losing a reviewed item must fail closed. */
export function prepareReadingQuestion(book: Notebook, chosen: readonly Quotation[], input: string):
  PreparedReadingQuestion | { error: Issue } {
  if (!chosen.length || chosen.length > QUOTE_LIMIT) return { error: "select" }
  if (new Set(chosen.map(passageKey)).size !== chosen.length) return { error: "unavailable" }
  const refs = book.quotes.filter(item => chosen.includes(item))
  if (refs.length !== chosen.length || refs.some((item, i) => item !== chosen[i])) return { error: "unavailable" }
  const question = input.trim()
  if (!question || question.length > READING_QUESTION_LIMIT) return { error: "question" }
  if (!validText(question, READING_QUESTION_LIMIT)) return { error: "sensitive" }
  const excerpts: ReadingExcerpt[] = []
  for (const item of refs) {
    const result = excerptForReview(book, item, excerpts.length + 1)
    if ("error" in result) return result
    excerpts.push(result.excerpt)
  }
  const prompt = serialize(question, excerpts)
  if (prompt.length > READING_PROMPT_LIMIT) return { error: "length" }
  return { question, excerpts, prompt }
}

// Read-only rendering of a persisted turn. Re-serialize after reconstruction
// so no unknown field or hidden trailing content disappears from the preview.
export function parseReadingQuestion(prompt: string): ReadingQuestion | null {
  if (typeof prompt !== "string" || prompt.length > READING_PROMPT_LIMIT || !prompt.endsWith(end)) return null
  const at = prompt.lastIndexOf(marker)
  if (at <= 0) return null
  const question = prompt.slice(0, at)
  if (!validText(question, READING_QUESTION_LIMIT) || question !== question.trim()) return null
  try {
    const data = JSON.parse(prompt.slice(at + marker.length, -end.length))
    if (!Array.isArray(data) || !data.length || data.length > QUOTE_LIMIT) return null
    const excerpts: ReadingExcerpt[] = []
    for (const item of data) {
      const { id, domain, passage, partial, text } = item
      if (id !== "C" + (excerpts.length + 1) || !validDomain(domain) || typeof partial !== "boolean" ||
          !Number.isSafeInteger(passage) || passage < 1 || passage > MAX_PASSAGES || !validText(text, PASSAGE_LIMIT)) return null
      excerpts.push({ id, domain, passage, partial, text })
    }
    return serialize(question, excerpts) === prompt ? { question, excerpts } : null
  } catch {
    return null
  }
}
