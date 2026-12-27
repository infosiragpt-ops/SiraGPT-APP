import { describe, expect, it } from "vitest"
import { conversationPrompts, promptInView, readingLine, samePrompts } from "@/lib/chat/conversation-index"

describe("conversation index", () => {
  it("names the person's messages on one line and leaves the answers out", () => {
    const rows = [
      { id: "u1", role: "USER", content: "  Hola\n\n  Sira " },
      { id: "a1", role: "ASSISTANT", content: "Hola" },
      { id: "u2", role: "USER", content: "" },
      { id: "u3", role: "USER", content: "x".repeat(900) },
      { role: "USER", content: "sin id" },
    ]
    const prompts = conversationPrompts(rows)
    expect(prompts.map(prompt => prompt.id)).toEqual(["u1", "u3"])
    expect(prompts[0].text).toBe("Hola Sira")
    expect(prompts[1].text).toHaveLength(140)
  })

  it("is the same index while an answer is written", () => {
    const prompts = [{ id: "u1", text: "Hola" }]
    expect(samePrompts(prompts, [{ id: "u1", text: "Hola" }])).toBe(true)
    expect(samePrompts(prompts, [{ id: "u1", text: "Hola, editado" }])).toBe(false)
    expect(samePrompts(prompts, [])).toBe(false)
  })

  it("reads near the middle, and down to the last question at the end", () => {
    expect(readingLine(800, 4000)).toBe(320)
    expect(readingLine(800, 200)).toBe(560)
    expect(readingLine(800, 0)).toBe(800)
    expect(readingLine(0, 0)).toBe(0)
  })

  it("marks the last question above the line, or the first one mounted", () => {
    const rows = [{ id: "u1", top: -900 }, { id: "u2", top: 120 }, { id: "u3", top: 700 }]
    expect(promptInView(rows, 300)).toBe("u2")
    expect(promptInView(rows, 900)).toBe("u3")
    expect(promptInView([{ id: "u4", top: 500 }], 300)).toBe("u4")
    expect(promptInView([], 300)).toBeNull()
  })
})
