import type { Element, Root } from "hast"
import { describe, expect, it } from "vitest"
import { readingPromptLinks, markCitations } from "@/lib/chat/citation-review"

describe("binding answers to reviewed passages", () => {
  const meta = { source: "reader.quotes", streamId: "s", idempotencyKey: "k" }
  const request = { role: "USER", id: "user", chatId: "one", content: "Question", metadata: JSON.stringify(meta) }
  const reply = { role: "ASSISTANT", id: "answer", chatId: "one", metadata: meta }

  it("matches the turn key, independent of order and repeated questions", () => {
    const pairs = readingPromptLinks([
      reply, { ...request, id: "second", content: "Different", metadata: { ...meta, idempotencyKey: "k2" } },
      { ...reply, id: "answer2", metadata: { ...meta, idempotencyKey: "k2" } }, request,
    ], "one")
    expect([...pairs]).toEqual([["answer", "Question"], ["answer2", "Different"]])
  })

  it("rejects ambiguous, unbound, malformed, pending or cross-chat references", () => {
    for (const rows of [
      [request, reply, { ...reply, id: "also" }],
      [request, reply, { ...request, id: "also" }],
      [request, reply, { ...request, metadata: { source: "other" } }],
      [request, { ...reply, metadata: "{" }], [request, { ...reply, queued: true }],
      [request, { ...reply, id: "user" }], [request, { ...reply, chatId: "two" }],
      [request, { ...reply, metadata: { ...meta, streamId: "s2" } }],
      [request, { ...reply, metadata: { ...meta, source: "coding.quote" } }],
      [request, { ...reply, metadata: { ...meta, questionId: "wrong" } }],
      [request, { ...reply, metadata: { ...meta, idempotencyKey: "another" } }],
      [{ ...request, metadata: { ...meta, idempotencyKey: null } },
        { ...reply, metadata: { ...meta, idempotencyKey: null, questionId: request.id } }],
    ]) expect(readingPromptLinks(rows, "one").size).toBe(0)
    expect(readingPromptLinks([request, reply], null).size).toBe(0)
    expect(readingPromptLinks([request, reply], "other").size).toBe(0)
  })
})

describe("citation markers in Markdown", () => {
  const text = (value: string) => ({ type: "text" as const, value })
  function node(tagName: string, value: string): Element {
    return { type: "element", tagName, properties: {}, children: [text(value)] }
  }

  it("keeps literal references in code and links separate from inline evidence", () => {
    const paragraph = node("p", "These [C1][C2] disagree. [C1], [C099].")
    const root: Root = { type: "root", children: [
      node("code", "[C3]"), node("a", "[C4]"), node("pre", "[C5]"), paragraph,
    ] }
    markCitations()(root)
    expect(paragraph.children.map(child => child.type === "element" ? child.properties.citation :
      child.type === "text" ? child.value : "")).toEqual(["These ", "C1", "C2", " disagree. ", "C1", ", ", "C099", "."])
    expect(root.children.at(-1)).toMatchObject({ tagName: "aside", properties: { review: "C1 C2 C099", bounded: false } })
  })

  it("bounds the number of controls, leaving the remainder readable", () => {
    const paragraph = node("p", "[C1]".repeat(5000) + "[C2]")
    const root: Root = { type: "root", children: [paragraph] }
    markCitations()(root)
    expect(paragraph.children).toHaveLength(121)
    expect(paragraph.children.at(-1)).toMatchObject(text("[C1]".repeat(4880) + "[C2]"))
    expect(root.children.at(-1)).toMatchObject({ properties: { review: "C1", bounded: true } })
  })
})
