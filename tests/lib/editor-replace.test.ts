import { describe, expect, it, vi } from "vitest"
import { mergeResults, type SearchHit } from "@/lib/agentes-coding/editor-search"
import { groupForReplace, planReplacement, validReplacement } from "@/lib/agentes-coding/editor-replace"
import { applyBatch, batchReady, type ReplaceWorkspace } from "@/lib/agentes-coding/replace-buffers"
import type { CodexEditorFile, CodexEditorQuery } from "@/lib/codex/api/types"

const revision = "a".repeat(64)
const path = "src/base.ts", other = "src/otra.ts"
const original = "\uFEFF// Norte\r\n🌕 Norte + norte\rNorteX\n_fin"
const query: CodexEditorQuery = { query: "Norte", matchCase: false, wholeWord: true, filter: "" }
const file = (name: string, content = original): CodexEditorFile => ({
  ok: true, revision, path: name, content, readOnly: false, truncated: false, sizeBytes: new TextEncoder().encode(content).length,
})
const workspace: ReplaceWorkspace = { scope: "one", tabs: [] }
const read = async (name: string) => file(name)
const signal = new AbortController().signal
const search = (name: string, text = original, local = false): SearchHit[] =>
  mergeResults(query, [{ path: name, draft: text, revision }]).hits.map(hit => local ? hit : { ...hit, snapshot: undefined })
const [first, second, third] = search(path)
const plan = (hits: SearchHit[], value = "Sur", state = workspace) => planReplacement(query, { hits, value }, state, read, signal)

describe("selected literal replacements", () => {
  it("keeps untouched bytes, BOM, mixed line endings, dollar signs and astral columns", async () => {
    const { files, matches } = await plan([third, first], "$&1")
    expect(matches).toBe(2)
    expect(files).toEqual([{ path, original, before: original, after: "\uFEFF// $&1\r\n🌕 Norte + $&1\rNorteX\n_fin", revision, count: 2 }])
    expect((await plan([second], "")).files[0].after).toBe("\uFEFF// Norte\r\n🌕  + norte\rNorteX\n_fin")
    expect((await plan([first, second, third], "Norte")).matches).toBe(1)
    expect(validReplacement("")).toBe(true)
    expect(validReplacement("\n")).toBe(false)
    expect(validReplacement("\u202e")).toBe(false)
    expect(validReplacement("📝".repeat(65))).toBe(false)
  })

  it("verifies the entire word, rendered context and its final revision instead of locating similar text", async () => {
    for (const altered of [
      { ...second, revision: "b".repeat(64) }, { ...second, column: second.column - 1 },
      { ...second, row: 3, column: 1, before: "", after: "X" },
      { ...second, before: "falso" }, { ...third, match: "Norte" },
    ]) await expect(plan([first, altered])).rejects.toThrow("stale")
    await expect(plan([second, second])).rejects.toThrow()
    await expect(plan([first], "Norte")).rejects.toThrow("empty")
    await expect(plan([first], "\nSur")).rejects.toThrow("invalid")
  })

  it.each([".git/config", ".env.example", "src/api_key.md", "src/../test.ts", "src/.idea/entry.ts", "src/token.json"])(
    "refuses protected input %s before a read", async name => {
      const load = vi.fn(read)
      await expect(planReplacement(query, { hits: [first, { ...first, path: name }], value: "Sol" }, workspace, load, signal)).rejects.toThrow()
      expect(load).not.toHaveBeenCalled()
    })

  it("refuses redacted contexts and excess files before reading the workspace", async () => {
    expect(() => groupForReplace([{ ...first, before: undefined }], "Sol")).toThrow("protected")
    const load = vi.fn(read)
    const hits = Array.from({ length: 9 }, (_, i) => ({ ...first, path: i + ".ts" }))
    await expect(planReplacement(query, { hits, value: "Sol" }, workspace, load, signal)).rejects.toThrow("capacity")
    const tabs = hits.slice(1).map(({ path }) => ({ path }))
    await expect(planReplacement(query, { hits: [first], value: "Sol" }, { ...workspace, tabs }, load, signal)).rejects.toThrow("capacity")
    // A pending acknowledgement still requires a pin if the user typed the old text back.
    const active = { path: other, original, revision, text: original, reviewRequired: true }
    await expect(planReplacement(query, { hits: [first], value: "Sol" },
      { ...workspace, tabs: tabs.slice(1), active }, load, signal)).rejects.toThrow("capacity")
    expect(load).not.toHaveBeenCalled()
  })

  it("does not produce any plan if the second read is partial, missing, stale or cancelled", async () => {
    const input = { hits: [first, ...search(other)], value: "Oeste" }
    for (const problem of [{ path: "src/otro.ts" }, { readOnly: true }, { sizeBytes: 1 }, { revision: "b".repeat(64) },
      { truncated: true }, { ok: false }, { revision: null }]) {
      await expect(planReplacement(query, input, workspace, async p => p === path ? file(path) : { ...file(p), ...problem }, signal)).rejects.toThrow()
    }
    const owner = new AbortController()
    await expect(planReplacement(query, input, workspace, async p => {
      owner.abort()
      return file(p)
    }, owner.signal)).rejects.toThrow()
    expect(workspace.tabs).toEqual([])
  })

  it("rejects a replacement that would exceed the editor's byte limit", async () => {
    const content = "Norte\n" + "x".repeat(500 * 1024 - 6)
    await expect(planReplacement(query, { hits: search(path, content), value: "Pacífico" }, workspace,
      async p => file(p, content), signal)).rejects.toThrow("limit")
  })
})

