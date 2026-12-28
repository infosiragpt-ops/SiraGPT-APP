"use client"

import * as React from "react"
import { toast } from "sonner"
import { apiClient } from "@/lib/api"
import { whyNoMicrophone } from "@/lib/chat/dictation"
import { VoiceConversation } from "@/lib/chat/voice-conversation"
import { getNaturalSpeechEngine, isSpeechSupported, loadVoices } from "@/lib/speech/natural-speech-engine"
import { hasMouse } from "@/lib/chat/use-dictation"

function speakWithBrowserEngine(
  text: string,
  signal: AbortSignal,
  onChunk?: (sentence: string) => void,
): Promise<void> {
  if (!isSpeechSupported() || signal.aborted) return Promise.resolve()
  const engine = getNaturalSpeechEngine()
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      offChunk()
      offEnd()
      offError()
      signal.removeEventListener("abort", onAbort)
      resolve()
    }
    const onAbort = () => {
      engine.cancel()
      finish()
    }
    const offChunk = engine.on("chunk", ({ text: sentence }) => onChunk?.(sentence))
    const offEnd = engine.on("end", finish)
    const offError = engine.on("error", finish)
    signal.addEventListener("abort", onAbort, { once: true })
    void engine.speak(text).catch(finish)
  })
}

async function speakWithAudioUrl(url: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || typeof Audio === "undefined") return false
  return new Promise<boolean>((resolve) => {
    const audio = new Audio(url)
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      signal.removeEventListener("abort", onAbort)
      audio.onended = null
      audio.onerror = null
      resolve(ok)
    }
    const onAbort = () => {
      audio.pause()
      audio.src = ""
      done(true)
    }
    audio.onended = () => done(true)
    audio.onerror = () => done(false)
    signal.addEventListener("abort", onAbort, { once: true })
    void audio.play().catch(() => done(false))
  })
}

async function speakReply(
  text: string,
  { signal, onChunk }: { signal: AbortSignal; onChunk?: (sentence: string) => void },
): Promise<void> {
  if (!text.trim() || signal.aborted) return
  let savedVoiceId: string | null = null
  try { savedVoiceId = localStorage.getItem("selectedVoiceId") } catch { /* blocked storage */ }

  if (savedVoiceId) {
    try {
      const response = await apiClient.textToSpeech({ text, voice_id: savedVoiceId })
      if (signal.aborted) return
      if (response?.audio_url) {
        const played = await speakWithAudioUrl(`${apiClient.apiBaseURL}${response.audio_url}`, signal)
        if (played || signal.aborted) return
      }
    } catch {
      /* Fall back cleanly to on-device neural speech */
    }
  }

  await speakWithBrowserEngine(text, signal, onChunk)
}

/**
 * Hands-free voice conversation bound to the active chat composer.
 * Each spoken turn is transcribed, sent to the current chat using the selected
 * model, and its reply is spoken aloud before returning to listening.
 */
export function useVoiceConversation(
  box: React.RefObject<HTMLTextAreaElement | null>,
  sendTurn: (text: string, signal: AbortSignal) => Promise<string | null>,
  onStopTurn?: () => void,
) {
  const [session, setSession] = React.useState<VoiceConversation | null>(null)
  const [starting, setStarting] = React.useState(false)
  const busy = React.useRef(false)
  const asked = React.useRef(0)
  const open = React.useRef<VoiceConversation | null>(null)
  const latestSend = React.useRef(sendTurn)
  const latestStop = React.useRef(onStopTurn)
  React.useLayoutEffect(() => {
    latestSend.current = sendTurn
    latestStop.current = onStopTurn
  })

  const close = React.useCallback((next: VoiceConversation | null = null, restoreFocus = false) => {
    open.current = next
    busy.current = Boolean(next)
    setStarting(false)
    setSession(next)
    if (!next && restoreFocus && hasMouse()) requestAnimationFrame(() => box.current?.focus())
  }, [box])

  const start = React.useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setStarting(true)
    const mine = ++asked.current
    if (isSpeechSupported()) void loadVoices()
    try {
      const started = await VoiceConversation.start({
        read: async (audio, { signal }) => (await apiClient.speechToText(audio, { signal, draft: false })).text || "",
        send: (text, { signal }) => latestSend.current(text, signal),
        speak: speakReply,
        onStopTurn: () => latestStop.current?.(),
      })
      if (mine !== asked.current) {
        started.close()
        return
      }
      close(started)
    } catch (error) {
      if (mine !== asked.current) return
      close()
      toast.error(whyNoMicrophone(error))
    }
  }, [close])

  const stop = React.useCallback((restoreFocus = true) => {
    asked.current += 1
    const active = open.current
    if (active) active.close()
    if (isSpeechSupported()) {
      try { getNaturalSpeechEngine().cancel() } catch { /* ignore */ }
    }
    close(null, restoreFocus)
  }, [close])

  React.useEffect(() => () => {
    asked.current += 1
    open.current?.close()
    if (isSpeechSupported()) {
      try { getNaturalSpeechEngine().cancel() } catch { /* ignore */ }
    }
  }, [])

  return { session, starting, start, stop }
}
