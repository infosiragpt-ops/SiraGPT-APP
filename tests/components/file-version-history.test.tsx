import * as React from "react"
import { NextIntlClientProvider } from "next-intl"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { toast } from "sonner"
import { FileVersionHistoryDialog } from "@/components/doc/file-version-history-dialog"
import type { FileVersionRecord } from "@/lib/api"
import es from "@/messages/es.json"

// Exercise the real dialog with deferred calls at the apiClient boundary.
// These counts are logical API calls; transport retries are tested separately.
type History = {
  fileId: string
  latestVersion: number
  versions: FileVersionRecord[]
  restoreReceipt?: { versionId: string; sourceVersionId: string } | null
}
type Restore = { expectedVersion: number; requestId: string }
type Result = { sourceVersion: number; version: FileVersionRecord; reused?: boolean }
const api = vi.hoisted(() => ({
  getFileVersions: vi.fn<(file: string, requestId?: string) => Promise<History>>(),
  restoreFileVersion: vi.fn<(file: string, source: string, body: Restore) => Promise<Result>>(),
}))
vi.mock("@/lib/api", () => ({ default: api }))

const file = "file-a"
const chat = "chat-a"
const onOpenChange = vi.fn()
const source: FileVersionRecord = {
  id: "version-2", version: 2, filename: "Estudio.docx", createdAt: "2026-01-02T00:00:00Z",
  validationPassed: true, downloadUrl: "/api/agent/artifact/ace0123456789abc",
}
const textOnly = { ...source, id: "version-5", version: 5, filename: "Manual.txt", downloadUrl: null }
const initial: History = { fileId: file, latestVersion: 5, versions: [textOnly, source] }
const restored = { ...source, id: "version-6", version: 6, summary: "Copia recuperada de la versión 2" }
const result: Result = { sourceVersion: 2, version: restored }
const receipt = { sourceVersionId: source.id, versionId: restored.id }
const saved: History = { fileId: file, latestVersion: 6, versions: [restored, ...initial.versions], restoreReceipt: receipt }
const other = { ...source, id: "version-b", version: 7, filename: "Registro nuevo.docx",
  downloadUrl: "/api/agent/artifact/bce0123456789abc" }

function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, finish: (value: T) => act(async () => { resolve(value); await promise }) }
}

function dialog(fileId = file, chatId = chat) {
  const props = { fileId, chatId, open: true, onOpenChange }
  return <NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
    <FileVersionHistoryDialog {...props} />
  </NextIntlClientProvider>
}

function write(index = 0, expectedVersion = 5) {
  expect(api.restoreFileVersion).toHaveBeenCalledTimes(index + 1)
  const [ownerFile, versionId, body] = api.restoreFileVersion.mock.calls[index]
  expect([ownerFile, versionId]).toEqual([file, source.id])
  expect(body).toEqual({ expectedVersion, requestId: expect.any(String) })
  expect(body.requestId.trim()).not.toBe("")
  return body.requestId
}

async function restore() {
  const action = await screen.findByRole("button", { name: "Restaurar versión 2" })
  await act(async () => { fireEvent.click(action) })
  return action
}

function expectReceiptRead() {
  expect(api.getFileVersions).toHaveBeenCalledTimes(2)
  expect(api.getFileVersions.mock.calls[1]).toEqual([file, write()])
  expect(toast.success).not.toHaveBeenCalled()
}

function expectUnconfirmed() {
  expect(toast.success).not.toHaveBeenCalled()
  expect(vi.mocked(toast.error).mock.calls.length + vi.mocked(toast.warning).mock.calls.length).toBeGreaterThan(0)
  expect(api.restoreFileVersion).toHaveBeenCalledOnce()
}

beforeEach(() => {
  api.getFileVersions.mockReset().mockResolvedValue(initial)
  api.restoreFileVersion.mockReset()
  vi.spyOn(toast, "success").mockReturnValue("ok")
  vi.spyOn(toast, "error").mockReturnValue("error")
  vi.spyOn(toast, "warning").mockReturnValue("warning")
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("No network in this test")))
})
afterEach(() => {
  cleanup()
  const request = globalThis.fetch
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(request).not.toHaveBeenCalled()
})

