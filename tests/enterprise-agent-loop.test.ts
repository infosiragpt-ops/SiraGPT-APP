import assert from "node:assert/strict"
import { ProjectError, readAgentRun, verifiedArchive, type AgentProgress } from "../lib/enterprise-agent-stream"
import { once } from "node:events"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { createRequire } from "node:module"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { test, type TestContext } from "node:test"
import type { NextRequest } from "next/server"
import JSZip from "jszip"
import { POST } from "../app/api/agents/run/route"
import { POST as download } from "../app/api/agents/files/route"
import { getAgents, agentToInfo } from "../server/agents/registry"
import { createWorkspace, existingWorkspace, inspectWorkspace } from "../server/agents/tools"
import { type LlmMessage, streamLlmCall } from "../server/agents/llm"

const fromBackend = createRequire(join(process.cwd(), "backend/package.json"))
const express = fromBackend("express")
const { createWorkspaceStep } = fromBackend("./src/services/agents/workspace-step")
const roles = fromBackend("./src/services/agents/workspace-roles.json")
const { responseCompression } = fromBackend("./src/middleware/response-compression")

interface StepBody {
  messages: LlmMessage[]
  tools?: { function: { name: string } }[]
}
type Provider = (input: StepBody, options: { signal: AbortSignal }) => unknown
type Req = IncomingMessage & { user?: { id: string } }
const final = { choices: [], usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 } }
const reply = (content: string) => [{ choices: [{ delta: { content }, finish_reason: "stop" }] }, final]
function call(id: string, name: string, args: Record<string, string>) {
  return [{ choices: [{ delta: {
    tool_calls: [{ id, type: "function", index: 0, function: { name, arguments: JSON.stringify(args) } }],
  }, finish_reason: "tool_calls" }] }, final]
}

async function fixture(t: TestContext, provider: Provider) {
  const app = express()
  const steps: StepBody[] = []
  const records: { userId: string; tokens: number }[] = []
  const session = randomUUID()
  const workspace = (id: string) => createWorkspace(session, id + session)
  const marker = "fixture-enterprise"
  const forwarded: string[] = []
  app.use(responseCompression(), express.json())
  app.use((req: Req, res: ServerResponse, next: () => void) => {
    const id = (req.headers.authorization || "").replace(/^Bearer /, "")
    if (id !== "demo-owner" && id !== "demo-guest") {
      res.writeHead(401).end()
      return
    }
    req.user = { id: id + session }
    forwarded.push(String(req.headers["user-agent"]))
    assert.equal(req.headers.cookie, undefined)
    assert.equal(req.headers["x-extra"], undefined)
    next()
  })
  app.get("/api/auth/me", (req: Req, res: ServerResponse) => {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ user: req.user }))
  })
  app.post("/api/agent/workspace-step", createWorkspaceStep({
    configFor: () => ({ model: "synthetic-model", enabled: true, tierEligible: true, maxTokens: 400 }),
    complete: (input: StepBody, opts: { signal: AbortSignal }) => {
      steps.push(input)
      return provider(input, opts)
    },
    record: async (entry: typeof records[number]) => { records.push(entry) },
  }))
  const server: Server = app.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const old = process.env.BACKEND_INTERNAL_URL
  process.env.BACKEND_INTERNAL_URL = "http://127.0.0.1:" + address.port + "/api/"
  t.after(() => {
    if (old === undefined) delete process.env.BACKEND_INTERNAL_URL
    else process.env.BACKEND_INTERNAL_URL = old
    server.closeAllConnections()
    server.close()
    for (const id of ["demo-owner", "demo-guest"]) {
      rmSync(workspace(id).root, { recursive: true, force: true })
    }
  })
  const run = (overrides: Record<string, unknown> = {}, id = "demo-owner", signal?: AbortSignal) => POST(
    new Request("http://localhost/api/agents/run", {
      method: "POST", signal,
      headers: {
        "Content-Type": "application/json", Authorization: "Bearer " + id,
        "User-Agent": marker, Cookie: "irrelevant=fixture", "X-Extra": "fixture",
      },
      body: JSON.stringify({ agent: "builder", mode: "build", session_id: session, prompt: "Redacta una ficha", ...overrides }),
    }) as NextRequest,
  )
  return { run, workspace, steps, records, session, forwarded, marker }
}

