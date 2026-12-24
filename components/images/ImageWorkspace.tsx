"use client"

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ImageModal, type ImageViewerEditRequest, type ImageViewerOperation } from '@/components/ui/image-modal'
import { apiClient } from '@/lib/api'
import { authenticatedFetch } from '@/lib/authenticated-fetch'
import { leavePictureEdit } from '@/lib/chat/pending-picture-edit'
import { downloadBlob } from '@/lib/utils'
import { imageAssetsFromMessages, imageOriginalChatHref, isImageFormat, pictureEdit, type PictureEdit, type WorkspaceImage } from '@/lib/image-workspace'

interface ImageWorkspaceProps {
  assets: WorkspaceImage[]
  initialAssetId: string
  onClose: () => void
  onChanged?: () => void | Promise<void>
  onViewChat?: (asset: WorkspaceImage) => void
  /**
   * An edit for the image model: the conversation shows the request and the
   * new picture loading at once. Returns why it cannot start, and the viewer
   * keeps the draft. Without a host for it (the library) the picture's own
   * chat opens and draws it.
   */
  onDraw?: (edit: PictureEdit) => string | void
  /**
   * Plain lightbox (claude.ai style): the image on a dark backdrop with
   * close/zoom/download only. The edit toolbar (Anotar, Comentar, Quitar
   * fondo, Borrar, Tamaño) comes with its Editar button, not with a click on
   * a picture in the conversation.
   */
  viewOnly?: boolean
  /** From the lightbox to the edit tools (the host lifts `viewOnly`). */
  onStartEditing?: () => void
  initialMode?: ImageViewerOperation
  initialEraseTool?: 'box' | 'brush'
}

function sameProportions(ratio: string | undefined, asset: WorkspaceImage, edit: ImageViewerEditRequest) {
  const [w, h] = String(ratio || '').split(':').map(Number)
  const source = asset.width && asset.height ? asset.width / asset.height : edit.sourceRatio
  return Boolean(source && w && h && Math.abs(Math.log(source / (w / h))) < 0.02)
}

