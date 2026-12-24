import type { PictureVerdict } from "@/lib/api"
import { imageAssetsFromMessages } from "@/lib/image-workspace"
import { asksAboutPicture, isAttachedImageEditPrompt, isImageEditFollowup, latestAnswerPicture } from "@/lib/chat/image-followup"
import { collectImageUploadFileIds } from "@/lib/chat/image-references"
import { detectCodingIntent } from "@/lib/software-build-intent"
import { linkedPictures, pictureDoubt, pictureRequest, PICTURE_IN_VIEW } from "../../backend/src/services/media/media-request"

export interface PictureTurn {
  messages: any[]
  /** The picture the person is replying to. */
  repliedId?: string
  /** The pictures sent with the message. */
  attachedIds: string[]
  /** Puts the question to the model the person picked; null when it did not answer. */
  ask: () => Promise<PictureVerdict | null>
}

const hasPicture = (message: any): boolean =>
  imageAssetsFromMessages([message]).length > 0 || linkedPictures(message?.content).some(({ figure }) => !figure)
const showsPicture = (messages: any[]): boolean => messages.slice(-PICTURE_IN_VIEW).some(hasPicture)

/** «haz otro igual pero con la web», «haz la web más grande»: of something already there. */
const REFERS_BACK_RE = /\b(?:otr[oa]s?|igual(?:es)?|mism[oa]s?|parecid[oa]s?|version(?:es)?|variantes?)\b|\b(?:mas|menos)\s+(?:grandes?|chic[oa]s?|pequen[oa]s?|visibles?|clar[oa]s?|oscur[oa]s?|legibles?|arriba|abajo)\b|\bse\s+(?:vea|lea|note)\b/

/**
 * Whether words of programming may be about a picture, for the picked model to
 * say: a reply to one is, and in a chat without software to change so are
 * «agrega la web abajo» and «cambia el nombre de la app» beside one. «Crea una
 * web» is a program.
 */
export function codeWordsMeanPicture(text: string, { replied, files, messages, hasProject }: {
  replied: boolean
  /** Everything attached to the message. */
  files: any[]
  messages: any[]
  hasProject: boolean
}): boolean {
  if (replied) return true
  const { active, kind, repositoryUrl } = detectCodingIntent(text)
  if (!active || hasProject || repositoryUrl || text.includes("```")) return false
  if (files.length ? collectImageUploadFileIds(files).length !== files.length : !showsPicture(messages)) return false
  return kind !== "create" || REFERS_BACK_RE.test(text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase())
}

/**
 * Null when the message has nothing to do with a picture. The words settle what
 * is plain, without waiting; anything else is asked, and without an answer the
 * words decide too.
 */
export async function readPictureTurn(text: string, turn: PictureTurn): Promise<PictureVerdict | null> {
  const { messages, repliedId, attachedIds } = turn
  const inView = Boolean(repliedId || attachedIds.length || showsPicture(messages))
  if (!pictureDoubt(text, { inView })) return null
  const said = await turn.ask()
  const pictureId = said?.pictureId || repliedId || attachedIds[0] || latestAnswerPicture(messages, text)
  // A change needs the picture it changes.
  if (said && (said.kind !== "edit" || pictureId)) return { kind: said.kind, pictureId }
  if (repliedId) return { kind: asksAboutPicture(text) ? "about" : "edit", pictureId }
  if (pictureId && (attachedIds.length ? isAttachedImageEditPrompt(text) : isImageEditFollowup(text))) return { kind: "edit", pictureId }
  // «hazme una caricatura» says it all with the photo beside it.
  const { asks, direct } = pictureRequest(text)
  return direct || (asks && attachedIds.length) ? { kind: "draw" } : null
}