test("agent catalogue advertises the same tools that each server will actually permit", () => {
  const agents = getAgents()
  assert.deepEqual(agents.map(a => a.id).sort(), Object.keys(roles).sort())
  for (const agent of agents) {
    const role = roles[agent.id]
    const info = agentToInfo(agent)
    assert.deepEqual(info.tools.sort(), [...role.tools].sort())
    assert.equal(info.model, "Sira")
    assert.equal(role.temperature, agent.model.temperature)
    assert.equal(role.maxTokens, agent.model.max_tokens)
    assert.equal(role.tier, agent.model.name.endsWith("-pro") ? "power" : "eco")
  }
})

test("Next handler and Express step write and edit a real file, then isolate the other owner's session", async t => {
  const replacement = "Precio $& / $$"
  const file_path = "datos/resultado.txt"
  let step = 0
  const f = await fixture(t, () => {
    step++
    if (step === 1) return call("first", "write", { file_path, content: "Nimbo 37" })
    if (step === 2) return call("second", "read", { file_path })
    if (step === 3) return call("third", "edit", { file_path, old_string: "37", new_string: replacement })
    return reply("Documento revisado")
  })
  const res = await f.run()
  const progress: AgentProgress[] = []
  const parsed = await readAgentRun(res.clone(), { agent: "builder", mode: "build", session: f.session },
    new AbortController().signal, item => progress.push(item))
  assert.equal(parsed.failures, 0)
  assert.deepEqual(parsed.index.files, [file_path])
  assert.equal(progress[0].turns.length, 0)
  assert.equal(progress.at(-1)?.turns.at(-1)?.text, "Documento revisado")
  assert.deepEqual(parsed.turns.flatMap(step => step.tools.map(item => item.name)), ["write", "read", "edit"])
  const text = await res.text()
  assert.equal(res.status, 200)
  assert.match(res.headers.get("cache-control") || "", /private, no-store, no-cache, no-transform/)
  assert.match(text, /Documento revisado/)
  assert.doesNotMatch(text, /synthetic-model|Nimbo 37|demo-owner|private-thought/)
  assert.equal((text.match(/event: done/g) || []).length, 1)
  assert.equal((text.match(/event: tool_result/g) || []).length, 3)
  assert.equal(f.steps.length, 4)
  assert.equal(f.records.length, 4)
  assert.ok(f.records.every(entry => entry.userId === "demo-owner" + f.session && entry.tokens === 15))
  assert.deepEqual(f.forwarded, Array(5).fill(f.marker))
  assert.match(f.steps[2].messages.at(-1)?.content || "", /Nimbo 37/)
  assert.equal(readFileSync(join(f.workspace("demo-owner").root, file_path), "utf8"), "Nimbo " + replacement)
  const other = await (await f.run({ mode: "plan" }, "demo-guest")).text()
  assert.match(other, /event: plan/)
  assert.doesNotMatch(other, /resultado\.txt|event: tool_call|event: token/)
  assert.equal(f.steps.at(-1)?.tools, undefined)
  assert.ok(!existsSync(join(f.workspace("demo-guest").root, file_path)))
})

test("invalid sessions, webhooks and invalid modes never reach the model", async t => {
  const f = await fixture(t, () => reply("unexpected"))
  for (const [args, who, status] of [
    [{}, "revoked", 401],
    [{ mode: "bogus" }, "demo-owner", 400],
    [{ prompt: null }, "demo-owner", 400],
    [{ webhook_url: "https://example.invalid/never" }, "demo-owner", 403],
    [{ agent: "unknown" }, "demo-owner", 404],
    [{ session_id: "a/b" }, "demo-owner", 400],
    [{ expected_revision: "old" }, "demo-owner", 400],
    [{ session_id: null, expected_revision: "a".repeat(64) }, "demo-owner", 400],
    [{ prompt: "ñ".repeat(55000) }, "demo-owner", 413],
  ] as const) {
    assert.equal((await f.run(args, who)).status, status)
  }
  assert.equal(f.steps.length, 0)
  assert.equal(f.records.length, 0)
})

