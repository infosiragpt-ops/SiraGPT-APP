import { useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore, type RefObject } from "react"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { createDraftFiles, type Destination, type DraftFiles } from "@/lib/composer/draft-files"

type ChatId = string | null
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

/** The files attached to each chat, for the provider that outlives the pages. */
export function useDraftFiles(owner: string, openChat: RefObject<ChatId>) {
  const draftFiles = useMemo(() => createDraftFiles(owner), [owner])
  useEffect(() => draftFiles.close, [draftFiles])
  const session = authSessionSignal()
  useEffect(() => {
    session.addEventListener("abort", draftFiles.close)
    return () => session.removeEventListener("abort", draftFiles.close)
  }, [draftFiles, session])

  // What is attached right now, for handlers that outlive a render.
  const attachedFiles = useCallback(() => draftFiles.rows(openChat.current), [draftFiles, openChat])
  const uploadedFiles = useSyncExternalStore(draftFiles.subscribe, attachedFiles, attachedFiles)
  const setUploadedFiles = useCallback((change: any[] | ((before: any[]) => any[])) => {
    draftFiles.setRows(openChat.current, change)
  }, [draftFiles, openChat])

  // Closing the page stops the uploads of every chat: the browser asks first.
  const uploading = useSyncExternalStore(draftFiles.subscribe, draftFiles.uploading, draftFiles.uploading)
  useEffect(() => {
    if (!uploading) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [uploading])

  return { draftFiles, uploadedFiles, setUploadedFiles, attachedFiles }
}

/** Ties the composer on screen to its chat's files. Changing the view
 * between Chat and Coding is not a new destination. */
export function useComposerUploads(
  { owner, chatId, projectId, workspaceId }: Destination,
  draftFiles: DraftFiles,
  navigation: UploadSignal | undefined,
  onClose: () => void,
) {
  useLayoutEffect(() => {
    draftFiles.show({
      destination: { owner, chatId, projectId, workspaceId },
      free: id => !navigation || Boolean(navigation(id)),
      onClose,
    })
  }, [draftFiles, owner, chatId, projectId, workspaceId, navigation, onClose])
  useLayoutEffect(() => () => draftFiles.show(null), [draftFiles])
  const progress = () => draftFiles.progress(chatId)
  return useSyncExternalStore(draftFiles.subscribe, progress, progress)
}
