// The project's disk and shell, as the engine sees them: a workspace provider over the runner's workspace agent
// (scripts/code-runner-workspace-agent.js: one JSON object per line, bytes in base64).
//
// The engine never opens a workspace again after losing it, so this side does: the pipe opens with the first
// operation, and again with the first operation after a loss. A command that was running when it closed ends at
// once with a sentence the model can act on.
import { Environment, EnvironmentDriver, WorkspaceProvider } from './sdk.mjs'

export const PROVIDER = 'runner'

/** Who signs a commit made here: the same as every other commit of the platform (codex/workspace.js). */
const GIT_IDENTITY = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((role) => [
  [`GIT_${role}_NAME`, 'Codex Agent'], [`GIT_${role}_EMAIL`, 'codex@siragpt.local'],
]))

const READ_ONLY = new Set(['hello', 'read', 'stat', 'list'])
const LOST_COMMAND = 'The connection to the project was lost while this command was running. It may not have finished; check its effects before running it again.'

/**
 * @param {(binding: { project: string }, on: { data(chunk: Uint8Array): void, close(error?: Error): void }) =>
 *   Promise<{ send(line: string): void, close(): void }>} openPipe
 */
export function createProjectWorkspace(openPipe) {
  return WorkspaceProvider.define({
    // The engine reads `shell` and `rg` only here. `home` comes from each agent's own hello.
    options: { shell: '/bin/bash', rg: 'rg' },
    async create() {
      throw new Error('a project workspace is attached, never created')
    },
    async connect({ binding }) {
      const { home, ...driver } = createDriver((on) => openPipe(binding, on))
      return EnvironmentDriver.make({ ...driver, options: { home } })
    },
    async suspendForIdle() {},
    // The workspace belongs to the user. Nothing here ever deletes it.
    async destroy() {},
  })
}

