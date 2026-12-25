// The engine of one chat: its database, its project, its events. Everything that leaves this process does it
// through `request`: model calls, tool gates, and the pipe to the project.
import {
  AbsolutePath, CoreWorkspaceProvider, InstructionDiscovery, Location, PromiseSdk, toEffectWorkspaceProvider,
} from './sdk.mjs'
import { SESSION_HEADER, siragptPlugin } from './plugin.mjs'
import { engineSettings, MODEL_URL, PROVIDER_ID } from './settings.mjs'
import { createProjectWorkspace, PROVIDER } from './workspace.mjs'

/** Always the same one: a database holds one project, and a session goes on only in the workspace it began in. */
const WORKSPACE_ID = 'wrk_project'
const POLL_MS = 150
/** A command left running after the agent has nothing else to do, such as a server started by hand. */
const LEFTOVER_COMMAND_MS = 30_000
const STOP_ROUNDS = 100

/** Told to the backend as they are; it turns them into the timeline of the chat. */
const FORWARDED = new Set([
  'session.step.started', 'session.step.ended', 'session.step.failed',
  'session.text.delta', 'session.text.ended', 'session.reasoning.delta', 'session.reasoning.ended',
  'session.tool.input.started', 'session.tool.called', 'session.tool.success', 'session.tool.failed',
  'session.retry.scheduled', 'session.compaction.started', 'session.compaction.ended', 'session.compaction.failed',
])
/** They do not say whose command it was. The backend knows each one by its id. */
const FORWARDED_OF_ANY_SESSION = new Set(['shell.exited'])

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const encoder = new TextEncoder()
const untilAborted = (signal) => new Promise((_, reject) => {
  const stop = () => reject(signal.reason ?? new Error('aborted'))
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
})
const failure = (code, message) => Object.assign(new Error(message), { code })

/**
 * @param {object} options
 * @param {string} options.project       the runner's id of the project
 * @param {string} options.directory     where the project is, inside the runner
 * @param {string} options.database      SQLite file of this chat
 * @param {string} options.emptyDirectory  the engine's own configuration directory: nothing is read from it
 * @param {object} options.model         see settings.mjs
 * @param {(method: string, params: object, call?: object) => Promise<any>} options.request
 * @param {(event: object) => void} options.onEvent
 * @param {Function} options.openPipe    see workspace.mjs
 * @param {(line: object) => void} options.log
 */
