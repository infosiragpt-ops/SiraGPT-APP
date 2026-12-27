"use client"

import * as React from "react"
import { toast } from "sonner"
import { apiClient } from "@/lib/api"
import { whyNoMicrophone } from "@/lib/chat/dictation"
import { VoiceCall, type CallEnd } from "@/lib/chat/voice-call"
import { findPendingTurnMatch } from "@/lib/pending-messages"
import { safeUUID } from "@/lib/safe-uuid"

const GOODBYE: Partial<Record<CallEnd, string>> = {
  microphone: "El micrófono se desconectó y la llamada terminó. La conversación quedó en el chat.",
  quiet: "Terminé la llamada porque no se escuchaba a nadie. La conversación quedó en el chat.",
  unavailable: "La llamada terminó porque el servicio no responde. Vuelve a intentarlo en unos minutos o sigue por escrito.",
}

/** How long a phrase waits for the answer it interrupted to stop being written. */
const WAIT_MS = 10_000

type Asked = { turn: number; key: string; settled?: "done" | "failed" }

/**
 * The voice call of a chat. `send` says a phrase in the chat as any other
 * message, under the given key, and tells when its answer ended; it returns
 * null while the chat cannot take a message yet.
 */
export function useVoiceCall({ messages, place, send, stop }: {
  messages: readonly { role?: unknown; content?: unknown; metadata?: unknown }[] | undefined
  /** The conversation on screen. A call belongs to one. */
  place: string | null
  send: (text: string, key: string) => Promise<boolean> | null
  stop: () => void
}) {
  const [call, setCall] = React.useState<VoiceCall | null>(null)
  const [starting, setStarting] = React.useState(false)
  const [asked, setAsked] = React.useState<Asked | null>(null)
  const open = React.useRef<VoiceCall | null>(null)
  const busy = React.useRef(false)
  // The microphone can be given when nobody waits for it any more.
  const visit = React.useRef(0)
  const home = React.useRef(place)
  /** The phrase that waits for its answer, and whether the chat has it already. */
  const wanted = React.useRef({ key: "", given: false })
  const latest = React.useRef({ send, stop, place })
  React.useLayoutEffect(() => { latest.current = { send, stop, place } })

  const close = React.useCallback(() => {
    open.current = null
    busy.current = false
    wanted.current = { key: "", given: false }
    setStarting(false)
    setCall(null)
    setAsked(null)
  }, [])

  const start = React.useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setStarting(true)
    const mine = visit.current += 1
    home.current = latest.current.place
    try {
      const started = await VoiceCall.start({
        read: (audio, how) => apiClient.speechToText(audio, { ...how, draft: true })
          .then((heard: { text?: string; language?: string }) => ({ text: heard?.text || "", language: heard?.language })),
        say: (text, how) => apiClient.voiceCallSpeech(text, how),
        send: (text, turn) => {
          const key = `chat-send-${safeUUID()}`
          setAsked({ turn, key })
          wanted.current = { key, given: false }
          const settle = (settled: "done" | "failed") => setAsked((now) => (now?.key === key ? { ...now, settled } : now))
          const give = async () => {
            for (const since = Date.now(); wanted.current.key === key && Date.now() - since < WAIT_MS;) {
              const answered = latest.current.send(text, key)
              if (answered) {
                wanted.current.given = true
                return answered
              }
              await new Promise((resolve) => setTimeout(resolve, 100))
            }
            return false
          }
          void give().then((sent) => settle(sent ? "done" : "failed"), () => settle("failed"))
        },
        stop: () => {
          const { given } = wanted.current
          wanted.current = { key: "", given: false }
          // Nothing of the call is being answered: what the chat does is not its business.
          if (given) latest.current.stop()
        },
        ended: (why) => {
          if (open.current) close()
          const goodbye = GOODBYE[why]
          if (goodbye) toast.info(goodbye, { duration: 7_000 })
        },
      })
      if (mine !== visit.current) return started.hangUp()
      open.current = started
      setStarting(false)
      setCall(started)
    } catch (error) {
      if (mine !== visit.current) return
      close()
      toast.error(whyNoMicrophone(error))
    }
  }, [close])

  /** The chat that the first phrase of a call created is the place of the call. */
  const moved = React.useCallback((to: string) => { home.current = to }, [])

  // The answer, as the chat writes it.
  React.useEffect(() => {
    if (!call || !asked) return
    const { assistantIndex } = findPendingTurnMatch(messages as Parameters<typeof findPendingTurnMatch>[0], { idempotencyKey: asked.key })
    const content = assistantIndex >= 0 ? messages?.[assistantIndex]?.content : ""
    call.answer(asked.turn, typeof content === "string" ? content : "", asked.settled ?? "writing")
  }, [call, asked, messages])

  const leave = React.useCallback(() => {
    visit.current += 1
    const current = open.current
    close()
    current?.hangUp()
  }, [close])

  // Another conversation, or another page: the microphone never stays open behind it.
  React.useEffect(() => { if (busy.current && place !== home.current) leave() }, [place, leave])
  React.useEffect(() => leave, [leave])

  return { call, starting, start, moved }
}
