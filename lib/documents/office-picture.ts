import { DocumentProblem, MAX_SOURCE_BYTES, mime, requireValue } from "./model"
import { openPackage, type PackageData } from "./xml-package"
import { swapPicture, verifyPictures, mime as mediaType } from "../../backend/src/services/document-editing/office-picture-parts"

export const PICTURE_LIMITS = Object.freeze({ bytes: 5 * 1024 * 1024, pixels: 16_000_000, count: 100 })

function equal(first: ArrayBuffer, second: ArrayBuffer) {
  if (first.byteLength !== second.byteLength) return false
  const right = new Uint8Array(second)
  return new Uint8Array(first).every((byte, i) => right[i] === byte)
}

function raster(input: ArrayBuffer, type: string) {
  requireValue(input.byteLength <= PICTURE_LIMITS.bytes, "limit")
  requireValue(input.byteLength >= 24, "invalid")
  const data = new DataView(input)
  const u16 = (offset: number) => data.getUint16(offset)
  const u32 = (offset: number) => data.getUint32(offset)
  let width = 0, height = 0
  const png = u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a
  if (png) {
    requireValue(u32(8) === 13 && u32(12) === 0x49484452, "invalid")
    width = u32(16)
    height = u32(20)
    let payload = false, end = false
    for (let p = 33; p + 12 <= input.byteLength;) {
      const length = u32(p), tag = u32(p + 4)
      requireValue(tag !== 0x6163544c, "unsupported") // acTL (animated PNG)
      if (tag === 0x49444154 && length) payload = true
      p += 12 + length
      if (tag === 0x49454e44) { end = !length && p === input.byteLength; break }
    }
    requireValue(payload && end, "invalid")
  } else {
    requireValue(u16(0) === 0xffd8 && u16(input.byteLength - 2) === 0xffd9, "unsupported")
    // Read dimensions before handing the file to a decoder. Only baseline,
    // extended sequential and progressive single-frame JPEG are supported.
    for (let p = 2; p + 4 < input.byteLength;) {
      const marker = u16(p), size = u16(p + 2)
      requireValue((marker & 0xff00) === 0xff00 && size >= 2 && p + 2 + size <= input.byteLength, "invalid")
      if (marker === 0xffda) break
      if (marker >= 0xffc0 && marker <= 0xffc2) {
        requireValue(size >= 8 && !width, "invalid")
        width = u16(p + 7)
        height = u16(p + 5)
      }
      p += 2 + size
    }
  }
  const extension = png ? "png" : "jpeg"
  requireValue(!type || type.toLowerCase().replace(/^image\/jpg$/, "image/jpeg") === mediaType(extension), "unsupported")
  requireValue(width > 0 && height > 0, "invalid")
  requireValue(width * height <= PICTURE_LIMITS.pixels, "limit")
  return { extension, pixels: width * height, width, height }
}

async function replacement(input: Blob, upright = false) {
  requireValue(input.size > 0, "invalid")
  requireValue(input.size <= PICTURE_LIMITS.bytes, "limit")
  const bytes = await input.arrayBuffer()
  requireValue(bytes.byteLength === input.size, "invalid")
  const { extension, width, height } = raster(bytes, input.type)
  requireValue(typeof createImageBitmap === "function", "unsupported")
  try {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: mediaType(extension) }))
    try {
      if (upright) requireValue(bitmap.width === width && bitmap.height === height, "unsupported")
    } finally { bitmap.close() }
  } catch (error) {
    if (error instanceof DocumentProblem) throw error
    throw new DocumentProblem("invalid")
  }
  return { bytes, extension, width, height }
}

/** New native shapes need the original dimensions. Reject a photo if
 * the browser applies an orientation that swaps the encoded axes. */
export function decodePicture(input: Blob) {
  return replacement(input, true)
}

export async function validatePicture(input: Blob): Promise<void> {
  await replacement(input)
}

type PictureRow = {
  index: number
  editable: boolean
  part: string
  partName: string
  extension: string
  id?: string
  legacy?: boolean
}

export type Picture = Readonly<{
  id: string
  part: string
  name: string
  preview: Blob
  cropped: boolean
}>

