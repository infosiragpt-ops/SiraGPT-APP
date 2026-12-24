// @vitest-environment node
import { describe, expect, it } from "vitest"
import { createDocument, openDocumentBytes } from "@/lib/documents/studio"
import { freshReview, hasReviewChanges, notebookReview, revision } from "@/lib/documents/history"
import { example } from "@/lib/documents/templates"
import { initialNotebook, insertNotebookCell, differentNotebook, notebookHasResults } from "@/lib/documents/notebook-draft"
import { readJsonFields } from "@/lib/documents/json-fields"
import { checkNotebooks, question, sampleNotebook } from "../../scripts/workspace-qa/notebook-fixtures"

const bytes = (input: string) => new TextEncoder().encode(input).buffer
const open = (input: string) => openDocumentBytes("Data.IPYNB", bytes(input))
const original = sampleNotebook()
const edit = async (input: string) => (await open(input)).save(new Map([[2, "a = 1\nprint(a)"]]))
const minors = [0, 1, 2, 3, 4, 5]

describe("Jupyter copies", () => {
  it("creates Python, markdown and raw cells with reserved whole-line markers only", async () => {
    const blob = await createDocument("ipynb", "# %% [markdown]\r\n# Norte\r\n# %%\r\na = '# %%'\r\n# %% [raw]\n<i>Hola</i>")
    expect(blob.type).toBe("application/x-ipynb+json")
    const { notebook } = await open(await blob.text())
    expect(notebook?.minor).toBe(5)
    expect(notebook?.cells.map(c => [c.kind, c.source])).toEqual([
      ["markdown", "# Norte\n"], ["code", "a = '# %%'\n"], ["raw", "<i>Hola</i>"],
    ])
    expect(notebookHasResults(notebook!)).toBe(false)
    await expect(createDocument("ipynb", "# %%\n# %% [raw]\n")).rejects.toThrow("noContent")
    const simple = await createDocument("ipynb", "print(8)")
    expect(JSON.parse(await simple.text()).cells[0].source).toBe("print(8)")
  })

  it.each(minors)("edits only the second identical code source at 4.%d and invalidates just its results", async minor => {
    const input = sampleNotebook(minor)
    const doc = await open(input)
    expect(doc.blocks[1].text).toBe(question)
    expect(doc.blocks[2].text).toBe(question)
    expect(doc.notebook!.cells[0].attachments).toBe(1)
    const result = await (await edit(input)).text()
    const before = JSON.parse(input), after = JSON.parse(result)
    expect(after.cells.slice(0, 2)).toEqual(before.cells.slice(0, 2))
    expect(after.cells[3]).toEqual(before.cells[3])
    expect(after.cells[2]).toEqual({
      ...(minor === 5 ? { id: "code2" } : {}), cell_type: "code", source: ["a = 1\r\nprint(a)"],
      outputs: [], execution_count: null, metadata: { tags: ["lab"] },
    })
    expect(after.metadata.widgets).toBeUndefined()
    expect(result.match(/99345678901234567890/g)).toHaveLength(2)
    expect(doc.notebook!.cells[2].executionCount).toBe(2)
    const second = JSON.parse(await (await doc.save(new Map([[0, "Título"]]))).text())
    expect(second.metadata).toEqual(before.metadata)
    expect(second.cells[0].attachments).toEqual(before.cells[0].attachments)
    expect(second.cells.slice(1)).toEqual(before.cells.slice(1))
  })

  it("preserves exact original cells on moves, deletes, insertions and repeated exports", async () => {
    const doc = await open(original)
    const book = doc.notebook!, draft = initialNotebook(book)
    const next = insertNotebookCell(book, draft, 0, "code")
    expect(next.cells[1].id).toBe("sira-2")
    const cells = [next.cells[3], next.cells[1], next.cells[0]]
    const design = { marks: new Map(), notebook: { ...next, cells } }
    const copy = await (await doc.save(new Map(), design)).text()
    const output = JSON.parse(copy)
    expect(output.cells.map((c: {id: string}) => c.id)).toEqual(["code2", "sira-2", "sira-1"])
    expect(output.metadata.widgets).toBeUndefined()
    expect(output.cells[0]).toEqual(JSON.parse(original).cells[2])
    expect(output.cells[1].outputs).toEqual([])
    const raw = (text: string, n: number) => {
      const tree = readJsonFields(text)
      return tree.raw((tree.value as {cells: object[]}).cells[n])
    }
    expect(raw(copy, 0)).toBe(raw(original, 2))
    expect(raw(copy, 2)).toBe(raw(original, 0))
    expect(await (await doc.save(new Map(), design)).text()).toBe(copy)
    const clean = JSON.parse(await (await doc.save(new Map(), {
      marks: new Map(), notebook: { ...draft, clearOutputs: true },
    })).text())
    expect(clean.cells).toHaveLength(4)
    expect(clean.cells[1].outputs).toEqual([])
    expect(clean.cells[2].execution_count).toBeNull()
    expect(clean.cells[0]).toEqual(JSON.parse(original).cells[0])
    expect(clean.metadata.widgets).toBeUndefined()
    expect(differentNotebook(book, draft)).toBe(false)
  })

  it.runIf(process.env.SIRA_TEST_NBFORMAT === "1")("opens and validates the copies with independent nbformat schemas", async () => {
    const copies = await Promise.all(minors.map(async n => (await edit(sampleNotebook(n))).text()))
    copies.push(await (await createDocument("ipynb", example("tplNotebook", true))).text())
    expect(checkNotebooks(copies)).toEqual([...minors.map(n => [4, n, 4]), [4, 5, 3]])
  }, 30000)
})