describe("confirmed multi-file draft changes", () => {
  const draft = original + "\n// Mi Norte"
  const active = { path, original, revision, text: draft }
  const dirty = { ...workspace, active }
  const selected = [search(path, draft, true).at(-1)!, search(other)[1]]
  const prepare = () => plan(selected, "Sur", dirty)

  it("holds existing work, keeps a trustworthy revision, and can undo all buffers without server writes", async () => {
    const batch = await prepare()
    const result = applyBatch(dirty, batch)
    expect(result.activeText).toBe(original + "\n// Mi Sur")
    expect(result.pins.rows.map(item => item.path)).toEqual([path, other])
    const held = result.pins.rows[1].held!
    expect(held).toMatchObject({ revision, original, draft: original.replace("🌕 Norte", "🌕 Sur") })
    expect(result.pins.rows[0].held).toBeUndefined()
    const current = { ...dirty, tabs: result.pins.rows, active: { ...active, text: result.activeText! } }
    expect(batchReady(current, batch)).toBe(true)
    const pending = { ...current, active: { ...current.active, reviewRequired: true } }
    expect(batchReady(pending, batch)).toBe(false)
    expect(() => applyBatch(pending, batch, true)).toThrow("stale")
    const pinned = { ...current, tabs: [{ path }, { path: other, held: { ...held, reviewRequired: true as const } }] }
    expect(batchReady(pinned, batch)).toBe(false)
    expect(() => applyBatch(pinned, batch, true)).toThrow("stale")
    const restored = applyBatch(current, batch, true)
    expect(restored.activeText).toBe(draft)
    expect(restored.pins.rows.every(r => !r.held)).toBe(true)
    expect(restored.persist.get(path)?.draft).toBe(draft)
    expect(restored.persist.get(other)).toBeNull()
    expect(dirty.active.text).toBe(draft)
    expect(batchReady({ ...current, active: { ...active, text: "Más cambios" } }, batch)).toBe(false)
    expect(() => applyBatch({ ...current, active: { ...active, text: "Más cambios" } }, batch, true)).toThrow("stale")
  })

  it("never stages a stale plan or undoes into another principal, chat or project", async () => {
    const batch = await prepare()
    expect(() => applyBatch({ ...dirty, scope: "two" }, batch)).toThrow("stale")
    expect(() => applyBatch({ ...dirty, active: { ...active, text: draft + "!" } }, batch)).toThrow("stale")
    const hidden = { original, draft, revision, savedAt: Date.now() }
    expect(() => applyBatch({ ...dirty, recover: p => p === other ? hidden : null }, batch)).toThrow("recover")
    expect(() => applyBatch({ ...dirty, active: { ...active, reviewRequired: true } }, batch)).toThrow("recover")
    expect(() => applyBatch({ ...dirty, recover: p => p === path ? { ...hidden, reviewRequired: true } : null }, batch)).toThrow("recover")
    await expect(plan([first], "Sur", dirty)).rejects.toThrow("stale")
    await expect(plan(selected, "Sur", { ...dirty, active: { ...active, text: draft + "!" } })).rejects.toThrow("stale")
  })

  it("pins a different dirty active file and never touches another pending draft", async () => {
    const tabs = [{ path: "old.ts", held: { original, draft, revision, savedAt: Date.now() } }]
    const context = { ...dirty, tabs }
    const batch = await plan(search(other), "Sur", context)
    const staged = applyBatch(context, batch)
    expect(staged.activeText).toBeUndefined()
    expect(staged.pins.rows.find(p => p.path === path)).toEqual({ path })
    expect(staged.pins.rows.find(p => p.path === "old.ts")?.held).toBe(tabs[0].held)
    expect(staged.persist.size).toBe(1)
    expect(staged.persist.has(other)).toBe(true)
  })
})

describe("selection privacy and exact line mapping", () => {
  it("uses the same whole-line privacy boundary for local drafts as project results", () => {
    const text = "// authorization: " + "sin datos ".repeat(10) + "Norte"
    const [item] = search(path, text, true)
    expect(item.before).toBeUndefined()
    expect(item.after).toBeUndefined()
    expect(() => groupForReplace([item], "Lima")).toThrow("protected")
  })

  it("preserves every unselected byte on adjacent matches in more than one line", async () => {
    const literal = { ...query, query: "e", wholeWord: false }
    for (const eol of ["\r", "\n", "\r\n"]) {
      const content = "\uFEFF🌕 ee!" + eol + "aee" + eol + "e.z"
      const found = mergeResults(literal, [{ path, revision, draft: content }]).hits.map(h => ({ ...h, snapshot: undefined }))
      const choices = content.split("e")
      expect(found).toHaveLength(5)
      for (let mask = 1; mask < 32; mask++) {
        const hits = found.filter((_, i) => (mask & (1 << i)) !== 0).reverse()
        const value = mask % 2 ? "*+?" : ""
        const expected = choices.reduce((acc, part, i) => acc + ((mask & (1 << (i - 1))) !== 0 ? value : "e") + part)
        const changed = await planReplacement(literal, { hits, value }, workspace, async p => file(p, content), signal)
        expect(changed.files[0].after).toBe(expected)
      }
    }
  })
})