for (const how of ["request", "reader"] as const) {
  test("stopping the " + how + " aborts pending provider work and prevents a late write", { timeout: 8000 }, async t => {
    let halted!: () => void
    const stopped = new Promise<void>(resolve => { halted = resolve })
    const stop = new AbortController()
    const f = await fixture(t, async function* (_body, { signal }) {
      signal.addEventListener("abort", halted, { once: true })
      yield { choices: [{ delta: { content: "Primera parte" } }] }
      await stopped
      yield* call("late", "write", { file_path: "late.md", content: "Never" })
    })
    const response = await f.run({}, "demo-owner", stop.signal)
    const reader = response.body!.getReader()
    let text = ""
    while (!text.includes("Primera parte")) {
      const frame = await reader.read()
      assert.equal(frame.done, false)
      text += new TextDecoder().decode(frame.value)
    }
    const concurrent = await f.run()
    assert.equal(concurrent.status, 409)
    assert.deepEqual(await concurrent.json(), { error: "workspace_busy" })
    if (how === "reader") await reader.cancel()
    else stop.abort()
    await stopped
    await new Promise(resolve => setImmediate(resolve))
    assert.equal((await reader.read()).done, true)
    assert.equal(f.steps.length, 1)
    assert.equal(f.records.length, 0)
    assert.ok(!existsSync(join(f.workspace("demo-owner").root, "late.md")))
    assert.doesNotMatch(text, /event: done/)
  })
}

test("the authenticated ZIP includes the verified bytes, never another owner or a newer revision", async t => {
  const file = "datos/margen.txt"
  const content = "Precio 10 · Ω\n"
  const f = await fixture(t, body => body.messages.length === 2
    ? call("entry", "write", { file_path: file, content }) : reply("Listo"))
  const stream = await (await f.run()).text()
  const done = JSON.parse(stream.split("event: done\ndata: ")[1])
  assert.deepEqual(done.files, [file])
  assert.equal(done.size, Buffer.byteLength(content))
  assert.match(done.revision, /^[a-f0-9]{64}$/)
  const get = (id: string, overrides: Record<string, string> = {}) => download(new Request("http://localhost/api/agents/files", {
    method: "POST", headers: { Authorization: "Bearer " + id, "User-Agent": f.marker, "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: done.session_id, revision: done.revision, ...overrides }),
  }) as NextRequest)
  assert.equal((await get("revoked")).status, 401)
  assert.equal((await get("demo-guest")).status, 404)
  assert.equal(existingWorkspace(f.session, "demo-guest" + f.session), null)
  assert.equal((await get("demo-owner", { path: "../other" })).status, 400)
  const response = await get("demo-owner")
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "application/zip")
  assert.match(response.headers.get("cache-control") || "", /private, no-store/)
  const blob = await verifiedArchive(response.clone(), done.revision)
  await assert.rejects(verifiedArchive(response.clone(), "0".repeat(64)), ProjectError)
  const damaged = new Uint8Array(await response.arrayBuffer())
  damaged[16] ^= 1
  await assert.rejects(verifiedArchive(new Response(damaged, { headers: response.headers }), done.revision), ProjectError)
  const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true })
  assert.deepEqual(Object.keys(zip.files), [file])
  assert.equal(await zip.file(file)?.async("string"), content)
  const ws = f.workspace("demo-owner")
  writeFileSync(join(ws.root, file), content.replace("10", "11"))
  assert.notEqual(inspectWorkspace(ws).revision, done.revision)
  assert.equal((await get("demo-owner")).status, 409)
  assert.equal((await f.run({ expected_revision: done.revision })).status, 409)
  assert.equal((await f.run({ expected_revision: done.revision }, "demo-guest")).status, 404)
  assert.equal(existingWorkspace(f.session, "demo-guest" + f.session), null)
  assert.equal(f.records.length, 2)
})

test("model stream reader rejects truncated, duplicate, malformed and out-of-order events", async t => {
  const stop = new AbortController()
  const target = { url: "http://127.0.0.1/fixture", headers: new Headers(), signal: stop.signal }
  const params = { agent: "researcher", mode: "plan", messages: [], tools: [] }
  const token = 'data: {"type":"token","seq":1,"text":"año"}\n\n'
  const last = 'data: {"type":"complete","seq":2,"calls":[]}\n\n'
  let content = token + last
  t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(content)) controller.enqueue(new Uint8Array([byte]))
      controller.close()
    },
  }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } }))
  assert.deepEqual(await streamLlmCall(target, params, () => {}), { content: "año", toolCalls: [] })
  for (content of [token, token + last.trim(), last, token + last + last, token + token + last,
    token + 'data: not-json\n\n' + last, token + last.replace("[]", '[{"id":"x","type":"function","function":{"name":"write","arguments":"{}"}}]'),
  ]) await assert.rejects(streamLlmCall(target, params, () => {}), { code: "incomplete_step" })
})

