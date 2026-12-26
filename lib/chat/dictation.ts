/**
 * The dictation of the message box. One recording runs from the first tap to
 * the last, through every pause: no word falls between two recognitions. What
 * was said since the last pause is read apart and shown as it arrives; at the
 * end the whole recording is read again, with all its context, and that is the
 * text that stays. Nothing here sends a message.
 */

/** `draft`: the words of one phrase while the person goes on talking. */
export type ReadSpeech = (audio: File, how: { signal: AbortSignal; draft: boolean }) => Promise<string>
export type DictationView = { phase: "recording" | "reading" | "failed"; words: string }

const TICK_MS = 60
/** A pause that ends a phrase; one that lasts longer without a pause ends at the next breath. */
const PAUSE_MS = 700
const BREATH_MS = 150
const PHRASE_MS = 12_000
/** A long dictation is read by stretches, each up to a pause, so that its end is never a long wait. */
const STRETCH_MS = 45_000
/** With no pause at all: endless talk, or a microphone whose sound cannot be measured. */
const LONG_MS = 180_000
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]

/** Up to a pause after 45 seconds, or to the end. */
type Stretch = { audio: File | null; text: string | null; heard: string[] }
const joined = (texts: string[]) => texts.filter(Boolean).join(" ")

/** Records until it is told to end, and gives what was recorded. */
function record(stream: MediaStream): () => Promise<File | null> {
  const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type))
  const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 64_000 })
  const parts: Blob[] = []
  recorder.ondataavailable = ({ data }) => { if (data.size) parts.push(data) }
  recorder.start(1000)
  return () => new Promise((resolve) => {
    const done = () => {
      const type = (recorder.mimeType || mimeType || "audio/webm").split(";")[0]
      resolve(parts.length ? new File(parts, `dictado.${type.endsWith("mp4") ? "m4a" : type.split("/")[1]}`, { type }) : null)
    }
    if (recorder.state === "inactive") return done() // the microphone ended it
    recorder.onstop = done
    recorder.stop()
  })
}

export class Dictation {
  /** How loud each moment was, from 0 to 1, for the wave. */
  readonly levels: number[] = []
  readonly since = Date.now()
  private view: DictationView = { phase: "recording", words: "" }
  private readonly listeners = new Set<() => void>()
  private readonly stretches: Stretch[] = []
  private readonly whole = new AbortController()
  private readonly phrases = new AbortController()
  private readonly readings = new Set<Promise<void>>()
  private context: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private readonly timer: ReturnType<typeof setInterval> | undefined
  private lock: WakeLockSentinel | null = null
  private endStretch: ReturnType<typeof record>
  private endPhrase: ReturnType<typeof record>
  private phrasesInReading = 0
  private floor = -50
  private tick = performance.now()
  private lastHeard = this.tick
  private phraseSince = this.tick
  private stretchSince = this.tick
  private talked = 0

