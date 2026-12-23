import { useLayoutEffect, useMemo, useRef } from "react"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { UploadReceipts } from "@/lib/composer/upload-receipts"

type ChatId = string | null
type Destination = { owner: string; chatId: ChatId; projectId: string | null; workspaceId: string | null }
export type UploadSignal = (chatId: ChatId) => AbortSignal | null

// A sidebar selection can precede the next visible chat by a slow GET.
// Cancelling this signal touches neither that GET nor an accepted turn.
export function createUploadNavigation(pendingDestination: () => ChatId) {
  let controller: AbortController | undefined
  return {
    signal(chatId: ChatId) {
      const target = pendingDestination()
      if (target && target !== chatId) return null
      return (controller ??= new AbortController()).signal
    },
    cancel() {
      const previous = controller
      controller = undefined
      previous?.abort()
    },
  }
}

type Visit = {
  destination: Destination
  adopting?: string
  signal: AbortSignal
  receipts: UploadReceipts
  files: WeakSet<object>
  current: () => boolean
  close: () => void
}

/** An upload belongs to one visit, even if the user returns to the same
 * chat. Changing the view between Chat and Coding is not a new destination. */
export function useComposerUploads(
  destination: Destination,
  navigation: UploadSignal | undefined,
  release: (files: WeakSet<object>, unmounted: boolean) => void,
) {
  const live = useRef<Destination | null>(null)
  const visit = useRef<Visit | null>(null)
  const session = useMemo(authSessionSignal, [destination.owner])

  useLayoutEffect(() => {
    live.current = destination
    const active = visit.current
    if (!active) return
    const before = active.destination
    // Resolving an initially unknown binding is allowed. A known project
    // being replaced or removed requires a new file selection.
    if (before.owner !== destination.owner ||
        (before.chatId !== destination.chatId && active.adopting !== destination.chatId) ||
        (before.projectId && before.projectId !== destination.projectId) ||
        (before.workspaceId && before.workspaceId !== destination.workspaceId)) {
      active.close()
    } else {
      active.destination = destination
      if (active.adopting === destination.chatId) active.adopting = undefined
    }
  })
  useLayoutEffect(() => () => {
    live.current = null
    visit.current?.close()
  }, [])

  return useMemo(() => ({
    capture() {
      const origin = live.current
      if (!origin?.owner || session.aborted) return
      const active = visit.current
      if (active) return active.current() ? active : undefined
      const route = navigation?.(origin.chatId)
      if (navigation && (!route || route.aborted)) return
      const controller = new AbortController()
      const next: Visit = {
        destination: origin,
        signal: controller.signal,
        files: new WeakSet(),
        receipts: new UploadReceipts(),
        current: () => visit.current === next && !session.aborted && !controller.signal.aborted &&
          (!navigation || navigation(next.destination.chatId) === route ||
            (!!next.adopting && navigation(next.adopting) === route)),
        close() {
          if (visit.current !== next) return
          visit.current = null
          session.removeEventListener("abort", next.close)
          route?.removeEventListener("abort", next.close)
          controller.abort()
          next.receipts.clear()
          release(next.files, !live.current)
        },
      }
      visit.current = next
      session.addEventListener("abort", next.close, { once: true })
      route?.addEventListener("abort", next.close, { once: true })
      return next
    },
    // Called only by the first-turn path that creates the temporary ID or
    // explicitly accepts its draft for the new chat.
    adopt(from: ChatId, to: string) {
      const active = visit.current
      if (active?.current() && to && (from === null || from.startsWith("temp-chat-")) &&
          (active.adopting ?? active.destination.chatId) === from) active.adopting = to
    },
    remove(tempId: string) { visit.current?.receipts.forget(tempId) },
    reset() { visit.current?.close() },
  }), [session, navigation, release])
}
