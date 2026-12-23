import { EventEmitter } from "node:events"
import type { ChildProcess } from "node:child_process"
import { afterEach, expect, it, vi } from "vitest"
import { fixturePort } from "../../e2e/helpers/fixture-listener"

function child() {
  return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null }) as ChildProcess
}

afterEach(() => { vi.useRealTimers() })

it("waits for the first listening port and detaches from the remaining reports", async () => {
  const mock = child()
  const pending = fixturePort(mock)
  mock.emit("message", { started: true })
  mock.emit("message", { port: 3494 })
  mock.emit("message", { port: 3495 })
  expect(await pending).toBe(3494)
  expect(mock.eventNames()).toEqual([])
})

it.each([null, false, 0, -1, 1, 20.5, 65_536, "3500"])("rejects an invalid listening port %s", async port => {
  const mock = child()
  const pending = fixturePort(mock)
  mock.emit("message", { port })
  await expect(pending).rejects.toThrow("Invalid HTTP fixture port")
  expect(mock.eventNames()).toEqual([])
})

it("does not treat a high process exit status as a port, even after the exit", async () => {
  const mock = child()
  const pending = fixturePort(mock)
  Object.assign(mock, { exitCode: 123 })
  mock.emit("exit", 123)
  await expect(pending).rejects.toThrow("exited before listening")
  await expect(fixturePort(mock)).rejects.toThrow("exited before listening")
  expect(mock.eventNames()).toEqual([])
})

it("stops listening after the deadline", async () => {
  vi.useFakeTimers()
  const mock = child()
  const pending = expect(fixturePort(mock, 50)).rejects.toThrow("did not report a listener")
  await vi.advanceTimersByTimeAsync(50)
  await pending
  expect(mock.eventNames()).toEqual([])
})
