// @vitest-environment node
import { createHash } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { draftSources, reviewDraft } from "@/lib/agentes-coding/draft-patch"
import { verifyDraftPatch } from "../fixtures/verify-draft-patch"

function source(path: string, original: string, text: string) {
  return { path, original, text, revision: createHash("sha256").update(original, "utf8").digest("hex") }
}
async function patch(file: ReturnType<typeof source>) {
  const result = await reviewDraft(file)
  if ("issue" in result) throw Error(result.issue)
  return result
}

describe("review of unsaved project drafts", () => {
  it("exports only live and pinned drafts from the same project, user and chat without reading storage", () => {
    const live = source("sum.ts", "hello", "hola")
    const held = { original: "old", draft: "new", savedAt: 1, revision: "e".repeat(64) }
    const scope = JSON.stringify(["a", "chat", "repo"])
    const workspace = { scope, active: live, recover: vi.fn(),
      tabs: [{ path: live.path, held }, { path: "pinned.ts", held }, { path: "clean.ts" }] }
    expect(draftSources(scope, workspace)).toEqual([live,
      { path: "pinned.ts", original: "old", text: "new", revision: held.revision }])
    expect(workspace.recover).not.toHaveBeenCalled()
    for (const other of [["b", "chat", "repo"], ["a", "c2", "repo"], ["a", "chat", "two"]]) {
      expect(draftSources(JSON.stringify(other), workspace)).toEqual([])
    }
    expect(draftSources(scope, { ...workspace, tabs: [...workspace.tabs, workspace.tabs[1]] })).toEqual([])
    expect(draftSources(scope, { scope, tabs: [], active: { ...live, text: live.original } })).toEqual([])
  })

  it("keeps an unacknowledged original visible but never creates an empty patch from it", async () => {
    const active = { ...source("pending.ts", "abc", "abc"), reviewRequired: true }
    const pinned = { original: "hello", draft: "hello", savedAt: 123, revision: "f".repeat(64), reviewRequired: true as const }
    const files = draftSources("one", { scope: "one", active, tabs: [{ path: "pinned.ts", held: pinned }] })
    expect(await Promise.all(files.map(reviewDraft))).toEqual([
      { path: "pending.ts", issue: "unverified" }, { path: "pinned.ts", issue: "unverified" },
    ])
  })

  it("checks the entire base and replacement even when protected text is outside the context", async () => {
    const prior = "password = synthetic_fixture\n" + "line\n".repeat(20)
    const valid = source("notes.txt", "a", "b")
    for (const path of ["../file", "x/.private/s", ".git/HEAD", "id_rsa", "x/.env", "r\u202Etxt", "x\nb/next"]) {
      expect(await reviewDraft({ ...valid, path })).toEqual({ path, issue: "protected" })
    }
    for (const file of [source("test", prior, "new"), source("test", "old", prior),
      source("test", prior + "old", prior + "new")]) {
      expect(await reviewDraft(file)).toEqual({ path: file.path, issue: "protected" })
    }
    for (const text of ["\0", "hi\udfff", "\u2066hidden"]) {
      expect(await reviewDraft({ ...valid, text })).toEqual({ path: valid.path, issue: "unsupported" })
    }
    for (const text of ["n\n".repeat(25_001), "é".repeat(256_001)]) {
      expect(await reviewDraft({ ...valid, text })).toEqual({ path: valid.path, issue: "limit" })
    }
    for (const bad of [{ revision: null }, { revision: "f".repeat(64) }, { original: "a\n" }, { text: "a" }]) {
      expect(await reviewDraft({ ...valid, ...bad })).toEqual({ path: valid.path, issue: "unverified" })
    }
  })

  it("separates distant hunks with real line numbers and hides unrelated source lines", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => "row " + i + "\n")
    const changed = [...lines]
    changed.splice(16, 1, "replaced\n")
    changed.splice(1, 0, "inserted\n")
    const file = source("rows.txt", lines.join(""), changed.join(""))
    const result = await patch(file)
    expect([result.added, result.removed]).toEqual([2, 1])
    expect(result.text).toContain("@@ -1,4 +1,5 @@")
    expect(result.text).toContain("@@ -14,7 +15,7 @@")
    expect(result.text).not.toContain("row 9\n")
    verifyDraftPatch(result.text, [file])
  })

  it("applies and reverses a combined patch with Git, comparing every byte in both directions", async () => {
    const examples = [
      source('src/Saludo "abril" 🌕.ts', "\uFEFFLínea 1\r\nLínea 2\r\n", "\uFEFFLínea 1\r\nOtra\r\n"),
      source("newly-filled a", "", "Hello"),
      source("emptied", "empty me\n", ""),
      source("fin", "fin", "fin\n"),
      source("final space", "fin \n", "fin "),
      source("mixed", "a\rb\nc\r\nd\n", "a\r\nb\nc\rd\n"),
      source("move", "a\nb\nc\nd\n", "c\na\nd\nb\n"),
      source("headers", "+++ b/other\n", "@@ -1,2 +1,3 @@\n--- a/other\n"),
    ]
    const patches = await Promise.all(examples.map(patch))
    verifyDraftPatch(patches.map(file => file.text).join(""), examples)
  })
})