describe("Invalid or ambiguous notebooks", () => {
  it.each([
    ["overdeep input", "[".repeat(70) + "0" + "]".repeat(70), "limit"],
    ["too many nodes", "[0" + ",0".repeat(200001) + "]", "limit"],
    ["JSON duplicate escaped key", '{"a":1,"\\u0061":2}', "invalidJson"],
    ["duplicate nested field", original.replace('"trusted":', '"tag": 1, "tag": 2, "trusted":'), "invalidJson"],
    ["truncated", original.slice(0, -5), "invalidJson"],
    ["unfinished escape", '{"open":"abc' + String.fromCharCode(92), "invalidJson"],
    ["tail", original + " x", "invalidJson"],
    ["invalid scalar", '{"nbformat":01}', "invalidJson"],
    ["dangling comma", "[{},]", "invalidJson"],
    ["duplicate ID", original.replace("code1", "code2"), "invalidNotebook"],
    ["unknown version", sampleNotebook(6), "invalidNotebook"],
    ["invalid cell", original.replace('"raw",\n    "source"', '"extra",\n    "source"').replace('"cell_type": "raw"', '"cell_type": "extra"'), "invalidNotebook"],
    ["invalid output", original.replace("display_data", "script"), "invalidNotebook"],
    ["counter", original.replace('"execution_count": 1', '"execution_count": -1'), "invalidNotebook"],
    ["unknown top-level field", original.replace("{", '{"extra":null,'), "invalidNotebook"],
    ["mangled ID", original.replace("code1", "codigo.1"), "invalidNotebook"],
    ["hidden NUL", original.replace("Noticias", "\\u0000Noticias"), "encoding"],
    ["too much text", original.replace("Noticias", "x".repeat(1000001)), "limit"],
  ])("rejects %s", async (_label, data, problem) => {
    await expect(open(data)).rejects.toThrow(problem)
  })

  it("keeps extension metadata opaque, including prototype-like property names", async () => {
    const input = original.replace('"custom":', '"__proto__":{"polluted":true},"toString":"keep","custom":')
    const after = JSON.parse(await (await edit(input)).text())
    expect(Object.hasOwn(after.metadata, "__proto__")).toBe(true)
    expect(after.metadata.toString).toBe("keep")
    expect({}).not.toHaveProperty("polluted")
  })
  it("refuses invalid bytes and ambiguous edit overlays and permits a retry", async () => {
    await expect(openDocumentBytes("bad.ipynb", new Uint8Array([0xff,0xfe,0x80]).buffer)).rejects.toThrow("encoding")
    await expect(openDocumentBytes("big.ipynb", new ArrayBuffer(8*1024*1024 + 1))).rejects.toThrow("limit")
    const input = bytes("\ufeff" + original)
    const doc = await openDocumentBytes("test.ipynb", input)
    new Uint8Array(input).fill(0)
    const draft = initialNotebook(doc.notebook!)
    const one = draft.cells[0]
    const mixed = { marks: new Map(), notebook: draft }
    await expect(doc.save(new Map(), mixed)).rejects.toThrow("noContent")
    await expect(doc.save(new Map([[0, "other"]]), mixed)).rejects.toThrow("invalidNotebook")
    for (const cells of [[one, one], [{...one, kind: "code" as const}]]) {
      await expect(doc.save(new Map(), { ...mixed, notebook: { ...draft, cells } })).rejects.toThrow("invalidNotebook")
    }
    const bytesOut = await (await doc.save(new Map([[0, "Título"]]))).arrayBuffer()
    expect([...new Uint8Array(bytesOut, 0, 3)]).toEqual([239,187,191])
    expect((await openDocumentBytes("ok.ipynb", bytesOut)).blocks[0].text).toEqual("Título")
  })
})

it("coalesces typing only inside the same notebook cell and undoes structural operations", async () => {
  const book = (await open(original)).notebook!
  const start = freshReview(), draft = initialNotebook(book)
  const type = (state: typeof start, i: number, text: string, at: number) => {
    const current = state.design.notebook ?? draft
    const cells = [...current.cells]
    cells[i] = { ...cells[i], source: text }
    return notebookReview(state, book, { ...current, cells }, { id: cells[i].id, at })
  }
  const first = type(type(start, 2, "x", 1), 2, "xy", 30)
  expect(first.undo).toHaveLength(1)
  const second = type(first, 1, "z", 40)
  expect(second.undo).toHaveLength(2)
  const third = notebookReview(second, book, insertNotebookCell(book, second.design.notebook!, 1, "raw"))
  const key = revision(third, "undo")
  expect(key.design.notebook).toEqual(second.design.notebook)
  expect(revision(key, "redo").design.notebook).toEqual(third.design.notebook)
  expect(hasReviewChanges(revision(first, "undo"))).toBe(false)
  expect(hasReviewChanges(type(first, 2, question, 1000))).toBe(false)
})
