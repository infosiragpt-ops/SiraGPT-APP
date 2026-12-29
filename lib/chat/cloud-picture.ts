import { normalizeBackendAssetUrl } from "@/lib/attachment-url"
import { stateInProgress } from "@/lib/chat/cloud-task"
import { turnMetadata } from "@/lib/chat/linked-prompts"
import { readWait, type Wait } from "@/lib/chat/time-left"
import { imageAssetsFromMessages, type PictureTarget, type WorkspaceImage } from "@/lib/image-workspace"
import type { PictureVerdict } from "@/lib/api"
import { pictureCount } from "../../backend/src/services/media/media-request"
import { formatLabel, readFormat, readFormats, readNewFormat } from "../../backend/src/services/media/picture-format"

/** What the server makes for one message, and how many pictures it puts together. */
export const MOST_PICTURES = 20
const MOST_TOGETHER = 24

/** What the server needs to draw: it picks the image model and reads the format and the amount from the words. */
export type PictureRequest = Partial<Omit<PictureTarget, "operation">> & {
  prompt: string
  /** `again` shows an earlier picture as it was. */
  operation?: PictureTarget["operation"] | "again"
  /** What the conversation keeps when the prompt says more (a marked zone). */
  userText?: string
  referenceFileIds?: string[]
  /** «todas en blanco y negro»: the same change to each one. */
  eachFileIds?: string[]
}

/** «16:9» or its pixels, and what the person calls it: «miniatura de YouTube · 1280 × 720». */
export type PictureFormat = { aspectRatio: string; label?: string }

/** The place of a picture. `sourceUrl`: the one being changed, over which it takes shape. `url`: it is ready. */
export type PictureFrame = PictureFormat & { sourceUrl?: string; url?: string }

/** A picture being drawn: what its card shows meanwhile, and the request that draws it again. */
export type PictureCard = PictureFrame & {
  imageCount: number
  /** «en historia, post y portada», «los signos del zodiaco», «todas en azul»: each with its own shape. */
  formats?: PictureFrame[]
  request: PictureRequest
}

const shapeOf = (source?: WorkspaceImage) => (source?.width && source.height ? { width: source.width, height: source.height } : undefined)

/** What comes out of a picture, or of nothing: one for each format of the words, or one with its own shape. */
function framesOf(words: string, source?: WorkspaceImage, aspectRatio?: string, keepsCanvas = false): PictureFrame[] {
  const shape = shapeOf(source)
  let formats: ReturnType<typeof readFormats> = []
  try {
    if (!keepsCanvas) formats = readFormats(words, source ? (part: string) => readNewFormat(part, shape) : readFormat)
  } catch { /* It only shapes the card: the message is sent all the same. */ }
  const from = source?.url ? { sourceUrl: source.url } : {}
  if (!formats.length) return [{ aspectRatio: aspectRatio || source?.aspectRatio || (shape ? `${shape.width}:${shape.height}` : "1:1"), ...from }]
  return formats.map((format) => ({ aspectRatio: `${format.width}:${format.height}`, ...(formatLabel(format) ? { label: formatLabel(format) } : {}), ...from }))
}

const cardOf = (frames: PictureFrame[], words: string, request: PictureRequest): PictureCard => ({
  ...frames[0],
  // In a change, «ponle 3 opciones de sopa» is one picture.
  imageCount: frames.length > 1 ? frames.length : Math.min(MOST_PICTURES, pictureCount(words, { editing: Boolean(frames[0].sourceUrl) }) || 1),
  ...(frames.length > 1 ? { formats: frames } : {}),
  request,
})

export function pictureCard(prompt: string, { files = [], target, words = prompt, source }: {
  files?: string[]
  target?: PictureTarget
  words?: string
  source?: WorkspaceImage
} = {}): PictureCard {
  const { aspectRatio, ...edit }: Partial<PictureTarget> = target ?? {}
  // As the server reads it: a marked zone, a cut-out and the format picked in the viewer stay on their canvas.
  const keepsCanvas = Boolean(edit.selection || edit.maskDataUrl || edit.background || (edit.operation === "reframe" && aspectRatio))
  return cardOf(framesOf(words, source, aspectRatio, keepsCanvas), words, {
    prompt,
    ...(words !== prompt ? { userText: words } : {}),
    ...(target?.operation === "reframe" ? { aspectRatio } : {}),
    ...(files[0] ? { fileId: files[0], referenceFileIds: [...new Set(files)].slice(0, MOST_TOGETHER) } : {}),
    ...edit,
  })
}

