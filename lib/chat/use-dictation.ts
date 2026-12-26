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
  // The microphone can be given when nobody waits for it any more.
  const asked = React.useRef(0)
  const wroteAt = React.useRef(-Infinity)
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
    const mine = ++asked.current
    try {
      const started = await Dictation.start(
        async (audio, how) => (await apiClient.speechToText(audio, how)).text || "",
        (text) => {
          // The box is there again, with its text, before its caret is placed.
          wroteAt.current = performance.now()
          flushSync(() => {
            close()
            if (text) latest.current(text)
          })
          if (!text) toast.info("No se escuchó ninguna voz. Acércate al micrófono y vuelve a intentarlo.")
        },
      )
      if (mine !== asked.current) return started.cancel()
      close(started)
    } catch (error) {
      if (mine !== asked.current) return
      close()
      toast.error(whyNoMicrophone(error))
    }
  }, [close])

  const cancel = React.useCallback(() => {
    asked.current += 1
    open.current?.cancel()
    close()
  }, [close])

  // Another page: the microphone never stays open behind it.
  React.useEffect(() => () => {
    asked.current += 1
    open.current?.cancel()
  }, [])

  /** A tap or an Enter so soon after the text still belongs to «Listo»: it is no order to send. */
  const justWrote = React.useCallback(() => performance.now() - wroteAt.current < 600, [])

  return { dictation, starting, start, cancel, justWrote }
}
