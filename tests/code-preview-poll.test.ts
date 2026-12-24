import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { startSerializedPreviewPoll } from "../lib/code-preview-poll"

describe("serialized preview readiness poll", () => {

  // The reader can stay blocked across many polling intervals. Explicitly
  // settle each read before advancing the scheduler, including the retry
  // backoff. A delay in the CI host cannot manufacture an overlapping read.
  for (const transient of [false, true]) {
    it(transient
      ? "retries a transient status rejection without overlap or an unhandled rejection"
      : "progresses to ready with a slow status source and max concurrency one", async () => {
      const timers = new Map<number, { fire: () => void; delay: number }>()
      const unhandled: unknown[] = []
      const recordUnhandled = (reason: unknown) => { unhandled.push(reason) }
      const values: boolean[] = []
      let next = 0
      let calls = 0
      let concurrent = 0
      let maxConcurrent = 0
      let finish!: () => void
      const controller = startSerializedPreviewPoll({
        read: async () => {
          calls += 1
          concurrent += 1
          maxConcurrent = Math.max(maxConcurrent, concurrent)
          await new Promise<void>(resolve => { finish = resolve })
          concurrent -= 1
          if (transient && calls === 1) throw new Error("temporary network failure")
          return { ready: calls === 2 }
        },
        intervalMs: 1,
        isCurrent: () => true,
        onValue: status => { values.push(status.ready); return !status.ready },
        schedule: (fire, delay) => {
          timers.set(++next, { fire, delay })
          return next
        },
        clear: timer => { timers.delete(timer) },
      })
      process.on("unhandledRejection", recordUnhandled)
      try {
        for (const delay of [1, transient ? 50 : 1]) {
          assert.equal(timers.size, 1)
          const [id, job] = [...timers][0]
          assert.equal(job.delay, delay)
          timers.delete(id)
          job.fire()
          await new Promise<void>(resolve => setImmediate(resolve))
          assert.equal(concurrent, 1)
          assert.equal(timers.size, 0, "another read was scheduled before the pending one settled")
          finish()
          await new Promise<void>(resolve => setImmediate(resolve))
          assert.equal(concurrent, 0)
        }
        assert.deepEqual(values, transient ? [true] : [false, true])
        assert.equal(calls, 2)
        assert.equal(maxConcurrent, 1)
        assert.equal(timers.size, 0, "ready ends polling")
        assert.deepEqual(unhandled, [])
      } finally {
        controller.stop()
        process.off("unhandledRejection", recordUnhandled)
      }
    })
  }

  it("aborts an in-flight status read at the absolute readiness deadline", async () => {
    // Drive the two scheduled callbacks explicitly. On a busy CI worker
    // the very first tick can otherwise run *after* the 25 ms deadline.
    let now = 100
    let reads = 0
    let aborted = false
    let deadlineCalls = 0
    const timers = new Map<number, () => void>()
    const tick = (at: number) => {
      const fire = timers.get(at)
      assert.ok(fire, "missing timer at " + at)
      timers.delete(at)
      now = at
      fire()
    }

    const controller = startSerializedPreviewPoll({
      read: (signal) => new Promise<{ ready: boolean }>((_resolve, reject) => {
        reads += 1
        signal.addEventListener("abort", () => {
          aborted = true
          reject(new Error("status read aborted"))
        }, { once: true })
      }),
      intervalMs: 0,
      isCurrent: () => true,
      onValue: () => { throw new Error("a hung read must never produce a value") },
      onError: () => { throw new Error("deadline cancellation is not a transient read error") },
      now: () => now,
      deadlineAtMs: 125,
      onDeadline: () => { deadlineCalls += 1 },
      schedule: (callback, delayMs) => {
        const at = now + delayMs
        assert.equal(timers.has(at), false)
        timers.set(at, callback)
        return at
      },
      clear: timer => { timers.delete(timer) },
    })

    tick(100)
    assert.equal(reads, 1)
    assert.equal(aborted, false)
    assert.equal(deadlineCalls, 0)
    tick(125)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(aborted, true)
    assert.equal(deadlineCalls, 1)
    assert.equal(reads, 1)
    assert.equal(timers.size, 0)
    controller.stop()
  })

  it("skips a read if the first poll tick only runs after the deadline", () => {
    let now = 0
    let calls = 0
    let deadlines = 0
    const timers = new Map<number, () => void>()
    const poll = startSerializedPreviewPoll({
      now: () => now,
      intervalMs: 1,
      deadlineAtMs: 25,
      isCurrent: () => true,
      schedule: (callback, delayMs) => { timers.set(delayMs, callback); return delayMs },
      clear: timer => { timers.delete(timer) },
      read: async () => { calls++ },
      onDeadline: () => { deadlines++ },
      onValue: () => assert.fail("a late read must never be applied"),
    })
    now = 90
    const start = timers.get(1)
    assert.ok(start)
    timers.delete(1)
    start()
    assert.equal(calls, 0)
    assert.equal(deadlines, 1)
    assert.equal(timers.size, 0)
    poll.stop()
  })

  it("terminates a rejected-read path when its absolute deadline has elapsed", async () => {
    let clock = 0
    let reads = 0
    let transientErrors = 0
    let deadlineCalls = 0
    let resolveDeadline!: () => void
    const deadline = new Promise<void>((resolve) => { resolveDeadline = resolve })

    const controller = startSerializedPreviewPoll({
      read: async () => {
        reads += 1
        clock = 201
        throw new Error("temporary network failure")
      },
      intervalMs: 1,
      isCurrent: () => true,
      onValue: () => { throw new Error("a rejected read must never produce a value") },
      onError: () => {
        transientErrors += 1
        return true
      },
      deadlineAtMs: 200,
      now: () => clock,
      onDeadline: () => {
        deadlineCalls += 1
        resolveDeadline()
      },
      schedule: (callback, delayMs) => setTimeout(callback, delayMs),
      clear: (timer) => clearTimeout(timer),
    })

    await Promise.race([
      deadline,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("deadline did not fire")), 500)),
    ])
    await new Promise((resolve) => setTimeout(resolve, 15))
    controller.stop()

    assert.equal(reads, 1)
    assert.equal(transientErrors, 0, "an elapsed deadline must win over retry handling")
    assert.equal(deadlineCalls, 1)
  })

  it("waits for async terminal handling and leaves no follow-up timer armed", async () => {
    let scheduled = 0
    let activeTimers = 0
    let reads = 0
    let resolveTerminal!: () => void
    const terminal = new Promise<void>((resolve) => { resolveTerminal = resolve })

    const controller = startSerializedPreviewPoll({
      read: async () => {
        reads += 1
        return { status: "completed" }
      },
      intervalMs: 1,
      isCurrent: () => true,
      onValue: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        resolveTerminal()
        return false
      },
      schedule: (callback, delayMs) => {
        scheduled += 1
        activeTimers += 1
        return setTimeout(() => {
          activeTimers -= 1
          callback()
        }, delayMs)
      },
      clear: (timer) => {
        clearTimeout(timer)
        activeTimers = Math.max(0, activeTimers - 1)
      },
    })

    await Promise.race([
      terminal,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("terminal poll timed out")), 500)),
    ])
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.stop()

    assert.equal(reads, 1)
    assert.equal(scheduled, 1, "a terminal value must not queue another read")
    assert.equal(activeTimers, 0)
  })

  it("does not patch state or re-arm after ownership is cleared during an in-flight read", async () => {
    let current = true
    let schedules = 0
    let values = 0
    let resolveRead!: (value: { status: string }) => void
    const read = new Promise<{ status: string }>((resolve) => { resolveRead = resolve })

    startSerializedPreviewPoll({
      read: () => read,
      intervalMs: 1,
      isCurrent: () => current,
      onValue: () => { values += 1 },
      schedule: (callback, delayMs) => {
        schedules += 1
        return setTimeout(callback, delayMs)
      },
      clear: (timer) => clearTimeout(timer),
    })

    await new Promise((resolve) => setTimeout(resolve, 5))
    current = false // provider unmounted / registry ownership cleared
    resolveRead({ status: "running" })
    await new Promise((resolve) => setTimeout(resolve, 10))

    assert.equal(values, 0, "a stale in-flight result must not touch state")
    assert.equal(schedules, 1, "a stale in-flight result must not arm another timer")
  })
})
