import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { VoiceCall, type CallEnd } from "@/lib/chat/voice-call"

// A microphone and a loudspeaker made of time: what is said lasts what it
// lasts, and an answer sounds 40 ms per letter.
const RATE = 16_000
const BLOCK = 2048
const BLOCK_MS = (BLOCK / RATE) * 1000

let heard: ((event: unknown) => void) | null
let track: EventTarget & { stop: () => void; stopped?: boolean; enabled: boolean }
let sounds: string[]
let speaker: Sound

class Sound {
  sampleRate = RATE
  state = "running"
  currentTime = 0
  destination = {}
  audioWorklet = { addModule: async () => { throw new Error("an old browser") } }
  private playing = new Set<{ left: number; done: () => void }>()
  private readonly clock = setInterval(() => {
    if (this.state === "running") for (const sound of [...this.playing]) if ((sound.left -= 20) <= 0) { this.playing.delete(sound); sound.done() }
  }, 20)
  constructor() { speaker ??= this }
  private node = () => {
    const param = { value: 0, setValueAtTime: () => {}, linearRampToValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }
    return { gain: param, frequency: param, connect: (to: unknown) => to, start: () => {}, stop: () => {} }
  }
  createGain = this.node
  createOscillator = this.node
  createAnalyser = () => ({ fftSize: 512, connect: () => {}, getFloatTimeDomainData: (wave: Float32Array) => { wave.fill(0.1) } })
  createMediaStreamSource = () => ({ context: this, connect: (to: unknown) => to })
  createScriptProcessor = () => {
    const node = { connect: () => {}, set onaudioprocess(listener: (event: unknown) => void) { heard = listener } }
    return node
  }
  decodeAudioData = async (bytes: ArrayBuffer) => new TextDecoder().decode(bytes) as unknown as AudioBuffer
  createBufferSource = () => {
    const sound = { left: 0, done: () => source.onended() }
    const source = {
      buffer: "", onended: () => {}, connect: () => {},
      start: () => { sounds.push(source.buffer); sound.left = source.buffer.length * 40; this.playing.add(sound) },
      stop: () => { this.playing.delete(sound); source.onended() },
    }
    return source
  }
  suspend = async () => { this.state = "suspended" }
  resume = async () => { this.state = "running" }
  close = async () => { this.state = "closed"; clearInterval(this.clock) }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
async function sound(ms: number, loudness: number) {
  for (let done = 0; done < ms; done += BLOCK_MS) {
    const samples = new Float32Array(BLOCK).map((_, index) => loudness * Math.sin(index / 6))
    if (track.enabled) heard?.({ inputBuffer: { getChannelData: () => samples } })
    await pass(BLOCK_MS)
  }
}
const talk = (ms: number) => sound(ms, 0.2)
const hush = (ms: number) => sound(ms, 0.001)

let texts: string[]
let sent: { text: string; turn: number }[]
let stopped: number
let ends: CallEnd[]
let mute: boolean

async function start() {
  const call = await VoiceCall.start({
    read: async () => {
      const text = texts.length > 1 ? texts.shift()! : texts[0]
      if (text === "FALLA") throw new Error("503")
      return { text, language: "es" }
    },
    say: async (text) => {
      if (mute) throw new Error("503")
      return new TextEncoder().encode(text).buffer as ArrayBuffer
    },
    send: (text, turn) => sent.push({ text, turn }),
    stop: () => { stopped += 1 },
    ended: (why) => ends.push(why),
  })
  await hush(800) // its two notes
  return call
}

/** The person says a phrase and is silent until it is a message. */
async function ask(text: string) {
  texts = [text]
  const before = sent.length
  await talk(900)
  await hush(1_500)
  expect(sent.length).toBe(before + 1)
  return sent.at(-1)!.turn
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date", "performance"], now: 1_000 })
  heard = null; sounds = []; texts = [""]; sent = []; stopped = 0; ends = []; mute = false
  speaker = undefined as unknown as Sound
  track = Object.assign(new EventTarget(), { enabled: true, stop: () => { track.stopped = true } })
  vi.stubGlobal("AudioContext", Sound)
  vi.stubGlobal("speechSynthesis", undefined)
  vi.stubGlobal("SpeechSynthesisUtterance", undefined)
  URL.createObjectURL = () => "blob:ear"
  URL.revokeObjectURL = () => {}
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe("a voice call", () => {
  it("listens, sends what was said once, says the answer and listens again", async () => {
    const call = await start()
    const phases: string[] = []
    call.subscribe(() => { const { phase } = call.current(); if (phase !== phases.at(-1)) phases.push(phase) })
    const turn = await ask("¿Cuál es la capital de Perú?")
    expect(sent).toEqual([{ text: "¿Cuál es la capital de Perú?", turn }])
    expect(call.current()).toMatchObject({ phase: "thinking", caption: "¿Cuál es la capital de Perú?" })

    call.answer(turn, "Es Lima. Está junto al m", "writing")
    await pass(100)
    expect(call.current()).toMatchObject({ phase: "speaking", caption: "Es Lima." })
    call.answer(turn, "Es Lima. Está junto al mar.", "done")
    await pass(3_000)
    expect(sounds.map((text) => text.trim())).toEqual(["Es Lima.", "Está junto al mar."])
    expect(call.current().phase).toBe("listening")

    await ask("¿Y cuánta gente vive ahí?")
    expect(phases).toEqual(["hearing", "thinking", "speaking", "listening", "hearing", "thinking"])
    expect(stopped).toBe(0)
    call.hangUp()
    expect(ends).toEqual(["hangup"])
    expect(track.stopped).toBe(true)
  })

  it("does not take a pause for the end: what follows is the same message", async () => {
    const call = await start()
    texts = ["Quiero un plan"]
    await talk(900)
    await hush(600)
    texts = ["Quiero un plan para estudiar inglés"]
    await talk(900)
    await hush(1_500)
    expect(sent.map(({ text }) => text)).toEqual(["Quiero un plan para estudiar inglés"])
    call.hangUp()
  })

  it("is silent when the person talks over it, and answers the new question", async () => {
    const call = await start()
    const turn = await ask("Cuéntame la historia del Perú")
    call.answer(turn, "Empieza hace miles de años, con Caral, al norte de Lima, junto al río Supe. Y sig", "writing")
    await pass(300)
    expect(call.current().phase).toBe("speaking")
    texts = ["Mejor dime la de Chile"]
    await talk(700)
    expect(speaker.state).toBe("suspended")
    await talk(300)
    await hush(1_500)
    expect(sent.at(-1)!.text).toBe("Mejor dime la de Chile")
    expect(stopped).toBe(1)
    // The answer that was interrupted is not heard any more.
    const before = sounds.length
    call.answer(turn, "Empieza hace miles de años, con Caral, al norte de Lima, junto al río Supe. Y siguió con Chavín.", "done")
    await pass(1_000)
    expect(sounds).toHaveLength(before)
    call.hangUp()
  })

  it("goes on from the same word when what sounded was a noise, or its own voice", async () => {
    const call = await start()
    const turn = await ask("¿Cuál es la capital de Perú?")
    const answer = "La capital de Perú es la ciudad de Lima, y está en la costa central, junto al mar."
    call.answer(turn, answer, "done")
    await pass(300)
    texts = [""]
    await talk(600)
    await hush(1_500)
    expect(sent).toHaveLength(1)
    expect(speaker.state).toBe("running")
    expect(call.current().phase).toBe("speaking")
    texts = ["es la ciudad de Lima"]
    await talk(600)
    await hush(1_500)
    expect(sent).toHaveLength(1)
    await pass(6_000)
    expect(sounds).toEqual([answer])
    expect(call.current().phase).toBe("listening")
    call.hangUp()
  })

  it("stops by hand, and with the microphone muted hears nothing", async () => {
    const call = await start()
    const turn = await ask("Cuéntame un cuento")
    call.interrupt()
    expect(stopped).toBe(1)
    expect(call.current().phase).toBe("listening")
    call.answer(turn, "Había una vez.", "done")
    expect(sounds).toEqual([])

    call.mute()
    expect(call.current().muted).toBe(true)
    expect(track.enabled).toBe(false)
    await talk(1_000)
    expect(sent).toHaveLength(1)
    call.mute()
    await ask("¿Sigues ahí?")
    call.hangUp()
  })

  it("asks to repeat when it could not hear or answer, and says goodbye after three times", async () => {
    const call = await start()
    texts = ["FALLA"]
    await talk(900)
    await hush(1_500)
    expect(sent).toEqual([])
    expect(call.current()).toMatchObject({ phase: "listening", notice: "No pude entender el audio. Dilo otra vez, por favor." })

    call.answer(await ask("¿Qué hora es?"), "", "failed")
    await pass(200)
    expect(sounds).toEqual(["Perdona, no pude responder. ¿Me lo dices otra vez?"])
    await pass(4_000)
    call.answer(await ask("¿Qué hora es?"), "", "failed")
    expect(ends).toEqual(["unavailable"])
    expect(track.stopped).toBe(true)
  })

  it("does not leave the call hanging when no voice can be had", async () => {
    mute = true
    const call = await start()
    call.answer(await ask("Hola, ¿me oyes?"), "Sí, te oigo bien.", "done")
    await pass(2_000)
    expect(call.current().phase).toBe("listening")
    call.hangUp()
  })

  it("speaks with the voice of the browser when the service has none, in its language, and does not hear itself", async () => {
    mute = true
    const lines: { text: string; lang: string; voice: unknown }[] = []
    vi.stubGlobal("SpeechSynthesisUtterance", class { onend = () => {}; lang = ""; voice = null; volume = 1; constructor(readonly text: string) {} })
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ lang: "en-US", name: "Samantha", voiceURI: "s", localService: true, default: true }],
      addEventListener: () => {}, removeEventListener: () => {}, cancel: () => {},
      speak: (line: { text: string; lang: string; voice: unknown; onend: () => void }) => {
        if (!line.text.trim()) return
        lines.push({ text: line.text, lang: line.lang, voice: line.voice })
        setTimeout(() => line.onend(), 1_500)
      },
    })
    const call = await start()
    const turn = await ask("¿Me oyes bien?")
    call.answer(turn, "Sí, te oigo muy bien. Y también puedo contarte algo más sobre la ciudad de Lima, si quieres.", "done")
    await pass(300)
    texts = ["Sí, te oigo muy bien"]
    await talk(900)
    await hush(1_500)
    expect(sent).toHaveLength(1)
    await pass(2_000)
    expect(lines.map(({ text }) => text.trim()).join(" ")).toBe("Sí, te oigo muy bien. Y también puedo contarte algo más sobre la ciudad de Lima, si quieres.")
    expect(lines.every(({ lang, voice }) => lang.startsWith("es") && voice === null)).toBe(true)
    expect(call.current().phase).toBe("listening")
    call.hangUp()
  })

  it("closes the microphone when nobody talks, and when the device takes it away", async () => {
    await start()
    await pass(5 * 60_000 + 2_000)
    expect(ends).toEqual(["quiet"])
    expect(track.stopped).toBe(true)

    track = Object.assign(new EventTarget(), { enabled: true, stop: () => {} })
    await start()
    track.dispatchEvent(new Event("ended"))
    expect(ends).toEqual(["quiet", "microphone"])
  })

  it("closes what it opened when the microphone is refused", async () => {
    Object.assign(navigator.mediaDevices, { getUserMedia: async () => { throw new DOMException("", "NotAllowedError") } })
    await expect(VoiceCall.start({} as never)).rejects.toMatchObject({ name: "NotAllowedError" })
    expect(speaker.state).toBe("closed")
  })
})
