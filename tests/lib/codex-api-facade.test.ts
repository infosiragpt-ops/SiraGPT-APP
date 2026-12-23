import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearAuthenticatedFetchCsrfCache, invalidateAuthSession } from "@/lib/authenticated-fetch"

import {
  codexApi,
  codexErrorCode,
  codexIdentityIssue,
  type CodexCompanyContext,
  type CodexProject,
  type CodexRun,
} from "@/lib/codex/codex-api"

const EXPECTED_METHODS = [
  "health",
  "access",
  "getCompanyAssociation",
  "listCompanyAssociationOrphans",
  "associateCompany",
  "assignCompanyConnectors",
  "addCompanyConnector",
  "removeCompanyConnector",
  "listProjects",
  "createProject",
  "createRepositoryProject",
  "getProject",
  "cloneRepository",
  "getProjectByChat",
  "ensureProjectForChat",
  "getWorkspaceChanges",
  "publishWorkspace",
  "startPreview",
  "previewStatus",
  "stopPreview",
  "exportProject",
  "listFilePage",
  "listFiles",
  "execInProject",
  "importFiles",
  "readFileContent",
  "readEditorFile",
  "searchEditorFiles",
  "saveWorkspaceFile",
  "getProactive",
  "setProactive",
  "getCompanyOkrs",
  "reviewCompanyOkrs",
  "reprioritizeCompanyOkrs",
  "upsertDepartment",
  "ensureDepartmentComputer",
  "startDepartmentComputerSession",
  "deleteDepartment",
  "getDepartmentPools",
  "updateDepartmentPool",
  "getCompanyResources",
  "updateCompanyResources",
  "getCompanyProfile",
  "updateCompanyProfile",
  "runBusinessAudit",
  "getCompanyOperations",
  "getOfficeState",
  "researchCompanyLeads",
  "triageCompanyInbox",
  "triageCompanySocial",
  "updateCompanyLead",
  "prepareLeadOutreach",
  "approveCompanyAction",
  "rejectCompanyAction",
  "listProjectActivity",
  "getMissionEvidence",
  "reviewMissionEvidence",
  "createActivityReport",
  "getCommandCenter",
  "startSwarm",
  "pauseSwarm",
  "resumeSwarm",
  "cancelSwarm",
  "createRun",
  "listRuns",
  "getRun",
  "cancelRun",
  "cancelRunFamily",
  "generateRunSummaryAudio",
  "resolveToolPermission",
  "reviewToolPermission",
  "getTranscript",
  "continueSession",
  "forkSession",
  "rewindSession",
  "approvePlan",
  "rollbackCheckpoint",
  "getCheckpointDiff",
  "listCheckpoints",
  "getPublication",
  "publishProject",
  "rollbackPublication",
] as const

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function requestAt(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>, index: number) {
  const [input, init] = fetchMock.mock.calls[index]
  return {
    url: new URL(String(input)),
    init: init || {},
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
  }
}

