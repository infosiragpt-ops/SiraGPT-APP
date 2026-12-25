// Capability negotiated on this turn's live connection. These shape checks
// protect the client from a malformed response. Only the server verifies
// the signature, owner, live chat and allowed context on each read.
const STREAM_ID = /^sr1\.[A-Za-z0-9_-]{1,128}\.[A-Za-z0-9_-]{43}$/
const CHAT = /^[A-Za-z0-9_-]{1,128}$/

export function replayPosition(owner: string, cursor: string | null): number | null {
  if (!cursor || !cursor.startsWith(owner + ":")) return null
  const decimal = cursor.slice(owner.length + 1)
  return /^(?:0|[1-9]\d{0,15})$/.test(decimal) && Number.isSafeInteger(Number(decimal))
    ? Number(decimal) : null
}

export type GenerateReplay = Readonly<{ owner: string; url: string }>

export function readGenerateReplay(
  endpoint: string,
  chatId: string | undefined,
  response: Response,
  expected: GenerateReplay | null,
): GenerateReplay | null {
  const owner = response.headers.get("X-Stream-Id")
  const cursor = response.headers.get("X-Stream-Cursor")
  if (!chatId || !CHAT.test(chatId) || !owner || !STREAM_ID.test(owner) ||
      response.status !== 200 || response.headers.get("X-Stream-Replay") !== "get" ||
      !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "") ||
      replayPosition(owner, cursor) == null) return null
  if (expected) return expected.owner === owner ? expected : null
  return generateReplay(endpoint, chatId, owner)
}

// Build the destination locally. Never follow a server-provided URL
// or encode a prompt, file, key or cursor in the query string.
export function generateReplay(endpoint: string, chatId: string | undefined, owner: string): GenerateReplay | null {
  if (!chatId || !CHAT.test(chatId) || !STREAM_ID.test(owner)) return null
  return { owner, url: endpoint + "/replay?chatId=" + encodeURIComponent(chatId) }
}
