import { afterEach, expect, it, vi } from "vitest"
import { UploadReceipts, type UploadIntent } from "@/lib/composer/upload-receipts"

const ok = (index: number, id: string) => ({ success: true, id, index, name: "Lista.txt" })
const complete = { receiptStatus: "ready", files: [ok(0, "first"), ok(1, "second")] }
const lost = () => Object.assign(new Error("connection lost"), { uploadUnconfirmed: true })
const accepted = { receiptStatus: "pending" }
const target = (chatId: string | null = "chat") => {
  const receipts = new UploadReceipts()
  const controller = new AbortController()
  const accept = vi.fn()
  const hold = vi.fn()
  const send = vi.fn(async (_intent: UploadIntent): Promise<unknown> => { throw lost() })
  const read = vi.fn(async (_intent: UploadIntent, _signal: AbortSignal): Promise<unknown> => complete)
  const current = vi.fn(() => true)
  const start = () => receipts.submit({ ids: ["one", "two"], chatId, index: 2, signal: controller.signal,
    current, send, read, accept, hold })
  return { receipts, controller, send, read, current, accept, hold, start, check: (id = "one") => receipts.check(id) }
}

afterEach(() => vi.restoreAllMocks())

it.each([null, "temp-chat-45", "chat"])("recovers one lost upload of like-named parts with the exact original scope (%s)", async chat => {
  const f = target(chat)
  await f.start()
  const [intent] = f.send.mock.calls[0]
  expect(intent.key).toMatch(/^upload-[0-9a-f-]{36}-3$/)
  expect(intent.chatId).toBe(chat === "chat" ? "chat" : undefined)
  expect(f.read).toHaveBeenCalledWith(intent, f.controller.signal)
  expect(f.accept).toHaveBeenCalledWith({ files: complete.files })
  await f.check("two")
  expect(f.read).toHaveBeenCalledTimes(1)
  expect(f.send).toHaveBeenCalledTimes(1)
})

it("does not add the receipt key to the result, and keeps a fresh intention for another selection", async () => {
  const f = target()
  f.send.mockResolvedValueOnce({ files: [{ id: "a" }, { id: "b" }] }).mockResolvedValueOnce(complete)
  await f.start()
  await f.start()
  expect(f.accept.mock.calls.map(([reply]) => Object.keys(reply))).toEqual([["files"], ["files"]])
  expect(f.send.mock.calls[0][0].key).not.toBe(f.send.mock.calls[1][0].key)
  expect(f.read).not.toHaveBeenCalled()
})

it("keeps ordinary validation failures separate from a missing acknowledgement", async () => {
  const f = target()
  f.send.mockRejectedValueOnce(Object.assign(new Error("limit"), { status: 413 }))
  await expect(f.start()).rejects.toThrow("limit")
  await f.check()
  expect(f.read).not.toHaveBeenCalled()
  expect(f.hold).not.toHaveBeenCalled()
  expect(f.accept).not.toHaveBeenCalled()
})

it("accepts confirmed successes and per-position failures without swapping the successful id", async () => {
  const f = target()
  const files = [{ success: false, index: 0, status: "failed", error: "No disponible" }, ok(1, "second")]
  f.read.mockResolvedValueOnce({ receiptStatus: "ready", files })
  await f.start()
  expect(f.accept).toHaveBeenCalledWith({ files })
  expect(f.send).toHaveBeenCalledOnce()
})

it.each([
  ["no indexed receipt", { files: complete.files }],
  ["missing status", { receiptStatus: "ready", files: [{ index: 0, id: "a" }, ok(1, "b")] }],
  ["partial", { receiptStatus: "ready", files: [ok(0, "a")] }],
  ["extra", { receiptStatus: "ready", files: [...complete.files, ok(2, "c")] }],
  ["order", { receiptStatus: "ready", files: [ok(1, "a"), ok(0, "b")] }],
  ["reused id", { receiptStatus: "ready", files: [ok(0, "a"), ok(1, "a")] }],
  ["reused index", { receiptStatus: "ready", files: [ok(0, "a"), ok(0, "b")] }],
  ["failed id", { receiptStatus: "ready", files: [{ ...ok(0, "a"), success: false }, ok(1, "b")] }],
  ["empty id", { receiptStatus: "ready", files: [ok(0, " "), ok(1, "b")] }],
  ["unavailable", null], ["conflict", { receiptStatus: "conflict" }], ["still being confirmed", accepted],
])("holds the draft on %s and checks again without sending a second POST", async (_why, reply) => {
  const f = target()
  f.read.mockResolvedValueOnce(reply)
  await f.start()
  expect(f.accept).not.toHaveBeenCalled()
  expect(f.hold).toHaveBeenLastCalledWith(expect.any(String), false)
  await f.check("two")
  expect(f.accept).toHaveBeenCalledTimes(1)
  expect(f.send).toHaveBeenCalledTimes(1)
  expect(f.read.mock.calls[0][0]).toEqual(f.read.mock.calls[1][0])
})

it("coalesces concurrent checks on sibling chips and handles a missing or unavailable receipt", async () => {
  const f = target()
  const wait = Promise.withResolvers<unknown>()
  f.send.mockResolvedValueOnce(accepted)
  f.read.mockRejectedValueOnce({ status: 404 }).mockRejectedValueOnce({ status: 503 })
    .mockRejectedValueOnce({ status: 409 }).mockReturnValueOnce(wait.promise)
  await f.start()
  expect(f.read).not.toHaveBeenCalled()
  for (const part of ["confirmación", "conexión", "disponible"]) {
    await f.check()
    expect(f.hold).toHaveBeenLastCalledWith(expect.stringContaining(part), false)
  }
  const first = f.check(), again = f.check("two")
  expect(f.read).toHaveBeenCalledTimes(4)
  wait.resolve(complete)
  await Promise.all([first, again])
  expect(f.accept).toHaveBeenCalledOnce()
  expect(f.send).toHaveBeenCalledOnce()
})

it.each(["abort", "clear", "remove", "navigate"])("drops a late read after %s", async mode => {
  const f = target()
  const wait = Promise.withResolvers<unknown>()
  f.send.mockResolvedValueOnce(accepted)
  f.read.mockReturnValueOnce(wait.promise)
  await f.start()
  const read = f.check()
  if (mode === "abort") f.controller.abort()
  if (mode === "clear") f.receipts.clear()
  if (mode === "navigate") f.current.mockReturnValue(false)
  if (mode === "remove") { f.receipts.forget("one"); f.receipts.forget("two") }
  wait.resolve(complete)
  await read
  await f.check("two")
  expect(f.accept).not.toHaveBeenCalled()
  expect(f.read).toHaveBeenCalledOnce()
})

it("will not issue a late check or resubmit once the window has elapsed", async () => {
  const f = target()
  f.send.mockResolvedValueOnce(accepted)
  const time = vi.spyOn(Date, "now").mockReturnValue(123456)
  await f.start()
  time.mockReturnValue(123456 + 86_400_000)
  await f.check()
  expect(f.read).not.toHaveBeenCalled()
  expect(f.send).toHaveBeenCalledOnce()
  expect(f.hold).toHaveBeenLastCalledWith(expect.stringContaining("Venció"), false)
})
