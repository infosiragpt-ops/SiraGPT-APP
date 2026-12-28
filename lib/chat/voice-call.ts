import { Ear, SENTENCE_MS } from "./voice-call-ear"
import { isEcho, saidSomething, SpokenText } from "./voice-call-text"
import { unlockVoice, Voice, type Say } from "./voice-call-voice"

/**
 * A voice call with the chat. The person talks and the answer is heard, one
 * after the other, until one of the two ends it. Each phrase is an ordinary
 * message of the chat, and each answer an ordinary answer: when the call is
 * over, the conversation is there, written.
 */

export type CallPhase = "listening" | "hearing" | "thinking" | "speaking"
export type CallView = {
  phase: CallPhase
  muted: boolean
  /** The last thing the person said, or what is being answered aloud. */
  caption: string
  /** Something went wrong and the call goes on. */
  notice: string
}
export type CallEnd = "hangup" | "microphone" | "quiet" | "unavailable"

export type CallPorts = {
  read: (audio: File, how: { signal: AbortSignal; language?: string }) => Promise<{ text: string; language?: string }>
  say: Say
  /** Sends a message of the chat. Its answer arrives by `answer`, with the same turn. */
  send: (text: string, turn: number) => void
  /** Stops the answer that is being written. */
  stop: () => void
  /** Once, whoever ended it. */
  ended: (why: CallEnd) => void
}

/** Nobody talks: a microphone does not stay open for a person who left. */
const QUIET_MS = 5 * 60_000
/** The two notes that begin the call are not the person. */
const CHIME_MS = 600
/** This many failures in a row are not bad luck. */
const PATIENCE = 3
const BLOCK = 1024

const EAR = `class CallEar extends AudioWorkletProcessor{constructor(){super();this.block=new Float32Array(${BLOCK});this.at=0}
process(inputs){const sound=inputs[0][0];if(sound)for(let i=0;i<sound.length;i++){this.block[this.at++]=sound[i];if(this.at===${BLOCK}){this.port.postMessage(this.block);this.at=0}}return true}}
registerProcessor("call-ear",CallEar)`

type Reading = { audio: Float32Array[]; quit: AbortController; result: Promise<string>; text: string | null }
type Turn = { id: number; words: SpokenText; open: boolean; said: boolean }

/** The microphone, at the rate of the page or, in the browsers that do not mix them, at its own. */
function open(stream: MediaStream) {
  const context = new AudioContext()
  try {
    return context.createMediaStreamSource(stream)
  } catch (error) {
    void context.close().catch(() => null)
    const { sampleRate } = stream.getAudioTracks()[0]?.getSettings() ?? {}
    if (!sampleRate) throw error
    return new AudioContext({ sampleRate }).createMediaStreamSource(stream)
  }
}

export class VoiceCall {
  readonly since = Date.now()
  private view: CallView = { phase: "listening", muted: false, caption: "", notice: "" }
  private readonly listeners = new Set<() => void>()
  private readonly voice: Voice
  private readonly ear: Ear
  private over = false
  /** What was said and is being read: before its end, while the person may go on; after it, until it is a message. */
  private reading: Reading | null = null
  private sending = false
  private turn: Turn | null = null
  private turns = 0
  private language: string | undefined
  private failures = 0
  /** This device gives back the voice of the call as if a person talked: it is only interrupted by hand. */
  private echoes = false
  private lastSign = Date.now()
  private lock: WakeLockSentinel | null = null
  private readonly watch: ReturnType<typeof setInterval>

