import { useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore, type RefObject } from "react"
import { storageKey } from "@/hooks/use-chat-draft"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { resolveUploadFileId } from "@/lib/chat/composer-files"
import { serializeComposerQueueFiles } from "@/lib/chat/composer-queue"
import { createDraftFiles, type Destination, type DraftFiles, type SavedFiles } from "@/lib/composer/draft-files"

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

/** A chat's uploaded files wait next to its unsent text: a reload finds both. */
function savedFiles(owner: string): SavedFiles {
  const keyOf = (chatId: ChatId) => {
    const text = chatId?.startsWith("temp-chat-") ? null : storageKey(owner, chatId)
    return text && `${text}:files`
  }
  const lasting = (files: any[]) => files.flatMap(file => serializeComposerQueueFiles([file]))
  const read = (chatId: ChatId) => {
    const key = keyOf(chatId)
    try {
      const files = JSON.parse((key && window.localStorage.getItem(key)) || "[]")
      return Array.isArray(files) ? lasting(files) : []
    } catch { return [] }
  }
  return {
    read,
    write(chatId, before, after) {
      const key = keyOf(chatId)
      if (!key) return
      // Another tab can have its own files in this chat.
      const here = new Set([...before, ...after].map(resolveUploadFileId))
      const files = [...read(chatId).filter(file => !here.has(resolveUploadFileId(file))), ...lasting(after)]
      try {
        if (files.length) window.localStorage.setItem(key, JSON.stringify(files))
        else window.localStorage.removeItem(key)
      } catch { /* Blocked or full: they last until the page is reloaded. */ }
    },
  }
}

/** The files attached to each chat, for the provider that outlives the pages. */
export function useDraftFiles(owner: string, openChat: RefObject<ChatId>) {
  const draftFiles = useMemo(() => createDraftFiles(owner, savedFiles(owner)), [owner])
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
