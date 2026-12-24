// @vitest-environment node
import { readFileSync } from "node:fs"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { HEAD } from "@/app/api/health/ready/route"
import { resolveBackendHealthUrls } from "@/lib/next-health"

const compose = "http://backend:5000"
const request = () => new NextRequest("https://web.example.test/api/health/ready", { method: "HEAD" })

describe("readiness of the standalone frontend image", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "/api")
    vi.stubEnv("BACKEND_INTERNAL_URL", "")
    vi.stubEnv("SIRAGPT_INTERNAL_API_URL", "")
    vi.stubEnv("SIRA_DOCKER_HEALTH_ORIGIN", compose)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it("keeps the internal fallback in the final image only", () => {
    const docker = readFileSync("Dockerfile", "utf8")
    const stages = docker.split(/FROM [^\n]+ AS runner\s/i)
    expect(stages).toHaveLength(2)
    expect(stages[0]).not.toContain("SIRA_DOCKER_HEALTH_ORIGIN=")
    expect(stages[1]).toContain("ENV SIRA_DOCKER_HEALTH_ORIGIN=" + compose)
  })

  it("probes the sibling service with no forwarded headers when the public API is relative", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url !== compose + "/health/live") throw new Error("No API inside the frontend container")
      return Response.json({ status: "healthy" })
    })
    vi.stubGlobal("fetch", fetch)
    expect((await HEAD(request())).status).toBe(204)
    expect(fetch).toHaveBeenCalledExactlyOnceWith(compose + "/health/live", { cache: "no-store", signal: expect.any(AbortSignal) })
  })

  it("respects an explicit override and does not mask an unhealthy response", async () => {
    vi.stubEnv("BACKEND_INTERNAL_URL", "http://internal.example.test/api/")
    const fetch = vi.fn(async () => Response.json({ status: "unhealthy" }))
    vi.stubGlobal("fetch", fetch)
    expect((await HEAD(request())).status).toBe(503)
    expect(fetch).toHaveBeenCalledExactlyOnceWith("http://internal.example.test/health/live", expect.any(Object))
  })

  it("keeps the old loopback defaults outside the image", () => {
    vi.stubEnv("SIRA_DOCKER_HEALTH_ORIGIN", "")
    expect(resolveBackendHealthUrls()).toEqual(["http://127.0.0.1:5000/health", "http://127.0.0.1:5050/health"])
  })
})
