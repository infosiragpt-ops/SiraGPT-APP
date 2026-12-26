export type VideoMessage = { id?: string; role?: string; content?: unknown; files?: unknown }
export type RunningVideo = { operationId: string; messageId: string }

const RUNNING = new Set(["processing", "in_progress", "queued"])

function filesOf(message: VideoMessage): any[] {
  // Most messages have no video: they are not worth parsing.
  if (typeof message.files === "string" && !message.files.includes("operationId")) return []
  try {
    const files = typeof message.files === "string" ? JSON.parse(message.files) : message.files
    return Array.isArray(files) ? files : []
  } catch {
    return []
  }
}

const isRunning = (file: any) =>
  file?.type === "video" && typeof file.operationId === "string" && RUNNING.has(String(file.status || "").toLowerCase())

// The chat state and the composer read the same array.
const known = new WeakMap<readonly VideoMessage[], RunningVideo[]>()

/** The videos of a chat that the server is still making. */
export function runningVideos(messages: readonly VideoMessage[] = []): RunningVideo[] {
  const cached = known.get(messages)
  if (cached) return cached
  const running = messages.flatMap((message) =>
    filesOf(message).filter(isRunning).map((file) => ({ operationId: file.operationId, messageId: String(message.id || "") })))
  known.set(messages, running)
  return running
}

/** The line of a video as the server says it ended. The first end is the one that stays. */
export function withVideoEnd<T extends VideoMessage>(message: T, operationId: string, end: any): T {
  const files = filesOf(message)
  if (!files.some((file) => file?.operationId === operationId && isRunning(file))) return message
  // Asked for as a GIF, it is a picture. After a restart only its line remembers it.
  const picture = end.status === "completed" ? end.result?.picture || (end.type === "image" ? end : null) : null
  const next = files.map((file) => {
    if (file?.operationId !== operationId) return file
    if (picture) return { ...file, ...picture, status: "completed" }
    if (end.status !== "completed") return { ...file, status: end.status, error: end.error || file.error, errorDetails: end.errorDetails }
    const { resolution, duration } = end.result || {}
    return {
      ...file,
      status: "completed",
      filename: end.filename || file.filename,
      ...(resolution ? { resolution } : {}),
      ...(duration ? { duration } : {}),
    }
  })
  return { ...message, ...(picture ? { content: picture.url } : {}), files: typeof message.files === "string" ? JSON.stringify(next) : next }
}
