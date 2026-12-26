import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Dictation, spaced, whyNoMicrophone, type ReadSpeech } from "@/lib/chat/dictation"

// A microphone, a recorder and a reader made of a script: each word has its
// time, and a recording is worth the words that it has whole.
type Word = { word: string; from: number; to: number }
let script: Word[] = []
let track: EventTarget & { stop: () => void; stopped?: boolean }
let deaf = false

class Recorder {
  static isTypeSupported = (type: string) => type === "audio/mp4"
  state = "inactive"
  mimeType = "audio/mp4"
  ondataavailable: (event: { data: Blob }) => void = () => {}
  onstop: () => void = () => {}
  private from = 0
  start() { this.state = "recording"; this.from = performance.now() }
  stop() {
    this.state = "inactive"
    const data = new Blob([`${this.from} ${performance.now()}`])
    queueMicrotask(() => { this.ondataavailable({ data }); this.onstop() })
  }
}

class Sound {
  constructor() { if (deaf) throw new DOMException("different sample-rate", "NotSupportedError") }
  createAnalyser = () => ({
    fftSize: 8,
    getFloatTimeDomainData: (samples: Float32Array) => {
      const now = performance.now()
      samples.fill(script.some(({ from, to }) => now >= from && now < to) ? 0.1 : 0.0005)
    },
  })
  createMediaStreamSource = () => ({ connect: () => {} })
  resume = async () => {}
  close = async () => {}
}

/** `seconds` of talk: a word every half second and a pause of a second after every ten. */
const talk = (seconds: number): Word[] => Array.from({ length: seconds * 2 }, (_, index) => {
  const from = 200 + index * 500 + Math.floor(index / 10) * 1000
  return { word: `palabra${index + 1}`, from, to: from + 400 }
})

const heard: { text: string; draft: boolean }[] = []
const wordsOf = async (audio: File) => {
  const [from, to] = (await audio.text()).split(" ").map(Number)
  for (const { word, from: start, to: end } of script) {
    if (start < to && end > from && (start < from || end > to)) throw new Error(`${word} was cut in two`)
  }
  return script.filter((word) => word.from >= from && word.to <= to).map(({ word }) => word).join(" ")
}
const read: ReadSpeech = async (audio, { draft }) => {
  const text = await wordsOf(audio)
  heard.push({ text, draft })
  return text
}

async function until(ms: number) { await vi.advanceTimersByTimeAsync(ms - performance.now()) }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date", "performance"], now: 0 })
  heard.length = 0
  deaf = false
  track = Object.assign(new EventTarget(), { stop: () => { track.stopped = true } })
  vi.stubGlobal("MediaRecorder", Recorder)
  vi.stubGlobal("AudioContext", Sound)
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe("the dictation of the message box", () => {
  it("goes on through every pause and gives back every word of three minutes, in order", async () => {
    script = talk(150)
    const texts: string[] = []
    const dictation = await Dictation.start(read, (text) => texts.push(text))
    await until(script.at(-1)!.to + 100)
    expect(dictation.current()).toMatchObject({ phase: "recording" })
    expect(dictation.current().words.split(" ").length).toBeGreaterThan(280)
    await dictation.finish()
    expect(texts).toEqual([script.map(({ word }) => word).join(" ")])
    expect(heard.filter(({ draft }) => !draft).length).toBeGreaterThan(3)
    expect(track.stopped).toBe(true)
  })

  it("shows the words in the order they were said, whatever answer comes first", async () => {
    script = [{ word: "hola", from: 200, to: 900 }, { word: "mundo", from: 2200, to: 2900 }]
    const waiting: (() => void)[] = []
    const dictation = await Dictation.start(async (audio) => {
      const text = await wordsOf(audio)
      await new Promise<void>((resolve) => waiting.push(resolve))
      return text
    }, () => {})
    await until(4500)
    waiting[1]()
    await until(4600)
    expect(dictation.current().words).toBe("mundo")
    waiting[0]()
    await until(4700)
    expect(dictation.current().words).toBe("hola mundo")
    dictation.cancel()
  })

  it("keeps the recording when it cannot be read, and reads it again", async () => {
    script = talk(80)
    let broken = true
    const texts: string[] = []
    const dictation = await Dictation.start(async (audio, how) => {
      if (broken) throw new Error("offline")
      return read(audio, how)
    }, (text) => texts.push(text))
    await until(script.at(-1)!.to + 100)
    await dictation.finish()
    expect(dictation.current().phase).toBe("failed")
    expect(texts).toEqual([])
    broken = false
    await dictation.retry()
    expect(texts).toEqual([script.map(({ word }) => word).join(" ")])
  })

  it("records a microphone whose sound cannot be measured", async () => {
    deaf = true
    script = talk(20)
    const texts: string[] = []
    const dictation = await Dictation.start(read, (text) => texts.push(text))
    await until(script.at(-1)!.to + 100)
    await dictation.finish()
    expect(texts).toEqual([script.map(({ word }) => word).join(" ")])
  })

  it("keeps what was said when another app takes the microphone", async () => {
    script = talk(5)
    const texts: string[] = []
    await Dictation.start(read, (text) => texts.push(text))
    await until(script.at(-1)!.to + 100)
    track.dispatchEvent(new Event("ended"))
    await vi.waitFor(() => expect(texts).toHaveLength(1))
    expect(texts[0].split(" ")).toHaveLength(10)
  })

  it("«Cancelar» closes the microphone and gives nothing", async () => {
    script = talk(5)
    const texts: string[] = []
    const dictation = await Dictation.start(read, (text) => texts.push(text))
    await until(2000)
    dictation.cancel()
    await dictation.finish()
    expect(track.stopped).toBe(true)
    expect(texts).toEqual([])
  })

  it("enters the box a space apart from what is there", () => {
    expect(spaced("", "hola", "")).toBe("hola")
    expect(spaced("Hola.", "¿qué tal?", "")).toBe(" ¿qué tal?")
    expect(spaced("Haz ", "un resumen", " para mañana")).toBe("un resumen")
    expect(spaced("Haz", "un resumen", "corto")).toBe(" un resumen ")
    expect(spaced("dijo «", "hola", "»")).toBe("hola")
  })

  it("says why the microphone does not start", () => {
    expect(whyNoMicrophone(new DOMException("", "NotAllowedError"))).toContain("bloqueado")
    expect(whyNoMicrophone(new DOMException("", "NotFoundError"))).toContain("No encontré un micrófono")
    expect(whyNoMicrophone(new TypeError("undefined"))).toContain("no puede grabar")
  })
})
