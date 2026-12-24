import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { draftKey, draftPaths, DraftReadUnavailable, editorReadOnly, readDraft, removeDraft, storeDraft } from "@/lib/agentes-coding/editor-files"
import type { CodexEditorFile } from "@/lib/codex/api/types"

const snapshot = () => ({ original: "one", draft: "two", revision: "1".repeat(64), savedAt: Date.now() })
const key = draftKey("user", "project", "src/a.ts", "chat")!

describe("recovery storage", () => {
  beforeEach(() => window.sessionStorage.clear())
  afterEach(() => { vi.restoreAllMocks(); window.sessionStorage.clear() })

  it("keys by project, chat, owner and exact path including reserved characters", () => {
    const state = snapshot()
    storeDraft(key, state)
    expect(readDraft(key)).toEqual(state)
    for (const other of [draftKey("user", "project", "src/a.ts", "other"),
      draftKey("other", "project", "src/a.ts", "chat"), draftKey("user", "p", "src/a.ts", "chat"),
      draftKey("user", "project", "src/A.ts", "chat")]) {
      expect(other).not.toBe(key)
      expect(readDraft(other)).toBeNull()
      removeDraft(other)
      expect(readDraft(key)).toEqual(state)
    }
    expect(draftKey("a:b", "c", "file", "one")).not.toBe(draftKey("a", "b:c", "file", "one"))
    for (const invalid of [draftKey("", "p", "a.js", "chat"), draftKey("u", null, "a.js", "chat"),
      draftKey("u", "p", ".env", "chat"), draftKey("u", "p", "file", "")]) expect(invalid).toBeNull()
  })

  it("removes stale data if the second write fails, without discarding an unrelated key", () => {
    storeDraft(key, snapshot())
    window.sessionStorage.setItem("other", "keep")
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new DOMException("full", "QuotaExceededError") })
    storeDraft(key, { ...snapshot(), draft: "later" })
    expect(readDraft(key)).toBeNull()
    expect(window.sessionStorage.getItem("other")).toBe("keep")
  })

  it("lists only canonical keys in the exact scope without reading texts", () => {
    const own = draftKey("a:b", "c", "a/ñ.ts", "one")!
    for (const value of [own, own + ":", own.replace("%2F", "%2f"), own + "%", own.replace("v2", "v1"),
      draftKey("a:b", "c:x", "other", "one")!, draftKey("a", "c", "foreign", "b:one")!]) {
      sessionStorage.setItem(value, "untouched")
    }
    const get = vi.spyOn(Storage.prototype, "getItem")
    expect(draftPaths("a:b", "c", "one")).toEqual(["a/ñ.ts"])
    expect(draftPaths("a:b", "c", "")).toEqual([])
    expect(get).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(7)
  })

  it("treats failed storage reads separately from missing or corrupt drafts", () => {
    const state = snapshot()
    storeDraft(key, state)
    const fail = () => { throw new DOMException("unavailable", "SecurityError") }
    vi.spyOn(Storage.prototype, "key").mockImplementationOnce(fail)
    expect(() => draftPaths("user", "project", "chat")).toThrow(DraftReadUnavailable)
    vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(fail)
    expect(() => readDraft(key)).toThrow("recover")
    expect(readDraft(key)).toEqual(state)
  })

  it("discards malformed, expired, future, unedited or incomplete snapshots", () => {
    for (const entry of ["", "bad json", "null", "{}", ...[
      { revision: "no" }, { savedAt: Date.now() - 86400001 }, { savedAt: Date.now() + 3600000 },
      { draft: "one" }, { draft: ["two"] },
    ].map(change => JSON.stringify({ ...snapshot(), ...change }))]) {
      window.sessionStorage.setItem(key, entry)
      expect(readDraft(key)).toBeNull()
      expect(window.sessionStorage.getItem(key)).toBeNull()
    }
  })

  it("rejects a partial, wrong-file, or byte-length mismatched project response", () => {
    const body: CodexEditorFile = { ok: true, path: "a.js", revision: "f".repeat(64), content: "aé",
      truncated: false, readOnly: false, sizeBytes: 3 }
    expect(editorReadOnly(body, body.path)).toBe(false)
    for (const patch of [{ sizeBytes: 2 }, { truncated: true }, { readOnly: true }, { revision: "old" }, { path: "b.js" }]) {
      expect(editorReadOnly({ ...body, ...patch }, body.path)).toBe(true)
    }
  })
})