export async function openChatEngine({
  project, directory, database, emptyDirectory, model, steps = 60, instructions, tools = [],
  request, onEvent, openPipe, log = () => {},
}) {
  // `finishes`: commands that end by themselves (an installation, the tests). A turn waits for those.
  const gate = { ready: false, approved: new Set(), finishes: new Set() }
  let turn = null

  const { sdk: client, host } = await PromiseSdk.createWithHost({
    app: { name: 'siragpt', version: '1.0.0', channel: 'embedded' },
    database: { path: database },
    models: { fetch: false, snapshot: false },
    fs: { filewatcher: false, fff: false },
    config: {
      directory: emptyDirectory, project: false, claude: false,
      // `{env:X}` and `{file:x}` are expanded in here: no text of a user ever goes through it.
      content: JSON.stringify(engineSettings({ model, steps })),
    },
    plugins: [siragptPlugin({ gate, request, tools, instructions })],
    fetch: async (input, init) => {
      const call = new Request(input, init)
      // Outside a turn there is nobody to pay for it: a session cut by a crash wants to go on by itself.
      if (!turn || !gate.ready || !call.url.startsWith(`${MODEL_URL}/chat/completions`)) {
        return Response.json({ error: { message: 'not available' } }, { status: 403 })
      }
      // The question is on record and the user has the floor: the model waits here until the turn is stopped.
      if (turn.question) {
        turn.asked()
        return untilAborted(call.signal)
      }
      return askModel(call)
    },
    log: { level: 'warn', emit: (entry) => log({ level: entry.level, message: String(entry.message).slice(0, 500), cause: entry.cause ? String(entry.cause).slice(0, 500) : undefined }) },
  }, {
    overrides: [
      CoreWorkspaceProvider.node.replace(CoreWorkspaceProvider.registryNode({
        [PROVIDER]: toEffectWorkspaceProvider(createProjectWorkspace(openPipe)),
      })),
      // AGENTS.md of the project, or its CLAUDE.md. Never a file of this machine.
      InstructionDiscovery.node.replace(InstructionDiscovery.configured({ project: true, global: false, claude: true })),
    ],
  })
  const run = (effect) => host.runtime.runPromise(effect)

  async function askModel(call) {
    const body = await call.json()
    const main = call.headers.get(SESSION_HEADER) === turn.sessionID
    const stop = new AbortController()
    if (call.signal.aborted) stop.abort()
    else call.signal.addEventListener('abort', () => stop.abort(), { once: true })
    return new Promise((resolve) => {
      let sink = null
      const begin = () => {
        if (sink) return
        const stream = new ReadableStream({ start(controller) { sink = controller }, cancel() { stop.abort() } })
        resolve(new Response(stream, { headers: { 'content-type': 'text/event-stream' } }))
      }
      const write = (text) => { try { sink.enqueue(encoder.encode(text)) } catch { /* the engine stopped reading */ } }
      request('model', { body, main }, {
        signal: stop.signal,
        onProgress: (chunk) => { begin(); write(`data: ${JSON.stringify(chunk)}\n\n`) },
      }).then(() => {
        begin()
        write('data: [DONE]\n\n')
        try { sink.close() } catch { /* already closed */ }
      }, (error) => {
        if (sink) {
          try { sink.error(error) } catch { /* already closed */ }
          return
        }
        // Before the first word the engine decides by the status whether another try makes sense.
        const { status = 502, headers = {} } = error.detail ?? {}
        resolve(Response.json({ error: { message: error.message, code: error.code } }, { status, headers }))
      })
    })
  }

  // ── Events ──
  const listening = new AbortController()
  const events = client.events.subscribe({ signal: listening.signal })[Symbol.asyncIterator]()
  await events.next() // server.connected: from here on nothing is missed
  void (async () => {
    try {
      for (;;) {
        const { value: event, done } = await events.next()
        if (done) break
        handle(event)
      }
    } catch (error) {
      if (!listening.signal.aborted) turn?.fail(error)
    }
  })()

  function handle({ type, data }) {
    if (type === 'permission.asked') {
      const allowed = gate.approved.has(data.source?.id)
      void client.permission.reply({
        sessionID: data.sessionID, requestID: data.id,
        ...(allowed ? { decision: 'once' } : { decision: 'reject', message: 'This is not allowed here.' }),
      }).catch(() => {})
      return
    }
    if (type === 'form.created') {
      const { form } = data
      // The user answers with the next message of the chat, not inside this turn.
      if (turn && form.sessionID === turn.sessionID) turn.question ??= form
      void client.sessions.form.cancel({ sessionID: form.sessionID, formID: form.id, message: 'The user will answer in the next message.' }).catch(() => {})
      return
    }
    if (!turn) return
    if (FORWARDED_OF_ANY_SESSION.has(type)) return onEvent({ type, data })
    if (type === 'session.created' && data.parentID) turn.children.add(data.sessionID)
    if (type === 'session.metadata.updated') turn.marks.get(data.metadata?.mark)?.()
    const root = data?.sessionID === turn.sessionID
    if (!root && !turn.children.has(data?.sessionID)) return
    if (type === 'session.tool.success' || type === 'session.tool.failed') gate.approved.delete(data.id)
    if (root && type === 'session.execution.failed') turn.outcome = { outcome: 'failed', error: data.error }
    if (root && type === 'session.execution.interrupted') turn.outcome = { outcome: 'interrupted' }
    if (root && type === 'session.execution.succeeded') turn.outcome = { outcome: 'succeeded' }
    if (FORWARDED.has(type)) onEvent({ type, data, ...(root ? {} : { child: true }) })
  }

  // ── Session ──
  const workspaceID = await run(host.workspace.attach({ provider: PROVIDER, binding: { project }, id: WORKSPACE_ID }))
  // Until the workspace is open the engine does not look for the project's own instructions.
  const driver = await run(host.workspace.connect(workspaceID))
  await run(driver.overrides.stat(directory))

  async function openSession({ sessionID, title, agent }) {
    const wanted = { providerID: PROVIDER_ID, id: model.id }
    // The public client says nothing about workspaces.
    const known = sessionID ? await run(host.sessions.get(sessionID)).catch(() => null) : null
    if (known?.location.workspaceID === workspaceID) {
      await client.sessions.switchModel({ sessionID, model: wanted })
      if (known.agent !== agent) await client.sessions.switchAgent({ sessionID, agent })
      return { id: sessionID, resumed: true }
    }
    const created = await run(host.sessions.create({
      title, agent, model: wanted,
      location: Location.Ref.make({ directory: AbsolutePath.make(directory), workspaceID }),
    }))
    // Without a workspace the session would work on the disk of this very process.
    if (created.location.workspaceID !== workspaceID) throw failure('engine_workspace_failed', 'the session is outside the project')
    return { id: created.id, resumed: false }
  }

  /** A turn ends when nothing of it is left: subagents and commands go on after the model stops, and wake it again. */
  async function settle(sessionID) {
    let quietSince = null
    for (;;) {
      const asked = await Promise.race([client.experimental.session.wait({ sessionID }).then(() => false), turn.waiting, turn.failed])
      if (asked) {
        await quiet()
        return caughtUp(sessionID)
      }
      const jobs = await client.experimental.job.list({ sessionID, descendants: true })
      const active = (await client.sessions.active())[sessionID]
      if (!jobs.length && !active) return caughtUp(sessionID)
      const onlyLeftovers = !active && jobs.every((job) => job.kind === 'shell' && job.status === 'running' && !gate.finishes.has(job.command))
      quietSince = onlyLeftovers ? (quietSince ?? Date.now()) : null
      if (quietSince && Date.now() - quietSince >= LEFTOVER_COMMAND_MS) {
        await Promise.all(jobs.map((job) => client.experimental.job.cancel({ id: job.id, quiet: true })))
      }
      await sleep(POLL_MS)
    }
  }

  /** The session can be idle before its last events were read. This one travels behind all of them. */
  async function caughtUp(sessionID) {
    const mark = `${Date.now()}-${turn.marks.size}`
    const seen = new Promise((resolve) => { turn.marks.set(mark, resolve) })
    await client.sessions.update({ sessionID, metadata: { mark } })
    await Promise.race([seen, turn.failed])
  }

  /** `preamble`: what was said before, for a session that was not there. `missed`: what one that goes on did not hear. */
  async function prompt({ sessionID, title, agent = 'build', text, preamble, missed, files }) {
    if (turn) throw failure('engine_busy', 'this chat already has a turn running')
    turn = { sessionID: null, children: new Set(), marks: new Map(), outcome: null, question: null }
    turn.failed = new Promise((_, reject) => { turn.fail = reject })
    turn.failed.catch(() => {})
    turn.waiting = new Promise((resolve) => { turn.asked = () => resolve(true) })
    try {
      const session = await openSession({ sessionID, title, agent })
      await quiet() // whatever a crash left half done
      turn.sessionID = session.id
      // Told before any work: a turn that is stopped goes on in the same session.
      onEvent({ type: 'sira.session', data: { sessionID: session.id, resumed: session.resumed } })
      const before = session.resumed ? missed : preamble
      await client.sessions.prompt({
        sessionID: session.id,
        text: before ? `${before}\n\n${text}` : text,
        ...(files?.length ? { files } : {}),
      })
      if (turn.stopping) await stop()
      await settle(session.id)
      const { question } = turn
      return {
        sessionID: session.id, resumed: session.resumed,
        ...(question ? { outcome: 'question', question: { fields: question.fields } } : turn.outcome ?? { outcome: 'succeeded' }),
      }
    } finally {
      gate.approved.clear()
      gate.finishes.clear()
      turn = null
    }
  }

  /** `interrupt` alone leaves subagents and background commands running, and each one that ends wakes the session. */
  async function quiet() {
    for (let round = 0; round < STOP_ROUNDS; round++) {
      const active = Object.keys(await client.sessions.active())
      const jobs = await client.experimental.job.list({ status: 'running' })
      if (!active.length && !jobs.length) return true
      await Promise.all(active.map((id) => client.sessions.interrupt({ sessionID: id })))
      await Promise.all(jobs.map((job) => client.experimental.job.cancel({ id: job.id, quiet: true })))
      await sleep(50)
    }
    return false
  }

  async function stop() {
    if (!turn) return true
    turn.stopping = true
    if (turn.sessionID) turn.outcome = { outcome: 'interrupted' }
    return quiet()
  }

  async function close() {
    // Closing in the middle of a turn makes the engine finish it alone the next time the database is opened.
    await quiet().catch(() => {})
    listening.abort()
    await client.close()
  }

  return { prompt, stop, close, busy: () => Boolean(turn) }
}
