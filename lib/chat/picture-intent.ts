import type { PictureVerdict } from "@/lib/api"
import { imageAssetsFromMessages } from "@/lib/image-workspace"
import { asksAboutPicture, isAttachedImageEditPrompt, isImageEditFollowup, latestAnswerPicture } from "@/lib/chat/image-followup"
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

/**
 * Null when the message has nothing to do with a picture. The words settle what
 * is plain, without waiting; anything else is asked, and without an answer the
 * words decide too.
 */
export async function readPictureTurn(text: string, turn: PictureTurn): Promise<PictureVerdict | null> {
  const { messages, repliedId, attachedIds } = turn
  const inView = Boolean(repliedId || attachedIds.length || messages.slice(-PICTURE_IN_VIEW).some(hasPicture))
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
