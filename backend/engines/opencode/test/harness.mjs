// Runs dist/engine.mjs as the backend does, with a scripted model and the real workspace agent over a temporary
// project. No provider, no network.
import { fork, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import rpc from '../../../src/services/codex/engine/rpc.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const BUNDLE = path.join(here, '../dist/engine.mjs')
const AGENT = path.join(here, '../../../../scripts/code-runner-workspace-agent.js')

export const MODEL = { id: 'fake-model', name: 'Modelo', context: 128_000, output: 8_000, images: false }
const INSTRUCTIONS = { system: 'SIRAGPT-RULES', plan: { selected: 'PLAN-ON', unselected: 'PLAN-OFF' } }

/** The chunks of one answer: `{ text }`, `{ calls: [[name, args], …] }` or both. */
export function chunksOf({ text, reasoning, calls = [], usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }, n) {
  const chunk = (delta, finish = null) => ({ id: `c${n}`, object: 'chat.completion.chunk', created: 1, model: 'x', choices: [{ index: 0, delta, finish_reason: finish }] })
  return [
    chunk({ role: 'assistant', content: '' }),
    ...(reasoning ? [chunk({ reasoning_content: reasoning })] : []),
    ...(text ? [chunk({ content: text })] : []),
    ...calls.map(([name, args], index) => chunk({ tool_calls: [{ index, id: `call_${n}_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })),
    chunk({}, calls.length ? 'tool_calls' : 'stop'),
    { id: `c${n}`, object: 'chat.completion.chunk', created: 1, model: 'x', choices: [], usage },
  ]
}

/** What the model was told a tool returned, newest last. */
export const toolResults = (request) => request.messages.filter((message) => message.role === 'tool')
  .map((message) => (typeof message.content === 'string' ? message.content : message.content.map((part) => part.text ?? '').join('')))

/** `root`: the directory of an engine that ended, to go on with its data. */
export async function startEngine({ files = {}, answer, gate = () => ({ allow: true }), tool = () => ({ text: 'ok' }), root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-engine-')) }) {
  const dirs = Object.fromEntries(['home', 'project', 'agent-home', 'data', 'empty', 'tmp'].map((name) => {
    fs.mkdirSync(path.join(root, name), { recursive: true })
    return [name, path.join(root, name)]
  }))
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dirs.project, name)), { recursive: true })
    fs.writeFileSync(path.join(dirs.project, name), content)
  }
  const log = []
  const gates = []
  const requests = []
  const agents = new Map()
  let ready
  const booted = new Promise((resolve) => { ready = resolve })

  const child = fork(BUNDLE, [], {
    serialization: 'advanced',
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    execArgv: [],
    env: {
      PATH: process.env.PATH, HOME: dirs.home, TMPDIR: dirs.tmp, NODE_NO_WARNINGS: '1',
      XDG_CONFIG_HOME: `${dirs.home}/config`, XDG_DATA_HOME: `${dirs.home}/share`, XDG_CACHE_HOME: `${dirs.home}/cache`, XDG_STATE_HOME: `${dirs.home}/state`,
    },
  })
  let output = ''
  child.stdout.on('data', (data) => { output += data })
  child.stderr.on('data', (data) => { output += data })

  const peer = rpc.createPeer({
    send: (message) => { if (child.connected) child.send(message) },
    methods: {
      ready,
      log: (line) => { log.push(line) },
      async model({ body }, { progress, signal }) {
        requests.push(body)
        const plan = await answer(body, requests.length - 1, signal)
        if (plan.fail) throw Object.assign(new Error(plan.fail.message ?? 'fallo'), { code: 'model_failed', detail: plan.fail })
        for (const chunk of plan.chunks ?? chunksOf(plan, requests.length)) progress(chunk)
        return {}
      },
      async gate(params) {
        gates.push(params)
        return gate(params)
      },
      tool: (params, call) => tool(params, call),
      async 'link.open'({ id }) {
        const agent = spawn(process.execPath, [AGENT], {
          cwd: dirs.project, stdio: ['pipe', 'pipe', 'inherit'],
          env: { PATH: process.env.PATH, HOME: dirs['agent-home'], CODE_RUNNER_ENGINE_HOME: dirs['agent-home'] },
        })
        agents.set(id, agent)
        agent.stdin.on('error', () => {})
        agent.stdout.on('data', (data) => peer.notify('link.data', { id, data }))
        agent.once('exit', () => { agents.delete(id); peer.notify('link.close', { id, message: 'the agent ended' }) })
        return {}
      },
      'link.data': ({ id, data }) => { agents.get(id)?.stdin.write(data) },
      'link.close': ({ id }) => { agents.get(id)?.stdin.end() },
    },
  })
  child.on('message', peer.receive)
  // As the backend does: without the engine nobody listens to the project.
  child.once('exit', () => {
    peer.close()
    for (const agent of agents.values()) agent.stdin.end()
  })
  await booted

  const options = { project: 'demo', directory: dirs.project, database: path.join(dirs.data, 'chat.sqlite'), emptyDirectory: dirs.empty, model: MODEL, instructions: INSTRUCTIONS }
  return {
    child, peer, log, gates, requests, agents, options, root,
    output: () => output,
    read: (name) => fs.readFileSync(path.join(dirs.project, name), 'utf8'),
    async prompt(turn, { signal, ...extra } = {}) {
      const events = []
      const answerOf = await peer.request('prompt', { key: 'chat', options: { ...options, ...extra }, turn: { title: 'Chat', ...turn } }, { signal, onProgress: (event) => events.push(event) })
      return { ...answerOf, events }
    },
    async close() {
      if (child.connected) {
        const gone = new Promise((resolve) => child.once('exit', resolve))
        child.disconnect()
        await gone
      }
      for (const agent of agents.values()) agent.kill('SIGKILL')
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}
