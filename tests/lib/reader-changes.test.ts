import { expect, it } from "vitest"
import { compareReadings } from "@/lib/chat/reader-changes"
import { captureReading, MAX_PASSAGES, type Reading } from "@/lib/chat/reader-notebook"
import { markDifference } from "@/lib/documents/text-difference"

const url = "https://atlas.example.org/estudio?edition=3"
function read(text: string, truncated = false) {
  return captureReading(url, { kind: "page", title: "Informe", domain: "atlas.example.org", url, text, truncated }, 1)
}
function quote(reading: Reading, index: number, from = 0, to = reading.passages[index].text.length) {
  return Object.freeze({ reading, index, from, to, note: "apunte privado" })
}

it("marks only the changed words and retains the precise positions around repeated passages", () => {
  const saved = read("Índice\nValor 42\nLínea\nValor 42\nFin")
  const current = read("Índice\nValor 42\nLínea\nValor 59\nFin")
  const citation = quote(saved, 3)
  const result = compareReadings(saved, current, [citation])!
  expect(result.differences).toHaveLength(1)
  const [difference] = result.differences
  expect(difference).toMatchObject({ kind: "updated", before: { index: 3 }, after: { index: 3 } })
  const marks = markDifference(difference)
  expect(marks.before.filter(x => x.changed)).toEqual([{ text: "42", changed: true }])
  expect(marks.after.filter(x => x.changed)).toEqual([{ text: "59", changed: true }])
  expect(result.checks).toEqual([{ text: "Valor 42", passage: 4, count: 1, first: 2 }])
  expect(citation.reading.passages[3].text).toBe("Valor 42")
  expect(JSON.stringify(result)).not.toContain("apunte privado")
})

it("does not infer citation identity from one occurrence, a move or overlapping text", () => {
  const saved = read("A\nMañana\nDato\nFinal")
  const current = read("Dato\nA\nana en el primer párrafo\nMañana\nFinal")
  const other = quote(read("De otra lectura"), 0)
  const selected = [quote(saved, 1, 3, 6), quote(saved, 2), other]
  const result = compareReadings(saved, current, selected)!
  expect(result.checks).toEqual([
    { text: "ana", passage: 2, count: 2, first: 3 },
    { text: "Dato", passage: 3, count: 1, first: 1 },
  ])
  expect(result.differences.some(x => x.kind === "added")).toBe(true)
  expect(result.differences.some(x => x.kind === "removed")).toBe(true)
  const a = read("aaa")
  expect(compareReadings(a, read("aaaa"), [quote(a, 0)])!.checks[0].count).toBe(2)
})

it("checks literal text only within captured passages and keeps uncertainty in both directions", () => {
  const original = read("Lima Perú\nPerú")
  const cut = read("Lima\nPeru\nPERÚ", true)
  const result = compareReadings(original, cut, [quote(original, 0), quote(original, 1)])!
  expect(result.partial).toBe(true)
  expect(result.checks.map(item => item.count)).toEqual([0, 0])
  expect(compareReadings(cut, original, [])!.partial).toBe(true)
  expect(compareReadings(original, original, [])).toEqual({ differences: [], checks: [], partial: false })
})

it("never pairs different addresses, redirects or readings outside the normal bounds", () => {
  const article = read("A")
  for (const field of ["url", "requested"]) {
    expect(compareReadings(article, { ...article, [field]: url + "1" }, [])).toBeNull()
  }
  expect(compareReadings(article, { ...article, passages: new Array(MAX_PASSAGES + 1) }, [])).toBeNull()
})

it("handles the full passage limit, keeps both emoji intact and omits the unread tail", () => {
  const full = read(Array.from({ length: MAX_PASSAGES }, () => "🌗").join("\n"))
  const extra = read(Array.from({ length: MAX_PASSAGES + 1 }, () => "🌘").join("\n"))
  const result = compareReadings(full, extra, [quote(full, 0)])!
  expect(result.partial).toBe(true)
  expect(result.differences).toHaveLength(MAX_PASSAGES)
  expect(markDifference(result.differences[0])).toEqual({
    before: [{ changed: true, text: "🌗" }], after: [{ changed: true, text: "🌘" }],
  })
})
