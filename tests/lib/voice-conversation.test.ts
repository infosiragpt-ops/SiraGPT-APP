import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { VoiceConversation, spokenReplyText } from "@/lib/chat/voice-conversation"

type WindowSpeech = { from: number; to: number }
let speakingWindows: WindowSpeech[] = []
let track: EventTarget & { enabled: boolean; stop: () => void; stopped?: boolean }
let deaf = false

class FakeRecorder {
  static isTypeSupported = (type: string) => type === "audio/mp4"
  state = "inactive"
  mimeType = "audio/mp4"
  ondataavailable: (event: { data: Blob }) => void = () => {}
  onstop: () => void = () => {}
  private from = 0
  start() {
    this.state = "recording"
    this.from = performance.now()
  }
  stop() {
    this.state = "inactive"
    const data = new Blob([`${this.from}:${performance.now()}`])
    queueMicrotask(() => {
      this.ondataavailable({ data })
      this.onstop()
    })
  }
}

class FakeAudioContext {
  constructor() {
    if (deaf) throw new DOMException("unsupported sample-rate", "NotSupportedError")
  }
  createAnalyser = () => ({
    fftSize: 8,
    getFloatTimeDomainData: (samples: Float32Array) => {
      const now = performance.now()
      const voiced = speakingWindows.some(({ from, to }) => now >= from && now < to)
      samples.fill(voiced ? 0.12 : 0.0004)
    },
  })
  createMediaStreamSource = () => ({ connect: () => {} })
  resume = async () => {}
  close = async () => {}
}

