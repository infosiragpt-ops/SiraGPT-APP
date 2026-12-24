import { pictureTools, type Picture } from "./office-picture"
import { wordPictureXml, wordPictureIndex } from "../../backend/src/services/document-editing/docx-picture-parts"
export { PICTURE_LIMITS, validatePicture } from "./office-picture"

export type WordPicture = Picture & Readonly<{
  scope: "body" | "header" | "footer"
  /** Zero-based paragraph in the owning part. Pagination depends on the reader. */
  paragraph: number
  widthMm: number
  heightMm: number
  floating: boolean
}>

export const {
  hasPictures: hasWordPictures,
  listPictures: listWordPictures,
  replacePicture: replaceWordPicture,
} = pictureTools("docx", wordPictureXml, wordPictureIndex, (pic, preview): WordPicture => ({
  id: pic.id, part: pic.part, name: pic.name, cropped: pic.cropped, preview,
  scope: pic.scope === "header" ? "header" : pic.scope === "footer" ? "footer" : "body",
  paragraph: pic.paragraph, widthMm: pic.widthMm!, heightMm: pic.heightMm!, floating: !!pic.floating,
}))
