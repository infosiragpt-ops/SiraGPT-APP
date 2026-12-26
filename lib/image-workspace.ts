import { normalizeBackendAssetUrl, resolveImageAttachmentUrl } from './attachment-url'
import type { ImageViewerAsset, ImageViewerEditRequest } from './image-viewer'

export type WorkspaceImage = ImageViewerAsset & {
  model?: string
  provider?: string
  quality?: string
  aspectRatio?: string
  version?: number
  rootFileId?: string
  comments?: Array<{ id: string; text: string; x: number; y: number }>
}

/** The picture a request works on, as the server receives it. */
export interface PictureTarget {
  fileId?: string
  operation: 'generate' | 'edit' | 'reframe'
  aspectRatio?: string
  quality?: string
  background?: 'transparent'
  selection?: { kind?: string; x: number; y: number; width: number; height: number }
  maskDataUrl?: string
  replyToImage?: boolean
}

/** A change made with the image tools. */
export interface PictureEdit {
  chatId: string
  /** What the person asked for, as the conversation shows it. */
  words: string
  /** What the image model is told: the words, plus the marked zone. */
  prompt: string
  target: PictureTarget
  source: WorkspaceImage
}

export const isImageFormat = (ratio?: string) => /^(1:1|2:3|3:2|3:4|4:3|9:16|16:9)$/.test(ratio || '')

export function pictureEdit(asset: WorkspaceImage, edit: ImageViewerEditRequest): PictureEdit {
  if (!asset.fileId || !asset.chatId) throw new Error('Abre el chat original para recuperar la referencia de esta imagen.')
  return {
    chatId: asset.chatId,
    words: edit.words?.trim() || edit.prompt,
    prompt: edit.prompt,
    target: {
      fileId: asset.fileId,
      operation: edit.operation === 'resize' ? 'reframe' : 'edit',
      aspectRatio: edit.aspectRatio || (isImageFormat(asset.aspectRatio) ? asset.aspectRatio : undefined),
      quality: edit.quality || asset.quality,
      ...(edit.operation === 'remove-background' ? { background: 'transparent' as const } : {}),
      ...(edit.selection ? { selection: edit.selection } : {}),
      ...(edit.maskDataUrl ? { maskDataUrl: edit.maskDataUrl } : {}),
    },
    source: asset,
  }
}

export function imageAssetsFromMessages(messages: any[], chatId?: string): WorkspaceImage[] {
  const assets: WorkspaceImage[] = []
  const seen = new Set<string>()
  for (const message of messages) {
    let files = message?.files
    try { if (typeof files === 'string') files = JSON.parse(files) } catch { files = [] }
    if (!Array.isArray(files)) continue
    for (const file of files) {
      // The PDF or the SVG of a picture is a file, not another picture.
      if (!file || file.deletedAt || file.type === 'document' || !(file.type === 'image' || /^image\//.test(file.mimeType || file.mime || file.type || ''))) continue
      const asset = imageAssetFromFile(file, message.chatId || chatId, message.id)
      if (!asset.url || seen.has(asset.id)) continue
      seen.add(asset.id)
      assets.push(asset)
    }
  }
  return assets
}

export function imageAssetFromFile(file: any, chatId?: string, messageId?: string): WorkspaceImage {
  // An edit must read the persisted original, never a smaller preview. The
  // normalizer also repairs legacy /uploads URLs that contain an internal host.
  const url = normalizeBackendAssetUrl(resolveImageAttachmentUrl({
    ...file,
    imageUrl: file.url || file.imageUrl || file.downloadUrl || file.download_url,
  }))
  const artifact = url.match(/\/api\/agent\/artifact\/([a-f0-9]{6,64})(?:[/?#]|$)/i)?.[1]
  const fileId = file.fileId || (artifact ? `artifact:${artifact}` : file.id)
  return {
    id: String(fileId || `${messageId || 'image'}:${url}`),
    fileId: fileId ? String(fileId) : undefined,
    url,
    name: file.originalName || file.filename || file.name || 'Imagen.png',
    // The message containing the asset is authoritative, including a newly
    // saved version whose embedded metadata still mentions its original chat.
    chatId: chatId || file.chatId,
    messageId: messageId || file.messageId,
    width: file.width,
    height: file.height,
    parentFileId: file.parentFileId,
    rootFileId: file.rootFileId,
    version: file.version,
    model: file.model,
    provider: file.provider,
    quality: file.quality,
    aspectRatio: file.aspectRatio || file.aspect_ratio,
    comments: file.comments || [],
  }
}

/** Open a rendered card by its persisted file identity, even when its thumbnail has a different URL. */
export function imageAssetForRenderedFile(file: any, assets: WorkspaceImage[], chatId?: string, messageId?: string): WorkspaceImage | null {
  const source = imageAssetFromFile(file, chatId, messageId)
  return assets.find(asset => asset.id === source.id) || (source.url ? source : null)
}

export function imageOriginalChatHref(asset: Pick<WorkspaceImage, 'chatId' | 'messageId'>) {
  if (!asset.chatId) return null
  const params = new URLSearchParams({ id: asset.chatId })
  if (asset.messageId) params.set('message', asset.messageId)
  return `/agentes?${params}`
}
