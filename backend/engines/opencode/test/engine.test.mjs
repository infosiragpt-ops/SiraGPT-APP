import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { chunksOf, MODEL, startEngine, toolResults } from './harness.mjs'

const open = []
async function engine(options) {
  const started = await startEngine(options)
  open.push(started)
  return started
}
after(async () => { for (const started of open) await started.close().catch(() => {}) })

/** Answers with one step after another; a function gets the request. */
const script = (...steps) => (body, n) => {
  const step = steps[n] ?? { text: 'Fin.' }
  return typeof step === 'function' ? step(body) : step
}
const types = (result) => result.events.map((event) => event.type)
const tools = (request) => request.tools.map((tool) => tool.function.name)

test('a turn reads, edits and runs a command in the project, and ends with every event told', { timeout: 60_000 }, async () => {
  const e = await engine({
    files: { 'a.js': 'module.exports = (a, b) => a - b\n', 'CLAUDE.md': 'REGLA-DEL-REPO' },
    answer: script(
      { calls: [['read', { path: 'a.js' }]] },
      { text: 'Lo corrijo.', calls: [['edit', { path: 'a.js', oldString: 'a - b', newString: 'a + b' }]] },
      { calls: [['shell', { command: 'node -p "require(\'./a.js\')(1, 2)"' }], ['grep', { pattern: 'module' }]] },
      { text: 'Listo.' },
    ),
  })
  const result = await e.prompt({ text: 'arregla la suma' })
  assert.equal(result.outcome, 'succeeded')
  assert.equal(e.read('a.js'), 'module.exports = (a, b) => a + b\n')
  assert.deepEqual(e.gates.map((gate) => gate.name), ['read', 'edit', 'shell', 'grep'])
  assert.equal(types(result).at(-1), 'session.step.ended')
  assert.equal(result.events.filter((event) => event.type === 'session.text.ended').at(-1).data.text, 'Listo.')
  assert.equal(toolResults(e.requests.at(-1))[2], '3\n')
  const edited = result.events.find((event) => event.type === 'session.tool.success' && event.data.metadata?.files)
  assert.deepEqual(edited.data.metadata.files.map(({ file, status, additions, deletions }) => ({ file, status, additions, deletions })), [{ file: 'a.js', status: 'modified', additions: 1, deletions: 1 }])

  const [first] = e.requests
  assert.deepEqual(tools(first).sort(), ['cancel', 'edit', 'glob', 'grep', 'question', 'read', 'shell', 'subagent', 'todowrite', 'write'].filter((name) => tools(first).includes(name)))
  const system = first.messages[0].content
  for (const text of ['You are the coding agent of SiraGPT', 'REGLA-DEL-REPO', 'SIRAGPT-RULES']) assert.ok(system.includes(text), text)
  assert.doesNotMatch(system, /opencode/i)
})

test('a call the gate refuses never runs, and the model reads why', { timeout: 60_000 }, async () => {
  const e = await engine({
    files: { 'a.txt': 'uno' },
    answer: script({ calls: [['write', { path: 'a.txt', content: 'dos' }], ['shell', { command: 'echo tres > a.txt' }]] }, { text: 'No pude.' }),
    gate: ({ name }) => ({ allow: false, message: `SIN-PERMISO ${name}` }),
  })
  const result = await e.prompt({ text: 'cambia el archivo' })
  assert.equal(result.outcome, 'succeeded')
  assert.equal(e.read('a.txt'), 'uno')
  assert.deepEqual(toolResults(e.requests[1]).map((text) => /SIN-PERMISO \w+/.exec(text)?.[0]), ['SIN-PERMISO write', 'SIN-PERMISO shell'])
  assert.equal(types(result).filter((type) => type === 'session.tool.failed').length, 2)
})

test('secrets of the project are neither read nor written', { timeout: 60_000 }, async () => {
  const e = await engine({
    files: { '.env': 'CLAVE=secreta', '.env.example': 'CLAVE=' },
    answer: script({ calls: [['read', { path: '.env' }], ['write', { path: '.env', content: 'x' }], ['read', { path: '.env.example' }]] }, { text: 'Fin.' }),
  })
  await e.prompt({ text: 'lee el .env' })
  assert.equal(e.read('.env'), 'CLAVE=secreta')
  const [secret, written, example] = toolResults(e.requests[1])
  assert.doesNotMatch(secret, /secreta/)
  assert.match(written, /not allowed|denied|permission/i)
  assert.match(example, /CLAVE=/)
})

