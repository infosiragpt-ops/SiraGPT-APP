/** A check for mismatched local copies, never a claim about the author. */
export async function sha256(bytes: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return Array.from(digest, n => n.toString(16).padStart(2, "0")).join("")
}