export function pictureTools<Row extends PictureRow, Target extends Picture>(
  format: "pptx" | "docx",
  pictureXml: (name: string) => boolean,
  pictureIndex: (names: string[], xml: (name: string) => XMLDocument | undefined) => { images: Row[] },
  describe: (pic: Row, preview: Blob) => Target,
) {
  // Selections cannot survive a change to the materialized source. The
  // source snapshot is shared, privately, by all choices of a single list.
  const sources = new WeakMap<Target, ArrayBuffer>()
  const purpose = format === "pptx" ? "presentation" : undefined
  const media = format === "pptx" ? /^ppt\/media\/[^/]+\.(png|jpe?g)$/i : /^word\/media\/[^/]+\.(png|jpe?g)$/i

  async function indexFor(pkg: PackageData) {
    const docs = new Map<string, XMLDocument>()
    for (const name of pkg.names.filter(pictureXml)) docs.set(name, await pkg.xml(name))
    try { return pictureIndex(pkg.names, (name: string) => docs.get(name)) }
    catch { throw new DocumentProblem("protected") }
  }

  async function candidates(pkg: PackageData, state: Awaited<ReturnType<typeof indexFor>>) {
    const pictures: Target[] = []
    const loaded = new Map<string, Blob | null>()
    let bytes = 0, pixels = 0
    const eligible = state.images.filter(pic => pic.editable && !pic.legacy && /^(?:png|jpe?g)$/.test(pic.extension))
    requireValue(eligible.length <= PICTURE_LIMITS.count, "limit")
    for (const pic of eligible) {
      if (!loaded.has(pic.partName)) {
        const input = await pkg.zip.file(pic.partName)!.async("arraybuffer")
        const type = mediaType(pic.extension)
        let size: number
        try { size = raster(input, type).pixels }
        catch { loaded.set(pic.partName, null); continue }
        bytes += input.byteLength
        pixels += size
        requireValue(bytes <= MAX_SOURCE_BYTES && pixels <= 64_000_000, "limit")
        loaded.set(pic.partName, new Blob([input], { type }))
      }
      const preview = loaded.get(pic.partName)
      if (preview) pictures.push(Object.freeze(describe(pic, preview)))
    }
    return pictures
  }

  /** Unsupported pictures do not block ordinary text editing. */
  async function hasPictures(pkg: PackageData): Promise<boolean> {
    if (!pkg.names.some(name => media.test(name))) return false
    try { return (await candidates(pkg, await indexFor(pkg))).length > 0 }
    catch { return false }
  }

  async function listPictures(input: ArrayBuffer): Promise<readonly Target[]> {
    requireValue(input.byteLength <= MAX_SOURCE_BYTES, "limit")
    const source = input.slice(0)
    const pkg = await openPackage(source, purpose)
    const pictures = await candidates(pkg, await indexFor(pkg))
    for (const picture of pictures) sources.set(picture, source)
    return Object.freeze(pictures)
  }

  async function replacePicture(input: ArrayBuffer, target: Target, image: Blob): Promise<Blob> {
    const source = sources.get(target)
    requireValue(source && equal(source, input), "protected")
    const { bytes, extension } = await replacement(image)
    const pkg = await openPackage(source, purpose)
    const before = await indexFor(pkg)
    const pic = before.images.find(p => p.editable && p.part === target.part && p.id === target.id)
    requireValue(pic, "protected")
    const previous = await pkg.zip.file(pic.partName)!.async("arraybuffer")
    requireValue(!equal(previous, bytes), "noContent")
    const { partName, changed, removed } = swapPicture(before, pic, extension)
    if (removed) pkg.zip.remove(removed)
    pkg.zip.file(partName, bytes, { compression: "DEFLATE", createFolders: false })
    for (const name of changed) pkg.changed.add(name)
    const result = await pkg.build(false)
    requireValue(result.byteLength <= MAX_SOURCE_BYTES, "limit")

    const copy = await openPackage(result, purpose)
    const after = await indexFor(copy)
    try { verifyPictures(before, after, pic.index, partName) }
    catch { throw new DocumentProblem("verify") }
    requireValue(equal(await copy.zip.file(partName)!.async("arraybuffer"), bytes), "verify")
    if (pic.partName !== partName && !removed) {
      requireValue(equal(await copy.zip.file(pic.partName)!.async("arraybuffer"), previous), "verify")
    }
    // Include the replacement in the aggregate preview budget. An image-only
    // copy must still have a working picker after reopening.
    await candidates(copy, after)
    return new Blob([result], { type: mime(format) })
  }

  return { hasPictures, listPictures, replacePicture }
}
