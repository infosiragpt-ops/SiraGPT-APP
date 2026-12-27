import { normalizeBackendAssetUrl } from "@/lib/attachment-url"

/** A 3D model that an answer gives (backend/src/services/media/model-task.js). */
export interface Model3d {
  fileId: string
  url: string
  /** The name of its file, «logo-cafe-norte.glb». */
  name: string
  title: string
  /** The picture that it was made from, shown until the model is there. */
  posterUrl?: string
}

export const modelsOf = (files: unknown): Model3d[] => (Array.isArray(files) ? files : []).flatMap((file) => {
  const url = file?.type === "model3d" && file.fileId ? normalizeBackendAssetUrl(file.url) : null
  if (!url) return []
  return [{
    fileId: String(file.fileId), url, name: String(file.name || "modelo.glb"), title: String(file.title || "Modelo 3D"),
    posterUrl: normalizeBackendAssetUrl(file.posterUrl) || undefined,
  }]
})

const measure = (value: number) => (value < 1 ? value.toFixed(1) : value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value))).replace(".", ",")

/** «20 × 10 × 2,3 cm»: wide, tall and deep. */
export const sizeInWords = (size: readonly number[]): string => {
  const [unit, each] = Math.max(...size) >= 100 ? ["m", 0.01] : ["cm", 1]
  return `${size.map((value) => (unit === "m" ? (value * each).toFixed(2).replace(".", ",") : measure(value))).join(" × ")} ${unit}`
}

/** How a phone shows it in the room where the person is; null where it cannot. */
export function roomViewer(): "iphone" | "android" | null {
  if (typeof navigator === "undefined") return null
  if (/android/i.test(navigator.userAgent)) return "android"
  // A browser that does not say which links it knows throws.
  try { return document.createElement("a").relList.supports("ar") ? "iphone" : null } catch { return null }
}

/** Android opens the model by its address. */
export const androidRoom = (url: string, title: string, back: string) =>
  `intent://arvr.google.com/scene-viewer/1.0?file=${encodeURIComponent(url)}&mode=ar_preferred&title=${encodeURIComponent(title)}#Intent;scheme=https;package=com.google.android.googlequicksearchbox;action=android.intent.action.VIEW;S.browser_fallback_url=${encodeURIComponent(back)};end;`
