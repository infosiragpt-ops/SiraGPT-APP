import type { PieceKind, PictureVerdict } from "@/lib/api"
import type { ChatIntent } from "@/lib/ai-service"
import { turnMetadata } from "@/lib/chat/linked-prompts"
import { clipOf, lastPiece } from "../../backend/src/services/chat-pieces"

/** What the server makes as a task of the chat, with the text of its card while it works. */
export const PIECE_LABELS = {
  viz: "Dibujando el gráfico",
  plan: "Dibujando el plano",
  artifact: "Creando la mini app",
  math: "Resolviendo el cálculo",
  speech: "Generando audio",
  music: "Componiendo música",
  webdev: "Creando la página web",
  research: "Buscando en índices académicos",
} as const
export type CloudPiece = keyof typeof PIECE_LABELS

const MADE_FOR: Partial<Record<ChatIntent, CloudPiece>> = {
  chart: "viz", figma: "viz", viz: "viz", plan: "plan", artifact: "artifact", math: "math",
}
export const pieceFor = (intent: ChatIntent): CloudPiece | null => MADE_FOR[intent] || null

/** The chart, plan or app that a message shows. */
export const shownPiece = (message: any): PieceKind | null => (lastPiece(message)?.kind as PieceKind) || null

/** What an answer is, for the same to be made again: also one that failed. */
export function answeredPiece(message: any): CloudPiece | null {
  const made = shownPiece(message) || turnMetadata(message?.metadata).kind || clipOf(message)?.kind
  return Object.keys(PIECE_LABELS).includes(String(made)) ? made as CloudPiece : null
}

/** The voice, the instrument, the length… it was asked with, besides its text. */
export const askedWith = (message: any) => turnMetadata(turnMetadata(message?.metadata).request)

/** Where a message goes, once it was read beside a chart, a plan or an app. */
export function besidePiece(intent: ChatIntent, read: PictureVerdict | null): ChatIntent {
  if (!read?.piece) return intent
  if (read.kind === "change") return read.piece
  // «ahora uno de los gastos» does not name a chart, and «ahora explícame qué es un KPI» asks for none.
  if (read.kind === "another") return intent === "text" || intent === "ambiguous" ? read.piece : intent
  return pieceFor(intent) && intent !== "math" ? "text" : intent
}
