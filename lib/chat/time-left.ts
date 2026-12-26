import { serverNow } from "@/lib/server-clock"

/** When a job began and what the last ones like it took (backend/src/services/wait-times.js). */
export type Wait = { startedAt: number; expectedMs: number }

/** The part of the bar for the usual time. The rest is for the one that takes longer. */
const USUAL = 0.9
/** Past this many times the usual, the person is told that it is not usual. */
const TOO_LONG = 1.8
/** The pictures of a set that are drawn at the same time (LANES in backend/src/services/media/picture-set.js). */
const AT_ONCE = 4

/** «faltan 18 s», «faltan unos 2 min»: whole steps, a number to read and not to chase. */
function inWords(ms: number) {
  const seconds = Math.ceil(ms / 1000)
  if (seconds > 90) return `faltan unos ${Math.round(seconds / 60)} min`
  const step = seconds > 20 ? 5 : 1
  const shown = Math.ceil(seconds / step) * step
  return `${shown === 1 ? "falta" : "faltan"} ${shown} s`
}

/**
 * How far a job is and what is left. It goes evenly up to its usual time and
 * then slower and slower: 100 % is only the result itself.
 * @param made of a set, the ones that are ready: they are not guessed. With the
 * first ones the server says again how long the whole takes.
 */
export function howFar({ startedAt, expectedMs }: Wait, { now = serverNow(), made }: { now?: number; made?: { ready: number; count: number } } = {}) {
  const spent = Math.max(0, now - startedAt)
  const part = spent / expectedMs
  const share = part < 1 ? part * USUAL : USUAL + (0.99 - USUAL) * (1 - Math.exp(1.5 * (1 - part)))
  const done = made ? made.ready / made.count : 0
  // Until the first ones are ready, no more than what they are of the whole.
  const turns = made && !made.ready ? Math.ceil(made.count / AT_ONCE) : 1
  return {
    percent: Math.floor(Math.min(0.99, Math.max(done, turns > 1 ? Math.min(share, USUAL / turns) : share)) * 100),
    left: part < 1 ? inWords(expectedMs - spent) : part < TOO_LONG && turns === 1 ? "casi listo" : "tarda más de lo normal",
  }
}

export function readWait(value: unknown): Wait | null {
  const { startedAt, expectedMs } = (value || {}) as Partial<Wait>
  return Number(startedAt) > 0 && Number(expectedMs) > 0 ? { startedAt: Number(startedAt), expectedMs: Number(expectedMs) } : null
}
