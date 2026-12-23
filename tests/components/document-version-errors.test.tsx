import * as React from "react"
import { NextIntlClientProvider } from "next-intl"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { toast } from "sonner"
import { DocArtifactDisplay } from "@/components/doc/doc-artifact-display"
import { AgenticStepsRenderer } from "@/components/agentic-steps"
import { FileVersionHistoryDialog } from "@/components/doc/file-version-history-dialog"
import { DocumentPreview } from "@/components/document-preview"
import { ServerConvertedPdfRenderer } from "@/components/viewers/UnifiedDocumentViewer"
import DocumentStudio from "@/components/chat/document-studio"
import { initialAgentState } from "@/lib/agent-task-service"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import apiClient from "@/lib/api"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

vi.mock("next/dynamic", () => ({ default: () => () => null }))
vi.mock("docx-preview", () => ({ renderAsync: vi.fn() }))
vi.mock("react-pdf", () => ({ pdfjs: { GlobalWorkerOptions: {} }, Document: () => null, Page: () => null }))

const artifactId = "abcdef1234567890"
const filename = "Copia.docx"
const url = "/api/agent/artifact/" + artifactId
const target = { url, filename, artifactId }
const http = vi.fn<typeof fetch>()
const refusal = (code = "DOCUMENT_VERSION_INVALID", status = 409) =>
  Response.json({ error: "private storage detail", code }, { status })

function show(view: React.ReactNode, english = false) {
  return render(<NextIntlClientProvider locale={english ? "en" : "es"} timeZone="UTC" messages={english ? en : es}>
    {view}
  </NextIntlClientProvider>)
}

beforeEach(() => {
  invalidateAuthSession()
  localStorage.setItem("auth-token", "synthetic-preview")
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("fetch", http.mockReset().mockImplementation(async () => refusal()))
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
  vi.spyOn(toast, "error").mockImplementation(() => "notice")
  vi.spyOn(toast, "success").mockImplementation(() => "success")
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  invalidateAuthSession()
})

