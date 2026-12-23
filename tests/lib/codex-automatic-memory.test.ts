import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { codexApi } from "@/lib/codex/codex-api"
import { restrictAutomaticMemory } from "@/lib/chat/automatic-memory"
import { authenticatedFetch, authSessionSignal, clearAuthRefreshBlock, invalidateAuthSession } from "@/lib/authenticated-fetch"

const transport = vi.fn<typeof fetch>()
const projectId = "demo-project"
const plan = { mode: "plan", prompt: "Crea un panel solar", autoExecute: true } as const
const build = { mode: "build", planRunId: "demo-plan", tier: "pro", autoExecute: true }

beforeEach(() => {
  vi.stubGlobal("fetch", transport)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  clearAuthRefreshBlock()
  transport.mockReset()
  transport.mockImplementation(async () => Response.json({ run: { id: "demo-run" } }, { status: 201 }))
})

afterEach(() => {
  invalidateAuthSession()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const payloads = () => transport.mock.calls.map(([path, init]) => {
  expect(String(path)).toMatch(/\/codex\/projects\/demo-project\/runs$/)
  expect(init?.method).toBe("POST")
  return JSON.parse(String(init?.body))
})

describe("Apps personal memory consent", () => {
  it("sends only a veto for both planning and approval in the restricted session", async () => {
    const release = restrictAutomaticMemory(authSessionSignal())
    await codexApi.createRun(projectId, plan)
    await codexApi.approvePlan(projectId, build.planRunId, build.tier, { autoExecute: true })
    release()
    await codexApi.createRun(projectId, plan)
    expect(payloads()).toEqual([{ ...plan, disableMemory: true }, { ...build, disableMemory: true }, plan])
  })

  it("rechecks the current session on approval and ignores a previous account's late release", async () => {
    const previous = restrictAutomaticMemory(authSessionSignal())
    invalidateAuthSession()
    await codexApi.createRun(projectId, plan)
    restrictAutomaticMemory(authSessionSignal())
    previous()
    await codexApi.approvePlan(projectId, build.planRunId, build.tier, { autoExecute: true })
    expect(payloads()).toEqual([plan, { ...build, disableMemory: true }])
  })
})