/** The picture that a message asks for, once the message was read (picture-intent.ts). */
export const isDrawn = (verdict: PictureVerdict | null): verdict is PictureVerdict & { kind: "draw" | "edit" | "join" | "again" } =>
  ["draw", "edit", "join", "again"].includes(String(verdict?.kind))

export function pictureFor(text: string, { kind, pictureId, pictureIds: named = [] }: PictureVerdict, { messages, imageIds, fileIds, replied }: {
  /** The chat, with the message itself. */
  messages: any[]
  /** The pictures sent with it, and all that was sent with it. */
  imageIds: string[]
  fileIds: string[]
  /** The picture it answers to. */
  replied?: PictureTarget | null
}): PictureCard {
  if (kind === "draw") {
    return pictureCard(text, { files: [...imageIds, ...fileIds], target: fileIds.length ? undefined : { operation: "generate" } })
  }
  const pictures = imageAssetsFromMessages(messages)
  const sourceOf = (id?: string) => pictures.find(({ fileId }) => fileId === id)
  if (kind === "again") {
    const ids = named.length ? named : [String(pictureId)]
    // Nothing is drawn: it is here already.
    const frames = ids.flatMap((id) => framesOf("", sourceOf(id))).map(({ sourceUrl, ...frame }) => ({ ...frame, url: sourceUrl }))
    return cardOf(frames, "", { prompt: text, operation: "again", ...(ids.length > 1 ? { eachFileIds: ids } : { fileId: ids[0] }) })
  }
  // What was sent and is not what changes goes into it («ponle este logo a todas»).
  const material = (changed: string[]) => {
    const others = imageIds.filter((id) => !changed.includes(id)).slice(0, MOST_TOGETHER - 1)
    return others.length ? { referenceFileIds: others } : {}
  }
  if (kind === "edit" && named.length > 1) {
    const frames = named.slice(0, MOST_PICTURES).flatMap((id) => framesOf(text, sourceOf(id)))
    return cardOf(frames, "", { prompt: text, operation: "edit", eachFileIds: named, ...material(named) })
  }
  if (kind === "join" && named.length > 1) {
    return cardOf(framesOf(text, sourceOf(named[0])), "", { prompt: text, operation: "edit", fileId: named[0], referenceFileIds: named.slice(1, MOST_TOGETHER) })
  }
  if (named.length && imageIds.length && !replied) {
    return cardOf(framesOf(text, sourceOf(named[0])), text, { prompt: text, operation: "edit", fileId: named[0], ...material(named) })
  }
  // With pictures attached the words say which one is edited, and it can be one
  // of the chat («ponle este logo a la imagen anterior»).
  // Without a picture here, the message names one from before: the server finds it.
  const target = replied || (imageIds.length || !pictureId ? { operation: "edit" as const } : { fileId: String(pictureId), operation: "edit" as const, replyToImage: true })
  return pictureCard(text, { files: imageIds, target, source: sourceOf(target.fileId || imageIds[0]) })
}

/** The card of a picture, also once it is ready or failed. */
export function savedPicture(message?: { metadata?: unknown }): PictureCard | null {
  const { kind, picture } = turnMetadata(message?.metadata)
  return kind === "image" && (picture as PictureCard)?.request?.prompt ? picture as PictureCard : null
}

/** The picture that a card is waiting for, with the ones of its set that are ready: null once it arrived, failed or was stopped. */
export function pictureInProgress(message: { content?: string; metadata?: unknown }): PictureCard & { wait: Wait | null } | null {
  const state = stateInProgress(message.content)
  const picture = state && savedPicture(message)
  if (!picture) return null
  // Where the browser sees them, whatever address the server knows.
  const seen = <T extends { sourceUrl?: string; url?: string }>(frame: T): T => ({
    ...frame, sourceUrl: normalizeBackendAssetUrl(frame.sourceUrl) || undefined, url: normalizeBackendAssetUrl(frame.url) || undefined,
  })
  const drawn = Array.isArray(state.pictures) ? state.pictures as PictureFrame[] : []
  const formats = drawn.length ? drawn : picture.formats
  return { ...seen(picture), ...(formats ? { formats: formats.map(seen) } : {}), wait: readWait(state.wait) }
}