describe("verified document versions", () => {
  const proof = { passed: true, inputSha256: "1".repeat(64), outputSha256: "2".repeat(64),
    documentEdit: { sourceFileId: "upload", parentArtifactId: "deadbeef01234567", sourceFilename: "Previo.docx" } }
  const direct = { ...target, type: "doc", format: "docx", validation: proof }

  it.each(["direct", "agent", "pdf"])("checks history only on demand and retires the %s dialog on chat change", async kind => {
    const read = vi.spyOn(apiClient, "getFileVersions").mockResolvedValue({
      fileId: "upload", latestVersion: 2, versions: [
        { id: "version-2", version: 2, filename, downloadUrl: url, createdAt: "2026-03-01T00:00:00Z", validationPassed: true },
        { id: "version-1", version: 1, filename, downloadUrl: "/api/agent/artifact/123abc", createdAt: "2026-02-01T00:00:00Z", validationPassed: true },
      ],
    })
    const view = (chatId: string) => <NextIntlClientProvider locale="es" timeZone="UTC" messages={es}>
      {kind === "agent" ? <AgenticStepsRenderer chatId={chatId} state={{ ...initialAgentState, done: true, artifacts: [
        { id: artifactId, sourceFileId: "upload", filename, format: "docx", mime: "application/octet-stream", sizeBytes: 256, downloadUrl: url },
      ] }} /> : <DocArtifactDisplay chatId={chatId} files={[kind === "pdf"
        ? { ...direct, filename: "Notas.pdf", format: "pdf" } : direct]} onDocumentPreview={vi.fn()} />}
    </NextIntlClientProvider>
    const { rerender } = render(view("active"))
    const open = screen.getByRole("button", { name: /^Historial de versiones/ })
    expect(open).toHaveAttribute("aria-haspopup", "dialog")
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(open)
    expect(await screen.findByText(es.studio.versionsThis)).toBeVisible()
    expect(read).toHaveBeenCalledOnce()
    expect(read.mock.calls[0][0]).toBe("upload")
    expect(screen.getByRole("button", { name: "Restaurar versión 1" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Descargar versión 1" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Restaurar versión 2" })).toBeEnabled()
    expect(http).not.toHaveBeenCalled()
    rerender(view("other"))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(read).toHaveBeenCalledOnce()
  })

  it.each(["direct", "agent"])("opens the chosen %s revision in the existing viewer without changing the active card", async kind => {
    const preview = vi.fn()
    const firstId = "deadbeef01234567"
    const originalUrl = "/api/agent/artifact/" + firstId
    const first = { id: "version-1", version: 1, filename: "Previo.docx", artifactId: firstId, downloadUrl: originalUrl,
      createdAt: "2026-02-01T00:00:00Z", validationPassed: true }
    const read = vi.spyOn(apiClient, "getFileVersions").mockResolvedValue({
      fileId: "upload", latestVersion: 4, versions: [
        { ...first, version: 4, id: "version-4", artifactId, downloadUrl: url, filename },
        { ...first, version: 3, id: "version-3", artifactId: undefined },
        { ...first, version: 2, id: "version-2", artifactId, downloadUrl: originalUrl },
        first,
      ],
    })
    const restore = vi.spyOn(apiClient, "restoreFileVersion")
    show(kind === "direct" ? <DocArtifactDisplay files={[direct]} onDocumentPreview={preview} />
      : <AgenticStepsRenderer state={{ ...initialAgentState, done: true, artifacts: [
        { id: artifactId, sourceFileId: "upload", filename, format: "docx", mime: "application/octet-stream", sizeBytes: 256, downloadUrl: url },
      ] }} onDocumentPreview={preview} />)
    fireEvent.click(screen.getByRole("button", { name: /^Historial de versiones/ }))
    const button = await screen.findByRole("button", { name: "Abrir versión 1" })
    expect(preview).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "Abrir versión 3" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Abrir versión 2" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Descargar versión 2" })).toBeNull()
    fireEvent.click(button)
    expect(preview).toHaveBeenCalledExactlyOnceWith({
      url: originalUrl, downloadUrl: originalUrl, artifactId: firstId, filename: first.filename,
    })
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByText(filename)).toBeVisible()
    expect(read).toHaveBeenCalledOnce()
    expect(restore).not.toHaveBeenCalled()
    expect(http).not.toHaveBeenCalled()
  })

  it("does not infer a version root from a legacy card, artifact, URL, filename or unverified proof", () => {
    show(<DocArtifactDisplay files={[
      { ...direct, validation: undefined, sourceFileId: "upload", fileId: "upload" },
      { ...direct, artifactId: "123abc" },
      { ...direct, validation: { ...proof, documentEdit: { sourceFileId: "../upload" } } },
      { ...direct, validation: { ...proof, documentEdit: { parentArtifactId: artifactId } } },
      { ...direct, validation: { ...proof, outputSha256: proof.inputSha256 } },
      { ...direct, validation: { ...proof, passed: false } },
    ]} />)
    expect(screen.queryByRole("button", { name: /^Historial de versiones/ })).toBeNull()
    expect(http).not.toHaveBeenCalled()
  })

  it.each(["chat", "agent", "history"])("explains a rejected %s download and never saves a substitute", async kind => {
    if (kind === "history") {
      vi.spyOn(apiClient, "getFileVersions").mockResolvedValue({ fileId: "upload", latestVersion: 2, versions: [{
        id: "version", version: 2, filename, downloadUrl: url, createdAt: "2026-03-01T00:00:00Z", validationPassed: true,
      }] })
      show(<FileVersionHistoryDialog fileId="upload" open onOpenChange={vi.fn()} />)
    } else if (kind === "chat") {
      show(<DocArtifactDisplay files={[{ ...target, type: "doc", format: "docx" }]} onDocumentPreview={vi.fn()} />)
    } else {
      show(<AgenticStepsRenderer state={{ ...initialAgentState, done: true, artifacts: [
        { id: artifactId, filename, format: "docx", mime: "application/octet-stream", sizeBytes: 256, downloadUrl: url },
      ] }} />)
    }
    fireEvent.click(await screen.findByRole("button", { name: /^Descargar / }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    const notice = vi.mocked(toast.error).mock.calls[0][0]
    show(notice as React.ReactNode, true)
    expect(screen.getByText(en.studio.errorVersionInvalid)).toBeVisible()
    expect(screen.queryByText(/private storage detail/)).toBeNull()
    expect(toast.success).not.toHaveBeenCalled()
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
    expect(http).toHaveBeenCalledOnce()
  })

  it.each([false, true])("only falls back to the selected DOCX after a conversion error (%s)", async conversion => {
    if (conversion) http.mockResolvedValueOnce(Response.json({ error: "preview unavailable", reason: "private storage detail" }, { status: 409 }))
    show(<DocumentPreview url={target} onClose={vi.fn()} copyAction={{ open: vi.fn(), label: "Editar una copia" }} />)
    expect(await screen.findByText(es.studio.errorVersionInvalid)).toBeVisible()
    expect(http.mock.calls.map(([path]) => new URL(String(path), window.location.origin).pathname))
      .toEqual(conversion ? [url + "/preview.pdf", url] : [url + "/preview.pdf"])
    expect(screen.queryByTestId("preview-edit-copy")).toBeNull()
    expect(screen.queryByText(/private storage detail/)).toBeNull()
  })

  it("never renders the old sheet fallback after an explicit version mismatch", async () => {
    show(<ServerConvertedPdfRenderer a={{ name: "Copia.xlsx", artifactId, url }} previewUrl={url + "/preview.pdf"}
      fallback={<p>Legacy fallback</p>} />)
    expect(await screen.findByText(es.studio.errorVersionInvalid)).toBeVisible()
    expect(screen.queryByText("Legacy fallback")).toBeNull()
    expect(http).toHaveBeenCalledOnce()
  })

  it("still renders the sheet if the PDF converter alone failed", async () => {
    http.mockResolvedValueOnce(Response.json({ error: "preview unavailable", reason: "private storage detail" }, { status: 409 }))
    show(<ServerConvertedPdfRenderer a={{ name: "Copia.xlsx", artifactId, url }} previewUrl={url + "/preview.pdf"}
      fallback={<p>Original worksheet</p>} />)
    expect(await screen.findByText("Original worksheet")).toBeVisible()
    expect(screen.queryByText(/private storage detail/)).toBeNull()
    expect(http).toHaveBeenCalledOnce()
  })

  it("explains the size limit separately and makes no automatic retry", async () => {
    http.mockResolvedValueOnce(refusal("ARTIFACT_SIZE_LIMIT", 413))
    show(<DocumentPreview url={target} onClose={vi.fn()} />, true)
    expect(await screen.findByText(en.studio.errorArtifactLimit)).toBeVisible()
    expect(screen.queryByTestId("document-preview-retry")).toBeNull()
    expect(http).toHaveBeenCalledOnce()
  })

  it("only offers an explicit read retry for an unavailable copy; no retry on invalid bytes", async () => {
    http.mockResolvedValueOnce(refusal("DOCUMENT_VERSION_UNAVAILABLE", 404))
    show(<DocumentStudio start="edit" source={{ reference: "artifact:" + artifactId, name: filename }}
      onAttach={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByRole("alert")).toHaveTextContent(es.studio.errorVersionUnavailable)
    expect(http).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByTestId("studio-start-read"))
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(es.studio.errorVersionInvalid))
    expect(screen.queryByTestId("studio-start-read")).toBeNull()
    expect(http).toHaveBeenCalledTimes(2)
    for (const [path, options] of http.mock.calls) {
      expect(String(path)).toContain(url)
      expect(options?.method).toBe("GET")
    }
  })
})
