import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { validateActiveSession } from "../lib/auth"
import {
  createWorkspace,
  executeTool,
  getEffectiveToolAllowSet,
  inspectWorkspace,
  listWorkspaceFiles,
  type AgentWorkspace,
} from "../server/agents/tools"
import { isBlockedAddress, readResponseCapped, safeFetch } from "../server/agents/safe-network"

function workspace(): AgentWorkspace {
  const root = mkdtempSync(join(tmpdir(), "siragpt-agent-security-"))
  return { root, sessionId: "security-test" }
}

describe("agent tools security boundaries", () => {
  it("blocks private and special-use IP literals", () => {
    for (const address of ["127.0.0.1", "10.0.0.8", "169.254.169.254", "192.168.1.5", "::1", "fc00::1", "fe80::1"]) {
      assert.equal(isBlockedAddress(address), true, address)
    }
    assert.equal(isBlockedAddress("93.184.216.34"), false)
  })

  it("validates every redirect before issuing the next request", async () => {
    let calls = 0
    const requestedAddresses: string[][] = []
    const requestImpl = async (_url: URL, _init: RequestInit, approvedAddresses: ReadonlyArray<string>) => {
      calls += 1
      requestedAddresses.push([...approvedAddresses])
      return new Response(null, { status: 302, headers: { location: "http://private.test/secret" } })
    }
    await assert.rejects(
      safeFetch("https://public.test/start", {}, {
        resolveHost: async (hostname) => hostname === "public.test" ? ["93.184.216.34"] : ["127.0.0.1"],
        requestImpl,
      }),
      /bloqueado/,
    )
    assert.equal(calls, 1)
    assert.deepEqual(requestedAddresses, [["93.184.216.34"]])
  })

  it("strips credentials before following a cross-origin redirect", async () => {
    const seenHeaders: Headers[] = []
    const requestImpl = async (url: URL, init: RequestInit) => {
      seenHeaders.push(new Headers(init.headers))
      if (url.hostname === "public.test") {
        return new Response(null, { status: 302, headers: { location: "https://other.test/final" } })
      }
      return new Response("ok", { status: 200 })
    }
    await safeFetch("https://public.test/start", {
      headers: {
        Authorization: "Bearer sentinel",
        Cookie: "session=sentinel",
        "Proxy-Authorization": "Basic sentinel",
        Accept: "text/plain",
      },
    }, {
      resolveHost: async () => ["93.184.216.34"],
      requestImpl,
    })
    assert.equal(seenHeaders.length, 2)
    assert.equal(seenHeaders[0].has("authorization"), true)
    assert.equal(seenHeaders[1].has("authorization"), false)
    assert.equal(seenHeaders[1].has("cookie"), false)
    assert.equal(seenHeaders[1].has("proxy-authorization"), false)
    assert.equal(seenHeaders[1].get("accept"), "text/plain")
  })

  it("pins the approved public address at the connection boundary", async () => {
    const seen: Array<{ host: string; approved: string[] }> = []
    let resolverCalls = 0
    const requestImpl = async (url: URL, _init: RequestInit, approvedAddresses: ReadonlyArray<string>) => {
      seen.push({ host: url.hostname, approved: [...approvedAddresses] })
      return new Response("ok", { status: 200 })
    }
    const result = await safeFetch("https://public.test/start", {}, {
      resolveHost: async () => {
        resolverCalls += 1
        return resolverCalls === 1 ? ["93.184.216.34"] : ["127.0.0.1"]
      },
      requestImpl,
    })
    assert.equal(result.response.status, 200)
    assert.equal(resolverCalls, 1)
    assert.deepEqual(seen, [{ host: "public.test", approved: ["93.184.216.34"] }])
  })

  it("caps streamed response bodies and cancels after the cap", async () => {
    const body = await readResponseCapped(new Response("0123456789"), 4)
    assert.equal(body.text, "0123")
    assert.equal(body.truncated, true)
  })

  it("rejects symlink traversal and omits symlinked files from discovery", async () => {
    const ws = workspace()
    const outside = mkdtempSync(join(tmpdir(), "siragpt-agent-outside-"))
    writeFileSync(join(outside, "secret.txt"), "not sandboxed")
    symlinkSync(outside, join(ws.root, "escape"), "dir")

    const result = await executeTool("read", { file_path: "escape/secret.txt" }, ws)
    assert.equal(result.ok, false)
    assert.match(result.summary || "", /path denied/)
    assert.deepEqual(listWorkspaceFiles(ws), [])
  })

  it("does not reuse a symlink planted at a user-controlled workspace id", () => {
    const id = `symlink-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const base = join(tmpdir(), "siragpt-agent-sessions")
    const ownerNamespace = createHash("sha256")
      .update("siragpt-agent-owner:v1\0")
      .update("user-owner")
      .digest("hex")
      .slice(0, 32)
    const ownerRoot = join(base, ownerNamespace)
    const planted = join(ownerRoot, id)
    const outside = mkdtempSync(join(tmpdir(), "siragpt-agent-root-outside-"))
    mkdirSync(ownerRoot, { recursive: true })
    symlinkSync(outside, planted, "dir")
    const ws = createWorkspace(id, "user-owner")
    assert.notEqual(ws.root, outside)
    assert.notEqual(ws.sessionId, id)
  })

  it("rejects a symlinked owner namespace before creating a workspace", () => {
    const ownerId = `owner-symlink-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const ownerNamespace = createHash("sha256")
      .update("siragpt-agent-owner:v1\0")
      .update(ownerId)
      .digest("hex")
      .slice(0, 32)
    const ownerRoot = join(tmpdir(), "siragpt-agent-sessions", ownerNamespace)
    const outside = mkdtempSync(join(tmpdir(), "siragpt-agent-owner-outside-"))
    mkdirSync(join(tmpdir(), "siragpt-agent-sessions"), { recursive: true })
    symlinkSync(outside, ownerRoot, "dir")
    assert.throws(() => createWorkspace("session", ownerId), /owner root/)
  })

  it("binds a session workspace to the authenticated owner", async () => {
    const userA = createWorkspace("shared-session", "user-a")
    const userB = createWorkspace("shared-session", "user-b")
    assert.notEqual(userA.root, userB.root)
    assert.equal((await executeTool("write", { file_path: "private.txt", content: "A-only" }, userA)).ok, true)
    const crossUserRead = await executeTool("read", { file_path: "private.txt" }, userB)
    assert.equal(crossUserRead.ok, false)
    assert.match(crossUserRead.summary || "", /not found/)
  })

  it("enforces the effective agent-role allow-set at execution time", async () => {
    const ws = workspace()
    const readOnly = getEffectiveToolAllowSet({ read: true, write: false })
    const result = await executeTool("write", { file_path: "blocked.txt", content: "x" }, ws, readOnly)
    assert.equal(result.ok, false)
    assert.match(result.summary || "", /tool denied/)
    assert.equal(existsSync(join(ws.root, "blocked.txt")), false)
  })

  it("default-denies bash and subagent execution without an attested boundary", async () => {
    const ws = workspace()
    const roleTools = getEffectiveToolAllowSet({ bash: true, spawn_subagent: true })
    const bash = await executeTool("bash", { command: "cat /etc/passwd; curl http://127.0.0.1 &" }, ws, roleTools)
    const subagent = await executeTool("spawn_subagent", { prompt: "bypass" }, ws, roleTools)
    assert.equal(bash.ok, false)
    assert.match(bash.summary || "", /tool denied/)
    assert.equal(subagent.ok, false)
    assert.match(subagent.summary || "", /tool denied/)
    const directBash = await executeTool("bash", { command: "cat /etc/passwd" }, ws)
    assert.equal(directBash.ok, false)
    assert.match(directBash.summary || "", /bash denied/)
  })

  it("uses a read/hash precondition for compatible writes and edits", async () => {
    const ws = workspace()
    mkdirSync(ws.root, { recursive: true })
    const initial = "before"
    const initialHash = createHash("sha256").update(initial).digest("hex")
    assert.equal((await executeTool("write", { file_path: "note.txt", content: initial }, ws)).ok, true)

    const stale = await executeTool("write", { file_path: "note.txt", content: "stale", expected_sha256: "0".repeat(64) }, ws)
    assert.equal(stale.ok, false)
    assert.match(stale.summary || "", /precondition failed/)

    const updated = await executeTool("write", { file_path: "note.txt", content: "after", expected_sha256: initialHash }, ws)
    assert.equal(updated.ok, true)
    const afterHash = createHash("sha256").update("after").digest("hex")
    const edited = await executeTool("edit", { file_path: "note.txt", old_string: "after", new_string: "final", expected_sha256: afterHash }, ws)
    assert.equal(edited.ok, true)
  })
})