async function advanceTo(ms: number) {
  const delta = ms - performance.now()
  if (delta > 0) await vi.advanceTimersByTimeAsync(delta)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date", "performance"], now: 0 })
  speakingWindows = []
  deaf = false
  track = Object.assign(new EventTarget(), {
    enabled: true,
    stop: () => { track.stopped = true },
  })
  vi.stubGlobal("MediaRecorder", FakeRecorder)
  vi.stubGlobal("AudioContext", FakeAudioContext)
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("hands-free voice conversation engine", () => {
  it("runs a full hands-free loop: listens, detects pause, sends to chat, speaks reply, and listens again", async () => {
    speakingWindows = [{ from: 300, to: 1_100 }]
    const sent: string[] = []
    const spoken: string[] = []
    let finishSpeech: (() => void) | null = null

    const session = await VoiceConversation.start({
      read: async () => "Hola Sira, qué tiempo hace hoy",
      send: async (text) => {
        sent.push(text)
        return "Hoy hace buen tiempo en Lima."
      },
      speak: async (text, { onChunk }) => {
        spoken.push(text)
        onChunk?.("Hoy hace buen tiempo en Lima.")
        await new Promise<void>((resolve) => { finishSpeech = resolve })
      },
    })

    expect(session.current().phase).toBe("listening")
    expect(session.canMeasure).toBe(true)

    // Voice starts and flips hearing = true.
    await advanceTo(700)
    expect(session.current()).toMatchObject({ phase: "listening", hearing: true })

    // After 1.2s of silence, turn is automatically transcribed, sent, and spoken.
    await advanceTo(2_400)
    await vi.waitFor(() => expect(session.current().phase).toBe("speaking"))
    expect(sent).toEqual(["Hola Sira, qué tiempo hace hoy"])
    expect(spoken).toEqual(["Hoy hace buen tiempo en Lima."])
    expect(session.current().caption).toBe("Hoy hace buen tiempo en Lima.")
    expect(track.enabled).toBe(false) // Mic disabled while speaking so audio never loops.

    // Once playback finishes + settle delay, voice mode returns to listening.
    finishSpeech!()
    await vi.advanceTimersByTimeAsync(400)
    expect(session.current().phase).toBe("listening")
    expect(track.enabled).toBe(true)

    session.close()
    expect(track.stopped).toBe(true)
  })

  it("ignores empty or noise-only transcripts without sending to the chat", async () => {
    speakingWindows = [{ from: 200, to: 900 }]
    const send = vi.fn(async () => "No debería llamarse")
    const session = await VoiceConversation.start({
      read: async () => "   ...  ",
      send,
      speak: async () => {},
    })

    await advanceTo(2_300)
    await vi.waitFor(() => expect(session.current().phase).toBe("listening"))
    expect(send).not.toHaveBeenCalled()
    session.close()
  })

  it("keeps the recorded audio on STT failure and retries cleanly", async () => {
    speakingWindows = [{ from: 200, to: 1_000 }]
    let broken = true
    const sent: string[] = []
    const session = await VoiceConversation.start({
      read: async () => {
        if (broken) throw new Error("network down")
        return "Resume mis pendientes"
      },
      send: async (text) => {
        sent.push(text)
        return "Tienes dos pendientes."
      },
      speak: async () => {},
    })

    await advanceTo(2_400)
    await vi.waitFor(() => expect(session.current().phase).toBe("error"))
    expect(session.current().canRetry).toBe(true)
    expect(sent).toEqual([])

    broken = false
    session.retry()
    await vi.waitFor(() => expect(sent).toEqual(["Resume mis pendientes"]))
    await vi.advanceTimersByTimeAsync(400)
    expect(session.current().phase).toBe("listening")
    session.close()
  })

  it("interrupts speaking or thinking immediately and returns to listening", async () => {
    speakingWindows = [{ from: 200, to: 900 }]
    let abortedSpeak = false
    const onStopTurn = vi.fn()
    const session = await VoiceConversation.start({
      read: async () => "Cuéntame una historia larga",
      send: async () => "Había una vez una historia muy larga.",
      speak: async (_text, { signal }) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => {
            abortedSpeak = true
            resolve()
          }, { once: true })
        })
      },
      onStopTurn,
    })

    await advanceTo(2_300)
    await vi.waitFor(() => expect(session.current().phase).toBe("speaking"))
    session.interrupt()
    expect(abortedSpeak).toBe(true)
    expect(session.current().phase).toBe("listening")
    expect(track.enabled).toBe(true)
    expect(onStopTurn).not.toHaveBeenCalled()

    session.close()
  })

  it("supports muting the microphone and muting spoken replies independently", async () => {
    speakingWindows = [{ from: 200, to: 900 }]
    const speak = vi.fn(async () => {})
    const sent: string[] = []
    const session = await VoiceConversation.start({
      read: async () => "Dame un dato curioso",
      send: async (text) => {
        sent.push(text)
        return "Los pulpos tienen tres corazones."
      },
      speak,
    })

    session.toggleMicMute()
    expect(session.current()).toMatchObject({ phase: "muted", micMuted: true })
    expect(track.enabled).toBe(false)

    session.toggleSpeakerMute()
    expect(session.current().speakerMuted).toBe(true)

    session.toggleMicMute()
    expect(session.current()).toMatchObject({ phase: "listening", micMuted: false })
    expect(track.enabled).toBe(true)

    await advanceTo(2_300)
    await vi.waitFor(() => expect(sent).toEqual(["Dame un dato curioso"]))
    expect(speak).not.toHaveBeenCalled()
    expect(session.current().phase).toBe("listening")
    session.close()
  })

  it("still allows manual sendNow when AudioContext cannot measure loudness", async () => {
    deaf = true
    const sent: string[] = []
    const session = await VoiceConversation.start({
      read: async () => "Hola desde Firefox",
      send: async (text) => {
        sent.push(text)
        return null
      },
      speak: async () => {},
    })

    expect(session.canMeasure).toBe(false)
    session.sendNow()
    await vi.waitFor(() => expect(sent).toEqual(["Hola desde Firefox"]))
    expect(session.current().phase).toBe("listening")
    session.close()
  })

  it("prepares short answers verbatim and summarizes very long markdown replies", () => {
    expect(spokenReplyText("[PROCESSING_GMAIL]")).toBe("")
    expect(spokenReplyText("La respuesta es **42**.")).toBe("La respuesta es **42**.")
    const longReply = Array.from({ length: 30 }, (_, i) => `Párrafo número ${i + 1} con detalles extensos sobre el tema analizado.`).join("\n\n")
    const summary = spokenReplyText(longReply)
    expect(summary.length).toBeLessThanOrEqual(905)
    expect(summary).toContain("Resumen de la respuesta.")
  })
})
