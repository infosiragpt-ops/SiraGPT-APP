import { describe, expect, it } from "vitest"
import { canReveal, mergeResults, unsavedSources, validSearch } from "@/lib/agentes-coding/editor-search"
import type { CodexEditorMatches, CodexEditorQuery } from "@/lib/codex/api/types"

const revision = "b".repeat(64)
const path = "src/base.ts"
const params: CodexEditorQuery = { query: "precio.total", matchCase: false, wholeWord: true, filter: "" }
const stored = { path, revision, row: 1, column: 1, match: "precio.total", before: "", after: " + 1" }
const remote: CodexEditorMatches = { scanned: 2, skipped: 1, truncated: false, hits: [stored, { ...stored, path: "src/otro.ts" }] }
const local = { path, revision, draft: "\uFEFF// precioXtotal\r\n// 🌕 Precio.total + precio.total\rprecio.totalBruto\n$precio.total" }

describe("literal project search", () => {
  it("uses UTF-16 positions in a local buffer, shadows disk results and keeps a match on another path", () => {
    const report = mergeResults(params, [local], remote)
    expect(report.hits.map(h => [h.path, h.match, h.row, h.column])).toEqual([
      [path, "Precio.total", 2, 7], [path, "precio.total", 2, 22], ["src/otro.ts", "precio.total", 1, 1],
    ])
    expect(report).toMatchObject({ scanned: 2, skipped: 1, drafts: 1, truncated: false })
    expect(report.hits[0].snapshot).toBe(local.draft)
    expect(report.hits[2].snapshot).toBeUndefined()
    expect(mergeResults({ ...params, matchCase: true, filter: "BASE." }, [local]).hits).toHaveLength(1)
    expect(mergeResults({ ...params, wholeWord: false }, [local]).hits).toHaveLength(4)
    expect(mergeResults({ ...params, filter: "docs/" }, [local]).hits).toHaveLength(0)
  })

  it("hides even the final disk occurrence when the same active or pinned file removes it", () => {
    const held = { original: "precio.total", draft: "otro", revision, savedAt: 1 }
    const sources = unsavedSources([{ path, held }, { path: "src/otro.ts", held }], { ...local, draft: "" })
    expect(sources.map(s => s.draft)).toEqual(["", "otro"])
    expect(mergeResults(params, sources, remote).hits).toEqual([])
  })

  it("limits events before a huge match list and hides sensitive context", () => {
    const many = mergeResults(params, [{ ...local, draft: "precio.total ".repeat(151) }])
    expect(many.hits).toHaveLength(150)
    expect(many.truncated).toBe(true)
    const limited = mergeResults(params, [{ ...local, draft: "x".repeat(512_001) }], remote)
    expect(limited.hits.map(h => h.path)).toEqual(["src/otro.ts"])
    expect(limited.skipped).toBe(2)
    const [hit] = mergeResults(params, [{ ...local, draft: "const token = precio.total" }]).hits
    expect(hit.before).toBeUndefined()
    expect(hit.after).toBeUndefined()
  })

  it("rejects stale file identity, changed drafts and mismatched line offsets", () => {
    const file = { path, revision, text: "precio.total + 1", draft: false }
    expect(canReveal(stored, file)).toBe(true)
    expect(canReveal(stored, { ...file, path: "diferente.ts" })).toBe(false)
    expect(canReveal(stored, { ...file, revision: "c".repeat(64) })).toBe(false)
    expect(canReveal(stored, { ...file, draft: true })).toBe(false)
    expect(canReveal({ ...stored, row: 2 }, file)).toBe(false)
    expect(canReveal({ ...stored, column: 3 }, file)).toBe(false)
    expect(canReveal({ ...stored, column: 3 }, { ...file, text: "a\nprecio.total" })).toBe(false)
    const [a, b] = mergeResults(params, [local]).hits
    for (const hit of [a, b]) {
      const current = { ...file, text: local.draft, draft: true }
      expect(canReveal(hit, current)).toBe(true)
      expect(canReveal(hit, { ...current, text: local.draft + "!" })).toBe(false)
      expect(canReveal(hit, { ...current, draft: false })).toBe(false)
    }
  })

  it("validates an unknown response before rendering a link to it", () => {
    for (const body of [{ ...remote, scanned: -1 }, { ...remote, skipped: 501 }, { ...remote, hits: [{ ...stored, path: "../a" }] },
      { ...remote, hits: [{ ...stored, column: 0 }] }, { ...remote, hits: [{ ...stored, path: ".settings/config.ts" }] },
      { ...remote, hits: [{ ...stored, match: "precio+total" }] }, { ...remote, hits: [{ ...stored, revision: "no" }] }]) {
      expect(() => mergeResults(params, [], body)).toThrow()
    }
    expect(validSearch({ ...params, query: "" })).toBe(false)
    expect(validSearch({ ...params, query: "línea\n2" })).toBe(false)
    expect(validSearch({ ...params, query: "abc", filter: "p".repeat(129) })).toBe(false)
    expect(validSearch({ ...params, query: "🛰️ + ₹" })).toBe(true)
  })
})
