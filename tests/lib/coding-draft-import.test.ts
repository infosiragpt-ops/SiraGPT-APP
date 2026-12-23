// @vitest-environment node
import { createHash } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { downloadDrafts, reviewDraft } from "@/lib/agentes-coding/draft-patch"
import { parseDraftDownload, prepareDraftImport } from "@/lib/agentes-coding/draft-import"
import { applyBatch, type ReplaceWorkspace } from "@/lib/agentes-coding/replace-buffers"
import { verifyDraftPatch } from "../fixtures/verify-draft-patch"

const own = { scope: "first", tabs: [] }
function edit(path: string, original: string, text: string) {
  const revision = createHash("sha256").update(original).digest("hex")
  return { path, original, text, revision }
}
const examples = [
  edit("app.js", "export const num = 4;", "export const num = 8;"),
  edit("ui/informe abril (2).ts", "\ufeff// Resumen\r\n\r\nconst año = 2;\r\n", "\ufeff// Detalle 😀\r\n\nconst año = 2;\r\n"),
  edit('ejemplo "local".md', "", "nuevo"),
  edit("vaciar.py", "print(7)\n", ""),
  edit("lector.md", "uno\ndos\nuno\ndos\n", "uno\ndos\nuno\ntres\n"),
]
function opened({ path, original: content, revision }: ReturnType<typeof edit>) {
  return { path, content, revision, readOnly: false, truncated: false, ok: true, sizeBytes: Buffer.byteLength(content) }
}
async function packet(files = examples) {
  const patches = await Promise.all(files.map(async item => {
    const p = await reviewDraft(item)
    if ("issue" in p) throw Error(p.issue)
    return p
  }))
  return downloadDrafts(patches)
}
const parse = (value: string) => parseDraftDownload(new File([value], "documentos.patch"))
async function ready(files = examples, workspace: ReplaceWorkspace = own) {
  const input = await parse(await packet(files))
  return prepareDraftImport(input, new Set(files.map(f => f.path)), workspace,
    async path => opened(files.find(f => f.path === path)!), new AbortController().signal)
}