describe("agents run route security contract", () => {
  it("keeps auth, webhook validation, and tool policy server-side", async () => {
    const route = readFileSync(join(process.cwd(), "app/api/agents/run/route.ts"), "utf8")
    assert.match(route, /validateActiveSession\(token, request\)/)
    assert.match(route, /status: 401/)
    assert.match(route, /webhook_pending_review/)
    assert.doesNotMatch(route, /accepted:\s*true/)
    assert.doesNotMatch(route, /Access-Control-Allow-Origin/)
    assert.doesNotMatch(route, /spawnSubagents/)
    assert.match(route, /createWorkspace\(sessionId, ownerId\)/)
    assert.match(route, /allowedTools\.has\(tc\.function\.name\)/)
    assert.match(route, /executeTool\(tc\.function\.name, tc\.function\.arguments, workspace, allowedTools\)/)
  })
})

describe("active session authority contract", () => {
  it("accepts only a live backend session response", async () => {
    const user = await validateActiveSession("opaque-token", undefined, {
      backendBaseUrl: "http://backend.test:5000/api",
      fetchImpl: async () => new Response(JSON.stringify({ user: { id: "user-1", email: "one@example.test" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    })
    assert.deepEqual(user, { id: "user-1", email: "one@example.test", isAdmin: false })
  })

  it("rejects revoked or inactive sessions as unauthorized", async () => {
    const user = await validateActiveSession("revoked-token", undefined, {
      backendBaseUrl: "http://backend.test:5000/api",
      fetchImpl: async () => new Response(JSON.stringify({ error: "Invalid or expired token" }), { status: 401 }),
    })
    assert.equal(user, null)
    const unavailable = await validateActiveSession("inactive-token", undefined, {
      backendBaseUrl: "http://backend.test:5000/api",
      fetchImpl: async () => { throw new Error("authority unavailable") },
    })
    assert.equal(unavailable, null)
  })
})

describe("workspace cancellation", () => {
  it("prevents dispatch while resolving a host, even if the resolver never honours cancellation", async () => {
    const stop = new AbortController()
    let requests = 0
    const task = safeFetch("https://public.test/source", { signal: stop.signal }, {
      resolveHost: async () => new Promise(() => {}),
      requestImpl: async () => { requests++; return new Response("unexpected") },
    })
    stop.abort()
    await assert.rejects(task, { name: "AbortError" })
    assert.equal(requests, 0)
  })

  it("keeps the caller's signal through redirects and refuses to follow a late redirect", async () => {
    const stop = new AbortController()
    let requests = 0
    let cancelled = false
    await assert.rejects(safeFetch("https://public.test/start", { signal: stop.signal }, {
      resolveHost: async () => ["93.184.216.34"],
      requestImpl: async (_url, init) => {
        requests++
        assert.ok(init.signal && !init.signal.aborted)
        if (requests === 2) {
          init.signal.addEventListener("abort", () => { cancelled = true }, { once: true })
          stop.abort()
        }
        return new Response(null, { status: 302, headers: { location: "/next" } })
      },
    }), { name: "AbortError" })
    assert.equal(requests, 2)
    assert.ok(cancelled)
  })

  it("cancels an open body and refuses to hand off partial text", async () => {
    let cancelled = 0
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("Parcial")) },
      cancel() { cancelled++ },
    }))
    const stop = new AbortController()
    const body = readResponseCapped(response, 500, stop.signal)
    stop.abort()
    await assert.rejects(body, { name: "AbortError" })
    assert.equal(cancelled, 1)
    assert.equal(response.body?.locked, false)
  })

  it("refuses a late file write, web search and read after Stop", async () => {
    const stop = new AbortController()
    const ws = { ...workspace(), signal: stop.signal }
    stop.abort()
    try {
      for (const name of ["write", "web_search", "read"]) {
        await assert.rejects(executeTool(name, { file_path: "late.md", content: "late" }, ws), { name: "AbortError" })
      }
      assert.deepEqual(listWorkspaceFiles(ws), [])
    } finally {
      rmSync(ws.root, { recursive: true, force: true })
    }
  })
})

