import type { PictureEdit } from "@/lib/image-workspace"

/** An edit sent from the library waits here until its chat opens and draws it. */
const OPENS_WITHIN_MS = 60_000
let waiting: { edit: PictureEdit; since: number } | null = null

export function leavePictureEdit(edit: PictureEdit): void {
  waiting = { edit, since: Date.now() }
}

export function takePictureEdit(chatId?: string | null): PictureEdit | null {
  if (!waiting || waiting.edit.chatId !== chatId) return null
  const { edit, since } = waiting
  waiting = null
  return Date.now() - since < OPENS_WITHIN_MS ? edit : null
}
