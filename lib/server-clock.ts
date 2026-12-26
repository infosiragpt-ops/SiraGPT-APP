/** A phone or a computer can be minutes off. Every answer of the server says what time it is there. */
let ahead = 0

export function noteServerTime(response: Response) {
  const there = Date.parse(response.headers?.get("date") || "")
  if (!there) return
  const difference = there - Date.now()
  // The header has whole seconds and took a while to arrive.
  ahead = Math.abs(difference) > 3_000 ? difference : 0
}

export const serverNow = () => Date.now() + ahead