describe("reopen local drafts", () => {
  it("is reversible with both Git and the browser, including BOM, CRLF, empty files and no final newline", async () => {
    verifyDraftPatch(await packet(), examples)
    const { batch, patches } = await ready()
    expect(downloadDrafts(patches)).toBe(await packet())
    const staged = applyBatch(own, batch)
    for (const { path, original, text } of examples) expect(staged.persist.get(path)).toMatchObject({ original, draft: text })
    const undo = applyBatch({ ...own, tabs: staged.pins.rows }, batch, true)
    for (const { path } of examples) expect(undo.persist.get(path)).toBeNull()
    expect(() => applyBatch({ ...own, scope: "other" }, batch)).toThrow("stale")
  })

  it("uses the full base, including content not shown in the diff", async () => {
    const source = Array.from({ length: 250 }, (_, i) => "línea " + i).join("\n")
    const modified = source.replace("línea 4\n", "X\n").replace("línea 241", "Y")
    const item = edit("a.txt", source, modified)
    const input = await parse(await packet([item]))
    expect(input[0].text.match(/@@ -/g)).toHaveLength(2)
    expect(input[0].text).not.toContain("línea 150")
    const stale = opened(edit(item.path, source.replace("línea 150", "línea 151"), modified))
    for (const read of [{ ...stale, revision: item.revision }, stale, { ...opened(item), readOnly: true },
      { ...opened(item), truncated: true }, { ...opened(item), path: "other.txt" }]) {
      await expect(prepareDraftImport(input, new Set([item.path]), own, async () => read, new AbortController().signal))
        .rejects.toThrow("stale")
    }
    expect((await ready([item])).batch.files[0].after).toBe(modified)
  })

  it("rejects absent, repeated, hidden and reserved paths before reads", async () => {
    const read = vi.fn()
    const input = await parse(await packet())
    for (const row of [input[0], ...[".hidden", "vendor/package.json", "other.ts", "../a.ts"].map(path => ({ ...input[0], path }))]) {
      await expect(prepareDraftImport([input[0], row], new Set(["app.js"]), own, read, new AbortController().signal)).rejects.toThrow()
    }
    expect(read).not.toHaveBeenCalled()
  })

  it("will not overwrite a newer visible or hidden draft, or exceed pin capacity", async () => {
    const a = examples[0]
    await expect(ready([a], { ...own, active: a })).rejects.toThrow("stale")
    const held = { original: a.original, draft: "edición", revision: a.revision, savedAt: 1 }
    await expect(ready([a], { ...own, recover: () => held })).rejects.toThrow("recover")
    const { batch } = await ready([a])
    expect(() => applyBatch({ ...own, tabs: [{ path: a.path, held }] }, batch)).toThrow("stale")
    await expect(ready([a], { ...own, tabs: Array.from({ length: 8 }, (_, i) => ({ path: i + ".txt" })) }))
      .rejects.toThrow("capacity")
  })

  it("makes no second read after cancellation or a change of scope", async () => {
    const controller = new AbortController()
    const read = vi.fn(async () => { controller.abort(); return opened(examples[0]) })
    const input = await parse(await packet())
    await expect(prepareDraftImport(input, new Set(input.map(i => i.path)), own, read, controller.signal)).rejects.toThrow()
    expect(read).toHaveBeenCalledOnce()
  })

  it("refuses a legacy diff, unsupported records, duplicate bases, bad encoding and oversized input", async () => {
    const raw = await packet([examples[0]])
    for (const broken of [raw.slice(raw.indexOf("diff --git")), raw + raw, raw.slice(0, -1),
      raw.replace('"b/app.js"', '"b/renombrado.js"'), raw.replaceAll("app.js", ".hidden")]) {
      await expect(parse(broken)).rejects.toThrow()
    }
    const read = vi.fn()
    await expect(parseDraftDownload({ arrayBuffer: read, size: 13 * 1024 ** 2, name: "a.patch" })).rejects.toThrow("limit")
    expect(read).not.toHaveBeenCalled()
    await expect(parseDraftDownload(new File([Uint8Array.of(255, 255)], "f.patch"))).rejects.toThrow("invalid")
  })

  it("will not stage a miscount, inconsistent context or a non-canonical instruction", async () => {
    const raw = await packet([examples[0]])
    for (const broken of [raw.replace("-1,1", "-1,0"), raw.replace("+1,1", "+2,1"), raw.replace("4;", "3;"),
      raw.replace("-1,1", "-01,1"), raw + "mode change\n", raw.replace("\\ No newline", "\\ No change")]) {
      const input = await parse(broken)
      await expect(prepareDraftImport(input, new Set(["app.js"]), own, async () => opened(examples[0]),
        new AbortController().signal)).rejects.toThrow("invalid")
    }
  })

  it("accepts the per-file line boundary and caps the number of patch records before processing hunks", async () => {
    const largest = edit("lines.txt", "a\n".repeat(25_000), "b\n".repeat(25_000))
    const result = await ready([largest])
    expect(result.batch.files[0].after).toBe(largest.text)
    const input = await parse((await packet([examples[0]])) + "\n".repeat(800_000))
    await expect(prepareDraftImport(input, new Set(["app.js"]), own, async () => opened(examples[0]),
      new AbortController().signal)).rejects.toThrow("limit")
  })

  it("keeps selected entries within the pin limit independently of the manifest size", async () => {
    const entries = Array.from({ length: 9 }, (_, i) => edit(i + ".ts", "a", "b"))
    const input = await parse(await packet(entries))
    const files = new Set(entries.map(e => e.path))
    const read = vi.fn(async (path: string) => opened(entries.find(e => e.path === path)!))
    await expect(prepareDraftImport(input, files, own, read, new AbortController().signal)).rejects.toThrow("capacity")
    expect(read).not.toHaveBeenCalled()
    const result = await prepareDraftImport(input.slice(1), files, own, read, new AbortController().signal)
    expect(applyBatch(own, result.batch).pins.rows).toHaveLength(8)
    expect(read).toHaveBeenCalledTimes(8)
  })

  it("handles ambiguous lines and multiple hunks on a repeatable mixed-ending corpus", async () => {
    let seed = 4817
    const number = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
    for (let round = 0; round < 128; round++) {
      const body = Array.from({ length: number(200) }, (_, i) =>
        ["", "const a = 1", "🌻", "-", "+++ a", "@@ -", "diff --git", "line " + i][number(8)] + (number(3) ? "\n" : "\r\n"))
      const original = body.join("")
      for (let k = 0; k < 8; k++) body.splice(number(body.length + 1), number(3), "dato " + number(8) + "\n")
      const text = body.join("") + "final"
      const { batch } = await ready([edit("mixed.txt", original, text)])
      expect(batch.files[0].after).toBe(text)
    }
  })
})
