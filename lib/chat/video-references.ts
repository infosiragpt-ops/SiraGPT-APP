import { imageAssetFromFile, imageAssetsFromMessages } from "@/lib/image-workspace";
import { anotherPart, gifOfVideo, ownVideoInView } from "../../backend/src/services/media/gif-request";
import { isAudioComposerFile, isVideoComposerFile, parseMessageFiles } from "./composer-files";
import type { VideoAspectRatio } from "./media-composer-config";

type ImageFile = { id?: string; fileId?: string; url?: string; imageUrl?: string; filename?: string; name?: string; userId?: string; mimeType?: string; type?: string };

function isImage(file: ImageFile): boolean {
  return file.type === 'image' || String(file.mimeType || file.type || '').startsWith('image/')
    || /\.(png|jpe?g|webp|gif|avif)(?:[?#]|$)/i.test(file.filename || file.name || file.url || '');
}

export async function resolveVideoReferenceUrls(options: {
  fileIds?: string[];
  sourceImageUrls?: string[];
  sourceImageFiles?: ImageFile[];
  uploadedFiles?: ImageFile[];
  backendBaseUrl: string;
  getFile: (id: string) => Promise<unknown>;
}): Promise<string[]> {
  const urls: string[] = [];
  const resolvedIds = new Set<string>();
  const urlsById = new Map<string, string>();
  const explicitUrls: string[] = [];
  const add = (value?: string) => {
    const raw = String(value || '').trim();
    if (!raw) return false;
    // Browser blob previews are not accessible to a cloud provider. Resolve
    // their persisted File id below rather than sending a fictitious URL.
    if (raw.startsWith('blob:')) return false;
    if (!/^(https?:\/\/|data:image\/(?:png|jpeg|webp);base64,|\/uploads\/|\/api\/agent\/artifact\/)/i.test(raw)) {
      throw new Error('La imagen de referencia no tiene una dirección válida. Vuelve a adjuntarla.');
    }
    const url = raw.startsWith('/') ? `${options.backendBaseUrl.replace(/\/$/, '')}${raw}` : raw;
    if (!urls.includes(url)) urls.push(url);
    return url;
  };
  for (const url of options.sourceImageUrls || []) {
    const resolved = add(url);
    if (!resolved) throw new Error('La imagen de referencia aún no está guardada. Espera a que termine la carga.');
    explicitUrls.push(resolved);
  }
  const selectedIds = new Set([...(options.fileIds || []), ...(options.sourceImageFiles || []).map((file) => file.id || file.fileId).filter((id): id is string => Boolean(id))]);
  const candidates = [
    ...(options.sourceImageFiles || []),
    ...(options.uploadedFiles || []).filter((file) => selectedIds.has(String(file.id || file.fileId || ''))),
  ];
  for (const file of candidates) {
    if (!isImage(file)) continue;
    const id = file.id || file.fileId;
    const url = file.url || file.imageUrl || (file.filename && file.userId ? `/uploads/${file.userId}/${file.filename}` : undefined);
    const resolved = add(url);
    if (resolved) { if (id) { resolvedIds.add(id); urlsById.set(id, resolved); } }
    else if (!id) throw new Error('La imagen de referencia aún no está guardada. Vuelve a adjuntarla.');
  }
  for (const id of selectedIds) {
    if (resolvedIds.has(id)) continue;
    let result: unknown;
    try { result = await options.getFile(id); }
    catch { throw new Error('No se pudo recuperar una imagen o archivo adjunto. Vuelve a adjuntarlo antes de generar el vídeo.'); }
    const file = ((result as { file?: ImageFile })?.file || result) as ImageFile | null;
    if (!file) throw new Error('No se encontró uno de los archivos adjuntos. Vuelve a adjuntarlo.');
    if (!isImage(file)) continue;
    const url = file.url || file.imageUrl || (file.filename && file.userId ? `/uploads/${file.userId}/${file.filename}` : undefined);
    const resolved = add(url);
    if (!resolved) throw new Error('No se pudo recuperar la imagen de referencia. Vuelve a adjuntarla.');
    urlsById.set(id, resolved);
  }
  // A blob requiring asynchronous lookup must keep its original position
  // relative to references that already had persisted URLs.
  const orderedIds = selectedIds.size ? [...selectedIds] : candidates.map((file) => file.id || file.fileId || '');
  return [...new Set([...explicitUrls, ...orderedIds.map((id) => urlsById.get(id)).filter((url): url is string => Boolean(url)), ...urls])];
}

/**
 * The person's own video that a message wants as a GIF: the one sent with it
 * («haz un gif de los primeros 3 segundos») or, said after that GIF, the same
 * one («mejor del segundo 5 al 8»). Of a long video only the sound may have
 * been uploaded: the server says so.
 */
export function ownVideoForGif(text: string, files: any[], messages: any[]): { files: any[] } | null {
  if (!files.length) return anotherPart(text) && ownVideoInView(messages) ? { files: [] } : null;
  const file = gifOfVideo(text) && files.find((one) => isVideoComposerFile(one) || isAudioComposerFile(one));
  return file ? { files: [file] } : null;
}

/** Where the server reads each of these pictures of a chat: one drawn inside an answer in words is known by its link. */
export function pictureAddresses(ids: string[], messages: any[]): string[] {
  const inChat = imageAssetsFromMessages(messages);
  return ids.map((id) => inChat.find(({ fileId }) => fileId === id)?.url
    || (/^artifact:[a-f0-9]{6,64}$/i.test(id) ? `/api/agent/artifact/${id.slice("artifact:".length)}` : "")).filter(Boolean);
}

type Size = { width?: number; height?: number };

/** The size of a picture that the page shows. Null when it does not load. */
export const sizeOfPicture = (url: string, waitMs = 1500) => new Promise<Size | null>((resolve) => {
  const picture = new Image();
  const timer = setTimeout(() => resolve(null), waitMs);
  const done = (size: Size | null) => { clearTimeout(timer); resolve(size); };
  picture.onload = () => done({ width: picture.naturalWidth, height: picture.naturalHeight });
  picture.onerror = () => done(null);
  picture.src = url;
});

/**
 * The shape of a video made from a picture, which is the picture's own. Every
 * model takes the wide one and the tall one; the square one, only some.
 * @param taken  the shapes that the model says it takes, when it says so
 */
export function videoShapeOf(picture: Size | null, model: string, taken?: string[]): VideoAspectRatio | null {
  const ratio = Number(picture?.width) / Number(picture?.height);
  if (!(ratio > 0)) return null;
  const nearest = ratio < 1 ? "9:16" : "16:9";
  if (ratio < 0.87 || ratio > 1.15) return nearest;
  const square = /veo|sora|ltx/i.test(model) ? "auto" : "1:1";
  return !taken?.length || taken.includes(square) ? square : nearest;
}

// Reuse the latest visible image-bearing turn (uploaded or generated), keeping
// the complete ordered set. Capacity checks belong to the selected model. Each
// one is read where it is kept: the preview of a photo just sent is only of this page.
export function collectLatestVideoReferenceUrls(messages: readonly unknown[]): string[] {
  for (const entry of [...messages].reverse()) {
    const message = entry as { deletedAt?: unknown; files?: unknown; content?: unknown };
    if (!message || message.deletedAt) continue;
    const allFiles = parseMessageFiles(message.files);
    const files = allFiles.filter((value) => {
      const file = value as ImageFile & { deletedAt?: unknown };
      return file && !file.deletedAt && isImage(file);
    });
    const urls = files.map((file) => imageAssetFromFile(file).url.trim()).filter(Boolean);
    if (urls.length) return [...new Set(urls)];
    // A removed attachment may still leave its URL in legacy message text.
    // Do not resurrect hidden pixels through that fallback.
    if (allFiles.some((value) => (value as { deletedAt?: unknown })?.deletedAt)) continue;
    const content = String(message.content || '').trim();
    if (/^https?:\/\//i.test(content) && /\.(?:png|jpe?g|webp|gif|avif)(?:\?|#|$)/i.test(content)) return [content];
  }
  return [];
}