describe("codexApi compatibility facade", () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem("auth-token", "facade-test-token")
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    clearAuthenticatedFetchCsrfCache()
    vi.unstubAllGlobals()
  })

  it("preserves the complete legacy method surface and exported helpers", () => {
    expect(Object.keys(codexApi)).toEqual(EXPECTED_METHODS)
    expect(EXPECTED_METHODS.every((method) => typeof codexApi[method] === "function")).toBe(true)

    expect(codexErrorCode({ body: { code: "company_association_required" } }))
      .toBe("company_association_required")
    expect(codexIdentityIssue({ status: 404 })).toEqual({
      code: "project_not_found",
      message: "El proyecto Codex asociado ya no existe.",
    })
  })

  it("requests a new tool prompt via its own endpoint, never as an allow or deny vote", async () => {
    const run = { id: "build-qa", status: "waiting_approval" }
    fetchMock.mockResolvedValueOnce(jsonResponse({ run }))
    await expect(codexApi.reviewToolPermission(run.id, "question-1")).resolves.toEqual(run)
    const request = requestAt(fetchMock, 0)
    expect(request.init.method).toBe("POST")
    expect(request.url.pathname).toBe("/api/codex/runs/build-qa/tool-permission/review")
    expect(request.body).toEqual({ permissionId: "question-1" })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("does not silently reissue a plan receipt, permission review or vote after a rejected session", async () => {
    const clientRequestId = "e5df66bc-ff2b-4431-966e-78c21509bd4d"
    fetchMock.mockImplementation(async () => jsonResponse({ error: "expired" }, 401))
    const body = { mode: "plan" as const, prompt: "Aplicación ficticia", clientRequestId, autoExecute: false }
    await expect(codexApi.createRun("project-qa", body)).rejects.toMatchObject({ status: 401 })
    await expect(codexApi.reviewToolPermission("build-qa", "question-1")).rejects.toMatchObject({ status: 401 })
    await expect(codexApi.resolveToolPermission("build-qa", "question-2", "deny")).rejects.toMatchObject({ status: 401 })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(requestAt(fetchMock, 0).body).toMatchObject(body)
    expect(requestAt(fetchMock, 1).body).toEqual({ permissionId: "question-1" })
    expect(requestAt(fetchMock, 2).body).toEqual({ permissionId: "question-2", decision: "deny" })
  })

  it("keeps representative URLs, methods, payloads, and return projections unchanged", async () => {
    const project = { id: "project-1" } as CodexProject
    const resources = { assignments: { gmail: "sales" }, pinned: ["gmail"], revision: 7 }
    const run = { id: "run-1" } as CodexRun
    const company = {} as CodexCompanyContext

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ company, requiresAssociation: false }))
      .mockResolvedValueOnce(jsonResponse({ project }))
      .mockResolvedValueOnce(jsonResponse({ resources }))
      .mockResolvedValueOnce(jsonResponse({ swarm: { id: "swarm-1" }, commandCenter: {} }))
      .mockResolvedValueOnce(jsonResponse({ run }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, commitSha: "abc", restarted: false }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, publication: {}, release: {}, buildLog: "" }))

    await expect(codexApi.getCompanyAssociation("empresa /?")).resolves.toMatchObject({
      requiresAssociation: false,
    })
    await expect(codexApi.createRepositoryProject(
      "Sira",
      { url: "https://github.com/acme/sira.git", sourceBranch: "main" },
      { goal: "ship" },
    )).resolves.toEqual(project)
    await expect(codexApi.updateCompanyResources("project-1", resources)).resolves.toEqual(resources)
    await codexApi.startSwarm("project-1", {
      objective: "Build the product",
      logicalAgents: 12,
      maxConcurrency: 4,
    })
    await expect(codexApi.approvePlan("project-1", "plan-1", "pro", {
      autoExecute: true,
      model: "gpt-5",
      reasoningEffort: "high",
    })).resolves.toEqual(run)
    await codexApi.rollbackCheckpoint("checkpoint-9")
    await codexApi.publishProject("project-1", "checkpoint-9")

    expect(fetchMock).toHaveBeenCalledTimes(7)

    const associationRequest = requestAt(fetchMock, 0)
    expect(associationRequest.url.pathname).toBe("/api/codex/company-associations")
    expect(associationRequest.url.search).toBe("?projectId=empresa%20%2F%3F")
    expect(associationRequest.init.cache).toBe("no-store")

    const repositoryRequest = requestAt(fetchMock, 1)
    expect(repositoryRequest.url.pathname).toBe("/api/codex/projects")
    expect(repositoryRequest.init.method).toBe("POST")
    expect(repositoryRequest.body).toEqual({
      name: "Sira",
      brief: { goal: "ship" },
      repository: {
        url: "https://github.com/acme/sira.git",
        sourceBranch: "main",
      },
    })

    const resourcesRequest = requestAt(fetchMock, 2)
    expect(resourcesRequest.url.pathname).toBe("/api/codex/projects/project-1/company-resources")
    expect(resourcesRequest.init.method).toBe("PUT")
    expect(resourcesRequest.body).toEqual({
      assignments: { gmail: "sales" },
      pinned: ["gmail"],
      revision: 7,
      expectedRevision: 7,
    })

    const swarmRequest = requestAt(fetchMock, 3)
    expect(swarmRequest.url.pathname).toBe("/api/codex/projects/project-1/swarms")
    expect(swarmRequest.init.method).toBe("POST")
    expect(swarmRequest.body).toEqual({
      objective: "Build the product",
      logicalAgents: 12,
      maxConcurrency: 4,
    })

    const runRequest = requestAt(fetchMock, 4)
    expect(runRequest.url.pathname).toBe("/api/codex/projects/project-1/runs")
    expect(runRequest.init.method).toBe("POST")
    expect(runRequest.body).toEqual({
      mode: "build",
      planRunId: "plan-1",
      tier: "pro",
      model: "gpt-5",
      reasoningEffort: "high",
      autoExecute: true,
    })

    const checkpointRequest = requestAt(fetchMock, 5)
    expect(checkpointRequest.url.pathname).toBe("/api/codex/checkpoints/checkpoint-9/rollback")
    expect(checkpointRequest.init.method).toBe("POST")

    const publicationRequest = requestAt(fetchMock, 6)
    expect(publicationRequest.url.pathname).toBe("/api/codex/projects/project-1/publication")
    expect(publicationRequest.init.method).toBe("POST")
    expect(publicationRequest.body).toEqual({ checkpointId: "checkpoint-9" })
  })
  it("mantiene listFiles y distingue los resultados parciales de una lista dañada", async () => {
    const files = ["src/a.ts", "análisis/Ñandú 2026.ts"]
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ files, truncated: true }))
      .mockResolvedValueOnce(jsonResponse({ files, truncated: true }))
      .mockResolvedValueOnce(jsonResponse({ files }))
      .mockResolvedValueOnce(jsonResponse({ files: [null] }))
      .mockResolvedValueOnce(jsonResponse({ files, truncated: "yes" }))
    await expect(codexApi.listFilePage("project-1")).resolves.toEqual({ files, truncated: true })
    await expect(codexApi.listFiles("project-1")).resolves.toEqual(files)
    await expect(codexApi.listFilePage("project-1")).resolves.toEqual({ files, truncated: false })
    await expect(codexApi.listFilePage("project-1")).rejects.toThrow("La lista de archivos está incompleta")
    await expect(codexApi.listFilePage("project-1")).rejects.toThrow("La lista de archivos está incompleta")
    for (let index = 0; index < 5; index++) {
      const { url, init } = requestAt(fetchMock, index)
      expect(url.pathname).toBe("/api/codex/projects/project-1/files")
      expect(init.method || "GET").toBe("GET")
    }
  })

  it("busca en un solo proyecto sin poner el texto en la URL ni compartir búsquedas pendientes", async () => {
    const filters = { query: "precio base", filter: "src/**/*.ts", matchCase: false, wholeWord: true }
    const matches = {
      hits: [{ path: "src/a.ts", revision: "f".repeat(64), row: 2, column: 1, match: "precio base" }],
      scanned: 1, skipped: 0, truncated: false,
    }
    const stop = new AbortController()
    const keep = new AbortController()
    fetchMock.mockImplementationOnce((_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true })
    })).mockResolvedValueOnce(jsonResponse(matches))
    const pending = codexApi.searchEditorFiles("project-1", filters, stop.signal)
    const next = codexApi.searchEditorFiles("project-2", filters, keep.signal)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    for (const index of [0, 1]) {
      const { url, init, body } = requestAt(fetchMock, index)
      expect(url.pathname).toBe("/api/codex/projects/project-" + (index + 1) + "/editor/search")
      expect(url.search).toBe("")
      expect(init.method).toBe("POST")
      expect(init.cache).toBe("no-store")
      expect(init.signal?.aborted).toBe(false)
      expect(body).toEqual(filters)
    }
    stop.abort()
    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
    await expect(next).resolves.toEqual(matches)
    expect(requestAt(fetchMock, 1).init.signal?.aborted).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("lee completo y guarda por CAS sin usar la importación heredada", async () => {
    const revision = "a".repeat(64)
    fetchMock.mockResolvedValueOnce(jsonResponse({
      ok: true, path: "src/a.ts", content: "v1", revision, sizeBytes: 2,
      truncated: false, readOnly: false,
    })).mockResolvedValueOnce(jsonResponse({ ok: true, revision: "b".repeat(64), written: 1 }))
    await codexApi.readEditorFile("project-1", "src/a.ts")
    await codexApi.saveWorkspaceFile("project-1", { path: "src/a.ts", content: "v2", expectedRevision: revision })
    expect(requestAt(fetchMock, 0).url.searchParams.get("editor")).toBe("true")
    expect(requestAt(fetchMock, 0).init.cache).toBe("no-store")
    expect(requestAt(fetchMock, 1).init.method).toBe("PUT")
    expect(requestAt(fetchMock, 1).url.pathname).toBe("/api/codex/projects/project-1/file")
    expect(requestAt(fetchMock, 1).body).toEqual({ path: "src/a.ts", content: "v2", expectedRevision: revision })
  })

  it.each([
    ["confirmación", 401], ["confirmación", 403], ["vinculación", 401], ["vinculación", 403],
  ] as const)("no repite la %s al recibir HTTP %s", async (operation, status) => {
    if (status === 403) localStorage.removeItem("auth-token")
    const writes: unknown[] = []
    const cloning = operation === "vinculación"
    const pathTail = cloning ? "/clone" : "/proj/github/publish-workspace"
    const clone = { name: "ejemplo", repoUrl: "https://github.com/acme/app", branch: "qa", chatId: "chat1" }
    const confirmation = { title: "Revisión de prueba", revision: "a".repeat(64), approval: "recibo-de-prueba", confirm: true }
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === "/api/auth/csrf-token") return jsonResponse({ csrfToken: "qa-" + writes.length })
      if (path === "/api/auth/refresh") return jsonResponse({ token: "qa-session" })
      if (path !== "/api/codex/projects" + pathTail || init?.method !== "POST") throw Error("unexpected request")
      writes.push(JSON.parse(String(init.body)))
      return writes.length > 1 ? jsonResponse({ ok: true }) :
        jsonResponse({ error: status === 401 ? "expired" : "csrf_invalid" }, status)
    })
    const result = cloning ? codexApi.cloneRepository(clone) : codexApi.publishWorkspace("proj", confirmation)
    await expect(result).rejects.toMatchObject({ status })
    expect(writes).toEqual([cloning ? clone : confirmation])
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/refresh"))).toBe(false)
  })

  it("el PUT no se reenvía tras un 401 y una lectura posterior conserva la recuperación de sesión", async () => {
    let renewed = false
    const log: string[] = []
    fetchMock.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      log.push([init?.method || "GET", path].join(" "))
      if (path === "/api/auth/csrf-token") return jsonResponse({ csrfToken: "qa-csrf" })
      if (path === "/api/auth/refresh") {
        renewed = true
        return jsonResponse({ token: "qa-renewed" })
      }
      return renewed ? jsonResponse({ ok: true }) : jsonResponse({ error: "expired" }, 401)
    })
    const write = { path: "src/a.ts", content: "v2", expectedRevision: "a".repeat(64) }
    const file = "/api/codex/projects/project-1/file"
    await expect(codexApi.saveWorkspaceFile("project-1", write)).rejects.toMatchObject({ status: 401 })
    expect(log).toEqual(["PUT " + file])
    await expect(codexApi.readEditorFile("project-1", write.path)).resolves.toMatchObject({ ok: true })
    expect(log).toEqual(["PUT " + file, "GET " + file, "GET /api/auth/csrf-token", "POST /api/auth/refresh", "GET " + file])
    await codexApi.saveWorkspaceFile("project-1", write)
    expect(log.filter(entry => entry === "PUT " + file)).toHaveLength(2)
    expect(requestAt(fetchMock, 5).body).toEqual(write)
  })

  it("un 403 csrf_invalid renueva solo CSRF y reserva el siguiente PUT para un guardado explícito", async () => {
    localStorage.removeItem("auth-token")
    const writes: Array<string | null> = []
    let reads = 0
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/auth/csrf-token")) return jsonResponse({ csrfToken: "qa-" + ++reads })
      if (init?.method !== "PUT") throw Error("unexpected operation")
      const token = new Headers(init.headers).get("X-CSRF-Token")
      writes.push(token)
      return token === "qa-2" ? jsonResponse({ ok: true }) : jsonResponse({ error: "csrf_invalid" }, 403)
    })
    const write = { path: "src/new.ts", content: "", expectedRevision: null }
    await expect(codexApi.saveWorkspaceFile("project-1", write)).rejects.toMatchObject({ status: 403 })
    expect(writes).toEqual(["qa-1"])
    await expect(codexApi.saveWorkspaceFile("project-1", write)).resolves.toMatchObject({ ok: true })
    expect(writes).toEqual(["qa-1", "qa-2"])
    expect(reads).toBe(2)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it.each(["inicio", "renovación"])("aísla el cambio de cuenta durante la fase de CSRF (%s)", async stage => {
    localStorage.removeItem("auth-token")
    const pending = Promise.withResolvers<Response>()
    const entered = Promise.withResolvers<AbortSignal>()
    const writes: Array<[string, string | null]> = []
    let owner = "a"
    let reads = 0
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/auth/csrf-token")) {
        if (owner === "b") return jsonResponse({ csrfToken: "qa-b" })
        if (++reads === 1 && stage === "renovación") return jsonResponse({ csrfToken: "qa-a" })
        entered.resolve(init?.signal!)
        // Mimic a transport that can deliver old bytes even after cancellation.
        return pending.promise
      }
      writes.push([JSON.parse(String(init?.body)).content, new Headers(init?.headers).get("X-CSRF-Token")])
      return owner === "a" ? jsonResponse({ code: "csrf_invalid" }, 403) : jsonResponse({ ok: true })
    })
    const save = (content: string) => codexApi.saveWorkspaceFile("project-1", {
      path: "src/a.ts", content, expectedRevision: "a".repeat(64),
    })
    const first = save("A")
    const signal = await entered.promise
    owner = "b"
    invalidateAuthSession()
    expect(signal.aborted).toBe(true)
    await save("B")
    pending.resolve(jsonResponse({ csrfToken: "obsoleto" }))
    await expect(first).rejects.toMatchObject(stage === "inicio" ? { name: "AbortError" } : { status: 403 })
    await save("B2")
    expect(writes).toEqual([...(stage === "inicio" ? [] : [["A", "qa-a"]]), ["B", "qa-b"], ["B2", "qa-b"]])
  })

  it.each([403, 404, 409, 502])("conserva el rechazo HTTP %i sin renovación ni reenvío del PUT", async status => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "rejected" }, status))
    await expect(codexApi.saveWorkspaceFile("project-1", {
      path: "src/a.ts", content: "local", expectedRevision: "a".repeat(64),
    })).rejects.toMatchObject({ status, body: { error: "rejected" } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(requestAt(fetchMock, 0).init.method).toBe("PUT")
  })

})
