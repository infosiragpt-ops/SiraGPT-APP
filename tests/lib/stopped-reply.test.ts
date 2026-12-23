import { describe, expect, it } from "vitest"
import { isStopPlaceholder, stoppedEmpty, stoppedReply } from "@/lib/chat/stopped-reply"

describe("stopped assistant messages", () => {
  it("needs a strict assistant marker, including JSON from history", () => {
    const metadata = { stoppedByUser: true }
    for (const value of [metadata, JSON.stringify(metadata)]) {
      expect(stoppedReply({ role: "ASSISTANT", metadata: value })).toBe("legacy")
      expect(stoppedReply({ role: "USER", metadata: value })).toBeNull()
    }
    expect(stoppedReply({ role: "ASSISTANT", metadata: { ...metadata, stoppedEmpty: true } })).toBe("empty")
    expect(stoppedReply({ role: "ASSISTANT", metadata: { ...metadata, stoppedEmpty: false } })).toBe("partial")
    for (const value of [null, [], undefined, 1, false, { stoppedByUser: "true" }, { stoppedByUser: false }, "{", stoppedEmpty]) {
      expect(stoppedReply({ role: "ASSISTANT", metadata: value })).toBeNull()
    }
  })

  it("matches only the full placeholder, never a prefix or a quote", () => {
    expect(isStopPlaceholder(stoppedEmpty)).toBe(true)
    expect(isStopPlaceholder("(Generation stopped by user)")).toBe(true)
    expect(isStopPlaceholder("«" + stoppedEmpty + "»")).toBe(false)
    expect(isStopPlaceholder(stoppedEmpty + " Texto original")).toBe(false)
  })
})
