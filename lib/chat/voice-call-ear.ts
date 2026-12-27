/**
 * The ear of a voice call: from the raw sound of the microphone to phrases.
 * It keeps time by the sound that arrives, never by a clock, so a page that
 * is busy painting an answer cannot make it cut a word.
 */

/** What is kept from before the voice was noticed: the first syllable is never lost. */
const LEAD_MS = 450
/** A voice over the room: this long to be one, longer while the call itself is talking. */
const VOICE_MS = 140
const VOICE_OVER_ANSWER_MS = 320
/** A silence that may be the end: the phrase begins to be read while the person decides. */
export const PAUSE_MS = 450
/** One that is, when what was read is a whole sentence; and one that is in any case. */
export const SENTENCE_MS = 700
export const END_MS = 1_200
/** A phrase that never ends is read by parts. */
const LONGEST_MS = 90_000
const BACK_MS = 80

export type Heard = "start" | "pause" | "back" | "end" | null

export class Ear {
  /** How loud it is now, from 0 to 1. */
  level = 0
  talking = false
  /** The silence since the last sound of the phrase. */
  quiet = 0
  private floor = -45
  private voiced = 0
  private back = 0
  private paused = false
  private blocks: Float32Array[] = []
  private length = 0

  constructor(readonly rate: number) {}

  /** `overAnswer`: the call is talking, and some of it comes back by the microphone. */
  hear(samples: Float32Array, overAnswer = false): Heard {
    const ms = (samples.length / this.rate) * 1000
    let power = 0
    for (const sample of samples) power += sample * sample
    const loudness = 10 * Math.log10(power / samples.length || 1e-10)
    this.level = Math.min(1, Math.max(0, (loudness + 58) / 46))
    const loud = loudness > (overAnswer ? Math.max(this.floor + 14, -40) : Math.max(this.floor + 10, -50))
    // The quietest of the last seconds is the room; a voice stands over it.
    this.floor = Math.min(loudness, this.floor + ms * 0.002, -30)
    this.blocks.push(samples)
    this.length += ms

    if (!this.talking) {
      this.voiced = loud ? this.voiced + ms : Math.max(0, this.voiced - ms / 2)
      const needed = overAnswer ? VOICE_OVER_ANSWER_MS : VOICE_MS
      this.keep(LEAD_MS + needed * 2)
      if (this.voiced < needed) return null
      this.talking = true
      this.quiet = 0
      return "start"
    }
    if (this.length > LONGEST_MS) return "end"
    this.back = loud ? this.back + ms : 0
    if (loud && (!this.paused || this.back >= BACK_MS)) {
      this.quiet = 0
      if (!this.paused) return null
      this.paused = false
      return "back"
    }
    this.quiet += ms
    if (this.quiet >= END_MS) return "end"
    if (this.paused || this.quiet < PAUSE_MS) return null
    this.paused = true
    return "pause"
  }

  /** The phrase so far, as a file that any reader of speech takes. */
  phrase(before: Float32Array[] = []): File { return toWav([...before, ...this.blocks], this.rate) }

  /** The phrase is over: its sound, and the ear waits for the next one. */
  end(): Float32Array[] {
    const blocks = this.blocks
    this.forget()
    return blocks
  }

  forget() {
    this.blocks = []
    this.length = this.voiced = this.quiet = this.back = 0
    this.talking = this.paused = false
  }

  private keep(ms: number) {
    while (this.blocks.length > 1) {
      const first = (this.blocks[0].length / this.rate) * 1000
      if (this.length - first < ms) return
      this.length -= first
      this.blocks.shift()
    }
  }
}

const VOICE_RATE = 16_000

/** Mono, 16 kHz: all that a voice needs, and light enough for a phone on the street. */
export function toWav(blocks: Float32Array[], rate: number): File {
  const total = blocks.reduce((sum, { length }) => sum + length, 0)
  const all = new Float32Array(total)
  let at = 0
  for (const block of blocks) { all.set(block, at); at += block.length }

  const step = Math.max(1, rate / VOICE_RATE)
  const samples = new Int16Array(Math.floor(total / step))
  for (let index = 0; index < samples.length; index += 1) {
    // The mean of the samples it replaces: a hiss does not become a tone.
    const from = Math.floor(index * step)
    const to = Math.max(from + 1, Math.min(total, Math.floor((index + 1) * step)))
    let sum = 0
    for (let sample = from; sample < to; sample += 1) sum += all[sample]
    samples[index] = Math.round(Math.max(-1, Math.min(1, sum / (to - from))) * 0x7fff)
  }

  const written = Math.round(rate / step)
  const header = new DataView(new ArrayBuffer(44))
  const word = (offset: number, text: string) => { for (let index = 0; index < 4; index += 1) header.setUint8(offset + index, text.charCodeAt(index)) }
  word(0, "RIFF"); header.setUint32(4, 36 + samples.byteLength, true); word(8, "WAVE"); word(12, "fmt ")
  header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 1, true)
  header.setUint32(24, written, true); header.setUint32(28, written * 2, true)
  header.setUint16(32, 2, true); header.setUint16(34, 16, true)
  word(36, "data"); header.setUint32(40, samples.byteLength, true)
  return new File([header.buffer, samples.buffer], "llamada.wav", { type: "audio/wav" })
}
