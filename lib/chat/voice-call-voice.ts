import { detectLanguage, languageToLocale, loadVoices, normalizeForSpeech, pickBestVoice, type SupportedLanguage } from "@/lib/speech/natural-speech-engine"

/** Asks for the sound of one sentence. */
export type Say = (text: string, how: { signal: AbortSignal; language: string }) => Promise<ArrayBuffer>

/** Asked for before they are needed, so that one sentence follows another without a gap. */
const AHEAD = 3
/** After this many failures in a row the voice of the browser says the rest of the call. */
const PATIENCE = 2

type Line = { text: string; sound: Promise<AudioBuffer | null> | null }

/** The voice of a call: says its lines in order, and can be held or silenced at any moment. */
export class Voice {
  /** What it is saying. */
  now = ""
  /** What it said lately, to know its echo. */
  said = ""
  /** The browser is talking: its voice cannot be told from the person's. */
  borrowed = false
  held = false
  private language: string
  private lines: Line[] = []
  private running = false
  private failures = 0
  private source: AudioBufferSourceNode | null = null
  private quit = new AbortController()
  private readonly meter: AnalyserNode
  private readonly wave: Float32Array<ArrayBuffer>

  constructor(
    private readonly context: AudioContext,
    private readonly say: Say,
    private readonly changed: () => void,
    language: string,
  ) {
    this.language = language
    this.meter = context.createAnalyser()
    this.meter.fftSize = 512
    this.meter.connect(context.destination)
    this.wave = new Float32Array(this.meter.fftSize)
  }

  /** It has something to say, or is saying it. */
  get busy() { return this.running || this.lines.length > 0 }
  /** It can be heard now. */
  get sounding() { return Boolean(this.now) && !this.held }

  /** How loud it sounds, from 0 to 1. */
  get level() {
    if (!this.sounding) return 0
    if (this.borrowed) return 0.35 + 0.2 * Math.sin(performance.now() / 130)
    this.meter.getFloatTimeDomainData(this.wave)
    let power = 0
    for (const sample of this.wave) power += sample * sample
    return Math.min(1, Math.sqrt(power / this.wave.length) * 4)
  }

  add(raw: string) {
    // A short line says little of its language: it goes with the ones before.
    if (raw.trim().length > 24) this.language = detectLanguage(raw)
    const text = normalizeForSpeech(raw.replace(/\[\d+(?:,\s*\d+)*\]/g, "").replace(/\p{Extended_Pictographic}/gu, ""), this.language as SupportedLanguage)
    if (!/[\p{L}\p{N}]/u.test(text)) return
    this.lines.push({ text, sound: null })
    this.prepare()
    if (!this.running) void this.run()
  }

  /** The person began to talk: it waits, to go on from the same word if it was nothing. */
  hold() {
    if (this.held) return
    this.held = true
    if (!this.borrowed) void this.context.suspend()
  }

  release() {
    if (!this.held) return
    this.held = false
    void this.context.resume()
    this.changed()
  }

  /** What was left to say is forgotten. */
  silence() {
    this.quit.abort()
    this.quit = new AbortController()
    this.lines = []
    try { this.source?.stop() } catch { /* it had not begun */ }
    if (this.borrowed) window.speechSynthesis?.cancel()
    this.now = ""
    this.release()
  }

  /** Two soft notes: the call began. */
  chime() {
    const at = this.context.currentTime + 0.02
    for (const [index, pitch] of [523.25, 783.99].entries()) {
      const note = this.context.createOscillator()
      const volume = this.context.createGain()
      note.frequency.value = pitch
      volume.gain.setValueAtTime(0, at + index * 0.12)
      volume.gain.linearRampToValueAtTime(0.06, at + index * 0.12 + 0.02)
      volume.gain.exponentialRampToValueAtTime(0.0001, at + index * 0.12 + 0.3)
      note.connect(volume).connect(this.context.destination)
      note.start(at + index * 0.12)
      note.stop(at + index * 0.12 + 0.32)
    }
  }

  private prepare() {
    if (this.borrowed) return
    for (const line of this.lines.slice(0, AHEAD)) line.sound ??= this.fetch(line.text)
  }

  private async fetch(text: string) {
    const { signal } = this.quit
    try {
      const sound = await this.context.decodeAudioData(await this.say(text, { signal, language: this.language }))
      this.failures = 0
      return sound
    } catch {
      if (!signal.aborted) {
        this.failures += 1
        if (this.failures >= PATIENCE && canBorrow()) this.borrowed = true
      }
      return null
    }
  }

  private async run() {
    this.running = true
    while (this.lines.length) {
      const line = this.lines[0]
      const { signal } = this.quit
      this.prepare()
      const sound = await line.sound
      if (signal.aborted) continue // another turn: these lines are gone
      this.lines.shift()
      this.prepare()
      this.now = line.text
      this.said = `${this.said} ${line.text}`.slice(-1500)
      this.changed()
      if (sound && !this.borrowed) await this.play(sound, signal)
      else await this.borrow(line.text, signal)
    }
    this.running = false
    this.now = ""
    this.changed()
  }

  private play(sound: AudioBuffer, signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      const source = this.source = this.context.createBufferSource()
      source.buffer = sound
      source.connect(this.meter)
      source.onended = () => resolve()
      // A context that is held never tells that its sound ended.
      signal.addEventListener("abort", () => resolve(), { once: true })
      source.start()
    })
  }

  private async borrow(text: string, signal: AbortSignal) {
    if (!canBorrow()) return
    const voices = await loadVoices(800)
    // Its voice cannot be held half way: it does not begin while the person talks.
    while (this.held && !signal.aborted) await new Promise((resolve) => setTimeout(resolve, 60))
    if (signal.aborted) return
    const locale = languageToLocale(this.language as SupportedLanguage)
    const line = new SpeechSynthesisUtterance(text)
    line.lang = locale
    // With no voice of that language, the browser knows better than a voice of another one.
    const voice = pickBestVoice(voices, locale)
    line.voice = voice?.lang.slice(0, 2).toLowerCase() === locale.slice(0, 2) ? voice : null
    // For the ear of the call, this line is as deaf as the ones that follow.
    const before = this.borrowed
    this.borrowed = true
    await new Promise<void>((resolve) => {
      // Some browsers never say that a line ended.
      const late = setTimeout(resolve, 4_000 + text.length * 110)
      const done = () => { clearTimeout(late); resolve() }
      line.onend = line.onerror = done
      signal.addEventListener("abort", done, { once: true })
      window.speechSynthesis.speak(line)
    })
    if (!before && this.failures < PATIENCE) this.borrowed = false
  }
}

const canBorrow = () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined"

/** Inside the tap that starts the call: a phone lets nothing sound that no finger asked for. */
export function unlockVoice() {
  if (!canBorrow()) return
  const nothing = new SpeechSynthesisUtterance(" ")
  nothing.volume = 0
  window.speechSynthesis.speak(nothing)
}
