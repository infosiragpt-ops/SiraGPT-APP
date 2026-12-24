export interface ImageViewerPoint { x: number; y: number }
export interface ImageViewerSelection extends ImageViewerPoint { width: number; height: number }
export interface ImageViewerStroke { points: ImageViewerPoint[]; color: string; width: number }
export interface ImageViewerComment extends ImageViewerPoint { id: string; text: string }

export type ImageViewerOperation = "edit" | "erase" | "remove-background" | "resize" | "annotate" | "comment"
export type ImageViewerQuality = "1K" | "2K" | "4K"

export interface ImageViewerAsset {
  id: string
  url: string
  name: string
  chatId?: string
  messageId?: string
  fileId?: string
  width?: number
  height?: number
  parentFileId?: string
  rootFileId?: string
  model?: string
  provider?: string
  quality?: string
  aspectRatio?: string
  version?: number
  comments?: ImageViewerComment[]
}

export interface ImageViewerEditRequest {
  prompt: string
  /** What the person asked for, without the coordinates or the fixed text of a tool. */
  words?: string
  operation?: ImageViewerOperation
  aspectRatio?: string
  quality?: ImageViewerQuality
  width?: number
  height?: number
  /** Real proportions of the loaded picture, when the file has no stored size. */
  sourceRatio?: number
  selection?: ImageViewerSelection
  /** PNG: transparent inside the edit selection, opaque outside. */
  maskDataUrl?: string
  /** Annotated original bytes. Persist as a new asset without AI regeneration. */
  sourceImageDataUrl?: string
  annotations?: ImageViewerStroke[]
  /** Comments are metadata and must not invoke image generation. */
  comments?: ImageViewerComment[]
}

/** Percent coordinates keep the edit target independent of viewport and zoom. */
export function imagePoint(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }): ImageViewerPoint {
  const clamp = (value: number) => Math.max(0, Math.min(100, value))
  return { x: clamp(((clientX - rect.left) / Math.max(1, rect.width)) * 100), y: clamp(((clientY - rect.top) / Math.max(1, rect.height)) * 100) }
}

