// @vitest-environment node
import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { createAuthenticatedFetch, captureAuthSession, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { textHistory } from "@/lib/documents/text-versions"
import { plainTextToDocxBlob } from "@/lib/chat/document-editor"
import { editText, decodeText } from "@/lib/documents/structured-text"

const requestId = "9b838be8-06dc-4684-b218-d3d21ec7b905"
const fileId = "file-fixture"
const source = { name: "Informe.md", reference: fileId }
const content = "\ufeff# Estudio\r\n\r\n  Zona sur 🗺️.  \r\n"
const change = { content, expectedVersion: 2, requestId }
const row = { id: "text-" + "1".repeat(64), version: 3, createdAt: "2026-06-10T14:30:03Z" }
const reply = { fileId, requestId, version: row }
const read = { fileId, version: { ...row, content } }
const list = { fileId, latestVersion: 3, truncated: false, versions: [row] }
const receipt = { ...list, requestId, receipt: row }
const json = (body: unknown, status = 200) => Response.json(body, { status })

function setup(...responses: (Response | Error | (() => Response))[]) {
  const calls: { url: string; method: string; body: unknown }[] = []
  const transport = createAuthenticatedFetch({
    getBearerToken: () => "mock-user",
    fetchImpl: async (url, init) => {
      expect(init?.redirect).toBe("error")
      expect(init?.cache).toBe("no-store")
      calls.push({ url: String(url).split("/api/").at(-1)!, method: init?.method || "", body: init?.body && JSON.parse(String(init.body)) })
      const response = responses.shift()
      if (!response || response instanceof Error) throw response || Error("Unexpected request")
      return typeof response === "function" ? response() : response
    },
  })
  const library = textHistory(source, captureAuthSession(), transport)!
  const controller = new AbortController()
  return { calls, library, controller, signal: controller.signal }
}

describe("private text history", () => {
  it.each([".txt", ".md", ".MARKDOWN"])("offers %s only on the original attachment", ext => {
    const name = "Acta" + ext
    const session = captureAuthSession()
    expect(textHistory({ name, reference: fileId }, session)).toBeDefined()
    for (const reference of ["temp-file", "artifact:123abc", "../next", "", "/file", "file with space"]) {
      expect(textHistory({ name, reference }, session)).toBeUndefined()
    }
    expect(textHistory({ name: "Acta.docx", reference: fileId }, session)).toBeUndefined()
  })

  it("confirms a coherent version only after re-reading the exact bytes, with BOM and mixed newlines", async () => {
    const bytes = new TextEncoder().encode(content.replace("sur", "norte"))
    const doc = editText("md", bytes.buffer)
    const blob = await doc.save(new Map([[0, doc.blocks[0].text.replace("norte", "sur")]]))
    expect(decodeText(await blob.arrayBuffer())).toEqual(content)
    const { library, calls, signal } = setup(json(list), json(reply, 201), json(read))
    expect(await library.list(signal)).toEqual({ versions: [row], truncated: false, latestVersion: 3 })
    expect(await library.save(change, signal)).toEqual(row)
    expect(calls).toEqual([
      { method: "GET", url: "files/file-fixture/text-versions" },
      { method: "POST", url: "files/file-fixture/edit", body: change },
      { method: "GET", url: "files/file-fixture/versions/" + row.id + "/content" },
    ])
    expect(decodeText(bytes.buffer)).toContain("norte")
  })

  it("uses a GET receipt and exact content on lost acknowledgement, even for a version outside the list", async () => {
    const { library, calls, signal } = setup(Error("lost response"), json({
      ...receipt, latestVersion: 35, truncated: true,
      versions: Array.from({ length: 30 }, (_, index) => ({ ...row, id: "legacy" + index, version: 35 - index })),
    }), json(read))
    await expect(library.save(change, signal)).rejects.toThrow()
    expect((await library.check(change, signal)).receipt).toEqual(row)
    expect(calls.map(call => call.method)).toEqual(["POST", "GET", "GET"])
    expect(calls[1].url).toBe("files/file-fixture/text-versions?requestId=" + requestId)
    expect(calls[1].url).not.toContain("Estudio")
  })

  it.each([401, 403, 409, 413, 429, 500, 502, 503, 504])("does not repeat a write on HTTP %i", async status => {
    const { library, calls, signal } = setup(json({}, status), json(reply, 201), json(read))
    await expect(library.save(change, signal)).rejects.toMatchObject({
      code: status === 409 ? "conflict" : status === 413 ? "size" : status >= 500 ? "unknown" : "rejected",
    })
    expect(calls.map(call => call.method)).toEqual(["POST"])
  })

  it.each([
    [json({ ...reply, fileId: "other" })],
    [json({ ...reply, requestId: "unexpected" })],
    [json({ ...reply, version: { ...row, id: "legacy" } })],
    [json({ ...reply, version: { ...row, version: 2 } })],
    [json(reply), json({ ...read, fileId: "other" })],
    [json(reply), json({ fileId, version: { ...row, version: 7, content } })],
    [json(reply), json({ fileId, version: { ...row, id: "other", content } })],
    [json(reply), json({ fileId, version: { ...row, content: content.trim() } })],
    [json(reply), json({ fileId, version: { ...row, content: content.replace(/\r/g, "") } })],
    [json(reply), json({}, 404)],
  ])("never marks incorrect evidence as saved (%#)", async (...steps) => {
    const { library, calls, signal } = setup(...steps)
    await expect(library.save(change, signal)).rejects.toMatchObject({ code: "unknown" })
    expect(calls.filter(c => c.method === "POST")).toHaveLength(1)
  })

  it.each([
    { ...receipt, requestId: "wrong" },
    { ...receipt, fileId: "wrong" },
    { ...receipt, receipt: null },
    { ...receipt, versions: [{ ...row, id: "other" }] },
    { ...receipt, versions: [{ ...row, version: 2 }] },
    { ...receipt, latestVersion: 2, versions: [] },
  ])("does not trust unrelated or missing receipts (%#)", async data => {
    const { library, calls, signal } = setup(json(data), json(read))
    await expect(library.check(change, signal)).rejects.toThrow()
    expect(calls.every(call => call.method === "GET")).toBe(true)
  })

  it("checks UTF-8 bytes of the complete JSON without truncating content", async () => {
    const total = 1_048_576
    const prefix = 'á\n"'.repeat(100_000)
    const exact = prefix + "x".repeat(total - Buffer.byteLength(JSON.stringify({ ...change, content: prefix })))
    const { library, calls, signal } = setup(json(reply), json({ fileId, version: { ...row, content: exact } }))
    await expect(library.save({ ...change, content: exact + "!" }, signal)).rejects.toMatchObject({ code: "size" })
    for (const invalid of [
      { content: "\ufeff \t " }, { requestId: "bad" }, { expectedVersion: -1 }, { content: "A\0B" }, { content: "\ud800" },
    ]) await expect(library.save({ ...change, ...invalid }, signal)).rejects.toThrow()
    expect(calls).toEqual([])
    expect(await library.save({ ...change, content: exact }, signal)).toEqual(row)
    expect(Buffer.byteLength(JSON.stringify(calls[0].body))).toBe(total)
  })

  it("invalidates stale callbacks and pre-dispatch writes when the session changes", async () => {
    const { library, calls, signal } = setup(() => { invalidateAuthSession(); return json(list) })
    await expect(library.list(signal)).rejects.toThrow()
    await expect(library.save(change, signal)).rejects.toThrow()
    expect(calls.map(call => call.method)).toEqual(["GET"])
  })

  it("rejects oversized, partial or unordered listings and never follows an unsafe version id", async () => {
    const bad = [
      json({ ...list, versions: [{ ...row, id: "../file" }] }),
      json({ ...list, versions: [row, row] }),
      json({ ...list, latestVersion: 2 }),
      json({ ...list, truncated: "false" }),
      json({ ...list, versions: [row, { ...row, id: "later", version: 4 }] }),
      json({ ...list, padding: "x".repeat(101_000) }),
      Response.json(list, { headers: { "content-range": "bytes 0-129/200" } }),
      new Response(JSON.stringify(list), { headers: { "content-type": "text/html" } }),
    ]
    const { library, calls, signal } = setup(...bad)
    for (const _ of bad) await expect(library.list(signal)).rejects.toThrow()
    await expect(library.read({ ...row, id: "../owner" }, signal)).rejects.toThrow()
    expect(calls).toHaveLength(bad.length)
  })

  it("cancels a stalled history stream on close", async () => {
    let cancelled = false
    let started!: () => void
    const opening = new Promise<void>(r => { started = r })
    const stream = new ReadableStream({
      pull() { started() },
      cancel() { cancelled = true },
    })
    const { library, controller, signal } = setup(new Response(stream, { headers: { "content-type": "application/json" } }))
    const job = library.list(signal)
    await opening
    await new Promise(resolve => setTimeout(resolve, 0))
    controller.abort()
    await expect(job).rejects.toThrow()
    expect(cancelled).toBe(true)
  })
})

describe("plain text to Word", () => {
  it("keeps literals, spacing, empty paragraphs, accents and tabs", async () => {
    const blob = await plainTextToDocxBlob("# literal\r\n\r\n   **sin formato**\t€\n- [x] acción")
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const xml = await zip.file("word/document.xml")!.async("string")
    expect(xml.match(/<w:p>/g)).toHaveLength(4)
    for (const literal of ["# literal", "   **sin formato**", "<w:tab", "€", "- [x] acción"]) expect(xml).toContain(literal)
    expect(xml).not.toContain("Heading1")
  })
  it.each([" ", "ab\0d", "\t".repeat(12_001) + "x", "\n".repeat(12_001) + "x"])("stops before unsafe or excessive output (%#)", async content => {
    await expect(plainTextToDocxBlob(content)).rejects.toThrow()
  })
})
