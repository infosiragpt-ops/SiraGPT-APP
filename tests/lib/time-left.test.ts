import { afterEach, describe, expect, it, vi } from "vitest"
import { howFar, readWait } from "@/lib/chat/time-left"
import { noteServerTime, serverNow } from "@/lib/server-clock"

const at = (seconds: number, made?: { ready: number; count: number }, expectedMs = 40_000) =>
  Object.values(howFar({ startedAt: 1_000, expectedMs }, { now: 1_000 + seconds * 1000, made })).join(" · ")

describe("howFar", () => {
  it("goes evenly up to the usual time, and says what is left in steps that can be read", () => {
    expect([0, 10, 21, 39].map((seconds) => at(seconds))).toEqual(["0 · faltan 40 s", "22 · faltan 30 s", "47 · faltan 19 s", "87 · falta 1 s"])
    expect(at(0, undefined, 180_000)).toBe("0 · faltan unos 3 min")
    expect(at(100, undefined, 180_000)).toBe("50 · faltan 80 s")
  })

  it("never says that it is ready before it is, and tells when it takes too long", () => {
    expect([40, 60, 75, 400].map((seconds) => at(seconds))).toEqual([
      "90 · casi listo", "94 · casi listo", "96 · tarda más de lo normal", "98 · tarda más de lo normal"])
    expect(howFar({ startedAt: 5_000, expectedMs: 40_000 }, { now: 1_000 })).toEqual({ percent: 0, left: "faltan 40 s" })
  })

  it("counts the pictures of a set that are ready, and past its time follows their pace", () => {
    expect(at(10, { ready: 6, count: 12 })).toBe("50 · faltan 30 s")
    expect(at(60, { ready: 6, count: 12 })).toBe("75 · faltan 60 s")
    expect(at(60, { ready: 0, count: 12 })).toBe("94 · casi listo")
  })

  it("reads only a time that can be counted", () => {
    expect(readWait({ startedAt: 1, expectedMs: 2, other: 3 })).toEqual({ startedAt: 1, expectedMs: 2 })
    for (const value of [undefined, null, {}, { startedAt: 1 }, { startedAt: 0, expectedMs: 5 }]) expect(readWait(value)).toBeNull()
  })
})

describe("the time of the server", () => {
  afterEach(() => vi.useRealTimers())
  const answered = (date?: string) => noteServerTime(new Response(null, { headers: date ? { date } : {} }))

  it("counts with the time of the server when the device has another one", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-26T18:00:00Z") })
    answered("Sat, 26 Dec 2026 18:07:00 GMT")
    expect(serverNow() - Date.now()).toBe(7 * 60_000)
    answered()
    expect(serverNow() - Date.now()).toBe(7 * 60_000)
    answered("Sat, 26 Dec 2026 17:59:59 GMT")
    expect(serverNow()).toBe(Date.now())
  })
})
