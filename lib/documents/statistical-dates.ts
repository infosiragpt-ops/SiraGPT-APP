import { requireValue } from "./model"

// SPSS calendar formats store seconds since 1582-10-14. SDATE10 prints the
// year first. Use only midnight UTC of a real day, with no locale parsing,
// DST shift or rollover of values such as Excel's fictional 1900-02-29.
const epoch = Date.UTC(1582, 9, 14)
const last = (Date.UTC(9999, 11, 31) - epoch) / 1000
export const DAY_SECONDS = 86400
export const SDATE10 = (39 << 16) | (10 << 8)

export function calendarDay(seconds: number) {
  requireValue(Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= last &&
    !Object.is(seconds, -0) && seconds % DAY_SECONDS === 0, "savDay")
  return new Date(epoch + seconds * 1000).toISOString().slice(0, 10)
}

export function calendarSeconds(text: string) {
  requireValue(/^\d{4}-\d{2}-\d{2}$/.test(text), "savDay")
  const [year, month, day] = text.split("-").map(Number)
  const seconds = (Date.UTC(year, month - 1, day) - epoch) / 1000
  requireValue(calendarDay(seconds) === text, "savDay")
  return seconds
}
