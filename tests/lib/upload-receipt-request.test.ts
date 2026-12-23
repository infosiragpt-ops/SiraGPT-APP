import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { apiClient } from "@/lib/api"
import { authenticatedFetch } from "@/lib/authenticated-fetch"

const intent = { key: "upload-22b14b52-aa06-4147-9621-ec4b263eb728-1", chatId: "ensayo-ñ" }
const file = () => [new File(["hola"], "Notas.txt", { type: "text/plain" })] as unknown as FileList
const ready = { receiptStatus: "ready", files: [{ index: 0, id: "new", success: true }] }
const fetchReceipt = vi.fn(async (_url: RequestInfo | URL, _request?: RequestInit) => Response.json(ready))
let sent: FormData[]
let status: number
let headers: Headers

beforeEach(() => {
  sent = []
  status = 200
  headers = new Headers()
  fetchReceipt.mockClear()
  vi.stubGlobal("fetch", fetchReceipt)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  vi.stubGlobal("XMLHttpRequest", class {
    onload!: () => void
    onerror!: () => void
    onloadend?: () => void
    status = status
    responseText = JSON.stringify(ready)
    open(method: string, url: string) {
      expect(method).toBe("POST")
      expect(url).toMatch(/\/files\/upload$/)
    }
    setRequestHeader(name: string, value: string) { headers.set(name, value) }
    send(data: FormData) {
      sent.push(data)
      if (this.status === 0) this.onerror()
      else this.onload()
      this.onloadend?.()
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const submit = () => apiClient.uploadFiles(file(), {
  idempotencyKey: intent.key, uploadReceipt: { chatId: intent.chatId }, asyncProcessing: true,
})

it("carries the same upload intent on multipart and a single no-store receipt GET", async () => {
  expect(await submit()).toEqual(ready)
  expect(sent).toHaveLength(1)
  expect(sent[0].get("uploadReceipt")).toBe("1")
  expect(sent[0].get("asyncProcessing")).toBe("1")
  expect(sent[0].get("chatId")).toBe(intent.chatId)
  expect(sent[0].getAll("files")).toHaveLength(1)
  expect(headers.get("Idempotency-Key")).toBe(intent.key)
  expect(headers.has("Content-Type")).toBe(false)
  expect(await apiClient.getUploadReceipt(intent, new AbortController().signal)).toEqual(ready)
  expect(fetchReceipt).toHaveBeenCalledOnce()
  const [path, options] = fetchReceipt.mock.calls[0]
  const url = new URL(String(path), "https://example.test")
  expect(url.pathname).toMatch(/\/files\/upload\/receipt$/)
  expect(Object.fromEntries(url.searchParams)).toEqual({ chatId: intent.chatId })
  expect(new Headers(options?.headers).get("Idempotency-Key")).toBe(intent.key)
  expect(options).toMatchObject({ method: "GET", cache: "no-store", redirect: "error" })
  expect(options?.body).toBeUndefined()
  expect(sent).toHaveLength(1)
})

it("keeps legacy multipart payloads unchanged without explicit opt-in", async () => {
  await apiClient.uploadFiles(file(), { asyncProcessing: true })
  expect(sent[0].has("uploadReceipt")).toBe(false)
  expect(sent[0].has("chatId")).toBe(false)
  expect(headers.has("Idempotency-Key")).toBe(false)
})

it.each([0, 408, 409, 502, 503, 504, 400, 403, 413, 429])("classifies ambiguous acknowledgement %i without a POST retry", async code => {
  status = code
  await expect(submit()).rejects.toMatchObject({ uploadUnconfirmed: [0, 408, 409, 502, 503, 504].includes(code) })
  expect(sent).toHaveLength(1)
  expect(fetchReceipt).not.toHaveBeenCalled()
})

it("never falls back to another dispatch on an unavailable check or an aborted visit", async () => {
  const abort = new AbortController()
  fetchReceipt.mockResolvedValueOnce(Response.json({ receiptStatus: "unavailable" }, { status: 503 }))
  await expect(apiClient.getUploadReceipt({ key: intent.key }, abort.signal)).rejects.toMatchObject({ status: 503 })
  expect(String(fetchReceipt.mock.calls[0][0])).toMatch(/\/upload\/receipt$/)
  abort.abort()
  await expect(apiClient.getUploadReceipt(intent, abort.signal)).rejects.toMatchObject({ name: "AbortError" })
  expect(fetchReceipt).toHaveBeenCalledOnce()
  expect(sent).toHaveLength(0)
})
