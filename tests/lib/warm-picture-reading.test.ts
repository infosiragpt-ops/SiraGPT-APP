import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const steps: string[] = []
vi.mock("../../backend/src/services/media/warm-readers", () => ({
  readerSteps: () => ["uno", "dos", "tres", "cuatro"].map((name) => () => { steps.push(name) }),
}))

/** The pauses of the page: each one runs what was asked for, with `free` ms ahead at each look. */
const pauses: Array<(deadline: { timeRemaining: () => number }) => void> = []
const pause = (...free: number[]) => pauses.shift()?.({ timeRemaining: () => free.shift() ?? 0 })

describe("warmPictureReading", () => {
  beforeEach(() => {
    steps.length = pauses.length = 0
    vi.resetModules()
    vi.stubGlobal("requestIdleCallback", (run: any) => pauses.push(run))
  })
  afterEach(() => vi.unstubAllGlobals())

  it("works only in the pauses of the page, as long as each one lasts", async () => {
    const { warmPictureReading } = await import("@/lib/chat/warm-picture-reading")
    warmPictureReading()
    expect(steps).toEqual([])
    pause(2)
    expect(steps).toEqual(["uno"])
    pause(40, 3)
    expect(steps).toEqual(["uno", "dos", "tres"])
    pause()
    expect(steps).toHaveLength(4)
    expect(pauses).toEqual([])
    // Everything is ready: another chat asks for nothing.
    warmPictureReading()
    expect(pauses).toEqual([])
  })

  it("stops with the chat, and the next one goes on", async () => {
    const { warmPictureReading } = await import("@/lib/chat/warm-picture-reading")
    const stop = warmPictureReading()
    pause()
    stop()
    pause()
    expect(steps).toEqual(["uno"])
    warmPictureReading()
    pause()
    expect(steps).toHaveLength(2)
  })
})