  /** Must be called inside a tap. */
  static async start(ports: CallPorts): Promise<VoiceCall> {
    const sound = new AudioContext()
    void sound.resume()
    unlockVoice()
    let stream: MediaStream | null = null
    let hearing: AudioContext | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      })
      const input = open(stream)
      hearing = input.context as AudioContext
      void hearing.resume()
      const call = new VoiceCall(ports, sound, hearing, stream)
      await call.listen(input)
      call.voice.chime()
      return call
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop())
      void hearing?.close().catch(() => null)
      void sound.close().catch(() => null)
      throw error
    }
  }

  private constructor(
    private readonly ports: CallPorts,
    private readonly sound: AudioContext,
    private readonly hearing: AudioContext,
    private readonly stream: MediaStream,
  ) {
    this.language = navigator.language?.split("-")[0]
    this.voice = new Voice(sound, ports.say, this.refresh, this.language || "es")
    this.ear = new Ear(hearing.sampleRate)
    stream.getAudioTracks()[0]?.addEventListener("ended", this.lost)
    document.addEventListener("visibilitychange", this.awake)
    void this.awake()
    this.watch = setInterval(() => {
      if (this.view.phase !== "listening") this.lastSign = Date.now()
      else if (Date.now() - this.lastSign > QUIET_MS) this.end("quiet")
    }, 1_000)
  }

  readonly current = () => this.view
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** How loud the one who has the word is, from 0 to 1. */
  get level() { return this.voice.sounding ? this.voice.level : this.view.muted ? 0 : this.ear.level }

  /** The answer of a turn, as it is being written. */
  readonly answer = (id: number, text: string, state: "writing" | "done" | "failed") => {
    const turn = this.turn
    if (this.over || turn?.id !== id || !turn.open) return
    const parts = state === "failed" ? [] : turn.words.next(text, state === "done")
    for (const part of parts) this.voice.add(part)
    turn.said ||= parts.length > 0
    if (state !== "writing") {
      turn.open = false
      if (turn.said) this.failures = 0
      else this.failed("Perdona, no pude responder. ¿Me lo dices otra vez?", "No pude responder. Dilo otra vez.")
    }
    this.refresh()
  }

  /** By hand: the call stops talking, or thinking, and listens. */
  readonly interrupt = () => {
    if (this.over) return
    this.forget()
    this.drop()
    this.refresh()
  }

  readonly mute = () => {
    const muted = !this.view.muted
    this.stream.getAudioTracks().forEach((track) => { track.enabled = !muted })
    // What was half said when the microphone was closed is said.
    if (muted && this.ear.talking) void this.finish()
    else this.ear.forget()
    this.view = { ...this.view, muted }
    this.refresh(true)
  }

  readonly hangUp = () => this.end("hangup")

  private async listen(source: AudioNode) {
    // Nothing of the microphone is heard, but only what goes somewhere is processed.
    const nowhere = this.hearing.createGain()
    nowhere.gain.value = 0
    nowhere.connect(this.hearing.destination)
    const file = URL.createObjectURL(new Blob([EAR], { type: "text/javascript" }))
    try {
      await this.hearing.audioWorklet.addModule(file)
      const node = new AudioWorkletNode(this.hearing, "call-ear")
      node.port.onmessage = ({ data }) => this.hear(data as Float32Array)
      source.connect(node).connect(nowhere)
    } catch {
      // An old browser: the same sound, by the page itself.
      const node = this.hearing.createScriptProcessor(2 * BLOCK, 1, 1)
      node.onaudioprocess = ({ inputBuffer }) => this.hear(new Float32Array(inputBuffer.getChannelData(0)))
      source.connect(node)
      node.connect(nowhere)
    } finally { URL.revokeObjectURL(file) }
  }

  private hear(samples: Float32Array) {
    if (this.over || this.view.muted || Date.now() - this.since < CHIME_MS) return
    const over = this.voice.sounding
    if (over && (this.echoes || this.voice.borrowed)) return this.ear.forget()
    const heard = this.ear.hear(samples, over)
    if (heard === "start") {
      this.voice.hold()
      // They had not finished: what they say now goes with what they were saying.
      if (this.sending) { this.sending = false; this.reading?.quit.abort() }
      this.refresh()
    } else if (heard === "pause") this.read()
    else if (heard === "back") {
      this.reading?.quit.abort()
      if (this.reading) this.reading = { ...this.reading, text: null }
    } else if (heard === "end") void this.finish()
    else if (this.ear.quiet >= SENTENCE_MS && this.ear.talking && this.whole()) void this.finish()
  }

  /** What was read up to this pause is a whole sentence: there is no need to wait more. */
  private whole() {
    const { reading } = this
    return Boolean(reading && !reading.quit.signal.aborted && reading.text && /[.!?…]["»”)]*$/.test(reading.text.trim()))
  }

  /** Reads the phrase as it is now, with what was left without sending. */
  private read(audio = this.before(), file = this.ear.phrase(audio)): Reading {
    const quit = new AbortController()
    const reading: Reading = { audio, quit, text: null, result: Promise.resolve("") }
    reading.result = this.words(file, quit.signal).then((text) => { reading.text = text; return text })
    reading.result.catch(() => null) // `finish` tells it
    this.reading = reading
    return reading
  }

  private before() { return this.reading?.audio ?? [] }

  private async words(file: File, signal: AbortSignal) {
    // A word or two do not say in which language they are.
    const seconds = file.size / 32_000
    const how = { signal, ...(seconds < 3.5 && this.language ? { language: this.language } : {}) }
    const { text, language } = await this.ports.read(file, how).catch((error) => {
      if (signal.aborted) throw error
      return this.ports.read(file, how)
    })
    if (language && seconds >= 3.5) this.language = language.slice(0, 2)
    return saidSomething(text) ? text.trim() : ""
  }

  /** The person ended the phrase. */
  private async finish() {
    const before = this.before()
    const file = this.reading && !this.reading.quit.signal.aborted ? null : this.ear.phrase(before)
    const reading = file ? this.read(before, file) : this.reading!
    reading.audio = [...before, ...this.ear.end()]
    this.sending = true
    this.refresh()
    let text = ""
    try {
      text = await reading.result
    } catch {
      if (reading.quit.signal.aborted || this.over) return
      this.forget()
      this.voice.release()
      this.failed("", "No pude entender el audio. Dilo otra vez, por favor.")
      return this.refresh()
    }
    // They went on talking, or the call ended, while it was read.
    if (this.reading !== reading || reading.quit.signal.aborted || !this.sending || this.over) return
    this.reading = null
    // The microphone heard the call itself: it goes on from where it was.
    if (text && this.voice.busy && isEcho(text, `${this.voice.said} ${this.voice.now}`)) {
      this.echoes = true
      text = ""
    }
    if (!text) {
      this.sending = false
      this.voice.release()
      return this.refresh()
    }
    this.drop()
    this.view = { ...this.view, caption: text, notice: "" }
    const id = this.turns += 1
    this.turn = { id, words: new SpokenText(), open: true, said: false }
    this.sending = false
    this.refresh(true)
    this.ports.send(text, id)
  }

  /** Forgets what was being read. */
  private forget() {
    this.reading?.quit.abort()
    this.reading = null
    this.sending = false
  }

  /** The answer in progress is no longer wanted. */
  private drop() {
    if (this.turn?.open) {
      this.turn.open = false
      this.ports.stop()
    }
    this.voice.silence()
  }

  private failed(aloud: string, notice: string) {
    this.failures += 1
    if (this.failures >= PATIENCE) return this.end("unavailable")
    this.view = { ...this.view, notice }
    if (aloud) this.voice.add(aloud)
    this.refresh(true)
  }

  private phase(): CallPhase {
    if (this.ear.talking) return "hearing"
    if (this.sending) return "thinking"
    if (this.voice.now) return "speaking"
    return this.turn?.open || this.voice.busy ? "thinking" : "listening"
  }

  private readonly refresh = (changed = false) => {
    if (this.over) return
    const phase = this.phase()
    const caption = phase === "speaking" ? this.voice.now : this.view.caption
    if (!changed && phase === this.view.phase && caption === this.view.caption) return
    this.view = { ...this.view, phase, caption, notice: phase === "hearing" ? "" : this.view.notice }
    this.listeners.forEach((listener) => listener())
  }

  private readonly lost = () => this.end("microphone")

  /** A phone that turns its screen off cuts the microphone; one that comes back wakes the sound up. */
  private readonly awake = async () => {
    if (this.over || document.visibilityState !== "visible") return
    if (this.hearing.state !== "running") void this.hearing.resume().catch(() => null)
    if (!this.voice?.held && this.sound.state !== "running") void this.sound.resume().catch(() => null)
    const lock = await navigator.wakeLock?.request("screen").catch(() => null) ?? null
    if (this.over) void lock?.release()
    else this.lock = lock
  }

  private end(why: CallEnd) {
    if (this.over) return
    this.forget()
    this.drop()
    this.over = true
    clearInterval(this.watch)
    document.removeEventListener("visibilitychange", this.awake)
    this.stream.getAudioTracks()[0]?.removeEventListener("ended", this.lost)
    this.stream.getTracks().forEach((track) => track.stop())
    void this.hearing.close().catch(() => null)
    void this.sound.close().catch(() => null)
    void this.lock?.release().catch(() => null)
    this.ports.ended(why)
  }
}