export function imageSelection(a: ImageViewerPoint, b: ImageViewerPoint): ImageViewerSelection {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

export function imageFitScale(width: number, height: number, viewportWidth: number, viewportHeight: number): number {
  if (![width, height, viewportWidth, viewportHeight].every(n => Number.isFinite(n) && n > 0)) return 1
  return Math.min(1, viewportWidth / width, viewportHeight / height)
}

export function clampImagePan(pan: ImageViewerPoint, width: number, height: number, viewportWidth: number, viewportHeight: number): ImageViewerPoint {
  const maxX = Math.max(0, (width - viewportWidth) / 2)
  const maxY = Math.max(0, (height - viewportHeight) / 2)
  return { x: Math.max(-maxX, Math.min(maxX, pan.x)), y: Math.max(-maxY, Math.min(maxY, pan.y)) }
}

/** Transparent pixels identify the edit region; exterior pixels remain opaque. */
export function imageSelectionMask(width: number, height: number, selection: ImageViewerSelection): string {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Tu navegador no permite preparar la selección. Prueba con otro navegador.")
  ctx.fillStyle = "#000"
  ctx.fillRect(0, 0, width, height)
  ctx.clearRect(Math.floor(selection.x * width / 100), Math.floor(selection.y * height / 100), Math.ceil(selection.width * width / 100), Math.ceil(selection.height * height / 100))
  return canvas.toDataURL("image/png")
}

/**
 * Compute a normalized 0..100 bounding box covering all freehand precision
 * brush strokes (and optional rectangular selection) so every editing backend
 * receives exact spatial bounds alongside the binary alpha mask.
 */
export function maskBoundingBox(
  strokes: ImageViewerStroke[],
  selection?: ImageViewerSelection | null,
): ImageViewerSelection | undefined {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  const expand = (x: number, y: number) => {
    minX = Math.min(minX, Math.max(0, Math.min(100, x)))
    minY = Math.min(minY, Math.max(0, Math.min(100, y)))
    maxX = Math.max(maxX, Math.max(0, Math.min(100, x)))
    maxY = Math.max(maxY, Math.max(0, Math.min(100, y)))
  }

  if (selection && selection.width >= 0.5 && selection.height >= 0.5) {
    expand(selection.x, selection.y)
    expand(selection.x + selection.width, selection.y + selection.height)
  }

  for (const stroke of strokes) {
    if (!stroke.points.length) continue
    const half = Math.max(0.5, (stroke.width || 3) / 2)
    for (const point of stroke.points) {
      expand(point.x - half, point.y - half)
      expand(point.x + half, point.y + half)
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY) || maxX <= minX || maxY <= minY) {
    return undefined
  }
  const round1 = (value: number) => Math.round(value * 10) / 10
  return {
    x: round1(minX),
    y: round1(minY),
    width: Math.max(0.5, round1(maxX - minX)),
    height: Math.max(0.5, round1(maxY - minY)),
  }
}

/**
 * Rasterize freehand millimeter brush strokes (and optional box selection) into
 * a source-resolution PNG mask: transparent (alpha 0) = editable pixels,
 * opaque (alpha 255) = pixels protected pixel-for-pixel by finishEditCanvas.
 */
export function imageBrushMask(
  width: number,
  height: number,
  strokes: ImageViewerStroke[],
  selection?: ImageViewerSelection | null,
): string {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Tu navegador no permite preparar la máscara de precisión. Prueba con otro navegador.")

  ctx.fillStyle = "#000"
  ctx.fillRect(0, 0, width, height)

  if (selection && selection.width >= 0.5 && selection.height >= 0.5) {
    ctx.clearRect(
      Math.floor((selection.x * width) / 100),
      Math.floor((selection.y * height) / 100),
      Math.ceil((selection.width * width) / 100),
      Math.ceil((selection.height * height) / 100),
    )
  }

  if (strokes.length > 0) {
    ctx.save()
    ctx.globalCompositeOperation = "destination-out"
    ctx.strokeStyle = "#000"
    ctx.fillStyle = "#000"
    ctx.lineCap = "round"
    ctx.lineJoin = "round"

    for (const stroke of strokes) {
      if (!stroke.points.length) continue
      const lineWidth = Math.max(2, ((stroke.width || 3) * width) / 100)
      ctx.lineWidth = lineWidth
      if (stroke.points.length === 1) {
        ctx.beginPath()
        ctx.arc(
          (stroke.points[0].x * width) / 100,
          (stroke.points[0].y * height) / 100,
          lineWidth / 2,
          0,
          Math.PI * 2,
        )
        ctx.fill()
        continue
      }
      ctx.beginPath()
      ctx.moveTo((stroke.points[0].x * width) / 100, (stroke.points[0].y * height) / 100)
      for (const point of stroke.points.slice(1)) {
        ctx.lineTo((point.x * width) / 100, (point.y * height) / 100)
      }
      ctx.stroke()
    }
    ctx.restore()
  }

  return canvas.toDataURL("image/png")
}

export async function readImageViewerBlob(url: string): Promise<Blob> {
  const { authenticatedFetch } = await import("./authenticated-fetch")
  const response = await authenticatedFetch(url)
  if (!response.ok) throw new Error("No se pudo leer la imagen original. Vuelve a abrirla e inténtalo de nuevo.")
  const blob = await response.blob()
  if (!blob.type.startsWith("image/")) throw new Error("El archivo original no es una imagen disponible.")
  return blob
}

/** Use local bytes so canvas never exports a tainted cross-origin image. */
export async function rasterizeImageAnnotations(url: string, strokes: ImageViewerStroke[]): Promise<string> {
  const objectUrl = URL.createObjectURL(await readImageViewerBlob(url))
  try {
    const source = new Image()
    await new Promise<void>((resolve, reject) => {
      source.onload = () => resolve()
      source.onerror = () => reject(new Error("No se pudo abrir la imagen para guardar las anotaciones."))
      source.src = objectUrl
    })
    const canvas = document.createElement("canvas")
    canvas.width = source.naturalWidth
    canvas.height = source.naturalHeight
    const ctx = canvas.getContext("2d")
    if (!ctx) throw new Error("Tu navegador no permite guardar anotaciones.")
    ctx.drawImage(source, 0, 0)
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    for (const stroke of strokes) {
      if (!stroke.points.length) continue
      ctx.strokeStyle = stroke.color
      ctx.lineWidth = Math.max(1, stroke.width * canvas.width / 100)
      ctx.beginPath()
      ctx.moveTo(stroke.points[0].x * canvas.width / 100, stroke.points[0].y * canvas.height / 100)
      for (const point of stroke.points.slice(1)) ctx.lineTo(point.x * canvas.width / 100, point.y * canvas.height / 100)
      if (stroke.points.length === 1) ctx.lineTo(stroke.points[0].x * canvas.width / 100 + 0.1, stroke.points[0].y * canvas.height / 100)
      ctx.stroke()
    }
    return canvas.toDataURL("image/png")
  } finally { URL.revokeObjectURL(objectUrl) }
}

/** Strokes say where, the text says what: one instruction for the editor. */
export function annotationEditPrompt(prompt: string, strokes: ImageViewerStroke[]): string {
  const zone = maskBoundingBox(strokes)
  if (!zone) return prompt
  const at = (value: number) => `${Math.round(value)} %`
  return `${prompt}\n\nZona marcada por el usuario: desde la izquierda ${at(zone.x)}, desde arriba ${at(zone.y)}, ancho ${at(zone.width)}, alto ${at(zone.height)}. Aplica el cambio a lo marcado y conserva el resto igual.`
}

/** The notes pinned on the picture, as one edit. */
export function commentsEditPrompt(comments: ImageViewerComment[]): string {
  const list = comments.map((comment, index) => `${index + 1}. ${comment.text} (en el punto ${Math.round(comment.x)} % desde la izquierda, ${Math.round(comment.y)} % desde arriba)`)
  return `Aplica estos comentarios sobre la imagen y conserva el resto igual:\n${list.join("\n")}`
}
