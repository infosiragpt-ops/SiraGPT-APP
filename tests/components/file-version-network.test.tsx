import * as React from "react"
import { NextIntlClientProvider } from "next-intl"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { toast } from "sonner"
import { FileVersionHistoryDialog } from "@/components/doc/file-version-history-dialog"
import { authenticatedFetch } from "@/lib/authenticated-fetch"
import es from "@/messages/es.json"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// No mock of apiClient. The real dialog and transport must agree on when
// POST becomes uncertain and which receipt can confirm the original action.
it("recovers a half-read 201 by exact receipt GET without repeating the restore", async () => {
  vi.useFakeTimers()
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  vi.spyOn(toast, "success").mockReturnValue("ok")
  vi.spyOn(toast, "error").mockReturnValue("err")
  const source = {
    id: "row1", version: 1, filename: "Notas.docx", createdAt: "2026-01-02T00:00:00Z",
    validationPassed: true, artifactId: "aa11bb22cc33dd44", downloadUrl: "/api/agent/artifact/aa11bb22cc33dd44",
  }
  const current = { ...source, id: "row2", version: 2,
    artifactId: "a111222233334444", downloadUrl: "/api/agent/artifact/a111222233334444" }
  const restored = { ...source, id: "row3", version: 3 }
  const http = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ fileId: "notes", latestVersion: 2, versions: [current, source] }))
    .mockImplementationOnce(async (_, init) => new Response(new ReadableStream({
      start(writer) {
        writer.enqueue(new TextEncoder().encode('{"version":'))
        init?.signal?.addEventListener("abort", () => writer.error(new DOMException("timeout", "AbortError")), { once: true })
      },
    }), { status: 201, headers: { "Content-Type": "application/json" } }))
    .mockResolvedValueOnce(Response.json({
      fileId: "notes", latestVersion: 3, versions: [restored, current, source],
      restoreReceipt: { versionId: restored.id, sourceVersionId: source.id },
    }))
  vi.stubGlobal("fetch", http)
  const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  render(<NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
    <FileVersionHistoryDialog fileId="notes" chatId="mine" open onOpenChange={vi.fn()} />
  </NextIntlClientProvider>)
  await tick(0)
  const restore = screen.getByRole("button", { name: "Restaurar versión 1" })
  fireEvent.click(restore)
  await tick(29_999)
  expect(http).toHaveBeenCalledTimes(2)
  expect(restore).toBeDisabled()
  expect(toast.success).not.toHaveBeenCalled()
  await tick(2)
  const request = JSON.parse(String(http.mock.calls[1][1]?.body))
  expect(request).toEqual({ expectedVersion: 2, requestId: expect.any(String) })
  expect(http.mock.calls.map(([url, init]) => [init?.method || "GET", String(url).split("/files/")[1]])).toEqual([
    ["GET", "notes/versions"],
    ["POST", "notes/versions/row1/restore"],
    ["GET", "notes/versions?restoreRequestId=" + request.requestId],
  ])
  expect(toast.error).not.toHaveBeenCalled()
  expect(toast.success).toHaveBeenCalledOnce()
  expect(screen.getByRole("button", { name: "Restaurar versión 3" })).toBeEnabled()
})
