// The voice of a call, asked for as the server does. Never fails the job: it tells.
const { createCallSpeaker } = require('../../backend/src/services/voice-call')
const { mkdirSync, writeFileSync } = require('node:fs')
mkdirSync('/tmp/voz', { recursive: true })
;(async () => {
  const speak = createCallSpeaker()
  const lines = [
    ['es', 'Hola, soy Sira. Te escucho y te respondo al momento. Puedes interrumpirme cuando quieras.'],
    ['es', 'Sí, conviene abrir de jueves a sábado: esas noches vendes un treinta y ocho por ciento más.'],
    ['en', 'Sure, we can go on in English.'],
  ]
  for (const [index, [language, text]] of lines.entries()) {
    const from = Date.now()
    try {
      const { buffer, mime } = await speak({ text, language })
      writeFileSync(`/tmp/voz/${index}.mp3`, buffer)
      console.log(`VOICE ok ${index} ${Date.now() - from}ms ${buffer.length}B ${mime}`)
    } catch (error) { console.log(`VOICE fail ${index} ${Date.now() - from}ms ${error.message}`) }
  }
  process.exit(0)
})()
