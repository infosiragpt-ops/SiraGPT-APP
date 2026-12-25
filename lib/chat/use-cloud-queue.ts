"use client"

import { useEffect, useRef } from "react"
import { createCloudQueue, type CloudQueue, type CloudQueueOptions } from "./cloud-queue"

/** Ties the messages that wait in this page to the cloud. `rows` changes with each of them. */
export function useCloudQueue(owner: string, rows: readonly unknown[], streamingChatIds: readonly string[], page: CloudQueueOptions) {
  const latest = useRef(page)
  latest.current = page
  const cloud = useRef<CloudQueue | null>(null)

  useEffect(() => {
    if (!owner) return
    const queue = createCloudQueue({
      rows: () => latest.current.rows(),
      turnOf: row => latest.current.turnOf(row),
      call: (chatId, ask) => latest.current.call(chatId, ask),
      onLeft: (chatId, left) => latest.current.onLeft(chatId, left),
      onFailed: failed => latest.current.onFailed(failed),
      onMoving: (chatId, held) => latest.current.onMoving(chatId, held),
      onFree: () => latest.current.onFree(),
      follows: chatId => latest.current.follows(chatId),
    })
    cloud.current = queue
    const leaving = () => { if (document.visibilityState === "hidden") queue.flush() }
    document.addEventListener("visibilitychange", leaving)
    return () => {
      document.removeEventListener("visibilitychange", leaving)
      queue.close()
      if (cloud.current === queue) cloud.current = null
    }
  }, [owner])

  useEffect(() => { cloud.current?.changed() }, [rows])
  useEffect(() => { cloud.current?.following(streamingChatIds) }, [streamingChatIds])

  return cloud
}