test('Plan cannot change anything, not even through a command or a subagent', { timeout: 60_000 }, async () => {
  const e = await engine({ files: { 'a.txt': 'uno' }, answer: script({ calls: [['write', { path: 'a.txt', content: 'dos' }]] }, { text: 'Plan.' }, { calls: [['write', { path: 'a.txt', content: 'dos' }]] }, { text: 'Hecho.' }) })
  const planned = await e.prompt({ text: 'planea', agent: 'plan' })
  assert.equal(e.read('a.txt'), 'uno')
  assert.equal(tools(e.requests[0]).some((name) => ['shell', 'write', 'edit'].includes(name)), false)
  assert.match(JSON.stringify(e.requests[0].messages), /PLAN-ON/)
  await e.prompt({ text: 'adelante', sessionID: planned.sessionID })
  assert.equal(e.read('a.txt'), 'dos')
  assert.match(JSON.stringify(e.requests[2].messages), /PLAN-OFF/)
})

test('a question ends the turn, and the next message answers it in the same session', { timeout: 60_000 }, async () => {
  const e = await engine({
    answer: script(
      { calls: [['question', { questions: [{ header: 'Color', question: '¿Qué color prefieres?', options: [{ label: 'Azul', description: 'frío' }, { label: 'Rojo', description: 'cálido' }] }] }]] },
      { text: 'Azul entonces.' },
    ),
  })
  const asked = await e.prompt({ text: 'haz un botón' })
  assert.equal(asked.outcome, 'question')
  assert.equal(asked.question.fields[0].options[0].label, 'Azul')
  assert.equal(e.requests.length, 1, 'nothing is asked of the model until the user answers')
  const answered = await e.prompt({ text: 'Azul', sessionID: asked.sessionID })
  assert.equal(answered.outcome, 'succeeded')
  assert.equal(answered.resumed, true)
  assert.match(JSON.stringify(e.requests[1].messages), /Qué color prefieres/)
})

test('a subagent belongs to the turn: its work is told apart and the turn waits for it', { timeout: 60_000 }, async () => {
  const e = await engine({
    files: { 'a.txt': 'uno' },
    answer: (body) => {
      const last = JSON.stringify(body.messages.at(-1))
      if (!tools(body).includes('subagent')) return toolResults(body).length ? { text: 'El archivo dice uno.' } : { calls: [['read', { path: 'a.txt' }]] }
      if (/background-result/.test(last)) return { text: 'Resumen final.' }
      return toolResults(body).length ? { text: 'Espero.' } : { calls: [['subagent', { agent: 'explore', description: 'Mira el archivo', prompt: 'lee a.txt' }]] }
    },
  })
  const result = await e.prompt({ text: 'revisa' })
  assert.equal(result.outcome, 'succeeded')
  const spoken = result.events.filter((event) => event.type === 'session.text.ended')
  assert.equal(spoken.at(-1).data.text, 'Resumen final.')
  assert.ok(spoken.some((event) => event.child && event.data.text === 'El archivo dice uno.'))
  assert.equal(e.gates.find((gate) => gate.name === 'read').agent, 'explore')
})

