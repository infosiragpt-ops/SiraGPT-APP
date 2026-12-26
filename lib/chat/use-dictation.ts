"use client"

import * as React from "react"
import { flushSync } from "react-dom"
import { toast } from "sonner"
import { apiClient } from "@/lib/api"
import { Dictation, whyNoMicrophone } from "@/lib/chat/dictation"

/** With a mouse the caret may come back to the box; on a phone that would open its keyboard. */
export const hasMouse = () => Boolean(window.matchMedia?.("(hover: hover) and (pointer: fine)").matches)

/** The dictation of a message box: `insert` receives the text once, when the person is done. */
export function useDictation(box: React.RefObject<HTMLTextAreaElement | null>, insert: (text: string) => void) {
  const [dictation, setDictation] = React.useState<Dictation | null>(null)
  const [starting, setStarting] = React.useState(false)
  // A second tap while the browser asks for the microphone is the same tap.
  const busy = React.useRef(false)
  const open = React.useRef<Dictation | null>(null)
  const latest = React.useRef(insert)
  React.useLayoutEffect(() => { latest.current = insert })

  const close = React.useCallback((next: Dictation | null = null) => {
    open.current = next
    busy.current = Boolean(next)
    setStarting(false)
    setDictation(next)
    if (!next && hasMouse()) requestAnimationFrame(() => box.current?.focus())
  }, [box])

  const start = React.useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setStarting(true)
    try {
      close(await Dictation.start(
        async (audio, how) => (await apiClient.speechToText(audio, how)).text || "",
        (text) => {
          // The box is there again, with its text, before its caret is placed.
          flushSync(() => {
            close()
            if (text) latest.current(text)
          })
          if (!text) toast.info("No se escuchó ninguna voz. Acércate al micrófono y vuelve a intentarlo.")
        },
      ))
    } catch (error) {
      close()
      toast.error(whyNoMicrophone(error))
    }
  }, [close])

  const cancel = React.useCallback(() => {
    open.current?.cancel()
    close()
  }, [close])

  // Another page: the microphone never stays open behind it.
  React.useEffect(() => () => open.current?.cancel(), [])

  return { dictation, starting, start, cancel }
}
