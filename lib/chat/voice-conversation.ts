/**
 * Hands-free conversational voice mode for the active chat.
 *
 * Keeps a single microphone session alive across turns:
 *   listening (VAD + rolling pre-roll) → transcribing (STT) → thinking (active
 *   chat with selected model) → speaking (TTS) → listening.
 *
 * The microphone track is disabled while the assistant thinks/speaks or when
 * muted so playback never loops back into speech detection. Interruption cuts
 * playback or generation immediately and returns to listening.
 */

import { buildSpokenResponseSummary } from "../voice/spoken-response-summary"

export type VoiceConversationPhase =
  | "listening"
  | "muted"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "error"

export type VoiceConversationView = {
  phase: VoiceConversationPhase
  /** True once voice activity above the noise floor is heard in this turn. */
  hearing: boolean
  /** User muted the microphone; session stays open without recording. */
  micMuted: boolean
  /** User muted spoken replies; answers appear in chat and listening resumes. */
  speakerMuted: boolean
  /** Short live caption (last heard phrase, current spoken sentence, or hint). */
  caption: string
  /** Last transcribed user prompt. */
  lastHeard: string
  /** Error message when phase === "error". */
  error: string | null
  /** True when a failed recording is preserved for one-tap retry. */
  canRetry: boolean
}

export type VoiceReadSpeech = (audio: File, how: { signal: AbortSignal }) => Promise<string>
export type VoiceSendTurn = (text: string, how: { signal: AbortSignal }) => Promise<string | null>
export type VoiceSpeakReply = (
  text: string,
  how: { signal: AbortSignal; onChunk?: (sentence: string) => void },
) => Promise<void>

export interface VoiceConversationCallbacks {
  read: VoiceReadSpeech
  send: VoiceSendTurn
  speak: VoiceSpeakReply
  onStopTurn?: () => void
}

const TICK_MS = 60
/** Voice must stay above the noise floor this long to start a turn (filters clicks). */
const SPEECH_START_MS = 180
/** Minimum total voiced time before an end-of-turn silence triggers submission. */
const MIN_TURN_SPEECH_MS = 300
/** Natural pause after speaking that closes the turn and sends it to the chat. */
const TURN_PAUSE_MS = 1_200
/** While waiting in silence, recycle the pre-roll recorder so clips stay small. */
const IDLE_ROLL_MS = 6_000
/** Safety ceiling for a single continuous spoken turn. */
const MAX_TURN_MS = 90_000
/** Brief acoustic settle after TTS finishes before reopening hot-mic detection. */
const POST_SPEAK_SETTLE_MS = 350
/** Max bar history kept for the live waveform canvas. */
const MAX_LEVELS = 240
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]

const INTERNAL_PLACEHOLDER_RE = /^\[(?:PROCESSING|STARTING|COMPUTER_USE|THESIS_ERROR)_[A-Z0-9_]+(?::[^\]]*)?\]$/
const LONG_SPOKEN_THRESHOLD = 1_200

/**
 * Prepares an assistant reply for voice playback. Short and medium replies are
 * spoken in full (normalized by the speech engine); very long replies use the
 * concise extractive summary while the full text stays visible in the chat.
 */
export function spokenReplyText(markdown: string): string {
  const raw = String(markdown || "").trim()
  if (!raw || INTERNAL_PLACEHOLDER_RE.test(raw)) return ""
  const plain = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~>#|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!plain) return ""
  if (plain.length > LONG_SPOKEN_THRESHOLD) {
    return buildSpokenResponseSummary(raw, { maxChars: 900 })
  }
  return raw
}

/** Records a single utterance from the shared stream until stopped. */
function recordSegment(stream: MediaStream): () => Promise<File | null> {
  const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type))
  const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 64_000 })
  const parts: Blob[] = []
  recorder.ondataavailable = ({ data }) => { if (data.size) parts.push(data) }
  recorder.start(1000)
  return () => new Promise((resolve) => {
    const done = () => {
      const type = (recorder.mimeType || mimeType || "audio/webm").split(";")[0]
      resolve(parts.length ? new File(parts, `voz.${type.endsWith("mp4") ? "m4a" : type.split("/")[1]}`, { type }) : null)
    }
    if (recorder.state === "inactive") return done()
    recorder.onstop = done
    recorder.stop()
  })
}

