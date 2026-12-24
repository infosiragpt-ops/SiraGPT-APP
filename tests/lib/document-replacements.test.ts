import { describe, expect, it } from "vitest"
import { editReview, freshReview, revision } from "@/lib/documents/history"
import { planReplacements, chosenReplacements } from "@/lib/documents/replacements"
import type { TextBlock } from "@/lib/documents/model"

const blocks: TextBlock[] = [
  { kind: "paragraph", location: "P1", text: "Norte con Norte, luego Norte" },
  { kind: "paragraph", location: "P2", text: "Norte con Norte, luego Norte" },
  { kind: "paragraph", location: "P3", text: "NORTE norte NoRte" },
  { kind: "number", location: "B3", text: "100" },
  { kind: "boolean", location: "B4", text: "TRUE" },
  { kind: "formula", location: "B5", text: "=Norte" },
  { kind: "cell", location: "B6", text: "Norte", protectedText: true },
  { kind: "cell", location: "B7", text: "Norte" },
]
const indices = blocks.map((_, i) => i)

describe("explicit document occurrences", () => {
  it("identifies the second exact occurrence, across identical paragraphs and a reversed order", () => {
    const prior = freshReview()
    const plan = planReplacements(blocks, prior.value, [1, 0], "Norte", "$& Región")
    expect(plan.matches.map(m => [m.index, m.start, m.ordinal])).toEqual([
      [1, 0, 1], [1, 10, 2], [1, 23, 3], [0, 0, 1], [0, 10, 2], [0, 23, 3],
    ])
    const edits = chosenReplacements(plan, new Set([1, 3, 5]), blocks, prior.value)
    expect([...edits]).toEqual([[1, "Norte con $& Región, luego Norte"], [0, "$& Región con Norte, luego $& Región"]])
    const next = editReview(prior, blocks, edits)
    expect(next.undo).toHaveLength(1)
    expect(revision(next, "undo").value.size).toBe(0)
    expect(revision(revision(next, "undo"), "redo").value).toEqual(edits)
    expect(blocks[0].text).toEqual(blocks[1].text)
  })

  it("does not offer protected, numeric, boolean or formula targets and respects scope", () => {
    const draft = new Map([[1, "Modificado"], [7, "Norte y Norte"]])
    const plan = planReplacements(blocks, draft, indices, "Norte", "Lago")
    expect(plan.matches.map(m => m.index)).toEqual([0, 0, 0, 7, 7])
    for (const token of ["100", "TRUE", "=Norte", "nOrTe", ""]) {
      expect(planReplacements(blocks, draft, indices, token, "Lago").matches).toHaveLength(0)
    }
    expect(planReplacements(blocks, draft, [], "Norte", "Lago").matches).toHaveLength(0)
    expect(planReplacements(blocks, draft, [7], "Norte", "Norte").matches).toHaveLength(0)
    expect([...chosenReplacements(plan, new Set([4]), blocks, draft)]).toEqual([[7, "Norte y Lago"]])
  })

  it("blocks stale offsets, a changed block type or location and nonexistent choices", () => {
    const plan = planReplacements(blocks, new Map(), indices, "Norte", "Sur")
    const use = (source = blocks, value = new Map<number, string>()) =>
      chosenReplacements(plan, new Set([0, 4]), source, value)
    expect(() => use(blocks, new Map([[1, "Texto cambiado"]]))).toThrow()
    for (const patch of [{ location: "Otro" }, { protectedText: true }, { kind: "formula" } as const]) {
      expect(() => use([{ ...blocks[0], ...patch }, ...blocks.slice(1)])).toThrow()
    }
    expect(() => chosenReplacements(plan, new Set([0, 7]), blocks, new Map())).toThrow()
    expect(chosenReplacements(plan, new Set(), blocks, new Map()).size).toBe(0)
  })

  it("matches non-overlapping literals in one pass and preserves Unicode boundaries", () => {
    const source: TextBlock[] = [{ kind: "text", location: "A", text: "😀aaaaa🙂" }]
    const plan = planReplacements(source, new Map(), [0], "aa", "")
    expect(plan.matches.map(m => m.start)).toEqual([2, 4])
    expect([...chosenReplacements(plan, new Set([0, 1]), source, new Map())]).toEqual([[0, "😀a🙂"]])
    expect(() => planReplacements(source, new Map(), [0], "\ud83d", "c")).toThrow()
  })

  it("bounds the review and rejects excessive expansion before creating an output", () => {
    const source: TextBlock[] = [{ kind: "text", location: "A", text: "a".repeat(1_001) }]
    expect(() => planReplacements(source, new Map(), [0], "a", "b")).toThrow("limit")
    const plan = planReplacements(blocks, new Map(), [0], "Norte", "x".repeat(340000))
    expect(() => chosenReplacements(plan, new Set([0, 1, 2]), blocks, new Map())).toThrow("limit")
  })
})