test('Stop ends the model, the command and every process, and nothing goes on alone', { timeout: 60_000 }, async () => {
  let asked
  const running = new Promise((resolve) => { asked = resolve })
  const e = await engine({
    answer: script({ calls: [['shell', { command: 'echo $$ > pid; exec sleep 300' }]] }, { text: 'no debería llegar' }),
    gate: () => { asked(); return { allow: true } },
  })
  const stop = new AbortController()
  const turn = e.prompt({ text: 'espera' }, { signal: stop.signal })
  turn.catch(() => {})
  await running
  let pid
  for (let i = 0; i < 100 && !pid; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    try { pid = Number(e.read('pid')) } catch { /* not yet */ }
  }
  assert.ok(pid > 0)
  stop.abort()
  await assert.rejects(turn, { code: 'ABORTED' })
  assert.equal(await e.peer.request('stop', { key: 'chat' }), true)
  for (let i = 0; i < 60; i++) {
    try { process.kill(pid, 0) } catch { pid = 0; break }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(pid, 0, 'the command is gone')
  assert.equal(e.requests.length, 1)
})

test('a refused payment is told at once; a passing failure is tried again', { timeout: 60_000 }, async () => {
  const e = await engine({ answer: script({ fail: { status: 402, message: 'sin saldo' } }, { fail: { status: 500, message: 'caído' } }, { text: 'Hola.' }) })
  const unpaid = await e.prompt({ text: 'hola' })
  assert.equal(unpaid.outcome, 'failed')
  assert.match(unpaid.error.message, /sin saldo/)
  assert.equal(e.requests.length, 1)
  const retried = await e.prompt({ text: 'hola', sessionID: unpaid.sessionID })
  assert.equal(retried.outcome, 'succeeded')
  assert.equal(e.requests.length, 3)
})

test('another model takes over the same conversation', { timeout: 60_000 }, async () => {
  const e = await engine({ answer: script({ text: 'Soy el primero.' }, { text: 'Soy el segundo.' }) })
  const first = await e.prompt({ text: 'uno' })
  const second = await e.prompt({ text: 'dos', sessionID: first.sessionID }, { model: { ...MODEL, id: 'otro-modelo', legacyMaxTokens: true } })
  assert.equal(second.resumed, true)
  assert.deepEqual(e.requests.map((request) => request.model), ['fake-model', 'otro-modelo'])
  assert.match(JSON.stringify(e.requests[1].messages), /Soy el primero/)
  assert.equal(e.requests[1].max_tokens, 8_000)
})

test('a tool of SiraGPT is answered by the backend', { timeout: 60_000 }, async () => {
  const called = []
  const e = await engine({
    answer: script({ calls: [['project_preview_start', {}]] }, { text: 'Abierta.' }),
    tool: (params) => { called.push(params); return { text: 'https://vista.example' } },
  })
  await e.prompt({ text: 'abre la vista previa' }, { tools: [{ name: 'project_preview_start', description: 'Opens the preview.', input: { type: 'object', properties: {}, additionalProperties: false } }] })
  assert.deepEqual(called.map(({ name, input }) => ({ name, input })), [{ name: 'project_preview_start', input: {} }])
  assert.equal(e.gates.length, 0)
  assert.equal(toolResults(e.requests[1])[0], 'https://vista.example')
})

test('when the project disappears during a command, the model hears it and the next call opens it again', { timeout: 60_000 }, async () => {
  const e = await engine({ files: { 'a.txt': 'uno' }, answer: script({ calls: [['shell', { command: 'sleep 30' }]] }, { calls: [['read', { path: 'a.txt' }]] }, { text: 'Sigo.' }) })
  const turn = e.prompt({ text: 'corre' })
  while (!e.gates.length) await new Promise((resolve) => setTimeout(resolve, 20))
  await new Promise((resolve) => setTimeout(resolve, 300))
  for (const agent of e.agents.values()) agent.kill('SIGKILL')
  const result = await turn
  assert.equal(result.outcome, 'succeeded')
  assert.match(toolResults(e.requests[1])[0], /connection to the project was lost/)
  assert.match(toolResults(e.requests[2])[1], /uno/)
})

test('a step that breaks in the middle is not shown twice', { timeout: 60_000 }, async () => {
  const e = await engine({ answer: script({ chunks: chunksOf({ text: 'medio' }, 1).slice(0, 2) }, { text: 'entero' }) })
  const result = await e.prompt({ text: 'hola' })
  assert.equal(result.outcome, 'succeeded')
  assert.equal(result.events.filter((event) => event.type === 'session.text.ended').at(-1).data.text, 'entero')
})

test('after a crash nothing goes on alone, and the next message continues the conversation', { timeout: 60_000 }, async () => {
  let asked
  const running = new Promise((resolve) => { asked = resolve })
  const first = await engine({ files: { 'a.txt': 'uno' }, answer: script({ text: 'Primera respuesta.' }, { calls: [['shell', { command: 'sleep 30' }]] }), gate: () => { asked(); return { allow: true } } })
  const { sessionID } = await first.prompt({ text: 'hola' })
  first.prompt({ text: 'corre algo largo', sessionID }).catch(() => {})
  await running
  await new Promise((resolve) => setTimeout(resolve, 300))
  const gone = new Promise((resolve) => first.child.once('exit', resolve))
  first.child.kill('SIGKILL')
  await gone

  const second = await engine({ root: first.root, answer: script({ text: 'Sigo aquí.' }) })
  const result = await second.prompt({ text: '¿sigues?', sessionID })
  assert.equal(result.outcome, 'succeeded')
  assert.equal(result.resumed, true)
  assert.equal(second.requests.length, 1, 'the turn that was cut does not go on by itself')
  assert.match(JSON.stringify(second.requests[0].messages), /Primera respuesta/)
  assert.equal(second.requests[0].messages.at(-1).content, '¿sigues?')
})