  static async start(read: ReadSpeech, onText: (text: string) => void): Promise<Dictation> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    })
    try {
      return new Dictation(stream, read, onText)
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop())
      throw error
    }
  }

  private constructor(
    private readonly stream: MediaStream,
    private readonly read: ReadSpeech,
    private readonly onText: (text: string) => void,
  ) {
    this.endStretch = record(stream)
    this.endPhrase = record(stream)
    this.stretches.push({ audio: null, text: null, heard: [] })
    // Another app or an unplugged microphone ended it: what was said stays.
    stream.getAudioTracks()[0]?.addEventListener("ended", this.finish)
    document.addEventListener("visibilitychange", this.keepAwake)
    void this.keepAwake()
    try {
      const context = this.context = new AudioContext()
      const analyser = context.createAnalyser()
      context.createMediaStreamSource(stream).connect(analyser)
      void context.resume()
      this.analyser = analyser
    } catch { /* no wave with this microphone (Firefox and some headsets): it is recorded all the same */ }
    this.timer = setInterval(this.listen, TICK_MS)
  }

  readonly current = () => this.view
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The person is done: the text arrives by `onText`. */
  readonly finish = async () => {
    if (this.view.phase !== "recording") return
    this.show("reading")
    this.phrases.abort() // the whole reading replaces them
    const last = this.stretches[this.stretches.length - 1]
    last.audio = await this.endStretch()
    this.release()
    await this.settle()
  }

  /** The recording is still here: it is read again. */
  readonly retry = async () => {
    if (this.view.phase !== "failed") return
    this.show("reading")
    await this.settle()
  }

  readonly cancel = () => {
    this.whole.abort()
    this.phrases.abort()
    void this.endStretch().catch(() => null)
    this.release()
  }

  private async settle() {
    await Promise.all(this.readings)
    await Promise.all(this.stretches.filter(({ text }) => text === null).map((stretch) => this.readWhole(stretch)))
    if (this.whole.signal.aborted) return
    if (this.stretches.some(({ text }) => text === null)) return this.show("failed")
    this.onText(this.words())
  }

  private async readWhole(stretch: Stretch) {
    try {
      const text = stretch.audio ? await this.read(stretch.audio, { signal: this.whole.signal, draft: false }) : ""
      // Nothing in the whole reading, words in the phrases: they were said.
      stretch.text = text.trim() || joined(stretch.heard)
      stretch.audio = null
      this.show()
    } catch { /* stays without text: `settle` reads it again, and then says so */ }
  }

  private async readPhrase(stretch: Stretch, end: ReturnType<typeof record>) {
    const audio = await end()
    if (!audio || this.phrasesInReading > 1 || this.phrases.signal.aborted) return
    const place = stretch.heard.push("") - 1
    this.phrasesInReading += 1
    try {
      stretch.heard[place] = (await this.read(audio, { signal: this.phrases.signal, draft: true })).trim()
      this.show()
    } catch { /* the whole reading has it */ } finally { this.phrasesInReading -= 1 }
  }

  /** In decibels: a voice is near -25, a quiet room under -55. */
  private loudness() {
    const samples = new Float32Array(this.analyser?.fftSize ?? 1)
    this.analyser?.getFloatTimeDomainData(samples)
    let power = 0
    for (const sample of samples) power += sample * sample
    return 10 * Math.log10(power / samples.length || 1e-10)
  }

  private readonly listen = () => {
    if (this.view.phase !== "recording") return
    const level = this.loudness()
    this.levels.push(Math.min(1, Math.max(0, (level + 58) / 46)))
    // The quietest of the last seconds is the room; a voice stands over it.
    this.floor = Math.min(level, this.floor + 0.12)
    const now = performance.now()
    if (level > Math.max(this.floor + 10, -52)) {
      this.talked += now - this.tick
      this.lastHeard = now
    }
    this.tick = now
    const quiet = now - this.lastHeard
    const phrase = now - this.phraseSince
    const stretch = now - this.stretchSince
    const paused = quiet > PAUSE_MS || (phrase > PHRASE_MS && quiet > BREATH_MS)
    if (stretch > LONG_MS) this.cut(now, true)
    else if (this.talked > 300 && (paused || phrase > 2 * PHRASE_MS)) this.cut(now, paused && stretch > STRETCH_MS)
  }

  /** The next recording begins before this one ends: no instant is left out. */
  private cut(now: number, whole: boolean) {
    const stretch = this.stretches[this.stretches.length - 1]
    const phrase = this.endPhrase
    this.endPhrase = record(this.stream)
    this.phraseSince = now
    this.talked = 0
    if (!whole) return void this.readPhrase(stretch, phrase)
    const end = this.endStretch
    this.endStretch = record(this.stream)
    this.stretchSince = now
    this.stretches.push({ audio: null, text: null, heard: [] })
    void phrase()
    const reading = end().then((audio) => { stretch.audio = audio; return this.readWhole(stretch) })
    this.readings.add(reading)
    void reading.finally(() => this.readings.delete(reading))
  }

  private words() {
    return joined(this.stretches.map(({ text, heard }) => text ?? joined(heard)))
  }

  private show(phase = this.view.phase) {
    this.view = { phase, words: this.words() }
    this.listeners.forEach((listener) => listener())
  }

  /** A phone that turns its screen off cuts the microphone. */
  private readonly keepAwake = async () => {
    if (document.visibilityState !== "visible" || this.view.phase !== "recording") return
    const lock = await navigator.wakeLock?.request("screen").catch(() => null) ?? null
    if (this.view.phase === "recording" && !this.whole.signal.aborted) this.lock = lock
    else void lock?.release()
  }

  private release() {
    clearInterval(this.timer)
    void this.endPhrase().catch(() => null)
    this.stream.getTracks().forEach((track) => track.stop())
    void this.context?.close().catch(() => null) // already closed
    document.removeEventListener("visibilitychange", this.keepAwake)
    void this.lock?.release().catch(() => null)
  }
}

/** The dictated text as it enters the box: a space apart from the words around it. */
export function spaced(before: string, text: string, after: string) {
  const left = before && !/[\s([{«"'¿¡]$/.test(before) ? " " : ""
  const right = after && !/^[\s.,;:!?)\]}»"']/.test(after) ? " " : ""
  return `${left}${text}${right}`
}

/** Why the microphone did not start, in the words of the person. */
export function whyNoMicrophone(error: unknown) {
  const name = (error as Error | undefined)?.name
  if (name === "NotAllowedError" || name === "SecurityError") return "El micrófono está bloqueado. Permítelo en tu navegador y vuelve a tocar el micrófono."
  if (name === "NotFoundError") return "No encontré un micrófono. Conéctalo y vuelve a intentarlo."
  if (name === "NotReadableError" || name === "AbortError") return "Otra aplicación está usando el micrófono. Ciérrala y vuelve a intentarlo."
  return "Este navegador no puede grabar tu voz. Prueba con Chrome, Safari o Edge actualizados."
}
