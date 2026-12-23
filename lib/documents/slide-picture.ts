import { pictureTools, type Picture } from "./office-picture"
import { pictureXml, pictureIndex } from "../../backend/src/services/document-editing/pptx-picture-parts"
export { PICTURE_LIMITS, validatePicture } from "./office-picture"

export type SlidePicture = Picture & Readonly<{ slide: number }>

export const {
  hasPictures: hasSlidePictures,
  listPictures: listSlidePictures,
  replacePicture: replaceSlidePicture,
} = pictureTools("pptx", pictureXml, pictureIndex, (pic, preview): SlidePicture => ({
  slide: pic.slideNumber - 1, id: pic.id, part: pic.part, name: pic.name, cropped: !!pic.cropped, preview,
}))