describe("verified project delivery", () => {
  function temporary(t: import("node:test").TestContext) {
    const ws = workspace()
    ws.revisions = new Map()
    t.after(() => rmSync(ws.root, { recursive: true, force: true }))
    return ws
  }

  it("does not overwrite unread or stale files, even at the same length", async t => {
    const ws = temporary(t)
    const file_path = "nota.md"
    const path = join(ws.root, file_path)
    writeFileSync(path, "Enero 10")
    const replace = () => executeTool("write", { file_path, content: "otro" }, ws)
    assert.equal((await replace()).summary, "precondition failed")
    assert.equal((await executeTool("read", { file_path }, ws)).ok, true)
    writeFileSync(path, "Enero 11")
    assert.equal((await replace()).summary, "precondition failed")
    assert.equal((await executeTool("edit", { file_path, old_string: "Enero", new_string: "Marzo" }, ws)).summary, "precondition failed")
    assert.equal(readFileSync(path, "utf8"), "Enero 11")
    assert.deepEqual(readdirSync(ws.root), [file_path])
  })

  it("edits literal text and detects overlapping or repeated matches without partial writes", async t => {
    const ws = temporary(t)
    const file_path = "dato.txt"
    const update = (old_string: string) => executeTool("edit", { file_path, old_string, new_string: "$& $$ $1" }, ws)
    assert.ok((await executeTool("write", { file_path, content: "aaa BBB BBB" }, ws)).ok)
    const before = inspectWorkspace(ws)
    assert.equal((await update("aa")).summary, "ambiguous match")
    assert.equal((await update("BBB")).summary, "ambiguous match")
    assert.equal(inspectWorkspace(ws).revision, before.revision)
    assert.ok((await update("aaa")).ok)
    assert.equal(readFileSync(join(ws.root, file_path), "utf8"), "$& $$ $1 BBB BBB")
    assert.deepEqual(readdirSync(ws.root), [file_path])
  })

  it("pages UTF-8 text without splitting a symbol or overwriting an unseen suffix", async t => {
    const ws = temporary(t)
    const file_path = "largo.md"
    const start = "ñ".repeat(10999)
    const suffix = "🧭 página final"
    const text = start + suffix
    writeFileSync(join(ws.root, file_path), text)
    const first = await executeTool("read", { file_path }, ws)
    assert.match(first.observation, /offset="10999"/)
    assert.ok(first.observation.endsWith(start))
    assert.equal((await executeTool("read", { file_path, offset: "11000" }, ws)).ok, false)
    assert.ok((await executeTool("read", { file_path, offset: "10999" }, ws)).observation.endsWith(suffix))
    assert.equal((await executeTool("write", { file_path, content: start }, ws)).summary, "use edit")
    assert.ok((await executeTool("edit", { file_path, old_string: "final", new_string: "nueva" }, ws)).ok)
    assert.equal(readFileSync(join(ws.root, file_path), "utf8"), text.replace("final", "nueva"))
  })

  it("enforces archive path, encoding and file count before publishing", async t => {
    const ws = temporary(t)
    const write = (file_path: string, content = "A") => executeTool("write", { file_path, content }, ws)
    for (const name of ["dist/a", ".saving-x", "src/.git/model", "a?.txt", "dir/ a", "x".repeat(256)]) {
      assert.equal((await write(name)).ok, false, name)
    }
    assert.equal((await write("dato", "\0ab")).ok, false)
    assert.equal((await write("texto", "\uD900")).ok, false)
    assert.deepEqual(readdirSync(ws.root), [])
    for (let i = 0; i < 99; i++) writeFileSync(join(ws.root, "f" + i), "B")
    assert.ok((await write("final.txt")).ok)
    assert.equal((await write("extra.txt")).summary, "archive limit")
    assert.equal(inspectWorkspace(ws).entries.size, 100)
    assert.equal(existsSync(join(ws.root, "extra.txt")), false)
  })

  it("allows exactly 8 MiB and refuses additions without damaging the existing archive", async t => {
    const ws = temporary(t)
    for (let i = 0; i < 16; i++) writeFileSync(join(ws.root, "f" + i), "a".repeat(512 * 1024))
    const before = inspectWorkspace(ws)
    assert.equal(before.size, 8 * 1024 * 1024)
    assert.equal((await executeTool("write", { file_path: "extra", content: "a" }, ws)).summary, "archive limit")
    assert.equal(inspectWorkspace(ws).revision, before.revision)
  })

  it("matches simple globs, literal search text and long wildcard patterns safely", async t => {
    const ws = temporary(t)
    mkdirSync(join(ws.root, "src/components"), { recursive: true })
    for (const name of ["a.ts", "src/ab.ts", "src/components/index.ts", "src/test.js"]) {
      writeFileSync(join(ws.root, name), name === "a.ts" ? "a.*b" : "acb")
    }
    const glob = async (pattern: string) => (await executeTool("glob", { pattern }, ws)).observation
    assert.deepEqual((await glob("**/*.ts")).split("\n").sort(), ["a.ts", "src/ab.ts", "src/components/index.ts"])
    assert.equal(await glob("src/a?.ts"), "src/ab.ts")
    assert.equal(await glob("src/**/*.js"), "src/test.js")
    assert.match(await glob("*a".repeat(120) + "z"), /sin coincidencias/)
    assert.equal((await executeTool("grep", { pattern: "A.*B" }, ws)).observation, "a.ts:1:a.*b")
  })
})
