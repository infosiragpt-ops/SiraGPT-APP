import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { IMAGE_FORWARD_EVENT, type ChatImageActionPayload, type ImageForwardEventDetail } from "@/lib/chat/image-actions"
import type { UploadSignal } from "@/hooks/use-composer-uploads"

type Target = string | null
type Destination = { id: string; title?: string; userId: string; deletedAt?: unknown }
type Port = {
  owner: string
  chatId: Target
  chats: Destination[]
  getUploadSignal?: UploadSignal
  /** The message being written has files or answers a picture. */
  occupied: boolean
  /** It answers a picture. Its files wait in its chat; this does not. */
  replying: boolean
  streaming: readonly string[]
  selectChat: (chatId: string, onReady: (stillSelected: () => boolean) => void) => void
  openDraft: () => void
  apply: (image: ChatImageActionPayload) => void
}
type Selection = {
  image: ChatImageActionPayload
  owner: string
  origin: string
  visit: AbortSignal
  session: AbortSignal
}
type Delivery = { selection: Selection; destination: Target; current: () => boolean }

function validSource(p: Port | null, s: Selection) {
  return p && p.owner === s.owner && p.chatId === s.origin && !s.session.aborted &&
    !s.visit.aborted && p.getUploadSignal?.(p.chatId) === s.visit
}

/** Forwarding prepares a draft. It never clears a history, starts a chat
 * on the server or sends the image. The reply banner is the single choice. */
export function useImageForward(port: Port) {
  const live = useRef<Port | null>(null)
  const [picker, setPicker] = useState<Selection | null>(null)
  const [delivery, setDelivery] = useState<Delivery | null>(null)
  const session = useMemo(authSessionSignal, [port.owner])
  useLayoutEffect(() => {
    live.current = port
    return () => { live.current = null }
  })
  const close = useCallback(() => setPicker(null), [])

  const choose = useCallback((selection: Selection, destination: Target) => {
    const p = live.current
    if (!p || !validSource(p, selection)) return
    close()
    if (p.replying) {
      toast.warning("Estás respondiendo a otra imagen. Envía o quita esa respuesta antes de cambiar de chat.")
      return
    }
    if (destination && (destination === p.chatId || !p.chats.some(row =>
      row?.id === destination && row.userId === p.owner && !row.deletedAt))) return
    if (destination && p.streaming.includes(destination)) {
      toast.info("Espera a que termine la respuesta en el otro chat antes de adjuntar la imagen.")
      return
    }
    const prepare = (stillSelected: () => boolean) => {
      if (!live.current || selection.session.aborted || !stillSelected()) return
      const visit = p.getUploadSignal?.(destination)
      if (!visit || visit.aborted) return
      setDelivery({ selection, destination, current: () => !visit.aborted && stillSelected() })
    }
    if (destination) {
      // A cached preview is insufficient. Wait for the real history and
      // the exact selection, even when leaving and reopening the same id.
      p.selectChat(destination, prepare)
    } else {
      p.openDraft()
      prepare(() => true)
    }
  }, [close])

  useEffect(() => {
    const handle = (event: Event) => {
      const image = (event as CustomEvent<ImageForwardEventDetail>).detail
      const p = live.current
      if (!p?.chatId || !p.owner || session.aborted || !image?.url ||
          (image.chatId && image.chatId !== p.chatId)) return
      const visit = p.getUploadSignal?.(p.chatId)
      if (!visit || visit.aborted) return
      if (!image.fileId?.trim()) {
        toast.warning("Esta imagen no tiene un archivo disponible para adjuntar.")
        return
      }
      const selection = { image: { ...image }, origin: p.chatId, owner: p.owner, visit, session }
      if (image.mode === "new-chat") choose(selection, null)
      else if (image.mode === "pick-chat") setPicker(selection)
    }
    window.addEventListener(IMAGE_FORWARD_EVENT, handle)
    return () => window.removeEventListener(IMAGE_FORWARD_EVENT, handle)
  }, [choose, session])
  useEffect(() => {
    if (!picker) return
    if (!validSource(live.current, picker)) return close()
    picker.session.addEventListener("abort", close, { once: true })
    picker.visit.addEventListener("abort", close, { once: true })
    return () => {
      picker.session.removeEventListener("abort", close)
      picker.visit.removeEventListener("abort", close)
    }
  }, [picker, close, port.owner, port.chatId])

  // Apply after the composer has restored this chat's draft and cleared
  // the old reply. No timer can later write to an unrelated conversation.
  useEffect(() => {
    if (!delivery) return
    const p = live.current
    const { selection, destination, current } = delivery
    if (!p || p.owner !== selection.owner || selection.session.aborted || !current()) {
      setDelivery(null)
      return
    }
    if (p.chatId !== destination) return
    setDelivery(null)
    if (p.occupied) {
      toast.warning("Hay otra selección en el borrador. La imagen no se añadió.")
      return
    }
    p.apply({ ...selection.image, chatId: destination ?? undefined, messageId: undefined })
  }, [delivery, port.chatId, port.owner])

  return {
    image: picker && picker.owner === port.owner && picker.origin === port.chatId &&
      !picker.visit.aborted && !picker.session.aborted ? picker.image : null,
    chats: picker ? port.chats.filter(row => row?.userId === port.owner && !row.deletedAt) : [],
    currentChatId: port.chatId,
    onClose: close,
    onForwardToNewChat: (image: ChatImageActionPayload) => {
      if (picker?.image === image) choose(picker, null)
    },
    onForwardToChat: (chatId: string, image: ChatImageActionPayload) => {
      if (chatId && picker?.image === image) choose(picker, chatId)
    },
  }
}