/** Both entry points use the same source-bound requests and persisted versions. */
export default function ImageWorkspace({ assets, initialAssetId, onClose, onChanged, onViewChat, onDraw, viewOnly = false, onStartEditing, initialMode, initialEraseTool }: ImageWorkspaceProps) {
  const router = useRouter()
  const [images, setImages] = useState(assets)
  const [activeId, setActiveId] = useState(initialAssetId)
  const inFlight = useRef(false)
  const hiddenIds = useRef(new Set<string>())
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    setImages(previous => {
      const next = new Map(assets.filter(asset => !hiddenIds.current.has(asset.id)).map(asset => [asset.id, asset]))
      // A server reload can arrive before the new version's message is visible.
      for (const asset of previous) if (!next.has(asset.id) && !hiddenIds.current.has(asset.id)) next.set(asset.id, asset)
      return [...next.values()]
    })
  }, [assets])

  const changed = async () => { try { await onChanged?.() } catch { /* persisted result stays visible */ } }
  const draw = (asset: WorkspaceImage, edit: ImageViewerEditRequest) => {
    const request = pictureEdit(asset, edit)
    if (onDraw) {
      const problem = onDraw(request)
      if (problem) throw new Error(problem)
      return
    }
    leavePictureEdit(request)
    onClose()
    router.push(imageOriginalChatHref({ chatId: request.chatId })!)
  }
  const persist = async (asset: WorkspaceImage, edit: ImageViewerEditRequest) => {
    if (inFlight.current) throw new Error('Espera a que termine la edición actual.')
    // A named format («16:9») extends the picture with the image model; exact
    // pixels, or the proportions it already has, only rescale the file.
    const extendsCanvas = edit.operation === 'resize' && isImageFormat(edit.aspectRatio)
      && !sameProportions(edit.aspectRatio, asset, edit)
    const keepsPixels = edit.operation === 'annotate' || edit.operation === 'comment'
      || (edit.operation === 'resize' && Boolean(edit.width && edit.height) && !extendsCanvas)
    if (!keepsPixels) { draw(asset, edit); return }
    if (!asset.fileId || !asset.chatId) throw new Error('Abre el chat original para recuperar la referencia de esta imagen.')
    inFlight.current = true
    try {
      const response: any = await apiClient.saveImageAsset(asset.fileId, {
        chatId: asset.chatId, messageId: asset.messageId,
        operation: edit.operation as 'annotate' | 'comment' | 'resize',
        sourceImageDataUrl: edit.sourceImageDataUrl, comments: edit.comments,
        width: edit.width, height: edit.height,
      })
      if (!response?.files?.length) throw new Error('La edición no devolvió un archivo verificable. Revisa el chat antes de reintentar.')
      const results = imageAssetsFromMessages([{
        chatId: response.chatId || asset.chatId,
        id: response.messageId || (edit.operation === 'comment' ? asset.messageId : undefined),
        files: response.files.map((file: any) => {
          const previous = images.find(item => item.fileId === (file.fileId || file.id))
          // Comment responses may return only changed metadata. Retain the
          // same asset's source/model identity without inheriting it for a new
          // version, whose identity must come from the saved file.
          return previous ? { ...previous, ...file } : file
        }),
      }]).filter(item => item.fileId && !hiddenIds.current.has(item.id))
      if (!results.length || (edit.operation === 'comment' && !results.some(item => item.id === asset.id))) {
        throw new Error('La edición no devolvió un archivo verificable. Revisa el chat antes de reintentar.')
      }
      if (alive.current) {
        setImages(previous => {
          const next = new Map(previous.map(item => [item.id, item]))
          for (const item of results) next.set(item.id, item)
          return [...next.values()]
        })
        setActiveId(edit.operation === 'comment' ? asset.id : results[0].id)
      }
      await changed()
    } finally { inFlight.current = false }
  }

  const readBlob = async (asset: WorkspaceImage) => {
    const response = await authenticatedFetch(asset.url, { credentials: 'include' })
    if (!response.ok) throw new Error('No se pudo descargar esta imagen.')
    const blob = await response.blob()
    if (!blob.type.startsWith('image/')) throw new Error('El archivo recibido no es una imagen.')
    return blob
  }

  return <ImageModal
    isOpen onClose={onClose}
    viewOnly={viewOnly}
    onStartEditing={onStartEditing}
    initialMode={initialMode}
    initialEraseTool={initialEraseTool}
    images={images}
    selectedIndex={Math.max(0, images.findIndex(asset => asset.id === activeId))}
    onSelect={index => setActiveId(images[index].id)}
    onEdit={persist}
    onDownload={async asset => downloadBlob(await readBlob(asset), asset.name || 'Imagen.png')}
    onShare={async asset => {
      const blob = await readBlob(asset)
      const file = new File([blob], asset.name || 'Imagen.png', { type: blob.type })
      if (!navigator.share || !navigator.canShare?.({ files: [file] })) throw new Error('Este navegador no permite compartir archivos. Usa Descargar para compartir la imagen.')
      try { await navigator.share({ files: [file], title: asset.name }) } catch (error: any) {
        if (error?.name !== 'AbortError') throw new Error('No se pudo compartir la imagen.')
      }
    }}
    onDelete={async asset => {
      if (!asset.fileId || !asset.chatId || !asset.messageId) throw new Error('No se pudo identificar la imagen que quieres eliminar.')
      await apiClient.hideImageAsset(asset.fileId, { chatId: asset.chatId, messageId: asset.messageId })
      hiddenIds.current.add(asset.id)
      const remaining = images.filter(item => item.id !== asset.id)
      setImages(remaining)
      if (!remaining.length) onClose()
      else setActiveId(remaining[0].id)
      await changed()
    }}
    onViewChat={asset => {
      if (onViewChat) { onViewChat(asset); return }
      const href = imageOriginalChatHref(asset)
      if (!href) throw new Error('Esta imagen no tiene un chat de origen disponible.')
      onClose()
      router.push(href)
    }}
  />
}
