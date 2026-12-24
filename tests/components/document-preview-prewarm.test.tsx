import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { prewarmUnifiedDocumentPreview } from "@/components/viewers/UnifiedDocumentViewer"

vi.mock("next/dynamic", () => ({ default: () => () => null }))
vi.mock("docx-preview", () => ({ renderAsync: vi.fn() }))
vi.mock("react-pdf", () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: () => null,
  Page: () => null,
}))

let sequence = 0
let fetchBytes: ReturnType<typeof vi.fn<typeof fetch>>
let readBytes: ReturnType<typeof vi.fn<() => Promise<ArrayBuffer>>>

beforeEach(() => {
  localStorage.setItem("auth-token", "synthetic-preview-token")
  // These tests exercise transport and cache selection, not file parsing.
  readBytes = vi.fn(async () => new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer)
  fetchBytes = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: readBytes }) as unknown as Response)
  vi.stubGlobal("fetch", fetchBytes)
})

afterEach(() => {
  localStorage.removeItem("auth-token")
  vi.unstubAllGlobals()
})

function source(name: string, mimeType?: string) {
  const id = `prewarm-fixture-${sequence++}`
  return { id, name, mimeType, url: `http://localhost:5000/api/files/${id}/download` }
}

describe("UnifiedDocumentViewer preview prewarming", () => {
  it.each([
    ["presupuesto.xlsx", "application/octet-stream"],
    ["presupuesto", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ])("warms the original workbook once without requesting PDF conversion: %s", async (name, mimeType) => {
    const attachment = source(name, mimeType)
    prewarmUnifiedDocumentPreview(attachment)
    await vi.waitFor(() => expect(readBytes).toHaveBeenCalled())
    await readBytes.mock.results[0].value

    expect(fetchBytes).toHaveBeenCalledTimes(1)
    expect(String(fetchBytes.mock.calls[0][0])).toBe(attachment.url)
    const request = fetchBytes.mock.calls[0][1]
    expect(request?.credentials).toBe("include")
    expect(new Headers(request?.headers).get("Authorization")).toBe("Bearer synthetic-preview-token")

    prewarmUnifiedDocumentPreview(attachment)
    await Promise.resolve()
    expect(fetchBytes).toHaveBeenCalledTimes(1)
  })

  it.each(["tesis.docx", "defensa.pptx"])("keeps PDF conversion and original bytes available for %s", async (name) => {
    const attachment = source(name)
    prewarmUnifiedDocumentPreview(attachment)
    await vi.waitFor(() => expect(readBytes).toHaveBeenCalledTimes(2))
    await Promise.all(readBytes.mock.results.map(result => result.value))

    const paths = fetchBytes.mock.calls.map(([input]) => new URL(String(input), window.location.href).pathname)
    expect(paths).toContain(`/api/files/${attachment.id}/render`)
    expect(paths).toContain(`/api/files/${attachment.id}/download`)
    expect(fetchBytes).toHaveBeenCalledTimes(2)
  })
})

describe("private preview identity", () => {
  it("does not treat a repeated name or temporary id as a reference to the same local bytes", async () => {
    const name = "Informe.pdf"
    const first = { arrayBuffer: vi.fn(async () => new Uint8Array([1]).buffer) } as unknown as File
    const next = { arrayBuffer: vi.fn(async () => new Uint8Array([2]).buffer) } as unknown as File
    prewarmUnifiedDocumentPreview({ name, file: first })
    await vi.waitFor(() => expect(first.arrayBuffer).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    prewarmUnifiedDocumentPreview({ name, file: next })
    await vi.waitFor(() => expect(next.arrayBuffer).toHaveBeenCalledTimes(1))
    prewarmUnifiedDocumentPreview({ name, file: next })
    await Promise.resolve()
    expect(next.arrayBuffer).toHaveBeenCalledTimes(1)
    expect(fetchBytes).not.toHaveBeenCalled()
  })

  it("drops original and derived bytes on a new session, even if storage has not changed", async () => {
    const item = source("Informe.docx")
    prewarmUnifiedDocumentPreview(item)
    await vi.waitFor(() => expect(readBytes).toHaveBeenCalledTimes(2))
    prewarmUnifiedDocumentPreview(item)
    await Promise.resolve()
    expect(fetchBytes).toHaveBeenCalledTimes(2)
    invalidateAuthSession()
    prewarmUnifiedDocumentPreview(item)
    await vi.waitFor(() => expect(readBytes).toHaveBeenCalledTimes(4))
    for (const [, options] of fetchBytes.mock.calls) expect(options?.cache).toBe("no-store")
  })

  it("does not join a previous account's in-flight conversion", async () => {
    const item = source("Plan.pptx")
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    fetchBytes.mockImplementation(async () => {
      await wait
      return { ok: true, status: 200, arrayBuffer: readBytes } as unknown as Response
    })
    prewarmUnifiedDocumentPreview(item)
    await vi.waitFor(() => expect(fetchBytes).toHaveBeenCalledTimes(2))
    localStorage.setItem("auth-token", "different-fixture")
    prewarmUnifiedDocumentPreview(item)
    try {
      await vi.waitFor(() => expect(fetchBytes).toHaveBeenCalledTimes(4))
      const headers = fetchBytes.mock.calls.slice(2).map(([, init]) => new Headers(init?.headers).get("Authorization"))
      expect(headers).toEqual(["Bearer different-fixture", "Bearer different-fixture"])
    } finally { release() }
  })
})
