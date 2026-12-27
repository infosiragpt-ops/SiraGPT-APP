import type { PieceKind, PictureVerdict } from "@/lib/api"
import { imageAssetsFromMessages } from "@/lib/image-workspace"
import { shownPiece } from "@/lib/chat/cloud-pieces"
import { asksAboutPicture, isAttachedImageEditPrompt, isImageEditFollowup, latestAnswerPicture, ordersChange, plainPictureOrder } from "@/lib/chat/image-followup"
import { collectImageUploadFileIds } from "@/lib/chat/image-references"
import { detectCodingIntent } from "@/lib/software-build-intent"
import { linkedPictures, ordersWriting, pictureDoubt, pictureRequest, PICTURE_IN_VIEW, recordingRequest } from "../../backend/src/services/media/media-request"
import { recalledPictures } from "../../backend/src/services/media/picture-recall"
import { orders3d } from "../../backend/src/services/media/model-request"
import { onlyAsksGif, videoInView } from "../../backend/src/services/media/gif-request"

export interface PictureTurn {
  messages: any[]
  /** The picture the person is replying to. */
  repliedId?: string
  /** The pictures sent with the message. */
  attachedIds: string[]
  /** Something was attached: a new chart is made from it, not from the one in view. */
  withFiles?: boolean
  /** Puts the question to the model the person picked; null when it did not answer. */
  ask: () => Promise<PictureVerdict | null>
}

const hasPicture = (message: any): boolean =>
  imageAssetsFromMessages([message]).length > 0 || linkedPictures(message?.content).some(({ figure }) => !figure)

const ON_A_PICTURE = new Set<PictureVerdict["kind"]>(["edit", "join", "again", "move"])
/** What a message does with a picture that is not in this chat. */
const FROM_BEFORE: Partial<Record<PictureVerdict["kind"], PictureVerdict["kind"]>> = { join: "edit", again: "about", move: "about" }

/** «gracias», «me encantó», «crea un Word»: said with a tool on, and plainly not for it. */
export const isPlainlyForTheChat = (text: string): boolean => !recordingRequest(text) && !pictureDoubt(text, { inView: true })

/**
 * With the video, music or voice tool on: null for what it makes, which is what
 * most messages there ask for. «gracias», «¿qué acordes tiene?» or «crea un
 * Word» are not, and each video, song or audio is paid for.
 */
export async function readToolTurn(text: string, ask: () => Promise<PictureVerdict | null>): Promise<PictureVerdict | null> {
  if (recordingRequest(text)) return null
  if (isPlainlyForTheChat(text)) return { kind: "words" }
  const said = await ask()
  if (!said) return pictureDoubt(text, { inView: true }) === "answer" || ordersWriting(text) ? { kind: "words" } : null
  return said.kind === "make" ? null : { kind: said.kind === "draw" ? "draw" : "words" }
}

/** What the chat shows last, and a message may be about without naming it: a chart, plan, app or 3D model, or a picture. */
function inView(messages: any[]): PieceKind | "picture" | null {
  for (const message of messages.slice(-PICTURE_IN_VIEW).reverse()) {
    const piece = shownPiece(message)
    if (piece) return piece
    if (hasPicture(message)) return "picture"
  }
  return null
}

/** «haz otro igual pero con la web», «haz la web más grande»: of something already there. */
const REFERS_BACK_RE = /\b(?:otr[oa]s?|igual(?:es)?|mism[oa]s?|parecid[oa]s?|version(?:es)?|variantes?)\b|\b(?:mas|menos)\s+(?:grandes?|chic[oa]s?|pequen[oa]s?|visibles?|clar[oa]s?|oscur[oa]s?|legibles?|arriba|abajo)\b|\bse\s+(?:vea|lea|note)\b/

/**
 * Whether words of programming may be about a picture or a mini app, for the
 * picked model to say: a reply to one is, and in a chat without software to
 * change so are «agrega la web abajo» and «cambia el nombre de la app» beside
 * one. «Crea una web» is a program.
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
  if (files.length ? collectImageUploadFileIds(files).length !== files.length : !inView(messages)) return false
  return kind !== "create" || REFERS_BACK_RE.test(text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase())
}

/**
 * Null when the message has nothing to do with a picture, nor with the chart,
 * plan, app or 3D model in view. The words settle what is plain, without waiting;
 * anything else is asked, and without an answer the words decide too.
 */
export async function readPictureTurn(text: string, turn: PictureTurn): Promise<PictureVerdict | null> {
  const { messages, repliedId, attachedIds, withFiles } = turn
  // «pásalo a gif» after a video: that same one, which needs no picture.
  if (!repliedId && !attachedIds.length && !withFiles && onlyAsksGif(text) && videoInView(messages)) return { kind: "move", pictureIds: [] }
  const shown = repliedId || attachedIds.length ? "picture" : inView(messages)
  const piece = shown === "picture" || withFiles ? null : shown
  const doubt = pictureDoubt(text, { inView: shown === "picture" ? "picture" : Boolean(piece) })
  if (!doubt) return null
  const said = await turn.ask()
  const inThreeD = !said && doubt === "any" && orders3d(text)
  if (piece && !said && !inThreeD) {
    const kind = ordersChange(text) ? "change" : doubt === "answer" ? "words" : null
    if (kind) return { kind, piece }
  }
  // «la foto que te mandé ayer» is found by the server, also with another one in view.
  const recalled = shown === "picture" && (repliedId || attachedIds.length) ? null : recalledPictures(text)
  const fromBefore = Boolean(recalled?.elsewhere || recalled?.pictures.some(({ role, days }) => !role && days))
  const pictureId = fromBefore ? null : said?.pictureId || repliedId || attachedIds[0] || latestAnswerPicture(messages, text)
  // «junta esta con la foto que te mandé ayer»: the server finds the other one, or shows it.
  if (said && fromBefore) return { kind: FROM_BEFORE[said.kind] || said.kind, ...(said.piece ? { piece: said.piece } : {}), pictureId }
  if (inThreeD) return { kind: "model3d", pictureId }
  // What is changed, joined or animated has to be here.
  if (said && (!ON_A_PICTURE.has(said.kind) || pictureId || (said.kind === "edit" && recalled))) return { ...said, pictureId }
  const plain = doubt === "any" && !recalled ? plainPictureOrder(text, messages, repliedId ? [repliedId] : attachedIds) : null
  if (plain && plain.kind !== "edit") return { ...plain, pictureId: plain.pictureIds[0] }
  if (repliedId) return { kind: asksAboutPicture(text) ? "about" : "edit", pictureId }
  if (pictureId && (attachedIds.length ? isAttachedImageEditPrompt(text) : isImageEditFollowup(text))) return { kind: "edit", pictureId, ...plain }
  // «hazme una caricatura» says it all with the photo beside it.
  const { asks, direct } = pictureRequest(text)
  return direct || (asks && attachedIds.length) ? { kind: "draw" } : null
}
