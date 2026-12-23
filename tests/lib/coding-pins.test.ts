import { describe, expect, it } from "vitest"
import { pinLabels, pinScope, pinFile, unpinFile, visiblePins, switchPinned, MAX_PINS } from "@/lib/agentes-coding/editor-pins"
import { EDITOR_MAX_BYTES } from "@/lib/agentes-coding/editor-merge"

const scope = pinScope("alice", "discussion", "demo")!
const a = "src/app/entry.ts"
const b = "src/docs/entry.ts"
const one = pinFile(null, scope, a)
const both = pinFile(one, scope, b)
const revision = "a".repeat(64)
const change = { from: a, to: b, revision, original: "const a = 1", draft: "const a = 2" }

describe("private, explicit Coding tabs", () => {
  it("restores the exact draft and base while holding different edits in a second file", () => {
    const first = switchPinned(both, scope, change)
    expect(first.restored).toBeUndefined()
    expect(first.pins?.rows[0].held).toMatchObject({ original: change.original, draft: change.draft, revision })
    const second = switchPinned(first.pins, scope, {
      from: b, to: a, revision: "b".repeat(64), original: "\uFEFFa\r\n", draft: "\uFEFFb\r\n",
    })
    expect(second.restored).toEqual(first.pins?.rows[0].held)
    expect(second.pins?.rows[0].held).toBeUndefined()
    const third = switchPinned(second.pins, scope, { ...change, original: change.draft })
    expect(third.restored?.draft).toBe("\uFEFFb\r\n")
    expect(third.restored?.revision).toBe("b".repeat(64))
    expect(third.pins?.rows.some(row => row.held)).toBe(false)
    expect(both.rows).toEqual([{ path: a }, { path: b }])
  })

  it("does not expose an inactive buffer from another account, chat or project", () => {
    const { pins } = switchPinned(both, scope, change)
    for (const other of [pinScope("bob", "discussion", "demo"), pinScope("alice", "other", "demo"),
      pinScope("alice", "discussion", "alternate"), null]) {
      expect(visiblePins(pins, other)).toHaveLength(0)
      expect(switchPinned(pins, other, { ...change, from: b, to: a })).toEqual({ pins: null, restored: undefined })
      if (other) expect(pinFile(pins, other, b).rows).toEqual([{ path: b }])
    }
    expect(pinScope(undefined, "discussion", "demo")).toBeNull()
    expect(pinScope("alice", "", "demo")).toBeNull()
    expect(pinScope("a:b", "c", "d")).not.toEqual(pinScope("a", "b:c", "d"))
  })

  it("keeps the shortest unambiguous path, preserves Unicode and bounds the number of pins", () => {
    const paths = ["index.ts", "a/index.ts", "b/index.ts", "a/Nav.tsx", "ui/é", "ui/e\u0301", "new/a/index.ts", "api.ts"]
    const pins = paths.slice(1).reduce((acc, path) => pinFile(acc, scope, path), pinFile(null, scope, paths[0]))
    expect(pinLabels(pins.rows)).toEqual(["index.ts", "a/index.ts", "b/index.ts", "Nav.tsx", "é", "e\u0301", "new/a/index.ts", "api.ts"])
    expect(pins.rows.length).toBe(MAX_PINS)
    expect(pinFile(pins, scope, paths[1])).toBe(pins)
    expect(() => pinFile(pins, scope, "overflow.js")).toThrow("pin_limit")
    expect(unpinFile(pins, "wrong", paths[0])).toBe(pins)
    expect(unpinFile(one, scope, a)).toBeNull()
    expect(unpinFile(both, scope, a)?.rows).toEqual([{ path: b }])
  })

  it("leaves the original tab untouched if switching would lose data", () => {
    for (const path of ["../demo", ".git/config", "dir/.env", "/tmp/index.ts", "a//b", " a.js", ""]) {
      expect(() => pinFile(null, scope, path)).toThrow()
      expect(() => switchPinned(both, scope, { ...change, to: path })).toThrow()
    }
    for (const patch of [{ revision: null }, { revision: "stale" },
      { draft: "界".repeat(Math.floor(EDITOR_MAX_BYTES / 3) + 1) }]) {
      expect(() => switchPinned(both, scope, { ...change, ...patch })).toThrow("pin_unavailable")
    }
    expect(both.rows).toEqual([{ path: a }, { path: b }])
  })

  it("never silently keeps an unpinned file in the buffer list", () => {
    const move = switchPinned(one, scope, { ...change, from: b, to: a })
    expect(move.pins?.rows).toEqual([{ path: a }])
    expect(move.restored).toBeUndefined()
  })
})