test("recovers an interrupted project's index without another run and resumes only the chosen revision", { timeout: 8000 }, async t => {
  const stop = new AbortController()
  const file_path = "entrega/pendiente.md"
  let count = 0
  const f = await fixture(t, async function* (_body, { signal }) {
    count++
    if (count === 1) yield* call("file", "write", { file_path, content: "Datos de Nimbo" })
    else if (count === 2) {
      yield { choices: [{ delta: { content: "Revisando" } }] }
      if (!signal.aborted) await once(signal, "abort")
    } else yield* reply("Revisión completada")
  })
  const original = await f.run({}, "demo-owner", stop.signal)
  const reader = original.body!.getReader()
  let stream = ""
  while (!stream.includes("Revisando")) {
    const { value, done } = await reader.read()
    assert.equal(done, false)
    stream += new TextDecoder().decode(value)
  }
  stop.abort()
  await reader.cancel()
  const list = (name: string) => download(new Request("http://localhost/api/agents/files", {
    method: "POST", headers: { Authorization: "Bearer " + name, "User-Agent": f.marker, "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: f.session, action: "list" }),
  }) as NextRequest)
  assert.equal((await list("demo-guest")).status, 404)
  const snapshot = await list("demo-owner")
  assert.equal(snapshot.status, 200)
  const result = await snapshot.json()
  assert.deepEqual(result, {
    files: [file_path], revision: inspectWorkspace(f.workspace("demo-owner")).revision,
    size: Buffer.byteLength("Datos de Nimbo"), session_id: f.session,
  })
  assert.equal(count, 2)
  assert.equal(f.records.length, 1)
  const resume = await f.run({ expected_revision: result.revision, mode: "plan" })
  const planned = await resume.text()
  assert.match(planned, /Revisión completada/)
  assert.match(planned, /event: done/)
  assert.equal(count, 3)
  assert.equal(f.records.length, 2)
})

test("the UI requires a scoped complete receipt and keeps tools paired across UTF-8 fragments", async () => {
  const session = "demo-session"
  const config = { session, mode: "auto" as const, agent: "builder" }
  type Frame = readonly [string, Record<string, unknown>]
  const start: Frame = ["agent_start", { agent: config.agent, mode: config.mode, session_id: session }]
  const step: Frame = ["step", { turn: 1 }]
  const token: Frame = ["token", { t: "¡Hola! 🧭" }]
  const call: Frame = ["tool_call", { id: "one", name: "write" }]
  const result: Frame = ["tool_result", { ...call[1], ok: false }]
  const receipt = { files: [], size: 0, revision: "9".repeat(64), session_id: session, turns: 1, failures: 0 }
  const end: Frame = ["done", receipt]
  function encoded(frames: Frame[]) {
    return frames.map(([name, payload], i) => "event: " + name + "\r\ndata: "
      + JSON.stringify({ seq: i + 1, ...payload }) + "\r\n\r\n").join("")
  }
  function read(input: string) {
    const response = new Response(new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(input)
        for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.subarray(i, i + 3))
        controller.close()
      },
    }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } })
    return readAgentRun(response, config, new AbortController().signal, () => {})
  }
  const value = await read(encoded([start, step, call, result, ["step", { turn: 2 }], ["heartbeat", {}], token,
    ["done", { ...receipt, turns: 2, failures: 1 }]]))
  assert.equal(value.turns[1].text, token[1].t)
  assert.equal(value.failures, 1)
  assert.equal(value.turns[0].tools[0].ok, false)
  const invalid: Frame[][] = [
    [start, step, token], [start, step, token, end, end], [start, step, token, end, token],
    [start, ["step", { turn: 1, seq: 4 }], token, end], [step, token, end], [start, step, end],
    [start, step, result, token, end], [start, step, call, end],
    [start, step, ["tool_call", { id: "1", name: "bash" }], end],
    [start, step, call, ["tool_result", { ...result[1], id: "two" }], end],
    [start, step, ["plan", { text: "no" }], end],
    [start, step, token, ["done", { ...receipt, session_id: "another-demo" }]],
    [start, step, token, ["done", { ...receipt, files: ["../invalid"] }]],
    [start, step, token, ["done", { ...receipt, failures: 1 }]],
    [start, step, token, ["error", { message: "raw provider data" }]],
  ]
  for (const frames of invalid) await assert.rejects(read(encoded(frames)), ProjectError)
  await assert.rejects(read(encoded([start, step, token, end]) + "event: error\ndata: {oops}\n\n"), ProjectError)
  await assert.rejects(read(encoded([start, step, token, end]) + "data: [DONE]\n\n"), ProjectError)
})
