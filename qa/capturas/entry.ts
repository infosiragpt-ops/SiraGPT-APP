import { VoiceCall } from "../../lib/chat/voice-call"
const tried = <T,>(name: string, act: () => T): T => { try { return act() } catch (e) { console.log(`FAIL ${name}: ${e}`); throw e } }
const tone = (context: BaseAudioContext, seconds: number, spans: number[][]) => {
  const buffer = context.createBuffer(1, Math.round(context.sampleRate * seconds), context.sampleRate), data = buffer.getChannelData(0)
  for (const [from, to] of spans) for (let i = Math.round(from * context.sampleRate); i < to * context.sampleRate; i++) {
    const t = i / context.sampleRate; data[i] = 0.3 * Math.sin(2 * Math.PI * 180 * t) * (0.4 + 0.6 * Math.abs(Math.sin(Math.PI * 4 * t)))
  }
  return buffer
}
const wav = (seconds: number) => {
  const n = 16000 * seconds, v = new DataView(new ArrayBuffer(44 + n * 2)), w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, 6000 * Math.sin(i / 8), true)
  return v.buffer
}
document.getElementById("go")!.onclick = async () => {
  console.log("speech", "speechSynthesis" in window, "utterance", typeof SpeechSynthesisUtterance, "worklet", typeof AudioWorkletNode, "wakeLock", "wakeLock" in navigator)
  const context = tried("context", () => new AudioContext())
  const to = tried("destination", () => context.createMediaStreamDestination())
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => {
    const source = context.createBufferSource(); source.buffer = tone(context, 20, [[2, 3.5], [8, 9.5]]); source.connect(to); void context.resume(); source.start()
    return to.stream
  } } })
  const from = Date.now(), say = (...what: unknown[]) => console.log(`${Date.now() - from}ms`, ...what)
  try {
    let call: VoiceCall
    call = await VoiceCall.start({
      read: async file => { say("read", file.size); return { text: "¿Me oyes bien?", language: "es" } },
      say: async text => { say("say", text); return wav(3) },
      send: (text, turn) => { say("send", text); setTimeout(() => call.answer(turn, "Sí, te oigo muy bien ahora.", "done"), 300) },
      stop: () => say("stop"), ended: why => say("ended", why),
    })
    say("started", call.current().phase)
    let last = ""
    call.subscribe(() => { const { phase } = call.current(); if (phase !== last) say("phase", last = phase) })
    setTimeout(() => call.hangUp(), 14000)
  } catch (error) { say("ERROR", String(error), (error as Error)?.stack?.slice(0, 500)) }
}
