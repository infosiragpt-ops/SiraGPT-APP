import { normalizeBackendAssetUrl } from "@/lib/attachment-url"
import { cardInProgress } from "@/lib/chat/cloud-task"
import { turnMetadata } from "@/lib/chat/linked-prompts"
import { imageAssetsFromMessages, type PictureTarget, type WorkspaceImage } from "@/lib/image-workspace"
import type { PictureVerdict } from "@/lib/api"
import { pictureCount } from "../../backend/src/services/media/media-request"
import { formatLabel, readFormat, readFormats, readNewFormat } from "../../backend/src/services/media/picture-format"

/** What the server needs to draw: it picks the image model and reads the format and the amount from the words. */
export type PictureRequest = Partial<PictureTarget> & {
  prompt: string
  /** What the conversation keeps when the prompt says more (a marked zone). */
  userText?: string
  referenceFileIds?: string[]
}

/** «16:9» or its pixels, and what the person calls it: «miniatura de YouTube · 1280 × 720». */
export type PictureFormat = { aspectRatio: string; label?: string }

/** A picture being drawn: what its card shows meanwhile, and the request that draws it again. */
export type PictureCard = PictureFormat & {
  imageCount: number
  /** «en historia, post y portada»: each with its own shape. */
  formats?: PictureFormat[]
  /** The picture being changed: the new one takes shape over it. */
  sourceUrl?: string
  request: PictureRequest
}

export function pictureCard(prompt: string, { files = [], target, words = prompt, source }: {
  files?: string[]
  target?: PictureTarget
  words?: string
  source?: WorkspaceImage
} = {}): PictureCard {
  const { aspectRatio, ...edit }: Partial<PictureTarget> = target ?? {}
  const shape = source?.width && source.height ? { width: source.width, height: source.height } : undefined
  // As the server reads it: a marked zone, a cut-out and the format picked in the viewer stay on their canvas.
  const keepsCanvas = edit.selection || edit.maskDataUrl || edit.background || (edit.operation === "reframe" && aspectRatio)
  const formats: PictureFormat[] = (keepsCanvas ? [] : readFormats(words, source ? (part: string) => readNewFormat(part, shape) : readFormat))
    .map((format) => ({ aspectRatio: `${format.width}:${format.height}`, ...(formatLabel(format) ? { label: formatLabel(format) } : {}) }))
  return {
    ...(formats[0] ?? { aspectRatio: aspectRatio || source?.aspectRatio || (shape ? `${shape.width}:${shape.height}` : "1:1") }),
    imageCount: formats.length > 1 ? formats.length : Math.min(5, pictureCount(words) || 1),
    ...(formats.length > 1 ? { formats } : {}),
    sourceUrl: source?.url,
    request: {
      prompt,
      ...(words !== prompt ? { userText: words } : {}),
      ...(target?.operation === "reframe" ? { aspectRatio } : {}),
      ...(files[0] ? { fileId: files[0], referenceFileIds: [...new Set(files)].slice(0, 8) } : {}),
      ...edit,
    },
  }
}

/** The picture that a message asks for, once the message was read (picture-intent.ts). */
export function pictureFor(text: string, { kind, pictureId }: PictureVerdict, { messages, imageIds, fileIds, replied }: {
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
  // With pictures attached the words say which one is edited, and it can be one
  // of the chat («ponle este logo a la imagen anterior»).
  // Without a picture here, the message names one from before: the server finds it.
  const target = replied || (imageIds.length ? { operation: "edit" as const } : pictureId ? { fileId: String(pictureId), operation: "edit" as const, replyToImage: true } : undefined)
  const edited = target?.fileId || imageIds[0]
  return pictureCard(text, { files: imageIds, target, source: imageAssetsFromMessages(messages).find(({ fileId }) => fileId === edited) })
}

/** The card of a picture, also once it is ready or failed. */
export function savedPicture(message?: { metadata?: unknown }): PictureCard | null {
  const { kind, picture } = turnMetadata(message?.metadata)
  return kind === "image" && (picture as PictureCard)?.request?.prompt ? picture as PictureCard : null
}

/** The picture that a card is waiting for: null once it arrived, failed or was stopped. */
export function pictureInProgress(message: { content?: string; metadata?: unknown }): PictureCard | null {
  const picture = cardInProgress(message.content) && savedPicture(message)
  return picture ? { ...picture, sourceUrl: normalizeBackendAssetUrl(picture.sourceUrl) || undefined } : null
}
