// The coding engine's process. The backend starts it with the first Coding turn and talks to it only over IPC
// (backend/src/services/codex/engine/rpc.js). It holds no credential, opens no port and never sees a project disk:
// model calls, tool gates and the pipe to each project all go back to the backend.
import rpc from '../../../src/services/codex/engine/rpc.js'
import { openChatEngine } from './chat-engine.mjs'

const IDLE_MS = 10 * 60_000
const MAX_OPEN = 8

/** key → { fingerprint, engine: Promise, usedAt } */
const chats = new Map()
const pipes = new Map()
let nextPipe = 1

const peer = rpc.createPeer({
  send: (message) => { if (process.connected) process.send(message) },
  methods: {
    /** One turn of one chat. Its events travel as progress; the answer says how it ended. */
    async prompt({ key, options, turn }, { progress, signal }) {
      const chat = await chatFor(key, options)
      const engine = await chat.engine
      const onAbort = () => { void engine.stop() }
      signal.addEventListener('abort', onAbort, { once: true })
      chat.onEvent = progress
      try {
        return await engine.prompt(turn)
      } finally {
        chat.onEvent = null
        chat.usedAt = Date.now()
        signal.removeEventListener('abort', onAbort)
      }
    },
    /** Resolves when nothing of the turn is left running. */
    async stop({ key }) {
      const chat = chats.get(key)
      return chat ? (await chat.engine).stop() : true
    },
    async close({ key }) {
      await closeChat(key)
      return true
    },
    'link.data': ({ id, data }) => { pipes.get(id)?.data(data) },
    'link.close': ({ id, message }) => {
      const pipe = pipes.get(id)
      pipes.delete(id)
      pipe?.close(message ? new Error(message) : undefined)
    },
  },
})

async function openPipe(key, on) {
  const id = nextPipe++
  pipes.set(id, on)
  try {
    await peer.request('link.open', { key, id })
  } catch (error) {
    pipes.delete(id)
    throw error
  }
  return {
    send: (line) => peer.notify('link.data', { id, data: Buffer.from(line) }),
    close: () => {
      pipes.delete(id)
      peer.notify('link.close', { id })
    },
  }
}

/** The same engine while the model, the tools and the instructions are the same; a new one over the same database if not. */
async function chatFor(key, options) {
  const fingerprint = JSON.stringify(options)
  const open = chats.get(key)
  if (open?.fingerprint === fingerprint) return open
  if (open) await closeChat(key)
  const chat = { fingerprint, usedAt: Date.now(), onEvent: null, engine: null }
  chat.engine = openChatEngine({
    ...options,
    request: (method, params, call) => peer.request(method, { key, ...params }, call),
    onEvent: (event) => chat.onEvent?.(event),
    openPipe: (_binding, on) => openPipe(key, on),
    log: (line) => peer.notify('log', { key, ...line }),
  })
  chats.set(key, chat)
  chat.engine.catch(() => { if (chats.get(key) === chat) chats.delete(key) })
  await chat.engine
  await evict(key)
  return chat
}

async function closeChat(key) {
  const chat = chats.get(key)
  if (!chat) return
  chats.delete(key)
  await (await chat.engine.catch(() => null))?.close()
}

async function evict(keep) {
  const idle = []
  for (const [key, chat] of chats) {
    if (key !== keep && !(await chat.engine.catch(() => null))?.busy()) idle.push([key, chat.usedAt])
  }
  idle.sort((a, b) => a[1] - b[1])
  const expired = Date.now() - IDLE_MS
  for (const [key, usedAt] of idle) {
    if (usedAt < expired || chats.size > MAX_OPEN) await closeChat(key)
  }
}

setInterval(() => { void evict(null) }, 60_000).unref()
process.on('message', peer.receive)
// Without the backend there is no model, no project and nobody to answer.
process.on('disconnect', () => process.exit(0))
process.on('uncaughtException', (error) => {
  peer.notify('log', { level: 'error', message: String(error?.stack ?? error).slice(0, 2_000) })
  process.exit(1)
})
peer.notify('ready', { pid: process.pid })
