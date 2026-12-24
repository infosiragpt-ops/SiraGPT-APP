// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearAuthenticatedFetchCsrfCache, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { requestCodex } from "@/lib/codex/api/core"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import { runsCodexApi } from "@/lib/codex/api/runs"

function hold() {
  let release!: (response: Response) => void
  const reply = new Promise<Response>(resolve => { release = resolve })
  return { reply, release }
}

beforeEach(() => {
  window.localStorage.clear()
  clearAuthenticatedFetchCsrfCache()
})

afterEach(() => {
  invalidateAuthSession()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const token = () => Response.json({ csrfToken: "fixture-token" })
const rejected = () => Response.json({ error: "csrf_invalid" }, { status: 403 })
const success = () => Response.json({ devUrl: "https://example.org/fixture" })

describe("Coding uses one deadline across the whole request", () => {
  it("still reads a project run with the original two-argument signature", async () => {
    const run = { projectId: "fixture", id: "one", status: "done" }
    const transport = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ run }))
    vi.stubGlobal("fetch", transport)
    await expect(runsCodexApi.getRun("fixture", "one")).resolves.toEqual(run)
    expect(transport).toHaveBeenCalledOnce()
    const [url, request] = transport.mock.calls[0]
    expect(String(url)).toMatch(/\/codex\/projects\/fixture\/runs\/one$/)
    expect(request?.method || "GET").toBe("GET")
  })

  it("checks a stream receipt once without cached responses or a refresh POST", async () => {
    const transport = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ error: "unavailable" }, { status: 401 }))
    vi.stubGlobal("fetch", transport)
    const session = new AbortController()
    await expect(runsCodexApi.getRun("fixture", "one", session.signal)).rejects.toMatchObject({ status: 401 })
    expect(transport).toHaveBeenCalledOnce()
    const [url, request] = transport.mock.calls[0]
    expect(String(url)).toMatch(/\/codex\/projects\/fixture\/runs\/one$/)
    expect(request?.method || "GET").toBe("GET")
    expect(request?.cache).toBe("no-store")
    session.abort()
    expect(request?.signal?.aborted).toBe(true)
  })

  for (const cancel of ["user", "deadline"] as const) {
    it("stops during initial cookie preparation on " + cancel + " cancellation without starting a preview", async () => {
      const blocker = hold()
      const timer = new AbortController()
      const bound = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal)
      const abort = new AbortController()
      const transport = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) =>
        String(url).includes("/csrf-token") ? blocker.reply : success())
      vi.stubGlobal("fetch", transport)
      const result = projectsCodexApi.startPreview("synthetic", abort.signal)
      const failed = expect(result).rejects.toMatchObject({ name: cancel === "user" ? "AbortError" : "TimeoutError" })
      await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
      expect(bound).toHaveBeenCalledWith(110_000)
      const signal = transport.mock.calls[0][1]?.signal
      expect(signal?.aborted).toBe(false)
      if (cancel === "user") abort.abort()
      else timer.abort(new DOMException("expired", "TimeoutError"))
      expect(signal?.aborted).toBe(true)
      // An injected HTTP client can ignore the signal. The editor must still be released.
      await failed
      blocker.release(token())
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(transport).toHaveBeenCalledTimes(1)
    })
  }

  it("does not replay an obsolete POST after CSRF renewal", async () => {
    const blocker = hold()
    const abort = new AbortController()
    const calls: Array<{ method: string; signal?: AbortSignal | null }> = []
    vi.stubGlobal("fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ method: init?.method || "GET", signal: init?.signal })
      return calls.length === 1 ? token() : calls.length === 2 ? rejected() : calls.length === 3 ? blocker.reply : success()
    })
    const result = projectsCodexApi.startPreview("synthetic", abort.signal)
    const failed = expect(result).rejects.toMatchObject({ name: "AbortError" })
    await vi.waitFor(() => expect(calls.length).toBe(3))
    abort.abort()
    blocker.release(token())
    await failed
    expect(calls.map(c => c.method)).toEqual(["GET", "POST", "GET"])
    expect(calls.every(c => c.signal?.aborted)).toBe(true)
  })

  it("keeps the original deadline for one normal token recovery", async () => {
    const calls: RequestInit[] = []
    vi.stubGlobal("fetch", async (_url: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push(init)
      return calls.length === 1 || calls.length === 3 ? token() : calls.length === 2 ? rejected() : success()
    })
    await expect(projectsCodexApi.startPreview("synthetic")).resolves.toEqual({ devUrl: "https://example.org/fixture" })
    expect(calls.map(c => c.method)).toEqual(["GET", "POST", "GET", "POST"])
    expect(calls.every(c => c.signal && c.signal === calls[0].signal)).toBe(true)
  })

  it("does not start an auth refresh for a late 401 after cancellation", async () => {
    const blocker = hold()
    const abort = new AbortController()
    const transport = vi.fn(async () => token()).mockImplementationOnce(() => blocker.reply)
    vi.stubGlobal("fetch", transport)
    const request = requestCodex("/projects/fixture", { signal: abort.signal })
    const failed = expect(request).rejects.toMatchObject({ name: "AbortError" })
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
    abort.abort()
    await failed
    blocker.release(Response.json({}, { status: 401 }))
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it("does not complete a stale read after the editor was closed during body parsing", async () => {
    const abort = new AbortController()
    let end!: () => void
    const json = vi.fn(() => new Promise(resolve => { end = () => resolve({ source: "fixture" }) }))
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200, ok: true, json })))
    const result = requestCodex("/projects/fixture", { signal: abort.signal })
    const failed = expect(result).rejects.toMatchObject({ name: "AbortError" })
    await vi.waitFor(() => expect(json).toHaveBeenCalled())
    abort.abort()
    end()
    await failed
  })
})
