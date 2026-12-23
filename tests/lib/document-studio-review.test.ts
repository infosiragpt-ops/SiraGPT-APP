import { describe, expect, it } from "vitest"
import { freshReview, editReview, revision, replaceMatches } from "@/lib/documents/history"
import type { TextBlock } from "@/lib/documents/model"

describe("change review", () => {
  const blocks: TextBlock[] = [
    { kind: "paragraph", location: "1", text: "Uno Uno" }, { kind: "paragraph", location: "2", text: "Uno" },
    { kind: "number", location: "B3", text: "1" }, { kind: "formula", location: "B4", text: "=1+1" },
  ]
  it("isolates selections, coalesces typing, undoes batches and clears redo on new input", () => {
    const empty = freshReview()
    let state = editReview(empty, blocks, new Map([[1, "D"]]), 1000)
    state = editReview(state, blocks, new Map([[1, "Dos"]]), 1100)
    expect(state.undo.length).toBe(1)
    state = editReview(state, blocks, new Map([[0, "Uno Dos"]]), 1150)
    const edits = replaceMatches(blocks, state.value, "Dos", "$& vale")
    state = editReview(state, blocks, edits)
    expect(Array.from(state.value.values())).toEqual(["$& vale", "Uno $& vale"])
    expect(revision(state, "undo").value.get(0)).toBe("Uno Dos")
    const undone = revision(revision(state, "undo"), "undo")
    expect(undone.value).toEqual(new Map([[1, "Dos"]]))
    expect(revision(undone, "redo").value.get(0)).toBe("Uno Dos")
    const restored = editReview(undone, blocks, new Map([[1, "Uno"]]))
    expect(restored.value.size).toBe(0)
    expect(restored.redo.length).toBe(0)
    expect(empty.value.size).toBe(0)
  })
  it("respects the current filtered scope instead of editing unseen matches", () => {
    const draft = editReview(freshReview(), blocks, new Map([[1, "Uno adicional"]]))
    const edits = replaceMatches(blocks, draft.value, "Uno", "Dos", [1])
    expect([...edits]).toEqual([[1, "Dos adicional"]])
    expect(replaceMatches(blocks, draft.value, "Uno", "Dos", []).size).toBe(0)
    expect([...replaceMatches(blocks, draft.value, "Uno", "Dos", [1, 0])]).toEqual([[1, "Dos adicional"], [0, "Dos Dos"]])
  })
  it("does not rewrite formulas or numbers and limits expanding replacements", () => {
    expect(replaceMatches(blocks, new Map(), "1", "9").size).toBe(0)
    expect(() => replaceMatches(blocks, new Map(), "Uno", "x".repeat(340000))).toThrow("limit")
  })
})
