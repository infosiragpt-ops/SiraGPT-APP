import { readerSteps } from "../../backend/src/services/media/warm-readers"

/** How long a step may still have when it starts: longer ones wait for the next pause. */
const ENOUGH_MS = 8

let isWarm = false

/**
 * What reads a message is prepared the first time it is used: up to a second
 * of the first send on a phone. Here it is done before, a little at a time,
 * while the page has nothing else to do. Returns what stops it.
 */
export function warmPictureReading(): () => void {
  if (isWarm || typeof window === "undefined") return () => {}
  isWarm = true
  const steps = readerSteps()
  let stopped = false
  const inAPause = (work: (left: () => number) => void) =>
    typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback((deadline) => work(() => deadline.timeRemaining()))
      : window.setTimeout(() => work(() => 0), 50)
  const work = (left: () => number) => {
    do {
      if (stopped) return
      steps.shift()?.()
    } while (steps.length && left() > ENOUGH_MS)
    if (steps.length) inAPause(work)
  }
  inAPause(work)
  return () => {
    stopped = true
    isWarm = steps.length === 0
  }
}