const hasSpokenWords = (text: string) => /[\p{L}\p{N}]/u.test(text)

export class VoiceConversation {
  /** Normalized loudness samples in [0, 1] for the waveform canvas. */
  readonly levels: number[] = []
  readonly since = Date.now()
  /** False when AudioContext cannot measure loudness (manual Send stays available). */
  readonly canMeasure: boolean

  private view: VoiceConversationView = {
    phase: "listening",
    hearing: false,
    micMuted: false,
    speakerMuted: false,
    caption: "",
    lastHeard: "",
    error: null,
    canRetry: false,
  }
  private readonly listeners = new Set<() => void>()
  private context: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private readonly timer: ReturnType<typeof setInterval> | undefined
  private settleTimer: ReturnType<typeof setTimeout> | undefined
  private lock: WakeLockSentinel | null = null
  private endSegment: ReturnType<typeof recordSegment> | null = null
  private activeAbort: AbortController | null = null
  private failedAudio: File | null = null
  private closed = false
  private disconnected = false
  private turnSeq = 0
  private floor = -50
  private tick = performance.now()
  private segmentSince = this.tick
  private speechStreak = 0
  private talked = 0
  private lastHeardAt = this.tick
  private speakWaveStep = 0

  static async start(callbacks: VoiceConversationCallbacks): Promise<VoiceConversation> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    })
    try {
      return new VoiceConversation(stream, callbacks)
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop())
      throw error
    }
  }

  private constructor(
    private readonly stream: MediaStream,
    private readonly callbacks: VoiceConversationCallbacks,
  ) {
    let measurable = false
    try {
      const context = this.context = new AudioContext()
      const analyser = context.createAnalyser()
      context.createMediaStreamSource(stream).connect(analyser)
      void context.resume()
      this.analyser = analyser
      measurable = true
    } catch {
      measurable = false
    }
    this.canMeasure = measurable

    stream.getAudioTracks()[0]?.addEventListener("ended", this.handleTrackEnded)
    document.addEventListener("visibilitychange", this.keepAwake)
    void this.keepAwake()

    this.beginListening()
    this.timer = setInterval(this.poll, TICK_MS)
  }

  readonly current = () => this.view
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Send the current spoken recording right away instead of waiting for a pause. */
  sendNow = () => {
    if (this.closed || this.view.phase !== "listening" || !this.endSegment) return
    const stop = this.endSegment
    this.endSegment = null
    this.setTrackEnabled(false)
    this.update({ hearing: false })
    void stop().then((audio) => {
      if (this.closed) return
      if (!audio) {
        this.enterIdle()
        return
      }
      void this.runTurn(audio)
    })
  }

  /** Retry transcribing the last recording after a temporary STT error. */
  retry = () => {
    if (this.closed) return
    const audio = this.failedAudio
    if (audio) {
      this.failedAudio = null
      void this.runTurn(audio)
      return
    }
    this.resumeListening()
  }

  /** Discard any failed audio and return to listening (or muted if mic is muted). */
  resumeListening = () => {
    if (this.closed) return
    this.failedAudio = null
    if (this.disconnected) {
      this.update({ phase: "error", error: "El micrófono se desconectó.", canRetry: false })
      return
    }
    this.enterIdle()
  }

  /** Interrupt current transcription, generation, or speech and listen right away. */
  interrupt = () => {
    if (this.closed) return
    const prevPhase = this.view.phase
    if (prevPhase !== "transcribing" && prevPhase !== "thinking" && prevPhase !== "speaking") return
    this.clearSettle()
    this.turnSeq += 1
    this.activeAbort?.abort()
    this.activeAbort = null
    if (prevPhase === "thinking") {
      try { this.callbacks.onStopTurn?.() } catch { /* ignore */ }
    }
    this.failedAudio = null
    this.enterIdle()
  }

  /** Toggle microphone mute without leaving voice mode. */
  toggleMicMute = () => {
    if (this.closed) return
    const nextMuted = !this.view.micMuted
    this.update({ micMuted: nextMuted })
    if (nextMuted) {
      this.clearSettle()
      if (this.view.phase === "listening") {
        this.discardRecorder()
        this.setTrackEnabled(false)
        this.update({ phase: "muted", hearing: false })
      }
      return
    }
    if (this.view.phase === "muted") {
      if (this.disconnected) {
        this.update({ phase: "error", error: "El micrófono se desconectó.", canRetry: false })
        return
      }
      this.beginListening()
    }
  }

  /** Toggle assistant speech playback. Muting while speaking returns to listening. */
  toggleSpeakerMute = () => {
    if (this.closed) return
    const nextMuted = !this.view.speakerMuted
    this.update({ speakerMuted: nextMuted })
    if (nextMuted && this.view.phase === "speaking") {
      this.clearSettle()
      this.turnSeq += 1
      this.activeAbort?.abort()
      this.activeAbort = null
      this.enterIdle()
    }
  }

  /** End voice mode and release microphone, audio context, timers, and wake lock. */
  close = () => {
    if (this.closed) return
    this.closed = true
    this.turnSeq += 1
    this.clearSettle()
    clearInterval(this.timer)
    this.activeAbort?.abort()
    this.activeAbort = null
    this.discardRecorder()
    this.failedAudio = null
    this.stream.getAudioTracks()[0]?.removeEventListener("ended", this.handleTrackEnded)
    this.stream.getTracks().forEach((track) => track.stop())
    void this.context?.close().catch(() => null)
    document.removeEventListener("visibilitychange", this.keepAwake)
    void this.lock?.release().catch(() => null)
    this.listeners.clear()
  }

  private handleTrackEnded = () => {
    if (this.closed) return
    this.disconnected = true
    this.clearSettle()
    this.discardRecorder()
    if (this.view.phase === "listening" || this.view.phase === "muted") {
      this.update({
        phase: "error",
        hearing: false,
        error: "El micrófono se desconectó.",
        canRetry: false,
      })
    }
  }

  private enterIdle() {
    if (this.closed) return
    if (this.disconnected) {
      this.update({ phase: "error", hearing: false, error: "El micrófono se desconectó.", canRetry: false })
      return
    }
    if (this.view.micMuted) {
      this.discardRecorder()
      this.setTrackEnabled(false)
      this.update({ phase: "muted", hearing: false, error: null, canRetry: false })
      return
    }
    this.beginListening()
  }

  private beginListening() {
    if (this.closed || this.disconnected) return
    this.discardRecorder()
    this.setTrackEnabled(true)
    const now = performance.now()
    this.tick = now
    this.segmentSince = now
    this.lastHeardAt = now
    this.speechStreak = 0
    this.talked = 0
    this.endSegment = recordSegment(this.stream)
    this.update({ phase: "listening", hearing: false, error: null, canRetry: false })
  }

  private discardRecorder() {
    const stop = this.endSegment
    this.endSegment = null
    if (stop) void stop().catch(() => null)
  }

  private setTrackEnabled(enabled: boolean) {
    for (const track of this.stream.getAudioTracks()) {
      track.enabled = enabled
    }
  }

  private clearSettle() {
    if (this.settleTimer !== undefined) {
      clearTimeout(this.settleTimer)
      this.settleTimer = undefined
    }
  }

  private pushLevel(value: number) {
    this.levels.push(Math.min(1, Math.max(0, value)))
    if (this.levels.length > MAX_LEVELS) {
      this.levels.splice(0, this.levels.length - MAX_LEVELS)
    }
  }

  private loudness() {
    const samples = new Float32Array(this.analyser?.fftSize ?? 1)
    this.analyser?.getFloatTimeDomainData(samples)
    let power = 0
    for (const sample of samples) power += sample * sample
    return 10 * Math.log10(power / samples.length || 1e-10)
  }

  private readonly poll = () => {
    if (this.closed) return
    if (this.view.phase === "speaking") {
      this.speakWaveStep += 1
      const wave = 0.22 + 0.34 * Math.abs(Math.sin(this.speakWaveStep * 0.35)) * (0.6 + 0.4 * Math.cos(this.speakWaveStep * 0.17))
      this.pushLevel(wave)
      return
    }
    if (this.view.phase !== "listening") return

    const now = performance.now()
    const dt = Math.max(0, now - this.tick)
    this.tick = now

    if (!this.canMeasure) {
      this.pushLevel(0.08)
      return
    }

    const level = this.loudness()
    this.pushLevel((level + 58) / 46)
    this.floor = Math.min(level, this.floor + 0.12)
    const activeSpeech = level > Math.max(this.floor + 11, -50)

    if (activeSpeech) {
      this.speechStreak += dt
      this.talked += dt
      this.lastHeardAt = now
      if (!this.view.hearing && this.speechStreak >= SPEECH_START_MS) {
        this.update({ hearing: true })
      }
    } else {
      this.speechStreak = 0
    }

    const quiet = now - this.lastHeardAt
    const segmentAge = now - this.segmentSince

    if (!this.view.hearing) {
      // Recycle silent pre-roll periodically so the buffer stays lightweight.
      if (segmentAge >= IDLE_ROLL_MS && quiet > 400 && this.endSegment) {
        this.discardRecorder()
        this.segmentSince = now
        this.talked = 0
        this.endSegment = recordSegment(this.stream)
      }
      return
    }

    if ((quiet >= TURN_PAUSE_MS && this.talked >= MIN_TURN_SPEECH_MS) || segmentAge >= MAX_TURN_MS) {
      this.sendNow()
    }
  }

  private async runTurn(audio: File) {
    const seq = ++this.turnSeq
    const controller = new AbortController()
    this.activeAbort = controller
    const stale = () => this.closed || seq !== this.turnSeq || controller.signal.aborted

    this.update({ phase: "transcribing", hearing: false, error: null, canRetry: false })

    let transcript = ""
    try {
      transcript = (await this.callbacks.read(audio, { signal: controller.signal })).trim()
    } catch {
      if (stale()) return
      this.activeAbort = null
      this.failedAudio = audio
      this.update({
        phase: "error",
        error: "No se pudo transcribir. Tu audio sigue aquí.",
        canRetry: true,
      })
      return
    }
    if (stale()) return

    if (!hasSpokenWords(transcript)) {
      this.activeAbort = null
      this.enterIdle()
      return
    }

    this.update({
      phase: "thinking",
      lastHeard: transcript,
      caption: transcript,
      error: null,
      canRetry: false,
    })

    let reply: string | null = null
    try {
      reply = await this.callbacks.send(transcript, { signal: controller.signal })
    } catch {
      if (stale()) return
      this.activeAbort = null
      this.enterIdle()
      return
    }
    if (stale()) return

    const spoken = reply ? spokenReplyText(reply) : ""
    if (!spoken || this.view.speakerMuted) {
      this.activeAbort = null
      this.enterIdle()
      return
    }

    this.update({ phase: "speaking", caption: spoken })
    try {
      await this.callbacks.speak(spoken, {
        signal: controller.signal,
        onChunk: (sentence) => {
          if (stale()) return
          const clean = sentence.trim()
          if (clean) this.update({ caption: clean })
        },
      })
    } catch {
      /* TTS unavailable or interrupted — return smoothly to listening */
    }
    if (stale()) return
    this.activeAbort = null

    if (this.view.micMuted || this.disconnected) {
      this.enterIdle()
      return
    }

    this.clearSettle()
    this.settleTimer = setTimeout(() => {
      this.settleTimer = undefined
      if (!stale()) this.enterIdle()
    }, POST_SPEAK_SETTLE_MS)
  }

  private readonly keepAwake = async () => {
    if (this.closed || document.visibilityState !== "visible") return
    const lock = await navigator.wakeLock?.request("screen").catch(() => null) ?? null
    if (!this.closed) this.lock = lock
    else void lock?.release()
  }

  private update(patch: Partial<VoiceConversationView>) {
    this.view = { ...this.view, ...patch }
    this.listeners.forEach((listener) => listener())
  }
}