export function createDriver(open) {
  let current = null
  let nextId = 1
  let closed = false

  function connect() {
    if (closed) return Promise.reject(new Error('the project connection is closed'))
    if (current) return current.ready
    const link = { requests: new Map(), processes: new Map(), pipe: null, dead: null }
    current = link
    const lost = (error) => {
      if (link.dead) return
      link.dead = error ?? new Error('the connection to the project closed')
      if (current === link) current = null
      for (const request of link.requests.values()) request.reject(link.dead)
      for (const child of link.processes.values()) child.lost()
      link.requests.clear()
      link.processes.clear()
    }
    link.ready = open({ data: createLineReader((line) => receive(link, JSON.parse(line))), close: lost })
      .then(async (pipe) => {
        link.pipe = pipe
        if (link.dead) throw link.dead
        link.hello = await ask(link, 'hello')
        return link
      })
    link.ready.catch(lost)
    return link.ready
  }

  const send = (link, frame) => { if (!link.dead) link.pipe.send(`${JSON.stringify(frame)}\n`) }

  function ask(link, op, params) {
    const id = nextId++
    return new Promise((resolve, reject) => {
      if (link.dead) return reject(link.dead)
      link.requests.set(id, { resolve, reject })
      send(link, { id, op, ...params })
    })
  }

  function receive(link, frame) {
    const child = link.processes.get(frame.id)
    if (child) return child.receive(frame)
    const request = link.requests.get(frame.id)
    if (!request) return undefined
    link.requests.delete(frame.id)
    if (frame.ok) return request.resolve(frame.result)
    return request.reject(Object.assign(new Error(frame.error.message), frame.error))
  }

  async function file(op, path, params = {}) {
    for (let attempt = 0; ; attempt++) {
      let link
      try {
        link = await connect()
        return await ask(link, op, { path, ...params })
      } catch (error) {
        // The engine tells these three classes apart; anything else is a Failed.
        if (error.code === 'not_found') throw new Environment.NotFound({ path })
        if (error.code === 'wrong_kind') throw new Environment.WrongKind({ path, actual: error.actual ?? 'other' })
        const dropped = !link || link.dead
        if (dropped && READ_ONLY.has(op) && attempt === 0 && !closed) continue
        throw new Environment.Failed({ path, cause: error, ...(dropped ? { transient: true } : {}) })
      }
    }
  }

  const files = {
    async read(path, range) {
      const { info, data } = await file('read', path, range ? { offset: range.offset, length: range.length } : {})
      return { info, bytes: new Uint8Array(Buffer.from(data, 'base64')) }
    },
    write: async (path, bytes) => { await file('write', path, { data: Buffer.from(bytes).toString('base64') }) },
    append: async (path, bytes) => { await file('append', path, { data: Buffer.from(bytes).toString('base64') }) },
    stat: (path) => file('stat', path),
    list: (path) => file('list', path),
    remove: async (path) => { await file('remove', path) },
    mkdir: async (path) => { await file('mkdir', path) },
    move: async (from, to) => { await file('move', from, { to }) },
  }

  async function exec({ command, args, cwd, env, stdin }) {
    const link = await connect()
    const id = nextId++
    const ack = (bytes) => send(link, { id, op: 'ack', bytes })
    const output = { stdout: createOutput(ack), stderr: createOutput(ack) }
    return new Promise((resolve, reject) => {
      let exited
      let failed
      const exitCode = new Promise((done, no) => { exited = done; failed = no })
      exitCode.catch(() => {})
      const end = (settle) => {
        link.processes.delete(id)
        output.stdout.end()
        output.stderr.end()
        settle()
      }
      link.processes.set(id, {
        receive(frame) {
          if (frame.event === 'start') {
            if (stdin !== 'ignore') void pump(stdin)
            resolve({
              pid: frame.pid,
              stdout: output.stdout.stream,
              stderr: output.stderr.stream,
              exitCode,
              kill: (signal = 'SIGTERM') => send(link, { id, op: 'kill', signal }),
            })
          } else if (frame.event === 'stdout' || frame.event === 'stderr') {
            output[frame.event].push(Buffer.from(frame.data, 'base64'))
          } else if (frame.event === 'exit') {
            end(() => exited(frame.signal ? { code: null, signal: frame.signal } : { code: frame.code }))
          } else if (frame.ok === false) {
            end(() => reject(new Error(frame.error.message))) // it never started
          }
        },
        lost() {
          end(() => {
            const error = new Error(LOST_COMMAND)
            reject(error)
            failed(error)
          })
        },
      })
      const wanted = { ...GIT_IDENTITY, ...Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)) }
      send(link, { id, op: 'exec', command, args, cwd, env: wanted, stdin: stdin !== 'ignore' })
    })

    async function pump(readable) {
      try {
        for await (const chunk of readable) send(link, { id, op: 'stdin', data: Buffer.from(chunk).toString('base64') })
      } catch { /* the engine gave up on its input */ }
      send(link, { id, op: 'stdin-end' })
    }
  }

  return {
    exec,
    files,
    /** Private directory of the engine inside this project's runner: command output is kept there. */
    home: async () => (await connect()).hello.home,
    close() { closed = true; current?.pipe?.close() },
  }
}

/** One output stream. A chunk is acknowledged when the engine takes it, so a slow reader pauses the command. */
function createOutput(ack) {
  const queue = []
  let ended = false
  let dropped = false
  let wake = null
  const stream = new ReadableStream({
    async pull(controller) {
      while (!queue.length && !ended) await new Promise((resolve) => { wake = resolve })
      const chunk = queue.shift()
      if (!chunk) return controller.close()
      controller.enqueue(new Uint8Array(chunk))
      return ack(chunk.length)
    },
    cancel() {
      dropped = true
      for (const chunk of queue.splice(0)) ack(chunk.length)
    },
  }, { highWaterMark: 0 })
  return {
    stream,
    push(chunk) {
      if (dropped) return ack(chunk.length)
      queue.push(chunk)
      return wake?.()
    },
    end() { ended = true; wake?.() },
  }
}

/** Splits bytes into lines without decoding half a character. */
function createLineReader(onLine) {
  let pending = []
  return (chunk) => {
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    let start = 0
    for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
      const line = Buffer.concat([...pending, bytes.subarray(start, end)]).toString('utf8')
      pending = []
      start = end + 1
      if (line) onLine(line)
    }
    if (start < bytes.length) pending.push(Buffer.from(bytes.subarray(start)))
  }
}