describe("File version history in chat", () => {
  it("distinguishes the last saved version from the active chat copy and excludes text-only rows", async () => {
    render(dialog())
    await screen.findByText(textOnly.filename)
    expect(screen.getByText("Última guardada")).toBeInTheDocument()
    expect(screen.getByRole("dialog")).toHaveTextContent("La copia activa del chat y el original no cambian")
    expect(screen.queryByText("Actual")).toBeNull()
    expect(screen.queryByRole("button", { name: "Descargar versión 5" })).toBeNull()
    const manual = screen.queryByRole("button", { name: "Restaurar versión 5" })
    if (manual) expect(manual).toBeDisabled()
    expect(screen.getByRole("button", { name: "Restaurar versión 2" })).toBeEnabled()
    expect(api.restoreFileVersion).not.toHaveBeenCalled()
  })

  it("uses the latest revision, including manual saves, and ignores double clicks", async () => {
    const ack = pending<Result>()
    api.restoreFileVersion.mockReturnValueOnce(ack.promise)
    api.getFileVersions.mockResolvedValueOnce(initial).mockResolvedValue(saved)
    render(dialog())
    const action = await restore()
    fireEvent.click(action)
    expect(api.restoreFileVersion).toHaveBeenCalledOnce()
    write()
    expect(toast.success).not.toHaveBeenCalled()
    await ack.finish(result)
    expect(await screen.findByRole("button", { name: "Descargar versión 6" })).toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledOnce()
    expect(api.restoreFileVersion).toHaveBeenCalledOnce()
  })

  it.each(["network", "503"])("checks the exact receipt on %s and never posts the restore again", async kind => {
    const check = pending<History>()
    api.restoreFileVersion.mockRejectedValueOnce(kind === "network" ? new Error("lost") : Object.assign(new Error("lost"), { status: 503 }))
    api.getFileVersions.mockResolvedValueOnce(initial).mockReturnValueOnce(check.promise)
    render(dialog())
    await restore()
    expectReceiptRead()
    await check.finish(saved)
    expect(toast.success).toHaveBeenCalledOnce()
    expect(screen.getByRole("button", { name: "Descargar versión 6" })).toBeInTheDocument()
    expect(api.restoreFileVersion).toHaveBeenCalledOnce()
  })

  it.each([
    ["no receipt despite a newer head", { ...saved, restoreReceipt: null }],
    ["another source", { ...saved, restoreReceipt: { ...receipt, sourceVersionId: "different" } }],
    ["another receipt target", { ...saved, restoreReceipt: { ...receipt, versionId: "different" } }],
    ["missing version", { ...saved, versions: initial.versions }],
    ["another file", { ...saved, fileId: "file-b" }],
    ["an unexpected ordinal", { ...saved, latestVersion: 7, versions: [{ ...restored, version: 7 }] }],
    ["no validation", { ...saved, versions: [{ ...restored, validationPassed: false }] }],
    ["a different download", { ...saved, versions: [{ ...restored, downloadUrl: other.downloadUrl }] }],
  ] satisfies [string, History][])("does not confirm an ambiguous restore with %s", async (_, history) => {
    const check = pending<History>()
    api.getFileVersions.mockResolvedValueOnce(initial).mockReturnValueOnce(check.promise)
    api.restoreFileVersion.mockRejectedValueOnce(new Error("lost"))
    render(dialog())
    await restore()
    expectReceiptRead()
    await check.finish(history)
    expectUnconfirmed()
  })

  it("does not retry the restore if the receipt lookup also fails", async () => {
    api.restoreFileVersion.mockRejectedValueOnce(new Error("lost"))
    api.getFileVersions.mockResolvedValueOnce(initial).mockRejectedValueOnce(new Error("no receipt"))
    render(dialog())
    await restore()
    expectReceiptRead()
    expectUnconfirmed()
  })

  it("refreshes a 409 conflict without announcing success or restoring again until a fresh click", async () => {
    const conflict = Object.assign(new Error("conflict"), { status: 409, code: "VERSION_CONFLICT", errorData: { code: "VERSION_CONFLICT" } })
    api.restoreFileVersion.mockRejectedValueOnce(conflict).mockReturnValueOnce(pending<Result>().promise)
    api.getFileVersions.mockResolvedValueOnce(initial).mockResolvedValue({ fileId: file, latestVersion: 7, versions: [other, source] })
    render(dialog())
    await restore()
    await screen.findByText(other.filename)
    expectUnconfirmed()
    const first = write()
    await restore()
    expect(api.restoreFileVersion).toHaveBeenCalledTimes(2)
    expect(write(1, 7)).not.toBe(first)
  })

  it("retires stale actions when the list after a conflict is a malformed 200, then recovers by reading", async () => {
    const conflict = Object.assign(new Error("conflict"), { status: 409, code: "VERSION_CONFLICT", errorData: { code: "VERSION_CONFLICT" } })
    api.restoreFileVersion.mockRejectedValueOnce(conflict)
    api.getFileVersions.mockResolvedValueOnce(initial)
      // Well-formed JSON, but two different ordinals have the same record id.
      .mockResolvedValueOnce({ fileId: file, latestVersion: 7, versions: [other, { ...other, version: 6 }, source] })
      .mockResolvedValueOnce({ fileId: file, latestVersion: 7, versions: [other, source] })
    render(dialog())
    await restore()
    expectUnconfirmed()
    expect(api.getFileVersions).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(textOnly.filename)).toBeNull()
    expect(screen.queryByRole("button", { name: "Restaurar versión 2" })).toBeNull()
    expect(screen.getByRole("status")).toHaveTextContent("No se pudo consultar el historial de este archivo.")
    fireEvent.click(screen.getByRole("button", { name: "Consultar historial" }))
    await screen.findByText(other.filename)
    expect(screen.getByRole("button", { name: "Restaurar versión 2" })).toBeEnabled()
    expect(api.getFileVersions).toHaveBeenCalledTimes(3)
    expect(api.restoreFileVersion).toHaveBeenCalledOnce()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it("uses the same request id for a manual status check and confirms a late receipt without another restore", async () => {
    const lookup = pending<History>()
    api.restoreFileVersion.mockRejectedValueOnce(new Error("lost"))
    api.getFileVersions.mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({ ...initial, restoreReceipt: null })
      .mockReturnValueOnce(lookup.promise)
    render(dialog())
    await restore()
    expectReceiptRead()
    expectUnconfirmed()
    expect(screen.getByRole("button", { name: "Restaurar versión 2" })).toBeDisabled()
    fireEvent.click(screen.getByRole("button", { name: "Consultar historial" }))
    expect(api.getFileVersions.mock.calls[2]).toEqual([file, write()])
    expect(toast.success).not.toHaveBeenCalled()
    await lookup.finish(saved)
    expect(toast.success).toHaveBeenCalledOnce()
    expect(screen.getByRole("button", { name: "Descargar versión 6" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Restaurar versión 2" })).toBeEnabled()
    expect(api.restoreFileVersion).toHaveBeenCalledOnce()
  })

  it.each(["file", "chat"])("ignores a late POST after changing %s", async change => {
    const ack = pending<Result>()
    api.restoreFileVersion.mockReturnValueOnce(ack.promise)
    const view = render(dialog())
    await restore()
    expect(api.restoreFileVersion).toHaveBeenCalledOnce()
    const nextFile = change === "file" ? "file-b" : file
    api.getFileVersions.mockResolvedValue({ fileId: nextFile, latestVersion: 7, versions: [other] })
    view.rerender(dialog(nextFile, change === "chat" ? "chat-b" : chat))
    await screen.findByText(other.filename)
    const reads = api.getFileVersions.mock.calls.length
    await ack.finish(result)
    expect(api.getFileVersions).toHaveBeenCalledTimes(reads)
    expect(screen.getByText(other.filename)).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
    expect(api.restoreFileVersion).toHaveBeenCalledOnce()
  })

  it.each(["file", "chat"])("ignores a late receipt after a %s change and return to the initial view", async change => {
    const check = pending<History>()
    api.restoreFileVersion.mockRejectedValueOnce(new Error("lost"))
    api.getFileVersions.mockResolvedValueOnce(initial).mockReturnValueOnce(check.promise)
    const view = render(dialog())
    await restore()
    expectReceiptRead()
    const nextFile = change === "file" ? "file-b" : file
    api.getFileVersions.mockResolvedValueOnce({ fileId: nextFile, latestVersion: 7, versions: [other] })
    view.rerender(dialog(nextFile, change === "chat" ? "chat-b" : chat))
    await screen.findByText(other.filename)
    view.rerender(dialog())
    await screen.findByText(textOnly.filename)
    await check.finish(saved)
    expect(screen.queryByRole("button", { name: "Descargar versión 6" })).toBeNull()
    expect(toast.success).not.toHaveBeenCalled()
    expect(api.restoreFileVersion).toHaveBeenCalledOnce()
  })
})
